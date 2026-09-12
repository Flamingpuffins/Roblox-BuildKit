import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createUiWorkbench, parseUiDocument, type UiDocument } from "../src/ui-workbench.js";

const directories: string[] = [];
const PNG_1X1 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";

function documentFixture(): UiDocument {
  return {
    version: 1,
    id: "inventory",
    name: "Inventory",
    theme: "noir",
    root: {
      id: "root-panel",
      type: "panel",
      scroll: true,
      image: "image:hero",
      children: [
        { id: "title", type: "label", text: "Coins" },
        { id: "buy", type: "button", text: "Buy" },
        { id: "search", type: "input", placeholder: "Search" },
        { id: "progress", type: "bar", value: 0 },
      ],
    },
    initialState: { title: "Coins", visible: true, count: 0, enabled: false, query: "", progress: 0 },
    interactions: [
      {
        nodeId: "buy",
        event: "click",
        actions: [
          { type: "toggle", key: "enabled" },
          { type: "increment", key: "count" },
          { type: "increment", key: "progress" },
        ],
      },
      { nodeId: "search", event: "input", actions: [{ type: "set", key: "query", value: "$input" }] },
    ],
    bindings: [
      { nodeId: "title", property: "text", key: "title" },
      { nodeId: "root-panel", property: "visible", key: "visible" },
      { nodeId: "search", property: "value", key: "query" },
      { nodeId: "progress", property: "value", key: "progress" },
    ],
    images: [{ id: "hero", name: "Hero", mimeType: "image/png", dataBase64: PNG_1X1 }],
  };
}

