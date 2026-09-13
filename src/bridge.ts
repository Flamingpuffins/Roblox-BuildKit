// Bridge: localhost HTTP server that the Studio plugin long-polls.
// The plugin GETs /poll?place=<game.Name> (held open until a command is queued or
// ~25s elapse), runs the command in Studio, then POSTs /result. Plugin-side viewer
// autosync pushes snapshots to /mirror. sendCommand() correlates commands by id.
// When two Studios run the plugin, set an active place filter
// (rbx_use_place) so commands only dispatch to the Studio whose name matches.
//
// SHARED BRIDGE (multi-agent): two MCP clients can each spawn their own copy of
// this server, but only ONE can bind port 44760. The first to
// bind is the "owner" and runs the real bridge; later copies fall back to "client"
// mode and forward their commands to the owner via POST /submit. The plugin only
// ever polls the single owner, so both agents drive the same Studio. If the owner
// process dies, a client self-promotes by grabbing the freed port (the plugin's
// poll loop reconnects on its own), so there's no single point of failure.
import http from "node:http";
import { loadConfig, saveConfig, CONFIG_PATH } from "./config.js";
import { parseBuildInfo, RUNTIME_IDENTITY, type PluginIdentity, type RuntimeIdentity } from "./runtime-info.js";

// ctx separates the Edit-datamodel plugin ("edit") from the in-game runtime
// harness ("runtime") so a play-mode rbx_run never gets grabbed by the editor
// poller (and vice versa). Both poll the same bridge; ctx is the routing key.
type Cmd = { id: string; action: string; args: unknown; targetPlace: string | null; targetCtx: string; targetSession?: string };
type Pending = {
  resolve: (v: unknown) => void;
  reject: (e: Error) => void;
  timer: NodeJS.Timeout;
};
type Waiter = { fn: (c: Cmd | null) => void; place: string; ctx: string; sessionId: string | null };
type MirrorHandler = (place: string, dump: unknown) => boolean | Promise<boolean>;

const POLL_HOLD_MS = 25_000; // how long /poll is held open when idle

export type BridgeStatus = {
  endpoint: string;
  mode: "owner" | "client";
  owner: RuntimeIdentity | null;
  plugins: PluginIdentity[];
  connectedPlaces: string[];
  runtimePlaces: string[];
  error?: string;
};

// A command targeted at `target` may run on a poller named `place` when no filter
// is set (target null) or the poller's place contains the filter (case-insensitive).
function placeMatches(place: string, target: string | null): boolean {
  if (!target) return true;
  return place.toLowerCase().includes(target.toLowerCase());
}

export class Bridge {
  private queue: Cmd[] = [];
  private waiters: Waiter[] = [];
  private pending = new Map<string, Pending>();
  private remoteRequests = new Set<http.ClientRequest>();
  private seq = 0;
  private server?: http.Server;
  private listenCandidate?: http.Server;
  private listenCancel?: () => void;
  private listenPromise?: Promise<void>;
  private activePlace: string | null = null;
  private places = new Map<string, number>(); // edit place name -> last poll time
  private runtimePlaces = new Map<string, number>(); // play-mode harness place -> last poll
  private plugins = new Map<string, PluginIdentity>();
  // Shared-bridge state. "owner" runs the HTTP server the plugin polls; "client"
  // forwards commands to the owner. clientPlaces/* cache the owner's place lists so
  // the (synchronous) listPlaces() getters still work in client mode.
  private mode: "owner" | "client" = "owner";
  private port = 44760;
  private clientPlaces: string[] = [];
  private clientRuntimePlaces: string[] = [];
  private configUpdateTail: Promise<boolean> = Promise.resolve(true);
  private lifecycle = 0;
  private stopping = false;
  private mirrorHandler?: MirrorHandler;
  private mirrorWarning: string | null = null;
  private mirrorWarningHandler?: (message: string | null) => void;
  private forgeHandler?: MirrorHandler;
  private libraryHandler?: (query: URLSearchParams) => Promise<unknown>;
  private telemetryHandler?: (req: http.IncomingMessage, res: http.ServerResponse) => Promise<unknown>;
  // Settings from the website settings UI (Open Cloud key, Creator ID, ComfyUI URL,
  // Hunyuan endpoint, bridge token, flags). Seeded from the user-local config file at
  // startup so tools (mesh upload / ComfyUI) can read them; never written to a place.
  private config: Record<string, unknown> = {};
  // Optional shared-secret bridge auth (env BRIDGE_TOKEN or config key "bridgeToken").
  // When set, every plugin-boundary request must present it as X-BuildKit-Token. This
  // stops a rogue local process from POSTing /submit (driving Studio) or /config
  // (overwriting creds) to the real bridge, and lets the plugin verify the server before
  // pushing secrets. Not a defense against a pre-existing port squatter — it receives the
  // token from the plugin's own request — so the config file + trust model stay documented.
  private token = "";

