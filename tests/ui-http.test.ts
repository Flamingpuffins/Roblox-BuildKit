import { createServer } from "node:net";
import http from "node:http";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { expect, it } from "vitest";

const TINY_PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64");

async function freePort() {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as { port: number }).port;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return port;
}

function uiDocument() {
  return {
    version: 1,
    id: "http-ui",
    name: "HTTP UI",
    theme: "noir",
    root: {
      id: "root",
      type: "panel",
      children: [
        { id: "title", type: "label", text: "Count" },
        { id: "buy", type: "button", text: "Increment" },
      ],
    },
    initialState: { count: 0, visible: true },
    interactions: [{ nodeId: "buy", event: "click", actions: [{ type: "increment", key: "count" }] }],
    bindings: [{ nodeId: "root", property: "visible", key: "visible" }],
    images: [],
  };
}

function positioningUiDocument() {
  return {
    version: 1,
    id: "http-positioning-ui",
    name: "HTTP Positioning UI",
    theme: "noir",
    root: {
      id: "screen",
      type: "panel",
      size: "fill",
      transparency: 1,
      children: [
        { id: "shop", type: "panel", children: [{ id: "more", type: "button", text: "More" }] },
        { id: "inventory", type: "panel", visible: false, children: [{ id: "back", type: "button", text: "Back" }] },
        { id: "standalone", type: "panel", children: [{ id: "standalone-label", type: "label", text: "Standalone" }] },
      ],
    },
    initialState: {},
    interactions: [],
    bindings: [],
    images: [],
    connections: [
      { id: "open", fromPanelId: "shop", toPanelId: "inventory", triggerNodeId: "more", hideStartingPanel: true },
      { id: "close", fromPanelId: "inventory", toPanelId: "shop", triggerNodeId: "back", hideStartingPanel: true },
    ],
  };
}

async function jsonResponse(url: string, init?: RequestInit) {
  const response = await fetch(url, init);
  const text = await response.text();
  let body: unknown = text;
  try { body = text ? JSON.parse(text) : null; } catch { /* keep non-JSON text */ }
  return { response, status: response.status, body };
}

async function rawHttp(port: number, requestPath: string, headers: Record<string, string> = {}) {
  return new Promise<{ status: number; body: unknown }>((resolve, reject) => {
    const request = http.request({ host: "127.0.0.1", port, path: requestPath, method: "GET", headers }, (response) => {
      let text = "";
      response.on("data", (chunk) => { text += chunk; });
      response.on("end", () => {
        let body: unknown = text;
        try { body = text ? JSON.parse(text) : null; } catch { /* keep non-JSON text */ }
        resolve({ status: response.statusCode ?? 0, body });
      });
    });
    request.on("error", reject);
    request.end();
  });
}

