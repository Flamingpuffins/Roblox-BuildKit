import { spawn, type ChildProcess } from "node:child_process";
import { cp, mkdir, mkdtemp, rm, symlink } from "node:fs/promises";
import http from "node:http";
import { createConnection, createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const repo = fileURLToPath(new URL("../", import.meta.url));
const EXIT_MS = 12_000;
type Exit = { code: number | null; signal: NodeJS.Signals | null };
type Owned = { child: ChildProcess; exit: Promise<Exit>; log: () => string; messages: unknown[] };
let directory: string;
let bridgePort: number;
let viewerPort: number;
const children: Owned[] = [];
const requests: http.ClientRequest[] = [];

async function bounded<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  try {
    return await Promise.race([promise, new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`${label} exceeded ${ms}ms`)), ms);
    })]);
  } finally { clearTimeout(timer!); }
}

async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", resolve); });
  const port = (server.address() as { port: number }).port;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return port;
}

async function listening(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = createConnection({ host: "127.0.0.1", port });
    const finish = (open: boolean) => { socket.destroy(); resolve(open); };
    socket.once("connect", () => finish(true));
    socket.once("error", () => finish(false));
    socket.setTimeout(500, () => finish(false));
  });
}

async function waitUntil(check: () => boolean | Promise<boolean>, label: string, ms = EXIT_MS) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 30));
  }
  throw new Error(`${label} exceeded ${ms}ms`);
}

// Import the actual entry point, then emit real registered signal events. Windows
// child.kill('SIGTERM') terminates at the OS boundary and cannot test JS cleanup.
const signalLauncher = `
  import { pathToFileURL } from 'node:url';
  process.argv[1] = process.env.SHUTDOWN_ENTRY;
  const entryUrl = pathToFileURL(process.argv[1]);
  const { default: puppeteer } = await import('puppeteer');
  const launch = puppeteer.launch.bind(puppeteer);
  const browsers = [];
  puppeteer.launch = async function(...args) {
    const browser = await launch(...args);
    browsers.push(browser);
    const child = browser.process();
    await new Promise(resolve => process.send({ browserPid: child.pid }, resolve));
    return browser;
  };
  const { StageRenderer } = await import(new URL('./stage-render.js', entryUrl));
  const { UiService } = await import(new URL('./ui-service.js', entryUrl));
  for (const [name, Type] of [['stage', StageRenderer], ['ui', UiService]]) {
    const close = Type.prototype.close;
    Type.prototype.close = async function(...args) {
      await close.apply(this, args);
      await new Promise(resolve => process.send({ closed: name }, resolve));
    };
  }
  await import(pathToFileURL(process.argv[1]).href);
  process.on('message', message => {
    if (message === 'signals') { process.emit('SIGINT', 'SIGINT'); process.emit('SIGINT', 'SIGINT'); }
    if (message === 'cleanup-browsers') void Promise.all(browsers.map(browser => browser.close()));
  });
  process.channel?.unref();
`;

const parentLauncher = `
  import { spawn } from 'node:child_process';
  // Separate the Windows process group so host termination is not tree cleanup.
  const child = spawn(process.execPath, [process.env.SHUTDOWN_ENTRY], {
    stdio: ['inherit', 'inherit', 'inherit'], windowsHide: true, detached: true,
  });
  child.once('spawn', () => process.send({ buildkitPid: child.pid }));
`;

