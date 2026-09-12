import { createHash } from "node:crypto";
import { access, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Bridge } from "../src/bridge.js";
import { UiLibraryStore } from "../src/ui-library.js";
import { createUiService, type UiService } from "../src/ui-service.js";
import { createUiWorkbench, type UiDocument } from "../src/ui-workbench.js";

const directories: string[] = [];
const services: UiService[] = [];

function documentFixture(id = "shop", title = "Shop"): UiDocument {
  return {
    version: 1,
    id,
    name: title,
    theme: "noir",
    root: {
      id: "root",
      type: "panel",
      children: [
        { id: "title", type: "label", text: title },
        { id: "buy", type: "button", text: "Buy" },
      ],
    },
    initialState: { count: 0, visible: true },
    interactions: [{ nodeId: "buy", event: "click", actions: [{ type: "increment", key: "count" }] }],
    bindings: [{ nodeId: "root", property: "visible", key: "visible" }],
    images: [],
  };
}

const IMAGE_DATA = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";

function imageDocumentFixture(id: string, imageId = "hero", dataBase64 = IMAGE_DATA, assetId?: string): UiDocument {
  const document = documentFixture(id, id);
  document.images = [{ id: imageId, name: `${imageId}.png`, mimeType: "image/png", dataBase64, ...(assetId ? { assetId } : {}) }];
  return document;
}

function imageHash(dataBase64 = IMAGE_DATA): string {
  return createHash("sha256").update(Buffer.from(dataBase64, "base64")).digest("hex");
}

function connectedDocument(): UiDocument {
  return {
    version: 1,
    id: "connected",
    name: "Connected",
    theme: "noir",
    root: {
      id: "root",
      type: "panel",
      children: [
        { id: "from", type: "panel", children: [{ id: "next", type: "button", text: "Next" }] },
        { id: "to", type: "panel", visible: false, children: [{ id: "destination", type: "label", text: "Destination" }] },
      ],
    },
    initialState: {},
    interactions: [],
    bindings: [],
    images: [],
    connections: [{ id: "go", fromPanelId: "from", toPanelId: "to", triggerNodeId: "next", hideStartingPanel: true }],
  };
}

function makeBridge() {
  const config: Record<string, unknown> = { creatorId: "1", creatorType: "user", autoUploadImages: false };
  const sendCommand = vi.fn(async () => ({ accepted: true }));
  const bridge = {
    getConfig: () => config,
    persistConfig: vi.fn(async (value: Record<string, unknown>) => { Object.assign(config, value); return true; }),
    sendCommand,
  } as unknown as Bridge;
  return { bridge, sendCommand };
}

async function makeService() {
  const directory = await import("node:fs/promises").then(({ mkdtemp }) => mkdtemp(path.join(tmpdir(), "buildkit-ui-library-")));
  directories.push(directory);
  const { bridge, sendCommand } = makeBridge();
  const service = createUiService({ bridge, workbench: createUiWorkbench(directory), viewerUrl: "http://127.0.0.1:1/unused", settleMs: 0 });
  services.push(service);
  return { directory, service, sendCommand };
}

async function exists(filePath: string): Promise<boolean> {
  try { await access(filePath); return true; } catch { return false; }
}

