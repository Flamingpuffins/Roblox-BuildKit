import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Bridge } from "../src/bridge.js";
import { createUiService, type UiService } from "../src/ui-service.js";
import {
  createUiWorkbench,
  findPositioningPanelIds,
  parseUiDocument,
  UI_WORKBENCH_LIMITS,
  type UiConnection,
  type UiDocument,
  type UiNode,
} from "../src/ui-workbench.js";

const services: UiService[] = [];
const directories: string[] = [];

function panel(id: string, children: UiNode[] = [], extra: Partial<UiNode> = {}): UiNode {
  return { id, type: "panel", ...extra, ...(children.length ? { children } : {}) };
}

function button(id: string, text: string): UiNode {
  return { id, type: "button", text };
}

function documentFixture(root: UiNode, connections: UiConnection[] = [], extra: Partial<UiDocument> = {}): UiDocument {
  return {
    version: 1,
    id: "positioning",
    name: "Positioning",
    root,
    initialState: {},
    interactions: [],
    bindings: [],
    images: [],
    ...(connections.length ? { connections } : {}),
    ...extra,
  };
}

function connectedDocument(): UiDocument {
  return documentFixture(
    panel("screen", [
      panel("shop", [button("more", "More")]),
      panel("inventory", [button("back", "Back")], { visible: false }),
      panel("standalone"),
    ], { size: "fill", transparency: 1 }),
    [
      { id: "open", fromPanelId: "shop", toPanelId: "inventory", triggerNodeId: "more", hideStartingPanel: true },
    ],
  );
}

function fanoutConnectedDocument(): UiDocument {
  const document = connectedDocument();
  document.connections!.push({
    id: "open-standalone",
    fromPanelId: "shop",
    toPanelId: "standalone",
    triggerNodeId: "more",
    hideStartingPanel: false,
  });
  return document;
}

function cycleDocument(): UiDocument {
  return documentFixture(
    panel("root", [
      panel("shop", [button("more", "More")]),
      panel("inventory", [button("back", "Back")], { visible: false }),
    ], { size: "fill", transparency: 1 }),
    [
      { id: "open", fromPanelId: "shop", toPanelId: "inventory", triggerNodeId: "more", hideStartingPanel: true },
      { id: "close", fromPanelId: "inventory", toPanelId: "shop", triggerNodeId: "back", hideStartingPanel: true },
    ],
  );
}

function makeService(directory?: string) {
  const sendCommand = vi.fn(async () => ({ accepted: true }));
  const config: Record<string, unknown> = { creatorId: "1", creatorType: "user" };
  const bridge = {
    getConfig: () => config,
    persistConfig: vi.fn(async (value: Record<string, unknown>) => { Object.assign(config, value); return true; }),
    sendCommand,
  } as unknown as Bridge;
  const service = createUiService({ bridge, workbench: createUiWorkbench(directory), viewerUrl: "http://127.0.0.1:1/unused", settleMs: 0 });
  services.push(service);
  return { service, sendCommand };
}