function start(signals: boolean | "parent" = false): Owned {
  const entry = path.join(directory, "dist", "index.js");
  const child = spawn(process.execPath, signals ? ["--input-type=module", "-e", signals === "parent" ? parentLauncher : signalLauncher] : [entry], {
    cwd: directory,
    windowsHide: true,
    env: {
      ...process.env,
      BRIDGE_TOKEN: "",
      RBX_KEY: "",
      SHUTDOWN_ENTRY: entry,
      BUILDKIT_PORT: String(bridgePort),
      BUILDKIT_VIEWER_PORT: String(viewerPort),
      BUILDKIT_CONFIG_DIR: path.join(directory, "config"),
      BUILDKIT_DATA_DIR: path.join(directory, "data"),
      BUILDKIT_LIBRARY_DIR: path.join(directory, "library"),
      BUILDKIT_UI_DIR: path.join(directory, "ui"),
      BUILDKIT_GENERATORS_DIR: path.join(directory, "generators"),
      BUILDKIT_MAPS_DIR: path.join(directory, "map"),
    },
    stdio: signals ? ["pipe", "pipe", "pipe", "ipc"] : ["pipe", "pipe", "pipe"],
  });
  let output = "";
  child.stderr!.on("data", (chunk) => { output = (output + chunk.toString()).slice(-16_384); });
  child.stdout!.resume();
  child.stdin!.on("error", () => {});
  const exit = new Promise<Exit>((resolve, reject) => {
    child.once("error", reject);
    child.once("exit", (code, signal) => resolve({ code, signal }));
  });
  // Cleanup still observes spawn errors if setup/assertions fail first.
  void exit.catch(() => {});
  const messages: unknown[] = [];
  child.on("message", (message) => messages.push(message));
  const owned = { child, exit, log: () => output, messages };
  children.push(owned);
  return owned;
}

async function ready(owned: Owned) {
  await waitUntil(() => {
    if (owned.child.exitCode !== null || owned.child.signalCode !== null) throw new Error(`startup failed: ${owned.log()}`);
    return owned.log().includes("MCP server ready (stdio)");
  }, "server readiness", 20_000);
  expect(await listening(bridgePort)).toBe(true);
  expect(await listening(viewerPort)).toBe(true);
}

async function cleanExit(owned: Owned) {
  const result = await bounded(owned.exit, EXIT_MS, "graceful process exit");
  expect(result, owned.log()).toEqual({ code: 0, signal: null });
}

async function portsClosed() {
  await waitUntil(async () => !(await listening(bridgePort)) && !(await listening(viewerPort)), "owned ports closing");
}

beforeEach(async () => {
  directory = await mkdtemp(path.join(tmpdir(), "buildkit-shutdown-"));
  // Old builds hardcode generator/map paths relative to dist. Copying the built
  // entry tree isolates even the baseline without production test hooks.
  await cp(path.join(repo, "dist"), path.join(directory, "dist"), { recursive: true });
  await cp(path.join(repo, "package.json"), path.join(directory, "package.json"));
  await mkdir(path.join(directory, "viewer"));
  await cp(path.join(repo, "viewer", "seam-qa.js"), path.join(directory, "viewer", "seam-qa.js"));
  await cp(path.join(repo, "viewer", "build-primitives.js"), path.join(directory, "viewer", "build-primitives.js"));
  for (const asset of ["director-vfx-model.js", "director-scene.js", "library-card.js", "animation-quality.js", "ui-library-thumbnail.js", "react-dom.js", "react-visuals.js"]) {
    await cp(path.join(repo, "viewer", asset), path.join(directory, "viewer", asset));
  }
  for (const asset of ["ui-effects.js", "ui-effects-renderer.js", "ui-effects-editor.js", "ui-effects-editor.css", "ui-motion.js", "ui.html", "ui.css", "ui.js", "ui-actions.js", "ui-library-panel.js", "ui-library-panel.css", "ui-positioning.js", "ui-positioning.css", "panel-layout.js", "panel-layout.css", "toolbar.css", "workbench-nav.js", "color-wheel.js", "color-wheel.css", "animation-model.js", "animation-project.js", "vfx-model.js", "vfx-curves.js", "video-options.js", "terrain-data.js", "terrain-stream-data.js"]) {
    await cp(path.join(repo, "viewer", asset), path.join(directory, "viewer", asset));
  }
  await symlink(path.join(repo, "node_modules"), path.join(directory, "node_modules"), process.platform === "win32" ? "junction" : "dir");
  await Promise.all(["generators", "map", "library", "config", "ui", "profiles"].map((name) => mkdir(path.join(directory, name))));
  bridgePort = await freePort();
  do { viewerPort = await freePort(); } while (viewerPort === bridgePort);
}, 20_000);

