import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  compileUiRuntime,
  createUiWorkbench,
  parseUiDocument,
  UI_WORKBENCH_LIMITS,
  type UiDocument,
} from "../src/ui-workbench.js";

const directories: string[] = [];

function documentFixture(): UiDocument {
  return {
    version: 1,
    id: "panels",
    name: "Panels",
    root: {
      id: "root",
      type: "panel",
      children: [
        { id: "shop", type: "panel", children: [{ id: "more", type: "button", text: "More" }] },
        { id: "details", type: "panel", visible: false, children: [{ id: "back", type: "button", text: "Back" }] },
        { id: "other", type: "panel", children: [{ id: "other-button", type: "button", text: "Other" }] },
      ],
    },
    initialState: { count: 0, backCount: 0 },
    interactions: [
      { nodeId: "more", event: "click", actions: [{ type: "increment", key: "count" }] },
      { nodeId: "back", event: "click", actions: [{ type: "increment", key: "backCount" }] },
    ],
    bindings: [],
    images: [],
    connections: [
      { id: "open-details", fromPanelId: "shop", toPanelId: "details", triggerNodeId: "more", hideStartingPanel: true },
      { id: "close-details", fromPanelId: "details", toPanelId: "shop", triggerNodeId: "back", hideStartingPanel: true },
    ],
  };
}

function fanoutDocument(): UiDocument {
  const document = documentFixture();
  document.root.children![2].visible = false;
  document.connections = [
    { id: "open-details", fromPanelId: "shop", toPanelId: "details", triggerNodeId: "more", hideStartingPanel: false },
    { id: "open-other", fromPanelId: "shop", toPanelId: "other", triggerNodeId: "more", hideStartingPanel: true },
  ];
  return document;
}