afterEach(async () => {
  await Promise.all(services.splice(0).map((service) => service.close()));
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

describe("UI positioning metadata", () => {
  it("finds a single real root and only the topmost panels around a structural wrapper", () => {
    expect(findPositioningPanelIds(documentFixture(panel("shop", [button("buy", "Buy")]))) ).toEqual(["shop"]);
    expect(findPositioningPanelIds(connectedDocument())).toEqual(["shop", "standalone"]);
    expect(findPositioningPanelIds(fanoutConnectedDocument())).toEqual(["shop"]);
    expect(findPositioningPanelIds(documentFixture(panel("shop", [panel("child")], { size: "fill", transparency: 1, title: "Shop" })))).toEqual(["shop"]);
    expect(findPositioningPanelIds(documentFixture(panel("screen", [panel("shop")], { transparency: 1, ignoreInset: true })))).toEqual(["screen"]);
  });

  it("returns only graph entries, keeps nested groups under their ancestor, and resolves one visible cycle entry", () => {
    const chain = documentFixture(
      panel("root", [
        panel("a", [button("to-b", "B")]),
        panel("b", [button("to-c", "C")]),
        panel("c"),
      ], { size: "fill", transparency: 1 }),
      [
        { id: "ab", fromPanelId: "a", toPanelId: "b", triggerNodeId: "to-b", hideStartingPanel: true },
        { id: "bc", fromPanelId: "b", toPanelId: "c", triggerNodeId: "to-c", hideStartingPanel: true },
      ],
    );
    expect(findPositioningPanelIds(chain)).toEqual(["a"]);

    const nested = documentFixture(panel("shop", [panel("group-a"), panel("group-b")]));
    expect(findPositioningPanelIds(nested)).toEqual(["shop"]);
    const downstreamGroup = connectedDocument();
    downstreamGroup.root.children!.find((node) => node.id === "inventory")!.children!.push(panel("inventory-group"));
    expect(findPositioningPanelIds(downstreamGroup)).toEqual(["shop", "standalone"]);
    expect(findPositioningPanelIds(cycleDocument())).toEqual(["shop"]);

    const joinedCycles = documentFixture(
      panel("root", [
        panel("a", [button("to-b", "B")]),
        panel("b", [button("to-a", "A"), button("to-c", "C")], { visible: false }),
        panel("c", [], { visible: false }),
        panel("d", [button("to-c-from-d", "C")]),
      ], { size: "fill", transparency: 1 }),
      [
        { id: "ab", fromPanelId: "a", toPanelId: "b", triggerNodeId: "to-b", hideStartingPanel: true },
        { id: "ba", fromPanelId: "b", toPanelId: "a", triggerNodeId: "to-a", hideStartingPanel: true },
        { id: "bc", fromPanelId: "b", toPanelId: "c", triggerNodeId: "to-c", hideStartingPanel: true },
        { id: "dc", fromPanelId: "d", toPanelId: "c", triggerNodeId: "to-c-from-d", hideStartingPanel: false },
      ],
    );
    expect(findPositioningPanelIds(joinedCycles)).toEqual(["a", "d"]);

    const downstreamCycle = documentFixture(
      panel("root", [panel("e", [button("to-f", "F")]), panel("f", [button("to-g", "G")]), panel("g", [button("to-f-again", "F again")])], { size: "fill", transparency: 1 }),
      [
        { id: "ef", fromPanelId: "e", toPanelId: "f", triggerNodeId: "to-f", hideStartingPanel: true },
        { id: "fg", fromPanelId: "f", toPanelId: "g", triggerNodeId: "to-g", hideStartingPanel: true },
        { id: "gf", fromPanelId: "g", toPanelId: "f", triggerNodeId: "to-f-again", hideStartingPanel: false },
      ],
    );
    expect(findPositioningPanelIds(downstreamCycle)).toEqual(["e"]);

    const bound = cycleDocument();
    bound.root.children![0].visible = false;
    bound.initialState = { shopOpen: true, inventoryOpen: false };
    bound.bindings = [
      { nodeId: "shop", property: "visible", key: "shopOpen" },
      { nodeId: "inventory", property: "visible", key: "inventoryOpen" },
    ];
    expect(findPositioningPanelIds(parseUiDocument(bound))).toEqual(["shop"]);

    const multiple = cycleDocument();
    multiple.root.children![1].visible = true;
    expect(() => findPositioningPanelIds(multiple)).toThrow(/exactly one initially visible panel/);
    const none = cycleDocument();
    none.root.children![0].visible = false;
    expect(() => findPositioningPanelIds(none)).toThrow(/exactly one initially visible panel/);
  });

  it("validates exact, bounded metadata and preserves absence as absence", () => {
    const document = documentFixture(panel("shop"));
    expect(parseUiDocument(document).positioning).toBeUndefined();
    expect(parseUiDocument({ ...document, positioning: { panelIds: ["shop"] } }).positioning).toEqual({ panelIds: ["shop"] });
    expect(() => parseUiDocument({ ...document, positioning: { panelIds: ["shop"], extra: true } })).toThrow(/unknown field/);
    expect(() => parseUiDocument({ ...document, positioning: { panelIds: ["shop", "shop"] } })).toThrow(/duplicate/);
    expect(() => parseUiDocument({ ...document, positioning: { panelIds: ["missing"] } })).toThrow(/existing panel/);
    expect(() => parseUiDocument({ ...document, positioning: { panelIds: Array.from({ length: UI_WORKBENCH_LIMITS.maxPositioningPanels + 1 }, () => "shop") } })).toThrow(/exceeds/);
  });
});

describe("UI positioning action", () => {
  it("imports only the fanout source as a starting panel and preserves every edge", async () => {
    const document = fanoutConnectedDocument();
    const { service } = makeService();
    const set = await service.action({ action: "setDocument", document, expectedRevision: 0 });
    const imported = await service.action({ action: "importPositioning", expectedRevision: set.snapshot.revision });

    expect(imported.snapshot.document?.positioning).toEqual({ panelIds: ["shop"] });
    expect(imported.snapshot.document?.connections).toEqual(document.connections);
  });

  it("routes importPositioning through the shared service, is revision checked, and leaves stale state unchanged", async () => {
    const { service } = makeService();
    const set = await service.action({ action: "setDocument", document: connectedDocument(), expectedRevision: 0 });
    expect(set.snapshot.document?.positioning).toBeUndefined();
    const imported = await service.action({ action: "importPositioning", expectedRevision: set.snapshot.revision });
    expect(imported.snapshot.document?.positioning).toEqual({ panelIds: ["shop", "standalone"] });
    const before = await service.action({ action: "state" });
    await expect(service.action({ action: "importPositioning", expectedRevision: set.snapshot.revision })).rejects.toThrow(/UI changed/);
    await expect(service.action({ action: "state" })).resolves.toEqual(before);
  });

  it("round-trips positioning through export and library, while publish keeps the full runtime but strips metadata", async () => {
    const directory = await mkdtemp(join(tmpdir(), "buildkit-ui-positioning-"));
    directories.push(directory);
    const { service, sendCommand } = makeService(directory);
    const set = await service.action({ action: "setDocument", document: connectedDocument(), expectedRevision: 0 });
    const imported = await service.action({ action: "importPositioning", expectedRevision: set.snapshot.revision });
    const exported = await service.action({ action: "export" });
    expect(exported.document.positioning).toEqual({ panelIds: ["shop", "standalone"] });

    const saved = await service.action({ action: "save", bucket: "my", expectedRevision: imported.snapshot.revision });
    expect(saved.result.positioning).toEqual(exported.document.positioning);
    const reloaded = makeService(directory);
    const loaded = await reloaded.service.action({ action: "load", id: "positioning", expectedRevision: 0 });
    expect(loaded.snapshot.document?.positioning).toEqual({ panelIds: ["shop", "standalone"] });

    await reloaded.service.action({ action: "publish", expectedRevision: loaded.snapshot.revision });
    const payload = sendCommand.mock.calls[0]?.[1] as Record<string, any> | undefined;
    expect(payload).toBeUndefined();
    const loadedCommand = (reloaded.sendCommand.mock.calls[0]?.[1] ?? {}) as Record<string, any>;
    expect(loadedCommand.positioning).toBeUndefined();
    expect(loadedCommand.root.children.map((node: UiNode) => node.id)).toEqual(["shop", "inventory", "standalone"]);
    expect(loadedCommand.bindings.some((binding: any) => binding.nodeId === "shop" && binding.property === "visible")).toBe(true);
    expect(loadedCommand.interactions.some((interaction: any) => interaction.nodeId === "more")).toBe(true);

  });
});