afterEach(async () => {
  for (const request of requests.splice(0)) request.destroy();
  const failures: unknown[] = [];
  for (const owned of children.splice(0).reverse()) {
    if (owned.child.exitCode === null && owned.child.signalCode === null) owned.child.stdin?.end();
    try { await bounded(owned.exit, 1500, "cleanup EOF"); }
    catch {
      if (owned.child.connected) {
        owned.child.send("cleanup-browsers");
        await bounded(owned.exit, 1500, "browser cleanup grace").catch(() => {});
      }
      // Only this test's child handle may be terminated, never a global server.
      owned.child.kill("SIGKILL");
      try { await bounded(owned.exit.catch(() => undefined), 3000, "owned child cleanup"); }
      catch (error) { failures.push(error); }
    }
    // Failure-only fallback is restricted to PIDs reported by this launcher.
    for (const message of owned.messages) {
      const report = message as { browserPid?: number; buildkitPid?: number };
      const pid = report?.browserPid ?? report?.buildkitPid;
      if (!Number.isInteger(pid) || pid! <= 0) continue;
      try { process.kill(pid!, "SIGKILL"); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== "ESRCH") failures.push(error); }
    }
  }
  if (directory) await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  if (failures.length) throw new AggregateError(failures, "owned child cleanup failed");
}, 20_000);

