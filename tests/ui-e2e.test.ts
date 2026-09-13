import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Bridge } from "../src/bridge.js";
import { createUiService, type UiService } from "../src/ui-service.js";
import { createUiWorkbench, type UiDocument } from "../src/ui-workbench.js";

const PNG_1X1 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
const OPEN_CLOUD_KEY = "e2e-open-cloud-secret";
const directories: string[] = [];
const services: UiService[] = [];

type TestBridge = {
  bridge: Bridge;
  config: Record<string, unknown>;
  persistConfig: ReturnType<typeof vi.fn>;
  sendCommand: ReturnType<typeof vi.fn>;
};

function makeBridge(overrides: Record<string, unknown> = {}): TestBridge {
  const config: Record<string, unknown> = {
    openCloudKey: OPEN_CLOUD_KEY,
    creatorId: "123",
    creatorType: "user",
    autoUploadImages: false,
    ...overrides,
  };
  const persistConfig = vi.fn(async (incoming: Record<string, unknown>) => {
    Object.assign(config, incoming);
    return true;
  });
  const sendCommand = vi.fn(async () => ({ ok: true }));
  const bridge = { getConfig: () => config, persistConfig, sendCommand } as unknown as Bridge;
  return { bridge, config, persistConfig, sendCommand };
}

function documentFixture(assetId?: string): UiDocument {
  return {
    version: 1,
    id: "e2e-ui",
    name: "E2E UI",
    theme: "noir",
    root: {
      id: "root",
      type: "panel",
      size: "fill",
      children: [
        { id: "title", type: "label", text: "Coins" },
        { id: "buy", type: "button", text: "Buy" },
        { id: "search", type: "input", placeholder: "Search" },
        { id: "hero-icon", type: "icon", image: "image:hero" },
      ],
    },
    initialState: { title: "Coins", count: 0, enabled: false, query: "", visible: true },
    interactions: [
      {
        nodeId: "buy",
        event: "click",
        actions: [{ type: "toggle", key: "enabled" }, { type: "increment", key: "count" }],
      },
      { nodeId: "search", event: "input", actions: [{ type: "set", key: "query", value: "$input" }] },
    ],
    bindings: [
      { nodeId: "title", property: "text", key: "title" },
      { nodeId: "root", property: "visible", key: "visible" },
      { nodeId: "search", property: "value", key: "query" },
    ],
    images: [{ id: "hero", name: "Hero", mimeType: "image/png", dataBase64: PNG_1X1, ...(assetId ? { assetId } : {}) }],
  };
}

async function makeService(overrides: Record<string, unknown> = {}) {
  const directory = await mkdtemp(path.join(tmpdir(), "buildkit-ui-e2e-"));
  directories.push(directory);
  const testBridge = makeBridge(overrides);
  const service = createUiService({
    bridge: testBridge.bridge,
    workbench: createUiWorkbench(directory),
    viewerUrl: "http://127.0.0.1:1/unused",
    settleMs: 0,
  });
  services.push(service);
  return { directory, service, ...testBridge };
}