  constructor(private readonly runtimeIdentity: RuntimeIdentity = RUNTIME_IDENTITY) {}

  async start(port: number, tokenOverride?: string): Promise<void> {
    const lifecycle = ++this.lifecycle;
    this.stopping = false;
    this.port = port;
    this.config = await loadConfig(); // seed creds from the user-local config file
    if (!this.isCurrent(lifecycle)) return;
    this.token = tokenOverride || process.env.BRIDGE_TOKEN || (typeof this.config.bridgeToken === "string" ? this.config.bridgeToken : "");
    if (this.token) console.error("[buildkit] bridge token required (env BRIDGE_TOKEN or config bridgeToken)");
    try {
      await this.listen(port, lifecycle);
      if (!this.isCurrent(lifecycle)) return;
      this.mode = "owner";
    } catch (e: any) {
      if (!this.isCurrent(lifecycle)) return;
      if (e && e.code === "EADDRINUSE") {
        // Another buildkit already owns the bridge. Forward to it instead of dying.
        this.mode = "client";
        console.error(`[buildkit] port ${port} already owned; running as shared-bridge client`);
        await this.seedPlaces(lifecycle);
      } else {
        throw e;
      }
    }
  }

  // Bind the HTTP server. Rejects with EADDRINUSE when the port is already taken.
  private listen(port: number, lifecycle = this.lifecycle): Promise<void> {
    if (!this.isCurrent(lifecycle)) return Promise.resolve();
    const listenPromise = new Promise<void>((resolve, reject) => {
      const server = http.createServer((req, res) => this.onRequest(req, res));
      this.listenCandidate = server;
      server.requestTimeout = 0; // we hold /poll and /submit open far longer than the default
      let settled = false;
      const finish = (error?: Error) => {
        if (settled) return;
        settled = true;
        if (this.listenCandidate === server) this.listenCandidate = undefined;
        if (this.listenCancel) this.listenCancel = undefined;
        if (error) reject(error);
        else resolve();
      };
      const onErr = (e: Error) => finish(e);
      this.listenCancel = () => {
        try { server.close(); } catch { /* listen may already have failed */ }
        finish(new Error("bridge is stopping"));
      };
      server.on("error", onErr);
      server.listen(port, "127.0.0.1", () => {
        server.removeListener("error", onErr);
        if (!this.isCurrent(lifecycle)) {
          try { server.close(() => finish(new Error("bridge is stopping"))); }
          catch { finish(new Error("bridge is stopping")); }
          return;
        }
        // Keep a permanent error listener so a post-bind socket error is logged, not thrown as
        // an uncaught exception that would kill the whole MCP process.
        server.on("error", (e) => console.error("[buildkit] bridge server error:", e));
        this.server = server;
        this.listenCandidate = undefined;
        console.error(`[buildkit] bridge listening on http://127.0.0.1:${port}`);
        finish();
      });
    });
    let tracked!: Promise<void>;
    tracked = listenPromise.then(
      () => { if (this.listenPromise === tracked) this.listenPromise = undefined; },
      (error) => { if (this.listenPromise === tracked) this.listenPromise = undefined; throw error; },
    );
    this.listenPromise = tracked;
    return tracked;
  }

  // Release the bridge port and fail any in-flight commands. Mainly for tests (so a suite
  // doesn't leak listeners between cases) and for a clean shutdown; in normal operation the
  // process just exits, which frees the port anyway. Safe to call when not the owner.
  async stop(): Promise<void> {
    this.stopping = true;
    ++this.lifecycle; // invalidate a start/listen that is still awaiting an async step
    for (const [id, p] of this.pending) {
      clearTimeout(p.timer);
      p.reject(new Error("bridge stopped"));
      this.pending.delete(id);
    }
    for (const w of this.waiters.splice(0)) w.fn(null);
    this.queue = []; // never dispatch queued-but-abandoned commands after shutdown
    for (const request of this.remoteRequests) request.destroy(new Error("bridge stopped"));
    this.remoteRequests.clear();

    this.listenCancel?.();
    const listenPromise = this.listenPromise;
    await listenPromise?.catch(() => {});

    const server = this.server;
    this.server = undefined;
    const closeServer = !server || !server.listening ? Promise.resolve() : (async () => {
      // Let an already accepted /config request finish its serialized durable
      // write before stopping the listener. New requests are rejected above.
      await this.configUpdateTail.catch(() => {});
      let closed = false;
      const done = new Promise<void>((resolve) => {
        try { server.close(() => { closed = true; resolve(); }); }
        catch { closed = true; resolve(); }
      });
      if (!closed) {
        for (const close of [server.closeAllConnections?.bind(server), server.closeIdleConnections?.bind(server)]) {
          try { close?.(); } catch { /* best effort */ }
        }
      }
      await done;
    })();
    await Promise.allSettled([closeServer, this.configUpdateTail]);
  }

