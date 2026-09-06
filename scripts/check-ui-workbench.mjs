import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const { createUiWorkbench, parseUiDocument } = await import("../dist/ui-workbench.js");
const directory = await mkdtemp(path.join(os.tmpdir(), "buildkit-ui-check-"));
const source = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
const document = {
  version: 1,
  id: "inventory",
  name: "Inventory",
  root: {
    id: "root-panel",
    type: "panel",
    scroll: true,
    image: "image:hero",
    children: [
      { id: "buy", type: "button", text: "Buy" },
      { id: "search", type: "input" },
      { id: "progress", type: "bar", value: 0 },
    ],
  },
  initialState: { enabled: false, count: 0, query: "", progress: 0 },
  interactions: [
    {
      nodeId: "buy",
      event: "click",
      actions: [{ type: "toggle", key: "enabled" }, { type: "increment", key: "count" }, { type: "increment", key: "progress" }],
    },
    { nodeId: "search", event: "input", actions: [{ type: "set", key: "query", value: "$input" }] },
  ],
  bindings: [
    { nodeId: "progress", property: "value", key: "progress" },
    { nodeId: "search", property: "value", key: "query" },
  ],
  images: [{ id: "hero", name: "Hero", mimeType: "image/png", dataBase64: source }],
};

try {
  const parsed = parseUiDocument(document);
  assert.equal(parsed.root.scroll, true);
  const workbench = createUiWorkbench(directory);
  assert.equal(workbench.get().revision, 0);
  workbench.setDocument(parsed, 0);
  workbench.interact({ nodeId: "buy", event: "click", expectedRevision: 1 });
  workbench.interact({ nodeId: "search", event: "input", value: "sword", expectedRevision: 2 });
  assert.deepEqual(workbench.get().state, { enabled: true, count: 1, query: "sword", progress: 1 });
  assert.throws(() => workbench.interact({ nodeId: "buy", event: "click", expectedRevision: 1 }), /revision mismatch/);

  const exported = workbench.exportDocument(true);
  assert.deepEqual(exported.previewState, workbench.get().state);
  exported.images[0].dataBase64 = "changed";
  assert.equal(workbench.exportDocument(true).images[0].dataBase64, source);
  await workbench.save(undefined, true);
  const saved = JSON.parse(await readFile(path.join(directory, "inventory.json"), "utf8"));
  assert.equal(saved.previewState.query, "sword");
  assert.equal(saved.images[0].dataBase64, source);

  const loaded = createUiWorkbench(directory);
  await loaded.load("inventory");
  assert.equal(loaded.get().state.query, "sword");
  assert.throws(() => parseUiDocument({ ...document, initialState: JSON.parse('{"__proto__":true}') }), /prototype key/);
  console.log("ui-workbench check passed");
} finally {
  await rm(directory, { recursive: true, force: true });
}