afterEach(async () => {
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

describe("UI panel connections", () => {
  it("compiles two-way panel visibility, preserves authored actions, and guards hidden triggers at runtime", () => {
    const document = documentFixture();
    const original = structuredClone(document);
    const compiled = compileUiRuntime(document);

    expect(document).toEqual(original);
    expect(compiled.initialState).toMatchObject({
      count: 0,
      backCount: 0,
      __ui_panel_visible_shop: true,
      __ui_panel_visible_details: false,
    });
    expect(compiled.bindings).toEqual(expect.arrayContaining([
      { nodeId: "shop", property: "visible", key: "__ui_panel_visible_shop" },
      { nodeId: "details", property: "visible", key: "__ui_panel_visible_details" },
    ]));
    expect(compiled.interactions.find((interaction) => interaction.nodeId === "more")?.actions).toEqual([
      { type: "increment", key: "count" },
      { type: "set", key: "__ui_panel_visible_shop", value: false },
      { type: "set", key: "__ui_panel_visible_details", value: true },
    ]);

    const workbench = createUiWorkbench();
    const initial = workbench.setDocument(document);
    expect(initial.runtime).toEqual(compiled);
    expect(initial.document?.initialState).toEqual(document.initialState);
    expect(initial.document?.interactions).toEqual(document.interactions);
    expect(() => workbench.interact({ nodeId: "back", event: "click", expectedRevision: initial.revision })).toThrow(/not visible/);
    expect(workbench.get().revision).toBe(initial.revision);

    const opened = workbench.interact({ nodeId: "more", event: "click", expectedRevision: initial.revision });
    expect(opened.state).toMatchObject({
      count: 1,
      __ui_panel_visible_shop: false,
      __ui_panel_visible_details: true,
    });
    const closed = workbench.interact({ nodeId: "back", event: "click", expectedRevision: opened.revision });
    expect(closed.state).toMatchObject({
      backCount: 1,
      __ui_panel_visible_shop: true,
      __ui_panel_visible_details: false,
    });

    const nonHiding = documentFixture();
    nonHiding.connections = [{ ...nonHiding.connections![0], hideStartingPanel: false }];
    const nonHidingWorkbench = createUiWorkbench();
    const nonHidingInitial = nonHidingWorkbench.setDocument(nonHiding);
    const nonHidingOpened = nonHidingWorkbench.interact({ nodeId: "more", event: "click", expectedRevision: nonHidingInitial.revision });
    expect(nonHidingOpened.state).toMatchObject({
      __ui_panel_visible_shop: true,
      __ui_panel_visible_details: true,
    });
  });

  it("fans one trigger out to multiple destinations with grouped visibility actions", () => {
    const document = fanoutDocument();
    const runtime = compileUiRuntime(document);
    expect(runtime.interactions.find((interaction) => interaction.nodeId === "more")?.actions).toEqual([
      { type: "increment", key: "count" },
      { type: "set", key: "__ui_panel_visible_shop", value: false },
      { type: "set", key: "__ui_panel_visible_details", value: true },
      { type: "set", key: "__ui_panel_visible_other", value: true },
    ]);

    const workbench = createUiWorkbench();
    const initial = workbench.setDocument(document);
    const opened = workbench.interact({ nodeId: "more", event: "click", expectedRevision: initial.revision });
    expect(opened.state).toMatchObject({
      count: 1,
      __ui_panel_visible_shop: false,
      __ui_panel_visible_details: true,
      __ui_panel_visible_other: true,
    });
  });

  it("hides the current panel along each A-to-B-to-C edge without changing the serialized key", () => {
    const document: UiDocument = {
      version: 1,
      id: "chain",
      name: "Chain",
      root: {
        id: "root",
        type: "panel",
        children: [
          { id: "a", type: "panel", children: [{ id: "to-b", type: "button", text: "B" }] },
          { id: "b", type: "panel", visible: false, children: [{ id: "to-c", type: "button", text: "C" }] },
          { id: "c", type: "panel", visible: false, children: [{ id: "done", type: "label", text: "Done" }] },
        ],
      },
      initialState: {},
      interactions: [],
      bindings: [],
      images: [],
      connections: [
        { id: "a-to-b", fromPanelId: "a", toPanelId: "b", triggerNodeId: "to-b", hideStartingPanel: true },
        { id: "b-to-c", fromPanelId: "b", toPanelId: "c", triggerNodeId: "to-c", hideStartingPanel: true },
      ],
    };

    expect(parseUiDocument(document).connections).toEqual(document.connections);
    const workbench = createUiWorkbench();
    const initial = workbench.setDocument(document);
    const openedB = workbench.interact({ nodeId: "to-b", event: "click", expectedRevision: initial.revision });
    expect(openedB.state).toMatchObject({
      __ui_panel_visible_a: false,
      __ui_panel_visible_b: true,
      __ui_panel_visible_c: false,
    });
    const openedC = workbench.interact({ nodeId: "to-c", event: "click", expectedRevision: openedB.revision });
    expect(openedC.state).toMatchObject({
      __ui_panel_visible_a: false,
      __ui_panel_visible_b: false,
      __ui_panel_visible_c: true,
    });
  });

  it("keeps the remaining fanout edge working after one edge is deleted", () => {
    const document = fanoutDocument();
    const workbench = createUiWorkbench();
    const initial = workbench.setDocument(document);
    const withoutFirstEdge = structuredClone(document);
    withoutFirstEdge.connections = [withoutFirstEdge.connections![1]];
    const changed = workbench.setDocument(withoutFirstEdge, initial.revision);
    const opened = workbench.interact({ nodeId: "more", event: "click", expectedRevision: changed.revision });

    expect(opened.state).toMatchObject({ count: 1, __ui_panel_visible_shop: false, __ui_panel_visible_other: true });
    expect(opened.state.__ui_panel_visible_details).toBeUndefined();
  });

  it("round-trips compiled preview state without persisting generated fields and removes it when an edge is deleted", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "buildkit-ui-connections-"));
    directories.push(directory);
    const workbench = createUiWorkbench(directory);
    const document = fanoutDocument();
    const initial = workbench.setDocument(document);
    const opened = workbench.interact({ nodeId: "more", event: "click", expectedRevision: initial.revision });
    const exported = workbench.exportDocument(true);

    expect(exported.connections).toEqual(document.connections);
    expect(exported.initialState.__ui_panel_visible_shop).toBeUndefined();
    expect(exported.previewState?.__ui_panel_visible_shop).toBe(false);
    expect(exported.previewState?.__ui_panel_visible_details).toBe(true);
    expect(exported.previewState?.__ui_panel_visible_other).toBe(true);
    expect(parseUiDocument(exported).connections).toEqual(document.connections);
    expect(parseUiDocument(exported).initialState).toEqual(documentFixture().initialState);

    await workbench.save(undefined, true);
    const saved = JSON.parse(await readFile(path.join(directory, "panels.json"), "utf8"));
    expect(saved.initialState.__ui_panel_visible_shop).toBeUndefined();
    expect(saved.previewState.__ui_panel_visible_details).toBe(true);

    const loaded = createUiWorkbench(directory);
    const restored = await loaded.load("panels");
    expect(restored.state).toEqual(exported.previewState);
    expect(restored.runtime).toEqual(compileUiRuntime(document));

    const withoutEdge = structuredClone(document);
    withoutEdge.connections = [];
    const deleted = loaded.setDocument(withoutEdge, restored.revision);
    expect(deleted.state).toEqual(withoutEdge.initialState);
    expect(deleted.state.__ui_panel_visible_shop).toBeUndefined();
    expect(deleted.runtime).toBeUndefined();
    expect(opened.state.__ui_panel_visible_details).toBe(true);
  });

  it("reuses distinct authored panel visibility bindings", () => {
    const document = documentFixture();
    document.connections = [document.connections![0]];
    document.initialState.shopOpen = true;
    document.initialState.detailsOpen = false;
    document.bindings = [
      { nodeId: "shop", property: "visible", key: "shopOpen" },
      { nodeId: "details", property: "visible", key: "detailsOpen" },
    ];

    const runtime = compileUiRuntime(document);
    expect(runtime.initialState).toEqual(document.initialState);
    expect(runtime.bindings).toEqual(document.bindings);
    expect(runtime.interactions.find((interaction) => interaction.nodeId === "more")?.actions.at(-2)).toEqual({
      type: "set",
      key: "shopOpen",
      value: false,
    });
    expect(runtime.interactions.find((interaction) => interaction.nodeId === "more")?.actions.at(-1)).toEqual({
      type: "set",
      key: "detailsOpen",
      value: true,
    });
  });

  it("validates references, nesting, exact keys, duplicate ids/tuples, and connection limits", () => {
    const unknownField = documentFixture();
    (unknownField.connections![0] as Record<string, unknown>).extra = true;
    expect(() => parseUiDocument(unknownField)).toThrow(/unknown field/);

    const duplicateId = documentFixture();
    duplicateId.connections = [duplicateId.connections![0], { ...duplicateId.connections![1], id: duplicateId.connections![0].id }];
    expect(() => parseUiDocument(duplicateId)).toThrow(/duplicate UI connection id/);

    const sameTargetDifferentButtons = documentFixture();
    sameTargetDifferentButtons.root.children![0].children!.push({ id: "more-again", type: "button", text: "More again" });
    sameTargetDifferentButtons.connections = [
      sameTargetDifferentButtons.connections![0],
      { ...sameTargetDifferentButtons.connections![0], id: "open-details-again", triggerNodeId: "more-again", hideStartingPanel: false },
    ];
    expect(parseUiDocument(sameTargetDifferentButtons).connections).toHaveLength(2);

    const duplicateTuple = documentFixture();
    duplicateTuple.connections = [
      duplicateTuple.connections![0],
      { ...duplicateTuple.connections![0], id: "duplicate-tuple", hideStartingPanel: false },
    ];
    expect(() => parseUiDocument(duplicateTuple)).toThrow(/duplicate UI connection tuple/);

    const missingPanel = documentFixture();
    missingPanel.connections![0].toPanelId = "missing";
    expect(() => parseUiDocument(missingPanel)).toThrow(/target panel is invalid/);

    const selfLink = documentFixture();
    selfLink.connections![0].toPanelId = selfLink.connections![0].fromPanelId;
    expect(() => parseUiDocument(selfLink)).toThrow(/distinct/);

    const wrongTriggerType = documentFixture();
    wrongTriggerType.connections![0].triggerNodeId = "shop";
    expect(() => parseUiDocument(wrongTriggerType)).toThrow(/trigger must be/);

    const outsideTrigger = documentFixture();
    outsideTrigger.connections![0].triggerNodeId = "back";
    expect(() => parseUiDocument(outsideTrigger)).toThrow(/trigger must descend/);

    const ancestorLink = documentFixture();
    ancestorLink.connections = [{
      ...ancestorLink.connections![0],
      fromPanelId: "root",
      toPanelId: "shop",
      triggerNodeId: "more",
    }];
    expect(() => parseUiDocument(ancestorLink)).toThrow(/ancestors or descendants/);

    const tooMany = documentFixture();
    tooMany.connections = Array.from({ length: UI_WORKBENCH_LIMITS.maxConnections + 1 }, (_, index) => ({
      ...documentFixture().connections![0],
      id: `connection-${index}`,
    }));
    expect(() => parseUiDocument(tooMany)).toThrow(/connections exceeds/);
  });

  it("rejects cross-edge visibility aliases and hidden-source ancestry in one trigger group", () => {
    const sharedTarget = fanoutDocument();
    sharedTarget.initialState.shared = true;
    sharedTarget.bindings = [
      { nodeId: "shop", property: "visible", key: "shared" },
      { nodeId: "details", property: "visible", key: "shared" },
    ];
    expect(() => parseUiDocument(sharedTarget)).toThrow(/destination or an ancestor/);

    const sharedAncestor = documentFixture();
    const details = sharedAncestor.root.children!.splice(1, 1)[0];
    sharedAncestor.root.children!.splice(1, 0, { id: "details-wrapper", type: "panel", children: [details] });
    sharedAncestor.initialState.shared = true;
    sharedAncestor.bindings = [
      { nodeId: "shop", property: "visible", key: "shared" },
      { nodeId: "details-wrapper", property: "visible", key: "shared" },
    ];
    sharedAncestor.connections = [
      { ...sharedAncestor.connections![0], hideStartingPanel: false },
      { ...sharedAncestor.connections![0], id: "open-other", toPanelId: "other", hideStartingPanel: true },
    ];
    expect(() => parseUiDocument(sharedAncestor)).toThrow(/destination or an ancestor/);

    const nestedSource: UiDocument = {
      version: 1,
      id: "nested-fanout",
      name: "Nested fanout",
      root: {
        id: "root",
        type: "panel",
        children: [
          {
            id: "outer",
            type: "panel",
            children: [
              { id: "inner-a", type: "panel", children: [{ id: "shared-trigger", type: "button", text: "Go" }] },
              { id: "c", type: "panel", visible: false },
            ],
          },
          { id: "e", type: "panel", visible: false },
        ],
      },
      initialState: { count: 0 },
      interactions: [{ nodeId: "shared-trigger", event: "click", actions: [{ type: "increment", key: "count" }] }],
      bindings: [],
      images: [],
      connections: [
        { id: "inner-to-c", fromPanelId: "inner-a", toPanelId: "c", triggerNodeId: "shared-trigger", hideStartingPanel: false },
        { id: "outer-to-e", fromPanelId: "outer", toPanelId: "e", triggerNodeId: "shared-trigger", hideStartingPanel: true },
      ],
    };
    expect(() => parseUiDocument(nestedSource)).toThrow(/ancestor of a destination in the same trigger group/);
  });

  it("rejects shared visible keys, generated-key collisions, and expanded interaction limits", () => {
    const sharedKey = documentFixture();
    sharedKey.initialState.shared = true;
    sharedKey.bindings = [
      { nodeId: "shop", property: "visible", key: "shared" },
      { nodeId: "details", property: "visible", key: "shared" },
    ];
    expect(() => parseUiDocument(sharedKey)).toThrow(/visible state key/);

    const ancestorSharedKey = documentFixture();
    ancestorSharedKey.initialState.shared = true;
    ancestorSharedKey.connections = [ancestorSharedKey.connections![0]];
    ancestorSharedKey.bindings = [
      { nodeId: "shop", property: "visible", key: "shared" },
      { nodeId: "root", property: "visible", key: "shared" },
    ];
    expect(() => parseUiDocument(ancestorSharedKey)).toThrow(/destination or an ancestor/);

    const collision = documentFixture();
    collision.initialState.__ui_panel_visible_shop = true;
    expect(() => parseUiDocument(collision)).toThrow(/generated panel visibility state key collides/);

    const actionLimit = documentFixture();
    actionLimit.interactions[0].actions = Array.from({ length: UI_WORKBENCH_LIMITS.maxActionsPerInteraction }, () => ({
      type: "set",
      key: "count",
      value: 0,
    }));
    expect(() => parseUiDocument(actionLimit)).toThrow(/action limit/);
  });

  it("bounds long generated keys and keeps failures atomic", () => {
    const document = documentFixture();
    const longPanelId = "p".repeat(120);
    document.root.children![0].id = longPanelId;
    document.connections![0].fromPanelId = longPanelId;
    document.connections![1].toPanelId = longPanelId;
    const first = compileUiRuntime(document);
    const second = compileUiRuntime(document);
    const generatedKeys = Object.keys(first.initialState).filter((key) => key.startsWith("__ui_panel_visible_"));
    expect(generatedKeys.some((key) => key.length <= UI_WORKBENCH_LIMITS.maxStateKeyLength)).toBe(true);
    expect(first).toEqual(second);

    const workbench = createUiWorkbench();
    const applied = workbench.setDocument(documentFixture());
    const before = workbench.get();
    const invalid = documentFixture();
    invalid.connections![0].toPanelId = "missing";
    expect(() => workbench.setDocument(invalid, applied.revision)).toThrow(/target panel is invalid/);
    expect(workbench.get()).toEqual(before);
  });
});