  private isCurrent(lifecycle: number): boolean {
    return !this.stopping && lifecycle === this.lifecycle;
  }

  setActivePlace(place: string | null) {
    this.activePlace = place && place.trim() ? place.trim() : null;
  }
  getActivePlace(): string | null {
    return this.activePlace;
  }
  // Latest settings from the website settings UI (key/creator/comfy/token/flags).
  getConfig(): Record<string, unknown> {
    return this.config;
  }
  // Where the durable config file lives (shown in rbx_status).
  configPath(): string {
    return CONFIG_PATH;
  }
  // Keys the website settings UI may push. Whitelist so a rogue caller can't
  // spray arbitrary junk into the config object (and so nothing beyond the known
  // settings survives a save).
  private static CONFIG_KEYS = ["openCloudKey", "creatorId", "creatorType", "autoUploadImages", "comfyUrl", "hunyuanUrl", "bridgeToken", "autoQA", "robloSecurity"];
  // Keys an empty string may DELETE. The plugin's panel pushes blanks for untouched fields,
  // so clearing is opt-in: optional service URLs and explicit cookie removal.
  private static CLEARABLE_KEYS = ["robloSecurity", "comfyUrl", "hunyuanUrl"];
  // Merge a /config push into the in-memory config and persist to the local file.
  // Skip empty-string values so a blank panel field never WIPES a saved secret
  // (the plugin pushes openCloudKey:"" when the panel box is empty). Unknown keys
  // are dropped. Resolves false when the save fails so the caller can surface it.
  private async applyConfigNow(incoming: Record<string, unknown>): Promise<boolean> {
    const next = { ...this.config };
    let changed = false;
    for (const [k, v] of Object.entries(incoming)) {
      if (!Bridge.CONFIG_KEYS.includes(k)) continue;
      if (v === "" && Bridge.CLEARABLE_KEYS.includes(k)) {
        if (k in next) {
          delete next[k];
          changed = true;
        }
        continue;
      }
      if (v === "" || v == null) continue;
      if (next[k] !== v) {
        next[k] = v;
        changed = true;
      }
    }
    if (!changed) return true; // nothing new to persist — don't churn the file
    try {
      await saveConfig(next);
      // Assign alone would leave a cleared key behind in memory while the file no longer has it.
      for (const key of Object.keys(this.config)) if (!(key in next)) delete this.config[key];
      Object.assign(this.config, next);
      return true;
    } catch {
      // Never log persistence errors with config values attached.
      console.error("[buildkit] config save failed");
      return false;
    }
  }

  private queueConfigUpdate(work: () => Promise<boolean>): Promise<boolean> {
    const run = () => {
      if (this.stopping) throw new Error("bridge is stopping");
      return work();
    };
    const result = this.configUpdateTail.then(run, run);
    this.configUpdateTail = result.then(() => true, () => true);
    return result;
  }

  private applyConfig(incoming: Record<string, unknown>): Promise<boolean> {
    return this.queueConfigUpdate(() => this.applyConfigNow(incoming));
  }

  // Public settings path used by MCP/UI services. A client bridge forwards to the
  // owner so its local cache and the plugin's /config source of truth stay aligned.
  async persistConfig(incoming: Record<string, unknown>): Promise<boolean> {
    if (this.stopping) return false;
    return this.queueConfigUpdate(async () => {
      if (this.stopping) return false;
      if (this.mode !== "client") return this.applyConfigNow(incoming);
      try {
        const result = await this.httpJson("POST", "/config", incoming, 5000);
        if (result?.ok !== true) return false;
        for (const [k, v] of Object.entries(incoming)) {
          if (!Bridge.CONFIG_KEYS.includes(k)) continue;
          if (v === "" && Bridge.CLEARABLE_KEYS.includes(k)) delete this.config[k];
          else if (v !== "" && v != null) this.config[k] = v;
        }
        return true;
      } catch {
        return false;
      }
    });
  }
  // Pollers seen within 30s (window > the 25s long-poll hold, so an idle poller
  // mid-hold still counts as connected). In client mode these come from the owner
  // (cached, refreshed on every /submit response and at startup).
  private freshPlaces(map: Map<string, number>, cache: string[]): string[] {
    if (this.mode === "client") return cache;
    const now = Date.now();
    return [...map.entries()].filter(([, t]) => now - t < 30_000).map(([p]) => p);
  }
  // Edit-datamodel plugin pollers seen in the last 30s.
  listPlaces(): string[] {
    return this.freshPlaces(this.places, this.clientPlaces);
  }
  // Play-mode runtime harnesses seen in the last 30s.
  listRuntimePlaces(): string[] {
    return this.freshPlaces(this.runtimePlaces, this.clientRuntimePlaces);
  }