describe("built BuildKit shutdown", () => {
  it("rejects foreign browser origins and hosts before routing viewer requests", async () => {
    const owned = start();
    await ready(owned);
    const base = `http://127.0.0.1:${viewerPort}`;
    for (const route of ["/stage/undo", "/stage/redo", "/stage/commit", "/mirror/transform", "/library", "/scene.json"]) {
      for (const headers of [{ Origin: "https://foreign.example" }, { Host: "foreign.example" }]) {
        const result = await new Promise<{ status: number; body: string }>((resolve, reject) => {
          const request = http.request(base + route, { method: "POST", headers }, response => {
            let body = "";
            response.on("data", chunk => { body += chunk; });
            response.on("end", () => resolve({ status: response.statusCode!, body }));
          });
          requests.push(request);
          request.on("error", reject);
          request.setTimeout(3000, () => request.destroy(new Error("request timeout")));
          request.end();
        });
        expect(result.status, `${route} ${JSON.stringify(headers)}`).toBe(403);
        expect(JSON.parse(result.body).error).toMatch(/foreign (host|origin)/);
      }
    }
    const response = await fetch(base + "/stage/undo", { method: "POST", headers: { Origin: base } });
    expect(response.status).toBe(409); // Allowed request, but this isolated Stage has no undo history.
    await response.arrayBuffer();
    owned.child.stdin!.end();
    await cleanExit(owned);
  }, 30_000);

  it("exits when its parent dies while the inherited stdin writer stays open", async () => {
    const host = start("parent");
    await ready(host);
    const report = host.messages.find((message: any) => Number.isInteger(message?.buildkitPid)) as { buildkitPid: number } | undefined;
    expect(report).toBeDefined();
    const writer = host.child.stdin!;
    // ChildProcess normally destroys its stdin writer on host exit. Retain it
    // independently so host death cannot accidentally become an EOF test.
    host.child.stdin = null;
    try {
      host.child.kill("SIGKILL");
      await bounded(host.exit, 3000, "host termination");
      expect(writer.destroyed).toBe(false);
      expect(writer.writableEnded).toBe(false);
      await waitUntil(() => {
        try { process.kill(report!.buildkitPid, 0); return false; }
        catch (error) { if ((error as NodeJS.ErrnoException).code === "ESRCH") return true; throw error; }
      }, "BuildKit parent-death exit");
      expect(host.log()).toContain("exiting to avoid orphaning");
      await portsClosed();
    } finally {
      writer.end();
      writer.destroy();
    }
  }, 35_000);

  it.each(["stdio EOF", "repeated SIGINT"] as const)("closes its real Chromium process after a UI render and %s", async (shutdown) => {
    const owned = start(true);
    await ready(owned);
    const post = async (route: string, body: unknown) => {
      const response = await fetch(`http://127.0.0.1:${viewerPort}${route}`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body), signal: AbortSignal.timeout(25_000),
      });
      const result = await response.json();
      expect(response.status, JSON.stringify(result)).toBe(200);
      return result;
    };
    await post("/ui/action", { action: "setDocument", expectedRevision: 0, document: {
      version: 1, id: "shutdown", name: "Shutdown fixture",
      root: { id: "root", type: "panel", children: [{ id: "label", type: "label", text: "Real render" }] },
      initialState: {}, interactions: [], bindings: [], images: [],
    } });
    const rendered = await post("/ui/tool", { name: "rbx_ui", args: { action: "render", width: 256, height: 256 }, place: null });
    const png = rendered.content?.find((item: { type: string }) => item.type === "image");
    expect(png, JSON.stringify(rendered)).toMatchObject({ mimeType: "image/png" });
    const bytes = Buffer.from(png.data, "base64");
    expect(bytes.subarray(1, 4).toString()).toBe("PNG");
    expect([bytes.readUInt32BE(16), bytes.readUInt32BE(20)]).toEqual([256, 256]);
    const report = owned.messages.find((message: any) => Number.isInteger(message?.browserPid)) as { browserPid: number } | undefined;
    expect(report).toBeDefined();
    const alive = () => {
      try { process.kill(report!.browserPid, 0); return true; }
      catch (error) { if ((error as NodeJS.ErrnoException).code === "ESRCH") return false; throw error; }
    };
    expect(alive()).toBe(true);
    if (shutdown === "stdio EOF") owned.child.stdin!.end();
    else owned.child.send!("signals");
    await cleanExit(owned);
    await waitUntil(() => !alive(), "owned Chromium exit");
    expect(owned.messages).toContainEqual({ closed: "ui" });
    await portsClosed();
  }, 60_000);

  it("exits zero and releases both listener ports on stdio EOF", async () => {
    const owned = start();
    await ready(owned);
    owned.child.stdin!.end();
    await cleanExit(owned);
    await portsClosed();
  }, 35_000);

  it("handles EOF sent immediately during startup", async () => {
    const owned = start();
    owned.child.stdin!.end();
    await cleanExit(owned);
    await portsClosed();
  }, 20_000);

  it("handles repeated graceful signals and closes an active viewer SSE stream", async () => {
    const owned = start(true);
    await ready(owned);
    let closed!: Promise<void>;
    await bounded(new Promise<void>((resolve, reject) => {
      const request = http.get(`http://127.0.0.1:${viewerPort}/stage/events`, (response) => {
        closed = new Promise<void>((done) => response.once("close", done));
        response.on("error", () => {});
        response.resume();
        if (response.statusCode !== 200 || !response.headers["content-type"]?.includes("text/event-stream")) {
          reject(new Error("SSE endpoint did not establish a stream"));
        } else resolve();
      });
      requests.push(request);
      request.on("error", reject);
    }), 3000, "SSE connect");
    owned.child.send!("signals");
    await cleanExit(owned);
    expect(owned.messages).toEqual(expect.arrayContaining([{ closed: "stage" }, { closed: "ui" }]));
    await bounded(closed, 2000, "SSE close");
    await portsClosed();
  }, 35_000);

  it("shared client shutdown leaves the owner listening and usable", async () => {
    const owner = start();
    await ready(owner);
    const client = start();
    await ready(client);
    expect(client.log()).toContain("shared-bridge client");
    client.child.stdin!.end();
    await cleanExit(client);
    expect(owner.child.exitCode).toBeNull();
    expect(await listening(bridgePort)).toBe(true);
    const response = await fetch(`http://127.0.0.1:${viewerPort}/ui/state`, { signal: AbortSignal.timeout(2000) });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ ok: true, snapshot: { revision: 0 } });
    owner.child.stdin!.end();
    await cleanExit(owner);
    await portsClosed();
  }, 45_000);
});