afterEach(async () => {
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

describe("UI workbench documents", () => {
  it("requires stable explicit node ids, preserves root scrolling, and rejects leaked fields", () => {
    const parsed = parseUiDocument(documentFixture());
    expect(parsed.root.id).toBe("root-panel");
    expect(parsed.root.children?.[0].id).toBe("title");
    expect(parsed.root.scroll).toBe(true);
    expect(() => parseUiDocument({ ...documentFixture(), root: { type: "panel", scroll: true } })).toThrow(/id is required/);
    expect(() => parseUiDocument({ ...documentFixture(), root: { id: "bad-label", type: "label", scroll: true } })).toThrow(/scroll/);
    expect(() => parseUiDocument({ ...documentFixture(), root: { id: "bad-label", type: "label", children: [] } })).toThrow(/children.*only valid/);
    expect(() => parseUiDocument({ ...documentFixture(), root: { ...documentFixture().root, credentials: "nope" } })).toThrow(/unknown field/);
  });

  it("retains a validated per-node font and rejects unsupported names", () => {
    const document = documentFixture();
    document.root.children![0].font = "RobotoMono";
    expect(parseUiDocument(document).root.children?.[0].font).toBe("RobotoMono");
    expect(() => parseUiDocument({
      ...documentFixture(),
      root: { ...documentFixture().root, font: "Montserrat" as any },
    })).toThrow(/font/);
    expect(() => parseUiDocument({
      ...documentFixture(),
      root: { ...documentFixture().root, font: 7 as any },
    })).toThrow(/font/);
  });

  it("validates two-stop gradients, explicit theme disable, and native target gates", () => {
    const document = documentFixture();
    const label = document.root.children![0];
    const button = document.root.children![1];
    label.gradient = { colors: [[12, 34, 56], [210, 220, 230]], rotation: 270 };
    button.gradient = false;
    const parsed = parseUiDocument(document);
    expect(parsed.root.children?.[0].gradient).toEqual({ colors: [[12, 34, 56], [210, 220, 230]], rotation: 270 });
    expect(parsed.root.children?.[1].gradient).toBe(false);

    const input = documentFixture();
    input.root.children![2].gradient = { colors: [[0, 0, 0], [255, 255, 255]], rotation: 0 };
    expect(() => parseUiDocument(input)).toThrow(/supported only/);

    const scrollContainer = documentFixture();
    scrollContainer.root.gradient = false;
    expect(() => parseUiDocument(scrollContainer)).toThrow(/supported only/);

    const malformed = documentFixture();
    malformed.root.children![0].gradient = { colors: [[0, 0, 0], [255, 255, 255]], rotation: 361 };
    expect(() => parseUiDocument(malformed)).toThrow(/rotation/);
  });

  it("accepts manualLayout only on panel/list/grid containers and preserves authored geometry", () => {
    const document = documentFixture();
    document.root.scroll = false;
    document.root.manualLayout = true;
    document.root.fill = "vertical";
    document.root.title = "Inventory";
    document.root.padding = 24;
    document.root.children![0].position = "24,48";
    document.root.children![0].size = "180,32";
    const parsed = parseUiDocument(document);
    expect(parsed.root).toMatchObject({ manualLayout: true, fill: "vertical", title: "Inventory", padding: 24 });
    expect(parsed.root.children?.[0]).toMatchObject({ position: "24,48", size: "180,32" });

    const label = documentFixture();
    label.root.children![0].manualLayout = true;
    expect(() => parseUiDocument(label)).toThrow(/manualLayout/);
    const input = documentFixture();
    input.root.children![2].manualLayout = false;
    expect(() => parseUiDocument(input)).toThrow(/manualLayout/);
  });

  it("keeps alignment and padding bounds strict", () => {
    const document = documentFixture();
    document.root.children![0].align = "center";
    document.root.padding = 1_000;
    expect(parseUiDocument(document).root).toMatchObject({ padding: 1_000 });

    const badAlign = documentFixture();
    badAlign.root.children![0].align = "justify";
    expect(() => parseUiDocument(badAlign)).toThrow(/align/);

    const badPadding = documentFixture();
    badPadding.root.padding = 1_001;
    expect(() => parseUiDocument(badPadding)).toThrow(/padding/);
  });

  it("simulates toggle, increment, input, stale revisions, and defensive snapshots", () => {
    const workbench = createUiWorkbench();
    expect(workbench.get()).toEqual({
      revision: 0,
      document: null,
      state: {},
      history: { entries: [], index: -1, canUndo: false, canRedo: false },
    });
    const initial = workbench.setDocument(documentFixture(), 0);
    expect(initial.revision).toBe(1);
    const copy = workbench.get();
    copy.state.count = 99;
    copy.document!.root.children![0].text = "mutated";
    expect(workbench.get().state.count).toBe(0);
    expect(workbench.get().document!.root.children![0].text).toBe("Coins");

    const clicked = workbench.interact({ nodeId: "buy", event: "click", expectedRevision: 1 });
    expect(clicked.state).toMatchObject({ enabled: true, count: 1, progress: 1 });
    const typed = workbench.interact({ nodeId: "search", event: "input", value: "sword", expectedRevision: 2 });
    expect(typed.state.query).toBe("sword");
    expect(() => workbench.interact({ nodeId: "buy", event: "click", expectedRevision: 1 })).toThrow(/revision mismatch/);
    expect(workbench.get().revision).toBe(3);
    expect(() => workbench.setState({ ...typed.state, visible: "yes" }, 3)).toThrow(/visible/);
  });

  it("keeps bounded document history, clears redo branches, and restores a clean runtime", () => {
    const workbench = createUiWorkbench();
    const initial = documentFixture();
    const loaded = workbench.setDocument(initial, 0, "Loaded");
    const noOp = workbench.setDocument(structuredClone(initial), loaded.revision, "Ignored no-op");
    expect(noOp.history).toEqual(loaded.history);

    let current = noOp;
    for (let index = 0; index < 55; index += 1) {
      const next = structuredClone(current.document!);
      next.name = `Inventory ${index}`;
      current = workbench.setDocument(next, current.revision, `Edit ${index}`);
    }
    expect(current.history.entries).toHaveLength(50);
    expect(current.history.entries[0]).toEqual({ index: 6, label: "Edit 5" });

    const undone = workbench.undo(current.revision);
    expect(undone.history.canRedo).toBe(true);
    const branch = structuredClone(undone.document!);
    branch.name = "Branched edit";
    const branched = workbench.setDocument(branch, undone.revision, "Branch edit");
    expect(branched.history.canRedo).toBe(false);
    expect(branched.history.entries.some((entry) => entry.label === "Edit 54")).toBe(false);
    const beforeFailedEdit = workbench.get();
    const invalid = structuredClone(beforeFailedEdit.document!);
    (invalid.root as Record<string, unknown>).credentials = "nope";
    expect(() => workbench.setDocument(invalid, beforeFailedEdit.revision, "Failed edit")).toThrow(/unknown field/);
    expect(workbench.get()).toEqual(beforeFailedEdit);

    const beforeConflict = workbench.get();
    expect(() => workbench.undo(beforeConflict.revision - 1)).toThrow(/revision mismatch/);
    expect(workbench.get()).toEqual(beforeConflict);

    const restoredWorkbench = createUiWorkbench();
    const restoredInitial = restoredWorkbench.setDocument(documentFixture(), 0, "Initial");
    const changedDocument = structuredClone(restoredInitial.document!);
    changedDocument.name = "Changed";
    const changed = restoredWorkbench.setDocument(changedDocument, restoredInitial.revision, "Inspector updated");
    const preview = restoredWorkbench.setState({ ...restoredInitial.state, title: "Sword" }, changed.revision);
    const baselineIndex = changed.history.entries[0].index;
    const restored = restoredWorkbench.restoreHistory(baselineIndex, preview.revision);
    expect(restored.document).toEqual(restoredInitial.document);
    expect(restored.state).toEqual(restoredInitial.state);
    expect(restored.history).toMatchObject({ index: baselineIndex, canUndo: false, canRedo: true });

    const beforeInvalid = restoredWorkbench.get();
    expect(() => restoredWorkbench.restoreHistory(999_999, beforeInvalid.revision)).toThrow(/not found/);
    expect(restoredWorkbench.get()).toEqual(beforeInvalid);
    expect(() => restoredWorkbench.redo(beforeInvalid.revision - 1)).toThrow(/revision mismatch/);
    expect(restoredWorkbench.get()).toEqual(beforeInvalid);
  });

  it("defers hidden-node interaction checks until runtime and lets visible bindings override node visibility", () => {
    const document = documentFixture();
    document.initialState.panelVisible = false;
    document.initialState.hiddenCount = 0;
    document.root.children!.push({
      id: "hidden-panel",
      type: "panel",
      visible: false,
      children: [{ id: "hidden-buy", type: "button", text: "Hidden buy" }],
    });
    document.bindings.push({ nodeId: "hidden-panel", property: "visible", key: "panelVisible" });
    document.interactions.push({ nodeId: "hidden-buy", event: "click", actions: [{ type: "increment", key: "hiddenCount" }] });
    document.interactions.find((interaction) => interaction.nodeId === "buy")!.actions.push({ type: "set", key: "panelVisible", value: true });

    const workbench = createUiWorkbench();
    workbench.setDocument(document);
    expect(() => workbench.interact({ nodeId: "hidden-buy", event: "click" })).toThrow(/not visible/);
    const shown = workbench.interact({ nodeId: "buy", event: "click" });
    expect(shown.state.panelVisible).toBe(true);
    expect(workbench.interact({ nodeId: "hidden-buy", event: "click" }).state.hiddenCount).toBe(1);
  });

  it("rejects $input outside string set actions and keeps overflowing interactions atomic", () => {
    const incrementInput = documentFixture();
    incrementInput.interactions = [{ nodeId: "buy", event: "click", actions: [{ type: "increment", key: "count", value: "$input" }] }];
    expect(() => parseUiDocument(incrementInput)).toThrow(/\$input/);

    const numericInput = documentFixture();
    numericInput.interactions = [{ nodeId: "search", event: "input", actions: [{ type: "set", key: "count", value: "$input" }] }];
    expect(() => parseUiDocument(numericInput)).toThrow(/\$input/);

    const overflowing = documentFixture();
    overflowing.interactions = [{
      nodeId: "buy",
      event: "click",
      actions: [
        { type: "set", key: "count", value: Number.MAX_VALUE },
        { type: "increment", key: "count", value: Number.MAX_VALUE },
      ],
    }];
    const workbench = createUiWorkbench();
    workbench.setDocument(overflowing);
    expect(() => workbench.interact({ nodeId: "buy", event: "click", expectedRevision: 1 })).toThrow(/overflowed/);
    expect(workbench.get()).toMatchObject({ revision: 1, state: overflowing.initialState });
  });

  it("normalizes supported dimensions and accepts positive 20-digit asset ids as strings", () => {
    const document = documentFixture();
    const assetId = "12345678901234567890";
    document.root.size = " 125% , auto ";
    document.root.position = " -20 , 10 ";
    document.root.offset = " -2.5 , 3 ";
    document.images[0].assetId = assetId;
    document.root.children!.push({ id: "long-icon", type: "icon", image: `rbxassetid://${assetId}` });

    const parsed = parseUiDocument(document);
    expect(parsed.root.size).toBe("125%,auto");
    expect(parsed.root.position).toBe("-20,10");
    expect(parsed.root.offset).toBe("-2.5,3");
    expect(parsed.images[0].assetId).toBe(assetId);
    expect(parsed.root.children?.at(-1)?.image).toBe(`rbxassetid://${assetId}`);

    expect(() => parseUiDocument({ ...documentFixture(), root: { ...documentFixture().root, size: "-1,20" } })).toThrow(/non-negative/);
    expect(() => parseUiDocument({ ...documentFixture(), root: { ...documentFixture().root, size: "10001,20" } })).toThrow(/10000/);
    expect(() => parseUiDocument({ ...documentFixture(), root: { ...documentFixture().root, position: "auto,0" } })).toThrow(/invalid dimension/);
  });

  it("round-trips an image-inclusive bundle and only saves preview state explicitly", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "buildkit-ui-workbench-"));
    directories.push(directory);
    const workbench = createUiWorkbench(directory);
    workbench.setDocument(documentFixture());
    workbench.interact({ nodeId: "buy", event: "click" });
    const exported = workbench.exportDocument(true);
    exported.images[0].dataBase64 = "changed";
    expect(workbench.exportDocument(true).images[0].dataBase64).toBe(PNG_1X1);
    await workbench.save(undefined, true);
    const saved = JSON.parse(await readFile(path.join(directory, "inventory.json"), "utf8"));
    expect(saved.previewState.count).toBe(1);
    expect(saved.images[0].dataBase64).toBe(PNG_1X1);

    const loaded = createUiWorkbench(directory);
    const snapshot = await loaded.load(" inventory ");
    expect(snapshot.state.count).toBe(1);
    expect(snapshot.document?.images[0].dataBase64).toBe(saved.images[0].dataBase64);
    await loaded.reset();
    await loaded.save();
    const initialOnly = JSON.parse(await readFile(path.join(directory, "inventory.json"), "utf8"));
    expect(initialOnly.previewState).toBeUndefined();
    expect(await loaded.list()).toEqual([{ id: "inventory", name: "Inventory" }]);
  });

  it("rejects prototype keys, unknown theme tokens, and incompatible bindings", () => {
    const state = Object.create(null) as Record<string, unknown>;
    Object.defineProperty(state, "__proto__", { value: true, enumerable: true });
    expect(() => parseUiDocument({ ...documentFixture(), initialState: state })).toThrow(/prototype key/);
    expect(() => parseUiDocument({ ...documentFixture(), theme: { palette: { credentials: [1, 2, 3] } } })).toThrow(/unknown token/);
    expect(() => parseUiDocument({
      ...documentFixture(),
      bindings: [{ nodeId: "root-panel", property: "visible", key: "count" }],
    })).toThrow(/boolean/);
  });
});