  private localPlugins(): PluginIdentity[] {
    const now = Date.now();
    for (const [key, plugin] of this.plugins) if (now - Date.parse(plugin.lastSeenAt) >= 30_000) this.plugins.delete(key);
    return [...this.plugins.values()];
  }

  private localStatus(): BridgeStatus {
    return { endpoint: `http://127.0.0.1:${this.port}`, mode: "owner", owner: this.runtimeIdentity,
      plugins: this.localPlugins(), connectedPlaces: this.listPlaces(), runtimePlaces: this.listRuntimePlaces() };
  }

  // Read the actual owner, which can differ from this MCP process and checkout.
  async getStatus(): Promise<BridgeStatus> {
    if (this.mode === "owner") return this.localStatus();
    try {
      const status = await this.httpJson("GET", "/status", null, 3000);
      if (!status?.owner || !Array.isArray(status.plugins) || !Array.isArray(status.connectedPlaces) || !Array.isArray(status.runtimePlaces)) {
        throw new Error("bridge owner does not expose runtime metadata; rebuild and reconnect that server");
      }
      this.clientPlaces = status.connectedPlaces;
      this.clientRuntimePlaces = status.runtimePlaces;
      return { ...status, endpoint: `http://127.0.0.1:${this.port}`, mode: "client" };
    } catch (error) {
      return { endpoint: `http://127.0.0.1:${this.port}`, mode: "client", owner: null, plugins: [],
        connectedPlaces: this.listPlaces(), runtimePlaces: this.listRuntimePlaces(), error: error instanceof Error ? error.message : String(error) };
    }
  }

  // Guarded commits require an exact live loaded-plugin identity, including when
  // multiple Studio windows have the same place name. Legacy pollers fail closed.
  async resolveEditTarget(): Promise<{ sessionId: string; place: string }> {
    const status = await this.getStatus();
    if (status.error) throw new Error(status.error);
    const matches = status.plugins.filter(plugin => plugin.context === "edit" && placeMatches(plugin.place, this.activePlace));
    if (matches.length !== 1) throw new Error(`Expected one connected Studio target matching the active place filter; found ${matches.length}`);
    if (!matches[0].sessionId) throw new Error("Studio plugin has no session identity; rebuild and reload the updated plugin before a guarded commit");
    return { sessionId: matches[0].sessionId, place: matches[0].place };
  }

  // Plugin-side autosync pushes its already-serialized scene dump through the same
  // authenticated localhost boundary as commands. The owner handles the browser fan-out.
  setMirrorHandler(handler: MirrorHandler | undefined) {
    this.mirrorHandler = handler;
  }

  getMirrorWarning() { return this.mirrorWarning; }
  setMirrorWarningHandler(handler: (message: string | null) => void) { this.mirrorWarningHandler = handler; }
  private updateMirrorWarning(message: string | null) {
    if (message === this.mirrorWarning) return;
    this.mirrorWarning = message;
    this.mirrorWarningHandler?.(message);
  }

  setForgeHandler(handler: MirrorHandler) { this.forgeHandler = handler; }
  setLibraryHandler(handler: (query: URLSearchParams) => Promise<unknown>) { this.libraryHandler = handler; }

  setTelemetryHandler(handler: (req: http.IncomingMessage, res: http.ServerResponse) => Promise<unknown>) {
    this.telemetryHandler = handler;
  }

  // Queue a command for the plugin and resolve when /result arrives. ctx picks
  // which poller serves it: "edit" (default, the Studio plugin) or "runtime"
  // (the in-game harness, only alive during Play). In client mode this forwards
  // to the owner bridge over HTTP.
  sendCommand(action: string, args: unknown = {}, timeoutMs = 30_000, ctx = "edit", targetSession?: string): Promise<any> {
    if (this.stopping) return Promise.reject(new Error("bridge is stopping"));
    if (this.mode === "client") return this.submitRemote(action, args, timeoutMs, ctx, targetSession);
    return this.sendLocal(action, args, timeoutMs, ctx, this.activePlace, targetSession);
  }

