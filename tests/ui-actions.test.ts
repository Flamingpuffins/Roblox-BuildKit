import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createUiWorkbench, type UiDocument } from "../src/ui-workbench.js";
import { listElementActionLinks, removeElementAction, upsertElementAction } from "../viewer/ui-actions.js";

const directories: string[] = [];

function documentFixture(): UiDocument {
  return {
    version: 1,
    id: "actions",
    name: "Action Links",
    theme: "noir",
    root: {
      id: "root",
      type: "panel",
      children: [
        { id: "run", type: "button", text: "Run" },
        { id: "status", type: "label", text: "Ready" },
        { id: "secret", type: "label", text: "Secret" },
        { id: "progress", type: "bar", value: 0 },
        { id: "search", type: "input", placeholder: "Search" },
      ],
    },
    initialState: { status: "Ready", secretVisible: true, progress: 0, query: "" },
    interactions: [],
    bindings: [
      { nodeId: "status", property: "text", key: "status" },
      { nodeId: "secret", property: "visible", key: "secretVisible" },
      { nodeId: "search", property: "value", key: "query" },
    ],
    images: [],
  };
}

function unboundDocument(): UiDocument {
  const document = documentFixture();
  document.initialState = {};
  document.bindings = [];
  return document;
}

afterEach(async () => {
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

describe("viewer UI action helpers", () => {
  it("wires text and visibility actions that execute through the workbench", async () => {
    let document = documentFixture();
    document = upsertElementAction(document, {
      sourceId: "run",
      event: "click",
      targetId: "status",
      property: "text",
      type: "set",
      value: "Done",
    });
    document = upsertElementAction(document, {
      sourceId: "run",
      event: "click",
      targetId: "secret",
      property: "visible",
      type: "toggle",
    });

    expect(listElementActionLinks(document)).toEqual([
      { sourceId: "run", event: "click", actionIndex: 0, key: "status", targetId: "status", property: "text", type: "set", value: "Done" },
      { sourceId: "run", event: "click", actionIndex: 1, key: "secretVisible", targetId: "secret", property: "visible", type: "toggle" },
    ]);

    const directory = await mkdtemp(path.join(tmpdir(), "ui-actions-"));
    directories.push(directory);
    const workbench = createUiWorkbench(directory);
    const loaded = workbench.setDocument(document, 0);
    const clicked = workbench.interact({ nodeId: "run", event: "click", expectedRevision: loaded.revision });
    expect(clicked.state).toMatchObject({ status: "Done", secretVisible: false });
  });

  it("allocates property-seeded bindings from authored node values", () => {
    let document = unboundDocument();
    document = upsertElementAction(document, {
      sourceId: "run",
      event: "click",
      targetId: "status",
      property: "text",
      type: "set",
      value: "Changed",
    });
    document = upsertElementAction(document, {
      sourceId: "run",
      event: "click",
      targetId: "secret",
      property: "visible",
      type: "toggle",
    });
    document = upsertElementAction(document, {
      sourceId: "run",
      event: "click",
      targetId: "progress",
      property: "value",
      type: "increment",
      value: 2,
    });

    expect(document.initialState).toMatchObject({ text: "Ready", visible: true, value: 0 });
    expect(document.bindings).toEqual([
      { nodeId: "status", property: "text", key: "text" },
      { nodeId: "secret", property: "visible", key: "visible" },
      { nodeId: "progress", property: "value", key: "value" },
    ]);
    expect(listElementActionLinks(document).map(({ key, targetId, property }) => ({ key, targetId, property }))).toEqual([
      { key: "text", targetId: "status", property: "text" },
      { key: "visible", targetId: "secret", property: "visible" },
      { key: "value", targetId: "progress", property: "value" },
    ]);
  });

  it("lists every fanout target and removes only the selected source action", () => {
    const document = documentFixture();
    document.initialState.mirror = "Ready";
    document.root.children!.push({ id: "mirror", type: "label", text: "Ready" });
    document.bindings = document.bindings.filter((binding) => !(binding.nodeId === "status" && binding.property === "text"));
    document.bindings.push(
      { nodeId: "status", property: "text", key: "mirror" },
      { nodeId: "mirror", property: "text", key: "mirror" },
    );
    document.interactions.push({ nodeId: "run", event: "click", actions: [{ type: "set", key: "mirror", value: "Done" }] });

    expect(listElementActionLinks(document)).toEqual([
      { sourceId: "run", event: "click", actionIndex: 0, key: "mirror", targetId: "status", property: "text", type: "set", value: "Done" },
      { sourceId: "run", event: "click", actionIndex: 0, key: "mirror", targetId: "mirror", property: "text", type: "set", value: "Done" },
    ]);
    const fanout = listElementActionLinks(document);
    expect(fanout.map((link) => link.targetId)).toEqual(["status", "mirror"]);

    const next = removeElementAction(document, { sourceId: "run", event: "click", actionIndex: 0 });
    expect(next.interactions).toEqual([]);
    expect(next.bindings).toEqual(document.bindings);
    expect(next.initialState).toEqual(document.initialState);
    expect(document.interactions).toHaveLength(1);
  });

  it("preserves shared label and bar bindings while guarding bar constraints", () => {
    const document = documentFixture();
    document.initialState.shared = 0;
    document.bindings = document.bindings.filter((binding) => !(binding.nodeId === "status" && binding.property === "text"));
    document.bindings.push(
      { nodeId: "status", property: "text", key: "shared" },
      { nodeId: "progress", property: "value", key: "shared" },
    );
    document.interactions.push({ nodeId: "run", event: "click", actions: [{ type: "increment", key: "shared" }] });
    expect(listElementActionLinks(document).map(({ targetId, property }) => ({ targetId, property }))).toEqual([
      { targetId: "status", property: "text" },
      { targetId: "progress", property: "value" },
    ]);

    const before = structuredClone(document);
    expect(() => upsertElementAction(document, {
      sourceId: "run",
      event: "click",
      targetId: "progress",
      property: "value",
      type: "set",
      value: "not numeric",
      actionIndex: 0,
    })).toThrow(/numeric/);
    expect(() => upsertElementAction(document, {
      sourceId: "run",
      event: "click",
      targetId: "progress",
      property: "value",
      type: "toggle",
      actionIndex: 0,
    })).toThrow(/toggled/);
    expect(document).toEqual(before);
  });

  it("keeps canonical numeric text actions editable without losing their binding", async () => {
    const document: UiDocument = {
      version: 1,
      id: "counter",
      name: "Counter",
      root: {
        id: "root",
        type: "panel",
        children: [
          { id: "counter-button", type: "button", text: "Add" },
          { id: "counter-label", type: "label", text: "0" },
        ],
      },
      initialState: { counter: 0 },
      interactions: [{ nodeId: "counter-button", event: "click", actions: [{ type: "increment", key: "counter" }] }],
      bindings: [{ nodeId: "counter-label", property: "text", key: "counter" }],
      images: [],
    };
    expect(listElementActionLinks(document)).toEqual([
      { sourceId: "counter-button", event: "click", actionIndex: 0, key: "counter", targetId: "counter-label", property: "text", type: "increment" },
    ]);

    const edited = upsertElementAction(document, {
      sourceId: "counter-button",
      event: "click",
      targetId: "counter-label",
      property: "text",
      type: "increment",
      value: 2,
      actionIndex: 0,
    });
    expect(edited.initialState).toEqual({ counter: 0 });
    expect(edited.bindings).toEqual(document.bindings);
    expect(edited.interactions[0].actions).toEqual([{ type: "increment", key: "counter", value: 2 }]);

    const directory = await mkdtemp(path.join(tmpdir(), "ui-actions-counter-"));
    directories.push(directory);
    const workbench = createUiWorkbench(directory);
    const loaded = workbench.setDocument(edited, 0);
    expect(workbench.interact({ nodeId: "counter-button", event: "click", expectedRevision: loaded.revision }).state.counter).toBe(2);

    const removed = removeElementAction(edited, { sourceId: "counter-button", event: "click", actionIndex: 0 });
    expect(removed.interactions).toEqual([]);
    expect(removed.bindings).toEqual(document.bindings);
    expect(removed.initialState).toEqual(document.initialState);
  });

  it("supports reserved input values only on string input actions", async () => {
    let document = documentFixture();
    document = upsertElementAction(document, {
      sourceId: "search",
      event: "input",
      targetId: "status",
      property: "text",
      type: "set",
      value: "$input",
    });
    const directory = await mkdtemp(path.join(tmpdir(), "ui-actions-input-"));
    directories.push(directory);
    const workbench = createUiWorkbench(directory);
    const loaded = workbench.setDocument(document, 0);
    const typed = workbench.interact({ nodeId: "search", event: "input", value: "Sword", expectedRevision: loaded.revision });
    expect(typed.state.status).toBe("Sword");
  });

  it("rejects incompatible or stale edits without mutating the input document", () => {
    const document = documentFixture();
    const before = structuredClone(document);
    expect(() => upsertElementAction(document, {
      sourceId: "run",
      event: "click",
      targetId: "status",
      property: "text",
      type: "set",
      value: "$input",
    })).toThrow(/input event/);
    expect(() => upsertElementAction(document, {
      sourceId: "run",
      event: "click",
      targetId: "secret",
      property: "visible",
      type: "set",
      value: "no",
    })).toThrow(/boolean/);
    expect(() => upsertElementAction(document, {
      sourceId: "run",
      event: "click",
      targetId: "status",
      property: "text",
      type: "set",
      value: "ok",
      actionIndex: 0,
    })).toThrow(/actionIndex/);
    expect(() => removeElementAction(document, { sourceId: "run", event: "click", actionIndex: 0 })).toThrow(/interaction/);
    expect(document).toEqual(before);
  });
});