it("verifies the built HTTP/MCP UI owner, guards, stale revisions, and place fencing", async () => {
  const viewerPort = await freePort();
  const bridgePort = await freePort();
  const base = `http://127.0.0.1:${viewerPort}`;
  const configDir = await mkdtemp(join(tmpdir(), "buildkit-ui-http-"));
  const clients: Client[] = [];

  const start = async () => {
    const client = new Client({ name: "ui-http-test", version: "1" });
    clients.push(client);
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [fileURLToPath(new URL("../dist/index.js", import.meta.url))],
      env: {
        ...process.env,
        BUILDKIT_PORT: String(bridgePort),
        BUILDKIT_VIEWER_PORT: String(viewerPort),
        BUILDKIT_CONFIG_DIR: configDir,
        BUILDKIT_DATA_DIR: join(configDir, "data"),
        BUILDKIT_LIBRARY_DIR: join(configDir, "library"),
        BUILDKIT_UI_DIR: join(configDir, "ui"),
      },
      stderr: "pipe",
    });
    transport.stderr?.on("data", () => {});
    await client.connect(transport);
    const enabled: any = await client.callTool({ name: "rbx_enable_tools", arguments: { names: ["rbx_ui", "rbx_use_place"] } });
    expect(enabled.isError, JSON.stringify(enabled.content)).not.toBe(true);
    return client;
  };

  const rawUi = (client: Client, args: Record<string, unknown>) =>
    client.callTool({ name: "rbx_ui", arguments: { details: true, ...args } }, undefined, { timeout: 30_000 }) as Promise<any>;
  const callUi = async (client: Client, args: Record<string, unknown>) => {
    const result = await rawUi(client, args);
    expect(result.isError, JSON.stringify(result.content)).not.toBe(true);
    return JSON.parse(result.content[0].text);
  };
  const postTool = (body: unknown, headers: Record<string, string> = {}) =>
    jsonResponse(`${base}/ui/tool`, {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify(body),
    });

  try {
    const owner = await start();
    const client = await start();
    const librarySession = 'library-read-only';
    const sessionStatus = async () => owner.callTool({ name: 'rbx_stage_invoke', arguments: {
      name: 'rbx_stage_session', args: { session: librarySession, action: 'status' },
    } });
    const beforeLibrary = await sessionStatus();
    expect(JSON.parse((beforeLibrary.content as any)[0].text)).toEqual({ exists: false, session: librarySession });
    expect((await jsonResponse(`${base}/library?session=${librarySession}`)).status).toBe(200);
    expect(await sessionStatus()).toEqual(beforeLibrary);
    // The HTTP importer must distinguish an omitted category from explicit null.
    const categoryPreset = { format: "buildkit-library", version: 2, name: "Category import", ops: [], created: "2026-01-01", updated: "2026-01-01", origin: "ai", kind: "saved", category: "props" };
    for (const [override, expected] of [[{}, "props"], [{ category: null }, null], [{ category: "uncategorized" }, "uncategorized"]] as const) {
      const preset = { ...categoryPreset, name: `${categoryPreset.name} ${String(expected)}` };
      const result = await jsonResponse(`${base}/library`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "import", preset, ...override }) });
      expect(result.status).toBe(200);
      expect((result.body as any).preset.category).toBe(expected);
      const saved = await jsonResponse(`${base}/library`);
      expect((saved.body as any).ok, JSON.stringify(saved)).toBe(true);
      expect((saved.body as any).presets.find((entry: any) => entry.name === preset.name).category).toBe(expected);
    }

    const set = await callUi(owner, { action: "setDocument", document: uiDocument(), expectedRevision: 0 });
    const clicked = await callUi(client, { action: "interact", nodeId: "buy", event: "click", expectedRevision: set.snapshot.revision });
    expect(clicked.snapshot.state).toMatchObject({ count: 1, visible: true });
    const canonicalRevision = clicked.snapshot.revision;
    const ownerState = await callUi(owner, { action: "state" });
    expect(ownerState.snapshot.revision).toBe(canonicalRevision);
    expect(ownerState.snapshot.state.count).toBe(1);
    for (const target of [owner, client]) {
      const compact = await callUi(target, { action: "state", details: false });
      expect(compact.snapshot.document).toBeUndefined();
      expect(compact.snapshot.runtime).toBeUndefined();
      expect(compact.snapshot.documentSummary.id).toBe("http-ui");
      expect(compact.snapshot.state).toEqual(ownerState.snapshot.state);
      expect(compact.snapshot.revision).toBe(canonicalRevision);
    }

    const browserState = await jsonResponse(`${base}/ui/state`);
    expect(browserState.status).toBe(200);
    expect((browserState.body as any).snapshot.revision).toBe(canonicalRevision);
    expect((browserState.body as any).snapshot.state.count).toBe(1);
    const localOriginState = await jsonResponse(`${base}/ui/state`, { headers: { origin: base } });
    expect(localOriginState.status).toBe(200);
    const unchanged = await jsonResponse(`${base}/ui/state?revision=${canonicalRevision}`);
    expect(unchanged.body).toEqual({ ok: true, revision: canonicalRevision, unchanged: true });

    const stale = await jsonResponse(`${base}/ui/action`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ action: "interact", nodeId: "buy", event: "click", expectedRevision: canonicalRevision - 1 }),
    });
    expect(stale.status).toBe(409);
    const afterStale = await jsonResponse(`${base}/ui/state`);
    expect((afterStale.body as any).snapshot.revision).toBe(canonicalRevision);
    expect((afterStale.body as any).snapshot.state.count).toBe(1);

    const wrongHost = await rawHttp(viewerPort, "/ui/state", { host: "evil.example" });
    expect(wrongHost.status).toBe(403);
    const foreignOrigin = await jsonResponse(`${base}/ui/state`, { headers: { origin: "https://evil.example" } });
    expect(foreignOrigin.status).toBe(403);
    const wrongContentType = await jsonResponse(`${base}/ui/action`, {
      method: "POST",
      headers: { "content-type": "text/plain" },
      body: JSON.stringify({ action: "state" }),
    });
    expect(wrongContentType.status).toBe(415);

    const localInternalOrigin = await postTool({ name: "rbx_ui", args: { action: "state" } }, { origin: base });
    expect(localInternalOrigin.status).toBe(403);
    expect((localInternalOrigin.body as any).error).toBe("internal UI relay only");
    const fetchSite = await postTool({ name: "rbx_ui", args: { action: "state" } }, { "sec-fetch-site": "same-origin" });
    expect(fetchSite.status).toBe(403);
    expect((fetchSite.body as any).error).toBe("internal UI relay only");
    const unknownTool = await postTool({ name: "not-rbx-ui", args: {} });
    expect(unknownTool.status).toBe(404);

    const imagePath = join(configDir, "tiny.png");
    await writeFile(imagePath, TINY_PNG);
    const imported = await callUi(owner, { action: "importImage", path: imagePath, imageId: "tiny", expectedRevision: canonicalRevision });
    const importedRevision = imported.snapshot.revision;
    expect(imported.imported).toBe(true);
    expect(imported.snapshot.document.images[0].id).toBe("tiny");
    const browserImport = await jsonResponse(`${base}/ui/action`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ action: "importImage", path: imagePath, imageId: "browser-tiny", expectedRevision: importedRevision }),
    });
    expect(browserImport.status).toBe(400);
    expect((browserImport.body as any).error).toContain("only through the MCP action");

    const positioningSet = await callUi(owner, {
      action: "setDocument",
      document: positioningUiDocument(),
      expectedRevision: importedRevision,
    });
    expect(positioningSet.snapshot.document.positioning).toBeUndefined();
    const mcpPositioning = await callUi(client, {
      action: "importPositioning",
      expectedRevision: positioningSet.snapshot.revision,
    });
    expect(mcpPositioning.snapshot.document.positioning).toEqual({ panelIds: ["shop", "standalone"] });

    const httpPositioning = await jsonResponse(`${base}/ui/action`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ action: "importPositioning", expectedRevision: mcpPositioning.snapshot.revision }),
    });
    expect(httpPositioning.status).toBe(200);
    expect((httpPositioning.body as any).ok).toBe(true);
    const httpPositioningSnapshot = (httpPositioning.body as any).snapshot;
    expect(httpPositioningSnapshot.document.positioning).toEqual({ panelIds: ["shop", "standalone"] });
    expect(httpPositioningSnapshot.document.root.children.map((node: any) => node.id)).toEqual(["shop", "inventory", "standalone"]);

    const stalePositioningHttp = await jsonResponse(`${base}/ui/action`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ action: "importPositioning", expectedRevision: httpPositioningSnapshot.revision - 1 }),
    });
    expect(stalePositioningHttp.status).toBe(409);
    expect((stalePositioningHttp.body as any).error).toContain("UI changed");
    const afterStalePositioningHttp = await jsonResponse(`${base}/ui/state`);
    expect((afterStalePositioningHttp.body as any).snapshot.revision).toBe(httpPositioningSnapshot.revision);
    expect((afterStalePositioningHttp.body as any).snapshot.document.positioning).toEqual({ panelIds: ["shop", "standalone"] });

    const stalePositioningMcp = await rawUi(client, {
      action: "importPositioning",
      expectedRevision: httpPositioningSnapshot.revision - 1,
    });
    expect(stalePositioningMcp.isError).toBe(true);
    expect(stalePositioningMcp.content[0].text).toContain("UI changed");
    const afterStalePositioningMcp = await callUi(owner, { action: "state" });
    expect(afterStalePositioningMcp.snapshot.revision).toBe(httpPositioningSnapshot.revision);
    expect(afterStalePositioningMcp.snapshot.document.positioning).toEqual({ panelIds: ["shop", "standalone"] });

    const placeResult: any = await owner.callTool({ name: "rbx_use_place", arguments: { name: "OwnerPlace" } });
    expect(placeResult.isError, JSON.stringify(placeResult.content)).not.toBe(true);
    const wrongPlaceHttp = await postTool({ name: "rbx_ui", args: { action: "publish", expectedRevision: httpPositioningSnapshot.revision }, place: "WrongPlace" });
    expect(wrongPlaceHttp.status).toBe(409);
    expect((wrongPlaceHttp.body as any).error).toContain("different active Studio place filters");
    const wrongPlaceMcp = await rawUi(client, { action: "publish", expectedRevision: httpPositioningSnapshot.revision });
    expect(wrongPlaceMcp.isError).toBe(true);
    expect(wrongPlaceMcp.content[0].text).toContain("different active Studio place filters");
  } finally {
    for (const client of clients.reverse()) await client.close();
    await rm(configDir, { recursive: true, force: true });
  }
}, 90_000);