  // Owner-side command dispatch: queue + wait for /result. targetPlace defaults to
  // this server's active place filter, but /submit passes the *client's* filter so
  // each agent's rbx_use_place is honoured independently.
  private sendLocal(
    action: string,
    args: unknown,
    timeoutMs: number,
    ctx: string,
    targetPlace: string | null = this.activePlace,
    targetSession?: string,
  ): Promise<any> {
    if (this.stopping) return Promise.reject(new Error("bridge is stopping"));
    if (targetSession !== undefined && (!targetSession || !this.localPlugins().some(plugin =>
      plugin.sessionId === targetSession && plugin.context === ctx && placeMatches(plugin.place, targetPlace)))) {
      return Promise.reject(new Error("Reviewed Studio target is missing, stale, or outside the active place filter"));
    }
    const id = "c" + ++this.seq;
    const cmd: Cmd = { id, action, args, targetPlace, targetCtx: ctx, ...(targetSession === undefined ? {} : { targetSession }) };
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        // Dequeue if still queued (never handed to a poller yet): a timed-out command
        // that stays in the queue would be dispatched late by the next poller, run its
        // mutation in Studio with nobody awaiting the result, and strand the scene
        // (exactly what the capture teardown discipline exists to prevent).
        this.queue = this.queue.filter((c) => c.id !== id);
        const where = cmd.targetPlace ? ` for place "${cmd.targetPlace}"` : "";
        const hint =
          ctx === "runtime"
            ? " (is the game in Play mode with BuildKitRuntime installed? run rbx_runtime install, then Play.)"
            : " (is BuildKitPlugin running + polling in Studio?)";
        reject(new Error(`timeout waiting for ${ctx} plugin on action "${action}"${where}${hint}`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      // hand straight to a matching idle poller if one is waiting, else queue it.
      const wi = this.waiters.findIndex((w) => w.ctx === ctx && placeMatches(w.place, cmd.targetPlace) && (!cmd.targetSession || w.sessionId === cmd.targetSession));
      if (wi >= 0) {
        const [w] = this.waiters.splice(wi, 1);
        w.fn(cmd);
      } else {
        this.queue.push(cmd);
      }
    });
  }

  // Client-side: POST the command to the owner bridge and await its /submit reply.
  // If the owner has gone (ECONNREFUSED/RESET), try to grab the port ourselves
  // (self-promotion) or fall through to whichever client won the race.
  private async submitRemote(
    action: string,
    args: unknown,
    timeoutMs: number,
    ctx: string,
    targetSession?: string,
    attempt = 0
  ): Promise<any> {
    if (this.stopping) throw new Error("bridge is stopping");
    const body = { action, args, ctx, timeoutMs, targetPlace: this.activePlace, targetSession };
    try {
      const r = await this.httpJson("POST", "/submit", body, timeoutMs + 5000);
      if (this.stopping) throw new Error("bridge is stopping");
      if (Array.isArray(r?.places)) this.clientPlaces = r.places;
      if (Array.isArray(r?.runtimePlaces)) this.clientRuntimePlaces = r.runtimePlaces;
      if (r?.ok) return r.result;
      throw new Error(r?.error || "shared-bridge error");
    } catch (e: any) {
      const gone = e && (e.code === "ECONNREFUSED" || e.code === "ECONNRESET");
      if (!this.stopping && gone && attempt < 3) {
        if (await this.tryPromote()) return this.sendLocal(action, args, timeoutMs, ctx, this.activePlace, targetSession);
        return this.submitRemote(action, args, timeoutMs, ctx, targetSession, attempt + 1);
      }
      throw e;
    }
  }

  // Attempt to take over the freed bridge port. true => we're the new owner.
  private async tryPromote(): Promise<boolean> {
    if (this.stopping) return false;
    const lifecycle = this.lifecycle;
    try {
      await this.listen(this.port, lifecycle);
      if (!this.isCurrent(lifecycle)) return false;
      this.mode = "owner";
      console.error("[buildkit] promoted to bridge owner (previous owner gone)");
      return true;
    } catch (e: any) {
      if (e && e.code === "EADDRINUSE") return false; // another client beat us to it
      throw e;
    }
  }

  private async seedPlaces(lifecycle = this.lifecycle): Promise<void> {
    if (!this.isCurrent(lifecycle)) return;
    try {
      const r = await this.httpJson("GET", "/places", null, 3000);
      if (!this.isCurrent(lifecycle)) return;
      if (Array.isArray(r?.places)) this.clientPlaces = r.places;
      if (Array.isArray(r?.runtimePlaces)) this.clientRuntimePlaces = r.runtimePlaces;
    } catch {
      /* owner may be mid-restart; caches fill on the first command */
    }
  }