afterEach(async () => {
  await Promise.all(services.splice(0).map((service) => service.close()));
  vi.restoreAllMocks();
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

describe("real UiService + UiWorkbench compatibility", () => {
  it("round-trips a redacted edit with retained PNG source and explicit preview state", async () => {
    const { service, directory } = await makeService();
    const source = documentFixture();
    const set = await service.action({ action: "setDocument", document: source, expectedRevision: 0 });
    const clicked = await service.action({ action: "interact", nodeId: "buy", event: "click", expectedRevision: set.snapshot.revision });
    const typed = await service.action({ action: "interact", nodeId: "search", event: "input", value: "sword", expectedRevision: clicked.snapshot.revision });
    expect(typed.snapshot.state).toMatchObject({ count: 1, enabled: true, query: "sword" });
    await expect(service.action({ action: "state" })).resolves.toMatchObject({ snapshot: { state: { count: 1, enabled: true, query: "sword" } } });

    const redacted = await service.action({ action: "document" });
    expect(redacted.document.images[0].dataBase64).toBeUndefined();
    const edited = structuredClone(redacted.document) as UiDocument & { previewState?: Record<string, string | number | boolean> };
    edited.root.children![0].text = "Updated coins";
    const importedPreviewState = { ...typed.snapshot.state, count: 7, enabled: true, query: "imported" };
    edited.previewState = importedPreviewState;
    const replaced = await service.action({ action: "setDocument", document: edited, expectedRevision: redacted.revision });
    expect(replaced.snapshot.document.root.children[0].text).toBe("Updated coins");
    expect(replaced.snapshot.state).toEqual(importedPreviewState);

    const previewState = { ...replaced.snapshot.state, count: 9, enabled: true, query: "saved" };
    const state = await service.action({ action: "setState", state: previewState, expectedRevision: replaced.snapshot.revision });
    const saved = await service.action({ action: "save", expectedRevision: state.snapshot.revision, includePreviewState: true });
    expect(saved.result.previewState).toEqual(previewState);
    expect(saved.result.images[0].dataBase64).toBeUndefined();

    const plainExport = await service.action({ action: "export" });
    expect(Object.keys(plainExport.document).sort()).toEqual(["bindings", "id", "images", "initialState", "interactions", "name", "root", "theme", "version"]);
    expect(plainExport.document.theme).toBe("noir");
    const exported = await service.action({ action: "export", includePreviewState: true });
    expect(exported.document.images[0].dataBase64).toBe(PNG_1X1);
    expect(exported.document.previewState).toEqual(previewState);
    const listed = await service.action({ action: "list" });
    expect(listed.categories).toEqual([]);
    expect(listed.items).toHaveLength(1);
    expect(listed.items[0]).toMatchObject({ id: "e2e-ui", name: "E2E UI", bucket: "my", category: "" });
    expect(listed.items[0].updatedAt).toEqual(expect.any(String));
    expect(JSON.stringify(listed)).not.toContain(PNG_1X1);

    const loadedBridge = makeBridge();
    const loadedService = createUiService({
      bridge: loadedBridge.bridge,
      workbench: createUiWorkbench(directory),
      viewerUrl: "http://127.0.0.1:1/unused",
      settleMs: 0,
    });
    services.push(loadedService);
    const loaded = await loadedService.action({ action: "load", id: "e2e-ui", expectedRevision: 0 });
    expect(loaded.snapshot.state).toEqual(previewState);
    const loadedExport = await loadedService.action({ action: "export" });
    expect(loadedExport.document.root.children[0].text).toBe("Updated coins");
    expect(loadedExport.document.images[0].dataBase64).toBe(PNG_1X1);
  });

  it("polls a pending upload operation on repeat and attaches the ready asset without losing preview state", async () => {
    const { service } = await makeService();
    const set = await service.action({ action: "setDocument", document: documentFixture(), expectedRevision: 0 });
    const clicked = await service.action({ action: "interact", nodeId: "buy", event: "click", expectedRevision: set.snapshot.revision });
    const typed = await service.action({ action: "interact", nodeId: "search", event: "input", value: "sword", expectedRevision: clicked.snapshot.revision });
    const expectedRevision = typed.snapshot.revision;
    const previewState = typed.snapshot.state;
    const operation = "operations/e2e-op";
    const requests: Array<{ url: string; method: string }> = [];
    let pollCount = 0;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = String(input);
      requests.push({ url, method: String(init?.method ?? "GET") });
      if (url === "https://apis.roblox.com/assets/v1/assets") {
        return new Response(JSON.stringify({ path: operation, done: false }), { status: 200 });
      }
      if (url === "https://apis.roblox.com/assets/v1/operations/e2e-op") {
        pollCount += 1;
        if (pollCount === 1) return new Response(JSON.stringify({ error: "still processing" }), { status: 503 });
        return new Response(JSON.stringify({ done: true, response: { assetId: "987654", assetType: "ASSET_TYPE_DECAL", moderationResult: { moderationState: "MODERATION_STATE_APPROVED" } } }), { status: 200 });
      }
      throw new Error(`unexpected URL: ${url}`);
    });

    const pending = await service.action({ action: "upload", imageId: "hero", expectedRevision });
    expect(pending).toMatchObject({ status: "pending", operationPath: operation, snapshot: { state: previewState } });
    expect(pending.snapshot.document.images[0].dataBase64).toBeUndefined();

    const ready = await service.action({ action: "upload", imageId: "hero", expectedRevision });
    expect(ready).toMatchObject({ status: "ready", assetId: "987654" });
    expect(ready.snapshot.state).toEqual(previewState);
    expect(ready.snapshot.document.images[0]).toMatchObject({ id: "hero", assetId: "987654" });
    expect(ready.snapshot.document.images[0].dataBase64).toBeUndefined();

    const attached = await service.action({ action: "state" }, { includeImageData: true });
    expect(attached.snapshot.state).toEqual(previewState);
    expect(attached.snapshot.document.images[0]).toMatchObject({ assetId: "987654", dataBase64: PNG_1X1 });
    expect(requests.filter((request) => request.url === "https://apis.roblox.com/assets/v1/assets")).toHaveLength(1);
    expect(requests.filter((request) => request.method === "GET").map((request) => request.url)).toEqual([
      "https://apis.roblox.com/assets/v1/operations/e2e-op",
      "https://apis.roblox.com/assets/v1/operations/e2e-op",
    ]);
  });

  it("publishes resolved image references with initial state only and no source bytes or credentials", async () => {
    const { service, sendCommand } = await makeService({ creatorId: "321", creatorType: "group" });
    const source = documentFixture("424242");
    const set = await service.action({ action: "setDocument", document: source, expectedRevision: 0 });
    const clicked = await service.action({ action: "interact", nodeId: "buy", event: "click", expectedRevision: set.snapshot.revision });

    let payload: any;
    sendCommand.mockImplementationOnce(async (action: string, args: unknown) => {
      expect(action).toBe("publish_ui");
      payload = structuredClone(args);
      return { accepted: true };
    });
    const published = await service.action({ action: "publish", expectedRevision: clicked.snapshot.revision });
    expect(published.published).toBe(true);
    expect(payload.root.children.find((node: { id: string }) => node.id === "hero-icon").image).toBe("rbxassetid://424242");
    expect(payload.initialState).toEqual(source.initialState);
    expect(payload.initialState).not.toEqual(clicked.snapshot.state);
    expect(payload).not.toHaveProperty("images");
    expect(JSON.stringify(payload)).not.toContain(PNG_1X1);
    expect(JSON.stringify(payload)).not.toContain(OPEN_CLOUD_KEY);
  });

  it("fails stale mutations closed and serializes concurrent settings writes", async () => {
    const { service } = await makeService();
    const set = await service.action({ action: "setDocument", document: documentFixture(), expectedRevision: 0 });
    await expect(service.action({ action: "interact", nodeId: "buy", event: "click", expectedRevision: set.snapshot.revision - 1 })).rejects.toThrow(/UI changed|revision/);
    const current = await service.action({ action: "document" });
    await expect(service.action({ action: "setDocument", document: current.document, expectedRevision: 0 })).rejects.toThrow(/UI changed|revision/);

    const directory = await mkdtemp(path.join(tmpdir(), "buildkit-ui-settings-e2e-"));
    directories.push(directory);
    const config: Record<string, unknown> = { openCloudKey: OPEN_CLOUD_KEY };
    let active = 0;
    let maximumActive = 0;
    const persistConfig = vi.fn(async (incoming: Record<string, unknown>) => {
      active += 1;
      maximumActive = Math.max(maximumActive, active);
      await new Promise((resolve) => setTimeout(resolve, 5));
      Object.assign(config, incoming);
      active -= 1;
      return true;
    });
    const bridge = { getConfig: () => config, persistConfig } as unknown as Bridge;
    const settingsService = createUiService({ bridge, workbench: createUiWorkbench(directory), settleMs: 0 });
    services.push(settingsService);
    const results = await Promise.all([
      settingsService.updateSettings({ creatorId: "101", creatorType: "user" }),
      settingsService.updateSettings({ autoUploadImages: true }),
    ]);
    expect(maximumActive).toBe(1);
    expect(config).toMatchObject({ creatorId: "101", creatorType: "user", autoUploadImages: true });
    expect(results[1]).toMatchObject({ autoUploadImages: true, creatorId: "101", creatorType: "user" });
    await expect(settingsService.settings()).resolves.toEqual({ openCloudKeySet: true, robloSecuritySet: false, creatorId: "101", creatorType: "user", autoUploadImages: true, comfyUrl: null, hunyuanUrl: null, bridgeTokenSet: false, autoQA: true });
  });
});