afterEach(async () => {
  await Promise.all(services.splice(0).map((service) => service.close()));
  vi.restoreAllMocks();
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

describe("UI library storage and service integration", () => {
  it('deletes reusable images durably while protecting saved-document references', async () => {
    const {directory,service}=await makeService();
    const document=imageDocumentFixture('protected');
    await service.library.save(document,{bucket:'my'});
    const id=(await service.library.listImages())[0].id;
    await expect(service.action({action:'deleteImage',id})).rejects.toThrow(/saved document/);
    await service.library.remove('protected','my');
    await service.action({action:'deleteImage',id});
    expect(await new UiLibraryStore(directory).listImages()).toEqual([]);
    await expect(service.library.removeImage('../unsafe')).rejects.toThrow();
  });
  it("deletes only the chosen bucket, preserves the open HUD, and does not resurrect legacy saves", async () => {
    const { directory, service } = await makeService();
    const legacy = createUiWorkbench(directory); legacy.setDocument(documentFixture()); await legacy.save();
    const current = await service.action({ action: "setDocument", document: documentFixture("open"), expectedRevision: 0 });
    await service.library.save(documentFixture(), { bucket: "my" });
    const ai = await service.library.save(documentFixture(), { bucket: "ai" });
    await expect(service.action({ action: "deleteLibrary", id: "shop", bucket: "my", expectedRevision: current.snapshot.revision - 1 })).rejects.toThrow(/UI changed/);
    await service.action({ action: "deleteLibrary", id: "shop", bucket: "my", expectedRevision: current.snapshot.revision });
    expect(await service.library.list({ bucket: "my" })).toEqual([]);
    expect(await service.library.list({ bucket: "ai" })).toHaveLength(1);
    expect((await service.action({ action: "state" })).snapshot.document.id).toBe("open");
    await service.action({ action: "deleteLibrary", id: ai.item.id, bucket: "ai", expectedRevision: current.snapshot.revision });
    expect(await new UiLibraryStore(directory).list()).toEqual([]);
    await expect((await import("node:fs/promises")).readdir(path.join(directory, "ui-library", ".trash"))).resolves.toHaveLength(3);
    await expect(service.library.remove("../outside", "my")).rejects.toThrow();
  });
  it("resets Recent on restart without hiding saved My or AI documents", async () => {
    const { directory } = await makeService();
    const store = new UiLibraryStore(directory);
    await store.save(documentFixture("saved"), { bucket: "my" });
    await store.recordGeneration(documentFixture());
    expect(await store.list({ bucket: "recent" })).toHaveLength(1);
    const restarted = new UiLibraryStore(directory);
    expect(await restarted.list({ bucket: "recent" })).toEqual([]);
    expect(await restarted.list({ bucket: "my" })).toHaveLength(1);
    expect(await restarted.list({ bucket: "ai" })).toHaveLength(1);
    await restarted.recordGeneration(documentFixture("new"));
    expect(await restarted.list({ bucket: "recent" })).toHaveLength(1);
  });
  it("adds a saved HUD without replacing the current HUD or its preview state and guards stale imports",async()=>{
    const {service}=await makeService();
    const set=await service.action({action:"setDocument",document:documentFixture(),expectedRevision:0});
    await service.action({action:"save",expectedRevision:set.snapshot.revision});
    const changed=await service.action({action:"setState",state:{count:7,visible:true},expectedRevision:set.snapshot.revision});
    const added=await service.action({action:"importLibrary",id:"shop",expectedRevision:changed.snapshot.revision});
    expect(added.snapshot.document.positioning.imports).toHaveLength(2);
    expect(added.snapshot.state).toMatchObject({count:7,"count-2":0});
    expect((await service.action({action:"positioningLayers"})).positioningLayers.layers).toHaveLength(1);
    await expect(service.action({action:"importLibrary",id:"shop",expectedRevision:changed.snapshot.revision})).rejects.toThrow("UI changed");
    expect(service.snapshot().document).toEqual(added.snapshot.document);
  });
  it("shares linked React entries, categories and legacy HUDs across restarts without converting source", async () => {
    const { directory, service } = await makeService();
    await service.action({ action: "setDocument", document: documentFixture(), expectedRevision: 0 });
    await service.action({ action: "save", expectedRevision: 1 });
    await service.library.createCategory("Menus");
    const input = { root: directory, story: "StarterPlayerScripts/Shop.story", controls: { title: "Saved", count: 3 }, name: "React shop", category: "Menus" };
    const item = await service.library.saveReact(input);
    expect(item).toMatchObject({ type: "react", category: "Menus", bucket: "my" });
    const reopened = new UiLibraryStore(directory);
    expect(await reopened.list()).toEqual(expect.arrayContaining([expect.objectContaining({ id: "shop", type: "hud" }), expect.objectContaining({ id: item.id, type: "react" })]));
    expect(await reopened.loadReact(item.id)).toMatchObject({ root: input.root, story: input.story, controls: input.controls, name: input.name });
    expect((await reopened.list()).find(row => row.id === item.id)?.category).toBe("Menus");
    await reopened.setCategory(item.id, "", "my");
    expect((await service.action({ action: "list" })).items.find((row: any) => row.id === item.id).category).toBe("");
    await expect(service.action({ action: "load", id: item.id, expectedRevision: 1 })).rejects.toThrow("React stories open");
    expect(service.snapshot().document?.id).toBe("shop");
    await expect(reopened.saveReact({ ...input, root: "relative" })).rejects.toThrow("absolute");
    await expect(reopened.saveReact({ ...input, story: "StarterPlayerScripts/../Escape.story" })).rejects.toThrow("valid story");
    await expect(reopened.saveReact({ ...input, controls: { invalid: Infinity } })).rejects.toThrow();
    expect((await reopened.load("shop")).document.id).toBe("shop");
  });
  it("round-trips a My bundle with preview state without storing 3D operations", async () => {
    const { directory, service } = await makeService();
    const set = await service.action({ action: "setDocument", document: documentFixture(), expectedRevision: 0 });
    const changed = await service.action({ action: "setState", state: { count: 2, visible: true }, expectedRevision: set.snapshot.revision });
    const saved = await service.action({ action: "save", bucket: "my", includePreviewState: true, expectedRevision: changed.snapshot.revision });

    expect(saved.result.previewState).toEqual({ count: 2, visible: true });
    expect(saved.item).toMatchObject({ id: "shop", name: "Shop", bucket: "my", category: "" });
    expect(saved.item.updatedAt).toEqual(expect.any(String));
    const stored = JSON.parse(await readFile(path.join(directory, "ui-library", "my", "shop.json"), "utf8"));
    expect(stored).not.toHaveProperty("ops");
    expect(stored.previewState).toEqual({ count: 2, visible: true });

    const loadedService = createUiService({
      bridge: makeBridge().bridge,
      workbench: createUiWorkbench(directory),
      viewerUrl: "http://127.0.0.1:1/unused",
      settleMs: 0,
    });
    services.push(loadedService);
    const loaded = await loadedService.action({ action: "load", id: "shop", expectedRevision: 0 });
    expect(loaded.snapshot.state).toEqual({ count: 2, visible: true });
    expect(loaded.snapshot.document.name).toBe("Shop");
  });

  it("retains sources across document switches and process restart without exposing bytes in metadata", async () => {
    const { directory, service } = await makeService();
    const source = imageDocumentFixture("source");
    const setSource = await service.action({ action: "setDocument", document: source, expectedRevision: 0 });
    const id = imageHash();

    await expect(service.action({ action: "listImages" })).resolves.toEqual({
      images: [{ id, name: "hero.png", mimeType: "image/png", bytes: Buffer.from(IMAGE_DATA, "base64").byteLength }],
    });
    await expect(service.action({ action: "libraryImage", id })).resolves.toEqual({
      image: { id, name: "hero.png", mimeType: "image/png" },
    });

    const setTarget = await service.action({ action: "setDocument", document: documentFixture("target", "Target"), expectedRevision: setSource.snapshot.revision });
    const reused = await service.action({ action: "reuseImage", id, expectedRevision: setTarget.snapshot.revision }, { includeImageData: true });
    expect(reused.imageId).toMatch(/^image-[0-9a-f]{16}$/);
    expect(reused.snapshot.document.images).toEqual([expect.objectContaining({ id: reused.imageId, dataBase64: IMAGE_DATA })]);

    const restarted = createUiService({
      bridge: makeBridge().bridge,
      workbench: createUiWorkbench(directory),
      viewerUrl: "http://127.0.0.1:1/unused",
      settleMs: 0,
    });
    services.push(restarted);
    await expect(restarted.action({ action: "listImages" })).resolves.toEqual({
      images: [{ id, name: "hero.png", mimeType: "image/png", bytes: Buffer.from(IMAGE_DATA, "base64").byteLength }],
    });
    await expect(restarted.action({ action: "libraryImage", id }, { includeImageData: true })).resolves.toEqual({
      image: { id, name: "hero.png", mimeType: "image/png", dataBase64: IMAGE_DATA },
    });
  });

  it("rejects queued image reads after the service closes", async () => {
    const { service } = await makeService();
    await service.action({ action: "setDocument", document: imageDocumentFixture("closed"), expectedRevision: 0 });
    const id = imageHash();
    await service.close();
    await expect(service.action({ action: "listImages" })).rejects.toThrow("UI service is closed");
    await expect(service.action({ action: "libraryImage", id })).rejects.toThrow("UI service is closed");
  });

  it("backfills image sources from legacy saved My, AI, and Recent bundles on first access", async () => {
    const { directory, service } = await makeService();
    const legacy = createUiWorkbench(directory);
    legacy.setDocument(imageDocumentFixture("saved"));
    await legacy.save();
    const bundles = new UiLibraryStore(directory);
    await bundles.save(imageDocumentFixture("ai-saved"), { bucket: "ai" });
    await bundles.recordGeneration(imageDocumentFixture("generated"));

    const id = imageHash();
    const listed = await service.action({ action: "listImages" });
    expect(listed.images).toEqual([{ id, name: "hero.png", mimeType: "image/png", bytes: Buffer.from(IMAGE_DATA, "base64").byteLength }]);
    expect(await access(path.join(directory, "ui-library", "images", `${id}.json`))).toBeUndefined();
  });

  it("deduplicates bytes and guards reuse revisions and image-id collisions", async () => {
    const { service } = await makeService();
    const alternateBytes = Buffer.from(IMAGE_DATA, "base64");
    alternateBytes[alternateBytes.length - 1] ^= 1;
    const alternate = alternateBytes.toString("base64");
    const source = imageDocumentFixture("source");
    const first = await service.action({ action: "setDocument", document: source, expectedRevision: 0 });
    const id = imageHash();
    const duplicate = await service.action({ action: "setDocument", document: imageDocumentFixture("duplicate", "other"), expectedRevision: first.snapshot.revision });
    expect((await service.action({ action: "listImages" })).images).toHaveLength(1);

    const collidingId = `image-${id.slice(0, 16)}`;
    const collision = await service.action({ action: "setDocument", document: imageDocumentFixture("collision", collidingId, alternate), expectedRevision: duplicate.snapshot.revision });
    expect((await service.action({ action: "listImages" })).images).toHaveLength(2);
    const reused = await service.action({ action: "reuseImage", id, expectedRevision: collision.snapshot.revision });
    expect(reused.imageId).toBe(`${collidingId}-2`);
    expect(reused.snapshot.document.images.map((image: any) => image.id)).toEqual([collidingId, reused.imageId]);

    const duplicateReuse = await service.action({ action: "reuseImage", id, expectedRevision: reused.snapshot.revision });
    expect(duplicateReuse.imageId).toBe(reused.imageId);
    expect(duplicateReuse.snapshot.revision).toBe(reused.snapshot.revision);
    await expect(service.action({ action: "reuseImage", id, expectedRevision: reused.snapshot.revision - 1 })).rejects.toThrow(/UI changed/);
    await expect(service.action({ action: "reuseImage", id: "bad-id", expectedRevision: reused.snapshot.revision })).rejects.toThrow(/64-character/);
  });

  it("discovers legacy workbench bundles on every fresh list and loads them", async () => {
    const { directory, service } = await makeService();
    const legacy = createUiWorkbench(directory);
    legacy.setDocument(documentFixture("legacy", "Legacy"));
    await legacy.save();

    const first = await service.action({ action: "list" });
    expect(first.items).toEqual([expect.objectContaining({ id: "legacy", name: "Legacy", bucket: "my", category: "" })]);

    legacy.setDocument(documentFixture("manual", "Manual"));
    await legacy.save();
    const refreshed = await service.action({ action: "list", bucket: "my" });
    expect(refreshed.items.map((item: any) => item.id)).toEqual(["manual", "legacy"]);

    const loaded = await service.action({ action: "load", id: "legacy", expectedRevision: 0 });
    expect(loaded.snapshot.document.id).toBe("legacy");
  });

  it("shares categories across buckets, allows Uncategorized assignment, and rejects blank category creation", async () => {
    const { service } = await makeService();
    const set = await service.action({ action: "setDocument", document: documentFixture(), expectedRevision: 0 });
    const created = await service.action({ action: "createCategory", name: "Stage", expectedRevision: set.snapshot.revision });
    expect(created.categories).toEqual(["Stage"]);
    await expect(service.action({ action: "createCategory", name: "", expectedRevision: set.snapshot.revision })).rejects.toThrow(/non-empty/);

    const saved = await service.action({ action: "save", bucket: "my", category: "Stage", expectedRevision: set.snapshot.revision });
    const ai = await service.action({ action: "save", bucket: "ai", category: "Stage", expectedRevision: set.snapshot.revision });
    expect(ai.item.bucket).toBe("ai");
    expect((await service.action({ action: "list", category: "Stage" })).items.map((item: any) => item.bucket)).toEqual(["my", "ai"]);

    const mirror = await service.action({ action: "createCategory", name: "Mirror", expectedRevision: set.snapshot.revision });
    expect(mirror.categories).toEqual(["Stage", "Mirror"]);
    const moved = await service.action({ action: "setCategory", id: saved.item.id, category: "Mirror", expectedRevision: set.snapshot.revision });
    expect(moved.categories).toEqual(["Stage", "Mirror"]);
    expect((await service.action({ action: "list", bucket: "my", category: "Mirror" })).items[0].id).toBe("shop");
    await service.action({ action: "setCategory", id: saved.item.id, category: "", expectedRevision: set.snapshot.revision });
    expect((await service.action({ action: "list", bucket: "my", category: "" })).items[0].category).toBe("");
  });

  it("uses trusted MCP origin for immutable generation history and keeps repeated recent IDs distinct", async () => {
    const { service } = await makeService();
    const first = await service.action({ action: "setDocument", document: documentFixture(), source: "ai", expectedRevision: 0 });
    expect((await service.action({ action: "list" })).items).toEqual([]);

    const second = await service.action({ action: "setDocument", document: documentFixture("shop", "Shop v2"), expectedRevision: first.snapshot.revision }, { source: "ai" });
    const third = await service.action({ action: "setDocument", document: documentFixture("shop", "Shop v3"), expectedRevision: second.snapshot.revision }, { source: "ai" });
    const ai = await service.action({ action: "list", bucket: "ai" });
    const recent = await service.action({ action: "list", bucket: "recent" });
    expect(ai.items).toHaveLength(1);
    expect(ai.items[0].name).toBe("Shop v3");
    expect(recent.items).toHaveLength(2);
    expect(new Set(recent.items.map((item: any) => item.id)).size).toBe(2);
    expect(recent.items.map((item: any) => item.name).sort()).toEqual(["Shop v2", "Shop v3"]);
    expect(third.snapshot.revision).toBe(3);
  });

  it("rejects AI IDs that collide between short and hashed document IDs", async () => {
    const directory = await import("node:fs/promises").then(({ mkdtemp }) => mkdtemp(path.join(tmpdir(), "buildkit-ui-library-collision-")));
    directories.push(directory);
    const store = new UiLibraryStore(directory);
    const longId = `long-${"x".repeat(90)}`;
    const shortId = createHash("sha256").update(longId).digest("hex");
    const longDocument = documentFixture(longId, "Long document");
    const shortDocument = documentFixture(shortId, "Short document");
    const saved = await store.save(longDocument, { bucket: "ai" });

    await expect(store.save(shortDocument, { bucket: "ai" })).rejects.toThrow(/collision/);
    await expect(store.recordGeneration(shortDocument)).rejects.toThrow(/collision/);
    await expect(store.load(saved.item.id, "ai")).resolves.toMatchObject({ document: { id: longId } });
  });

  it("rejects ambiguous IDs unless the selected bucket is supplied", async () => {
    const { service } = await makeService();
    const my = await service.action({ action: "setDocument", document: documentFixture("ai-shop", "My Shop"), expectedRevision: 0 });
    const saved = await service.action({ action: "save", bucket: "my", expectedRevision: my.snapshot.revision });
    const ai = await service.action({ action: "setDocument", document: documentFixture("shop", "AI Shop"), expectedRevision: my.snapshot.revision }, { source: "ai" });
    expect(saved.item.id).toBe("ai-shop");
    await expect(service.action({ action: "load", id: "ai-shop", expectedRevision: ai.snapshot.revision })).rejects.toThrow(/ambiguous/);
    const loadedMy = await service.action({ action: "load", id: "ai-shop", bucket: "my", expectedRevision: ai.snapshot.revision });
    expect(loadedMy.snapshot.document.id).toBe("ai-shop");
    const loadedAi = await service.action({ action: "load", id: "ai-shop", bucket: "ai", expectedRevision: loadedMy.snapshot.revision });
    expect(loadedAi.snapshot.document.id).toBe("shop");
    await expect(service.action({ action: "setCategory", id: "ai-shop", category: "", expectedRevision: loadedAi.snapshot.revision })).rejects.toThrow(/ambiguous/);
    await expect(service.action({ action: "setCategory", id: "ai-shop", bucket: "ai", category: "", expectedRevision: loadedAi.snapshot.revision })).resolves.toEqual({ categories: [] });
  });

  it("fails stale or invalid mutations before creating library storage", async () => {
    const { directory, service } = await makeService();
    const set = await service.action({ action: "setDocument", document: documentFixture(), expectedRevision: 0 });
    await expect(service.action({ action: "save", name: "Renamed", expectedRevision: set.snapshot.revision - 1 })).rejects.toThrow(/UI changed/);
    await expect(service.action({ action: "save", name: "", expectedRevision: set.snapshot.revision })).rejects.toThrow(/non-empty/);
    await expect(service.action({ action: "load", id: "../outside", expectedRevision: set.snapshot.revision })).rejects.toThrow(/safe lowercase/);
    expect(await exists(path.join(directory, "ui-library"))).toBe(false);
  });

  it("does not apply an MCP generation when history cannot be made durable", async () => {
    const { directory, service } = await makeService();
    await writeFile(path.join(directory, "ui-library"), "blocked", "utf8");
    await expect(service.action({ action: "setDocument", document: documentFixture(), expectedRevision: 0 }, { source: "ai" })).rejects.toThrow();
    await expect(service.action({ action: "state" })).resolves.toMatchObject({ snapshot: { revision: 0, document: null } });
  });

  it("publishes the compiled connection runtime without editor-only connection metadata", async () => {
    const { service, sendCommand } = await makeService();
    const set = await service.action({ action: "setDocument", document: connectedDocument(), expectedRevision: 0 });
    expect(set.snapshot.runtime).toBeDefined();
    await service.action({ action: "publish", expectedRevision: set.snapshot.revision });
    const payload = sendCommand.mock.calls[0][1] as any;
    expect(payload.connections).toBeUndefined();
    expect(payload.initialState).not.toEqual(connectedDocument().initialState);
    expect(payload.bindings.some((binding: any) => binding.nodeId === "to" && binding.property === "visible")).toBe(true);
    expect(payload.interactions.some((interaction: any) => interaction.nodeId === "next" && interaction.actions.some((action: any) => action.key !== undefined))).toBe(true);
  });

  it("guards index filenames and never reads a traversal target", async () => {
    const directory = await import("node:fs/promises").then(({ mkdtemp }) => mkdtemp(path.join(tmpdir(), "buildkit-ui-library-path-")));
    directories.push(directory);
    const workbenchDirectory = path.join(directory, "workbench");
    const libraryDirectory = path.join(workbenchDirectory, "ui-library");
    await mkdir(libraryDirectory, { recursive: true });
    await writeFile(path.join(directory, "escape.json"), JSON.stringify(documentFixture("escape", "Escape")), "utf8");
    await writeFile(path.join(libraryDirectory, "index.json"), JSON.stringify({
      version: 1,
      entries: [{ id: "escape", name: "Escape", bucket: "my", category: "", updatedAt: new Date().toISOString(), documentId: "escape", file: "../../escape.json" }],
    }), "utf8");
    const store = new UiLibraryStore(workbenchDirectory);
    expect(await store.list()).toEqual([]);
    await expect(store.load("../escape")).rejects.toThrow(/safe lowercase/);
  });

  it("fails closed on malformed image-cache paths and byte-hash corruption", async () => {
    const directory = await import("node:fs/promises").then(({ mkdtemp }) => mkdtemp(path.join(tmpdir(), "buildkit-ui-image-cache-")));
    directories.push(directory);
    const imageDirectory = path.join(directory, "ui-library", "images");
    await mkdir(imageDirectory, { recursive: true });
    const id = imageHash();
    const entry = { id, name: "hero.png", mimeType: "image/png", bytes: Buffer.from(IMAGE_DATA, "base64").byteLength, file: `${id}.json` };
    await writeFile(path.join(imageDirectory, "index.json"), JSON.stringify({ version: 1, entries: [{ ...entry, file: "../escape.json" }] }), "utf8");
    const store = new UiLibraryStore(directory);
    await expect(store.listImages()).rejects.toThrow(/filename/);

    await writeFile(path.join(imageDirectory, "index.json"), JSON.stringify({ version: 1, entries: [entry] }), "utf8");
    await writeFile(path.join(imageDirectory, `${id}.json`), JSON.stringify({ id, name: "hero.png", mimeType: "image/png", dataBase64: IMAGE_DATA.slice(0, -4) + "AAAA" }), "utf8");
    await expect(store.listImages()).rejects.toThrow(/hash|invalid/);
  });
});