  private httpJson(method: string, path: string, body: unknown, timeoutMs: number): Promise<any> {
    return new Promise((resolve, reject) => {
      if (this.stopping) {
        reject(new Error("bridge is stopping"));
        return;
      }
      const data = body == null ? "" : JSON.stringify(body);
      const headers: Record<string, string> = { "Content-Type": "application/json", "Content-Length": String(Buffer.byteLength(data)) };
      if (this.token) headers["X-BuildKit-Token"] = this.token;
      const req = http.request(
        {
          host: "127.0.0.1",
          port: this.port,
          path,
          method,
          headers,
        },
        (res) => {
          let buf = "";
          res.on("data", (c) => (buf += c));
          res.on("end", () => {
            try {
              resolve(buf ? JSON.parse(buf) : {});
            } catch (err) {
              reject(err as Error);
            }
          });
        }
      );
      this.remoteRequests.add(req);
      req.once("close", () => this.remoteRequests.delete(req));
      req.on("error", reject);
      if (timeoutMs > 0) req.setTimeout(timeoutMs, () => req.destroy(new Error("shared-bridge submit timeout")));
      if (data) req.write(data);
      req.end();
    });
  }

  // Pop the first queued command this poller (place + ctx) is allowed to run.
  private takeFor(place: string, ctx: string, sessionId: string | null): Cmd | undefined {
    const i = this.queue.findIndex((c) => c.targetCtx === ctx && placeMatches(place, c.targetPlace) && (!c.targetSession || c.targetSession === sessionId));
    if (i < 0) return undefined;
    return this.queue.splice(i, 1)[0];
  }

  // When a bridge token is configured, require X-BuildKit-Token on plugin-facing
  // endpoints. Returns false (and has written a 401) when the request is rejected.
  private requireToken(req: http.IncomingMessage, res: http.ServerResponse): boolean {
    if (!this.token) return true;
    if (req.headers["x-buildkit-token"] === this.token) return true;
    res.writeHead(401, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ ok: false, error: "unauthorized" }));
    return false;
  }

  private onRequest(req: http.IncomingMessage, res: http.ServerResponse) {
    if (this.stopping) {
      res.writeHead(503, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: false, error: "bridge is stopping" }));
      return;
    }
    const url = req.url || "";
    if (['GET','POST'].includes(req.method || '') && (url === '/library' || url.startsWith('/library?'))) {
      if (this.rejectBrowser(req,res) || !this.requireToken(req,res)) return;
      if (!this.libraryHandler) {res.writeHead(503);res.end('Library unavailable');return;}
      const query = new URL(url,'http://localhost').searchParams;
      if ((query.get('action') === 'copy') !== (req.method === 'POST')) {res.writeHead(405);res.end('Copy requires POST; reads require GET');return;}
      void this.libraryHandler(query).then(result=>{
        const json = JSON.stringify(result);
        if (Buffer.byteLength(json)>16*1024*1024) throw Error('Library response exceeds 16 MiB; narrow the selection');
        res.writeHead(200,{'Content-Type':'application/json'});res.end(json);
      }).catch(error=>{if (!res.writableEnded) {res.writeHead(400,{'Content-Type':'application/json'});res.end(JSON.stringify({ok:false,error:error.message}));}});
      return;
    }
    if (req.method === "GET" && url === "/status") {
      if (this.rejectBrowser(req, res) || !this.requireToken(req, res)) return;
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(this.localStatus()));
      return;
    }
    if (req.method === "POST" && url === "/telemetry/ingest") {
      if (this.rejectBrowser(req, res) || !this.requireToken(req, res) || !this.requireJson(req, res)) return;
      if (!this.telemetryHandler) { res.writeHead(503); res.end("telemetry unavailable"); return; }
      void this.telemetryHandler(req, res).catch(() => { if (!res.writableEnded) { res.writeHead(500); res.end("telemetry failed"); } });
      return;
    }
    if (req.method === "GET" && url.startsWith("/poll")) {
      if (this.rejectBrowser(req, res)) return; // block cross-origin browser theft of plugin commands
      if (!this.requireToken(req, res)) return; // token required if configured
      const params = new URL(url, "http://x").searchParams;
      const place = params.get("place") || "";
      const ctx = params.get("ctx") || "edit";
      if (place) (ctx === "runtime" ? this.runtimePlaces : this.places).set(place, Date.now());
      let identity: any = null;
      const header = req.headers["x-buildkit-plugin"];
      if (typeof header === "string" && header.length <= 4096) {
        try {
          // Studio permits the hex alphabet in headers, but rejects raw JSON.
          // Keep accepting JSON from older non-Studio bridge clients.
          identity = JSON.parse(/^(?:[0-9a-f]{2})+$/i.test(header) ? Buffer.from(header, "hex").toString("utf8") : header);
        } catch { /* legacy/invalid metadata remains unknown */ }
      }
      const sessionId = typeof identity?.sessionId === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(identity.sessionId) ? identity.sessionId : null;
      if (place) this.plugins.set(`${ctx}:${sessionId ?? `legacy:${place}`}`, {
        sessionId, place, context: ctx, lastSeenAt: new Date().toISOString(), build: parseBuildInfo(identity?.build),
      });
      // Echo a positive auth signal back so the plugin can confirm this is the real server
      // before it pushes secrets. Header-only: the poll body stays a command (or empty).
      const headers = { "Content-Type": "application/json", "X-BuildKit-Auth": this.token ? "ok" : "" };

      const cmd = this.takeFor(place, ctx, sessionId);
      if (cmd) {
        res.writeHead(200, headers);
        res.end(JSON.stringify(cmd));
        return;
      }
      // hold open until a matching command appears or timeout
      let done = false;
      const fn = (c: Cmd | null) => {
        if (done) return;
        done = true;
        res.writeHead(200, headers);
        res.end(c ? JSON.stringify(c) : "");
      };
      const waiter: Waiter = { fn, place, ctx, sessionId };
      this.waiters.push(waiter);
      const t = setTimeout(() => {
        if (done) return;
        const i = this.waiters.indexOf(waiter);
        if (i >= 0) this.waiters.splice(i, 1);
        fn(null);
      }, POLL_HOLD_MS);
      req.on("close", () => {
        done = true;
        clearTimeout(t);
        const i = this.waiters.indexOf(waiter);
        if (i >= 0) this.waiters.splice(i, 1);
      });
      return;
    }

    if (req.method === "POST" && url.startsWith("/result")) {
      if (this.rejectBrowser(req, res)) return; // block drive-by browser spoofing of command results
      if (!this.requireToken(req, res)) return;
      let body = "";
      req.on("data", (chunk) => (body += chunk));
      req.on("end", () => {
        try {
          const data = JSON.parse(body || "{}");
          const p = this.pending.get(data.id);
          if (p) {
            clearTimeout(p.timer);
            this.pending.delete(data.id);
            if (data.ok) p.resolve(data.result);
            else p.reject(new Error(String(data.error || "plugin error")));
          }
          res.writeHead(200);
          res.end("ok");
        } catch (e) {
          res.writeHead(400);
          res.end("bad json");
        }
      });
      return;
    }

    // Plugin-side autosync: accept a scene snapshot without queuing a command back to
    // Studio. The owner process writes the mirror and broadcasts it to browser clients.
    if (req.method === "POST" && (url === "/forge" || url === "/photobooth" || url === "/mirror" || url.startsWith("/mirror?"))) {
      if (this.rejectBrowser(req, res)) return;
      if (!this.requireToken(req, res)) return;
      if (!this.requireJson(req, res)) return;
      const snapshotHandler = url === '/forge' || url === '/photobooth' ? this.forgeHandler : this.mirrorHandler;
      // Mirror supports 20,000 parts plus hierarchy/asset metadata. Valid snapshots
      // can exceed 16 MiB; rejecting them makes the plugin repeatedly recapture them.
      const limitMiB = url === '/mirror' || url.startsWith('/mirror?') ? 64 : 16;
      let body = "", bytes = 0;
      req.on("data", (chunk) => {
        bytes += Buffer.byteLength(chunk);
        if (bytes <= limitMiB * 1024 * 1024) body += chunk;
        else if (!res.writableEnded) {
          body = ""; res.writeHead(413); res.end(`Snapshot exceeds ${limitMiB} MiB`);
          if (limitMiB === 64) this.updateMirrorWarning(`Mirror upload exceeded the ${limitMiB} MiB limit. The displayed scene has not updated. Lower Maximum parts in Options or narrow the sync scope.`);
        }
      });
      req.on("end", () => {
        if (res.writableEnded) return;
        let d: any;
        try {
          d = JSON.parse(body || "{}");
        } catch {
          res.writeHead(400, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ ok: false, error: "bad json" }));
          return;
        }
        if (!d || typeof d.place !== "string" || !d.place || !d.dump || typeof d.dump !== "object" || !Array.isArray(d.dump.parts)) {
          res.writeHead(400, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ ok: false, error: "mirror requires place and dump.parts" }));
          return;
        }
        if (!snapshotHandler) {
          res.writeHead(503, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ ok: false, error: "mirror handler unavailable" }));
          return;
        }
        Promise.resolve()
          .then(() => snapshotHandler(d.place, d.dump))
          .then((accepted) => {
            if (accepted === false) {
              res.writeHead(409, { "Content-Type": "application/json" });
              res.end(JSON.stringify({ ok: false, error: "place is not selected" }));
              return;
            }
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ ok: true }));
            if (limitMiB === 64) this.updateMirrorWarning(null);
          })
          .catch((e) => {
            res.writeHead(500, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ ok: false, error: String(e instanceof Error ? e.message : e) }));
          });
      });
      return;
    }

    // Shared bridge: another MCP server (client mode) forwards a command here.
    if (req.method === "POST" && url.startsWith("/submit")) {
      if (this.rejectBrowser(req, res)) return; // defense-in-depth: reject any browser-origin request
      if (!this.requireToken(req, res)) return; // token required if configured
      if (!this.requireJson(req, res)) return; // block drive-by browser CSRF (no-preflight POSTs)
      let body = "";
      req.on("data", (chunk) => (body += chunk));
      req.on("end", () => {
        let d: any;
        try {
          d = JSON.parse(body || "{}");
        } catch {
          res.writeHead(400);
          res.end("bad json");
          return;
        }
        const tmo = typeof d.timeoutMs === "number" ? d.timeoutMs : 30_000;
        this.sendLocal(d.action, d.args ?? {}, tmo, d.ctx || "edit", d.targetPlace ?? null, d.targetSession)
          .then((result) => this.endSubmit(res, { ok: true, result }))
          .catch((err: Error) => this.endSubmit(res, { ok: false, error: String(err?.message || err) }));
      });
      return;
    }

    // Shared bridge: client seeds/refreshes its place caches from the owner.
    if (req.method === "GET" && url.startsWith("/places")) {
      if (!this.requireToken(req, res)) return;
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ places: this.listPlaces(), runtimePlaces: this.listRuntimePlaces() }));
      return;
    }

    // Website settings pushes its config here (held in memory for upload/ComfyUI tools).
    if (req.method === "POST" && url.startsWith("/config")) {
      if (this.rejectBrowser(req, res)) return; // defense-in-depth: reject any browser-origin request
      if (!this.requireToken(req, res)) return; // token required if configured — secrets endpoint
      if (!this.requireJson(req, res)) return; // creds endpoint — same CSRF guard as /submit
      let body = "";
      req.on("data", (chunk) => (body += chunk));
      req.on("end", () => {
        let parsed: Record<string, unknown> | null = null;
        try {
          parsed = JSON.parse(body || "{}");
        } catch {
          /* ignore bad json */
        }
        if (parsed) {
          this.applyConfig(parsed)
            .then((saved) => {
              if (saved) console.error(`[buildkit] settings saved -> ${CONFIG_PATH}`);
              res.writeHead(200, { "Content-Type": "application/json" });
              res.end(JSON.stringify({ ok: saved, path: CONFIG_PATH }));
            })
            .catch(() => {
              res.writeHead(500, { "Content-Type": "application/json" });
              res.end(JSON.stringify({ ok: false, error: "config save failed" }));
            });
          return;
        }
        res.writeHead(400, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: false, error: "bad json" }));
      });
      return;
    }

    res.writeHead(404);
    res.end("not found");
  }

  // The bridge has no auth (any LOCAL process can reach 127.0.0.1:44760). /submit dispatches
  // arbitrary buildkit actions (incl. sync = writing script Source) and /config overwrites creds,
  // so require an application/json content-type: legit clients (the plugin's post() and the MCP
  // client's httpJson) always send it, while a no-preflight browser POST can't — killing drive-by CSRF.
  // Drive-by CSRF guard for the plugin-boundary endpoints. Browsers always attach at least one of
  // these cross-origin markers (Origin on non-GET, Sec-Fetch-* on every fetch in modern browsers);
  // the plugin's HttpService:RequestAsync sends neither, so it always passes. Rejecting when either
  // header is present blocks a malicious web page from spoofing /result or stealing /poll commands.
  private isBrowserRequest(req: http.IncomingMessage): boolean {
    return req.headers["origin"] !== undefined || req.headers["sec-fetch-site"] !== undefined;
  }

  private rejectBrowser(req: http.IncomingMessage, res: http.ServerResponse): boolean {
    if (this.isBrowserRequest(req)) {
      res.writeHead(403, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: false, error: "forbidden" }));
      return true;
    }
    return false;
  }

  private requireJson(req: http.IncomingMessage, res: http.ServerResponse): boolean {
    const ct = String(req.headers["content-type"] || "");
    if (!ct.includes("application/json")) {
      res.writeHead(415, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: false, error: "Content-Type must be application/json" }));
      return false;
    }
    return true;
  }

  private endSubmit(res: http.ServerResponse, payload: { ok: boolean; result?: unknown; error?: string }) {
    if (res.writableEnded) return;
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ ...payload, places: this.listPlaces(), runtimePlaces: this.listRuntimePlaces() }));
  }
}
