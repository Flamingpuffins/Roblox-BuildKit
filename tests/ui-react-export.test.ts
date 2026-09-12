import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { exportReactLua, simulateReducer } from "../src/ui-react-export.js";
import { createUiWorkbench, parseUiDocument, type UiDocument, type UiScalar, type UiWorkbench } from "../src/ui-workbench.js";

// NOTE: there is no Luau toolchain available in this environment (no luau/selene
// binary, no full-moon-style parser dependency). `assertBalancedLuau` is a
// heuristic sanity check (balanced delimiters, no stray long-bracket strings,
// no loadstring/require-of-a-variable), not a real parse. Treat "generated
// source parses" as unverified beyond this heuristic until an actual Luau
// parser or Studio round-trip is run -- see the plan's progress notes.
function assertBalancedLuau(source: string): void {
  const opens = { "(": 0, "{": 0, "[": 0 };
  for (const ch of source) {
    if (ch === "(") opens["("] += 1;
    else if (ch === ")") opens["("] -= 1;
    else if (ch === "{") opens["{"] += 1;
    else if (ch === "}") opens["{"] -= 1;
    else if (ch === "[") opens["["] += 1;
    else if (ch === "]") opens["["] -= 1;
  }
  expect(opens["("]).toBe(0);
  expect(opens["{"]).toBe(0);
  expect(opens["["]).toBe(0);
  expect(source).not.toMatch(/loadstring/);
  expect(source).not.toMatch(/\[\[/); // no long-bracket strings anywhere (section 9: avoid terminator pitfalls)
  const functionCount = (source.match(/\bfunction\b/g) || []).length;
  const endCount = (source.match(/\bend\b/g) || []).length;
  expect(endCount).toBeGreaterThanOrEqual(functionCount);
}

function starterDocument(): UiDocument {
  return parseUiDocument({
    version: 1,
    id: "starter-hub",
    name: "Starter Hub",
    theme: "noir",
    root: {
      id: "root",
      type: "panel",
      size: "420,300",
      children: [
        { id: "title", type: "label", variant: "heading", text: "Expedition Hub" },
        { id: "status", type: "label", text: "Ready" },
        { id: "launch", type: "button", text: "Launch expedition" },
        { id: "reset", type: "button", text: "Reset briefing", gradient: false },
      ],
    },
    initialState: { status: "Ready" },
    interactions: [
      { nodeId: "launch", event: "click", actions: [{ type: "set", key: "status", value: "Expedition launched!" }] },
      { nodeId: "reset", event: "click", actions: [{ type: "set", key: "status", value: "Ready" }] },
    ],
    bindings: [{ nodeId: "status", property: "text", key: "status" }],
    images: [],
  });
}

describe("exportReactLua: determinism and safety", () => {
  it("rejects executable and unknown theme font tokens while preserving supported fonts", () => {
    const document = starterDocument();
    for (const body of ["Gotham, Injected = (function() error('injected') end)()", "NotAFont"]) {
      expect(() => parseUiDocument({ ...document, theme: { font: { body } } })).toThrow(/supported font/);
    }
    const valid = parseUiDocument({ ...document, theme: { font: { body: "Gotham" } } });
    expect(exportReactLua(valid).files[0].source).toContain("Enum.Font.Gotham");
  });
  it("produces byte-identical source across repeated exports of the same snapshot", () => {
    const document = starterDocument();
    const first = exportReactLua(document, 3);
    const second = exportReactLua(document, 3);
    expect(first.files).toHaveLength(2);
    expect(first.files[0].source).toBe(second.files[0].source);
    expect(first.files[1].source).toBe(second.files[1].source);
  });

  it("emits the generated module and a mount example, named after the safe component name", () => {
    const result = exportReactLua(starterDocument(), 1);
    expect(result.files.map((f) => f.name)).toEqual(["StarterHub.generated.luau", "StarterHub.example.client.luau"]);
  });

  it("omits the mount example when includeMountExample is false", () => {
    const result = exportReactLua(starterDocument(), 1, { includeMountExample: false });
    expect(result.files).toHaveLength(1);
    expect(result.files[0].name).toBe("StarterHub.generated.luau");
  });

  it("generated source has balanced delimiters and no unsafe constructs", () => {
    const result = exportReactLua(starterDocument(), 1);
    for (const file of result.files) assertBalancedLuau(file.source);
  });

  it("does not mutate the input document", () => {
    const document = starterDocument();
    const before = JSON.stringify(document);
    exportReactLua(document, 1);
    expect(JSON.stringify(document)).toBe(before);
  });

  it("does not require an expected revision to export (read-only)", () => {
    const result = exportReactLua(starterDocument(), undefined);
    expect(result.files).toHaveLength(2);
    expect(result.revision).toBeUndefined();
  });
});

describe("exportReactLua: label/identifier safety", () => {
  it("escapes quotes, backslashes, and newlines in text content", () => {
    const document = parseUiDocument({
      version: 1,
      id: "escape-test",
      name: "Escape Test",
      root: {
        id: "root",
        type: "panel",
        children: [{ id: "label1", type: "label", text: 'Say "hi"\\nline2\nline3' }],
      },
      initialState: {},
      interactions: [],
      bindings: [],
      images: [],
    });
    const result = exportReactLua(document, 1);
    const source = result.files[0].source;
    expect(source).toContain('\\"hi\\"');
    expect(source).toContain("\\n");
    assertBalancedLuau(source);
  });

  it("handles unicode text safely", () => {
    const document = parseUiDocument({
      version: 1,
      id: "unicode-test",
      name: "Unicode Test",
      root: {
        id: "root",
        type: "panel",
        children: [{ id: "label1", type: "label", text: "héllo — wörld 🚀" }],
      },
      initialState: {},
      interactions: [],
      bindings: [],
      images: [],
    });
    const result = exportReactLua(document, 1);
    expect(result.files[0].source).toContain("héllo");
    assertBalancedLuau(result.files[0].source);
  });

  it("uses bracket-string keys for node ids containing dots/colons/dashes", () => {
    const document = parseUiDocument({
      version: 1,
      id: "key-test",
      name: "Key Test",
      root: {
        id: "root",
        type: "panel",
        children: [{ id: "node.with:special-chars", type: "label", text: "x" }],
      },
      initialState: {},
      interactions: [],
      bindings: [],
      images: [],
    });
    const source = exportReactLua(document, 1).files[0].source;
    expect(source).toContain('["node.with:special-chars"]');
  });
});

describe("exportReactLua: node type coverage", () => {
  it("maps every supported node type to its expected host Instance class", () => {
    const document = parseUiDocument({
      version: 1,
      id: "type-coverage",
      name: "Type Coverage",
      root: {
        id: "root",
        type: "panel",
        children: [
          { id: "lbl", type: "label", text: "L" },
          { id: "btn", type: "button", text: "B" },
          { id: "bar1", type: "bar", value: 0.5 },
          { id: "icon1", type: "icon", image: "1234567890" },
          { id: "iconBtn", type: "icon", image: "1234567890", button: true },
          { id: "input1", type: "input" },
          { id: "div1", type: "divider" },
          { id: "space1", type: "spacer" },
          { id: "list1", type: "list", fill: "vertical", children: [{ id: "listChild", type: "label", text: "x" }] },
          { id: "grid1", type: "grid", children: [{ id: "gridChild", type: "label", text: "x" }] },
        ],
      },
      initialState: {},
      interactions: [],
      bindings: [],
      images: [],
    });
    const source = exportReactLua(document, 1).files[0].source;
    expect(source).toContain('"TextLabel"');
    expect(source).toContain('"TextButton"');
    expect(source).toContain('"ImageLabel"');
    expect(source).toContain('"ImageButton"');
    expect(source).toContain('"TextBox"');
    expect(source).toContain('"UIListLayout"');
    expect(source).toContain('"UIGridLayout"');
    assertBalancedLuau(source);
  });

  it("emits a ScrollingFrame with automatic canvas sizing for scroll panels", () => {
    const document = parseUiDocument({
      version: 1,
      id: "scroll-test",
      name: "Scroll Test",
      root: { id: "root", type: "panel", scroll: true, children: [{ id: "child1", type: "label", text: "x" }] },
      initialState: {},
      interactions: [],
      bindings: [],
      images: [],
    });
    const source = exportReactLua(document, 1).files[0].source;
    expect(source).toContain('"ScrollingFrame"');
    expect(source).toContain("Enum.AutomaticSize.Y");
  });
});

describe("exportReactLua: explicit zero/false preservation", () => {
  it("executes authored placement, false visibility, input binding, and percentage labels in Luau", async () => {
    const document = parseUiDocument({
      version: 1, id: "visual", name: "Visual", theme: "noir",
      root: { id: "root", type: "panel", manualLayout: true, size: "420,300", children: [
        { id: "label", type: "label", text: "Label", size: "80,20", position: "12,34" },
        { id: "input", type: "input" },
        { id: "bar", type: "bar", value: 0.25, label: "HP", showValue: true },
      ] },
      initialState: { shown: true, text: "initial" }, interactions: [], images: [],
      bindings: [{ nodeId: "label", property: "visible", key: "shown" }, { nodeId: "input", property: "value", key: "text" }],
    });
    const generated = exportReactLua(document, 1).files[0].source;
    const { LuauState } = await import("../viewer/vendor/luau-web/src/index.js?runtime=asyncify");
    const vm = await LuauState.createAsync();
    try {
      const run = vm.loadstring(`
        local function tuple(...) return {...} end
        local function enums() return setmetatable({}, {__index=function(_, key) return key end}) end
        local Enum = setmetatable({}, {__index=function() return enums() end})
        local UDim2 = {new=tuple,fromOffset=function(x,y) return {0,x,0,y} end}
        local UDim, Vector2, Color3 = {new=tuple}, {new=tuple}, {new=tuple,fromRGB=tuple}
        local ColorSequence, ColorSequenceKeypoint = {new=tuple}, {new=tuple}
        local React = {Event={Activated="Event.Activated"},Change={Text="Change.Text"},createElement=function(class,props,children) return {class=class,props=props,children=children} end}
        local game = {GetService=function() return {Packages={React=React}} end}
        local function require(module) return module end
        local module = (function() ${generated} end)()
        local tree = module.Visual({state={shown=false,text="changed"}})
        assert(tree.props.Size[2] == 420 and tree.props.Size[4] == 300, "root size")
        local label = tree.children.label.props
        assert(label.Size[2] == 80 and label.Size[4] == 20, "label size")
        assert(label.Position[2] == 12 and label.Position[4] == 34, "label position")
        assert(label.AutomaticSize == "None" and label.Visible == false, "label auto/visible")
        assert(tree.children.input.props.Text == "changed", "input value: " .. tostring(tree.children.input.props.Text))
        assert(tree.children.bar.children.BarLabel.props.Text == "HP  25%", "bar percentage")
        return true
      `, "export-visual-contract", true);
      expect(await run()).toEqual([true]);
    } finally { vm.destroy(); }
  });

  it("keeps padding=0 rather than falling back to the theme default", () => {
    const document = parseUiDocument({
      version: 1,
      id: "zero-test",
      name: "Zero Test",
      root: { id: "root", type: "panel", padding: 0, children: [] },
      initialState: {},
      interactions: [],
      bindings: [],
      images: [],
    });
    const source = exportReactLua(document, 1).files[0].source;
    expect(source).toMatch(/UDim\.new\(0, 0\)/);
  });

  it("keeps gradient=false as an explicit opt-out on a button (no theme gradient, no overlay label)", () => {
    // The root panel still gets its own theme-default gradient (matches buildNodeImpl);
    // disable it too so only the button's own gradient handling is under test.
    const document = parseUiDocument({
      version: 1,
      id: "no-gradient-test",
      name: "No Gradient Test",
      root: { id: "root", type: "panel", gradient: false, children: [{ id: "btn", type: "button", text: "Plain", gradient: false }] },
      initialState: {},
      interactions: [],
      bindings: [],
      images: [],
    });
    const source = exportReactLua(document, 1).files[0].source;
    expect(source).not.toContain("ButtonText");
    expect(source).not.toContain("UIGradient");
  });

  it("keeps strokeThickness=0 rather than the theme default", () => {
    const document = parseUiDocument({
      version: 1,
      id: "zero-stroke-test",
      name: "Zero Stroke Test",
      root: { id: "root", type: "panel", strokeThickness: 0, children: [] },
      initialState: {},
      interactions: [],
      bindings: [],
      images: [],
    });
    const source = exportReactLua(document, 1).files[0].source;
    expect(source).toMatch(/Thickness = 0,/);
  });
});

describe("exportReactLua: bindings read from props.state with a compiled fallback", () => {
  it("wires a text binding to props.state with the initial value as fallback", () => {
    const source = exportReactLua(starterDocument(), 1).files[0].source;
    expect(source).toContain('props.state["status"]');
    expect(source).toContain('"Ready"');
  });

  it("wires click interactions to props.onInteraction with the node id and event name", () => {
    const source = exportReactLua(starterDocument(), 1).files[0].source;
    expect(source).toContain('props.onInteraction("launch", "click")');
    expect(source).toContain('props.onInteraction("reset", "click")');
  });
});

describe("exportReactLua: panel connections drive generated visibility bindings", () => {
  it("uses compileUiRuntime's generated panel-visibility state key, not a static Visible prop", () => {
    const document = parseUiDocument({
      version: 1,
      id: "connections-test",
      name: "Connections Test",
      root: {
        id: "root",
        type: "panel",
        size: "fill",
        children: [
          { id: "panelA", type: "panel", children: [{ id: "goToB", type: "button", text: "Next" }] },
          { id: "panelB", type: "panel", visible: false, children: [{ id: "labelB", type: "label", text: "B" }] },
        ],
      },
      initialState: {},
      interactions: [],
      bindings: [],
      images: [],
      connections: [{ id: "conn1", fromPanelId: "panelA", toPanelId: "panelB", triggerNodeId: "goToB", hideStartingPanel: true }],
    });
    const source = exportReactLua(document, 1).files[0].source;
    expect(source).toMatch(/__ui_panel_visible_panelA/);
    expect(source).toMatch(/__ui_panel_visible_panelB/);
    assertBalancedLuau(source);
  });
});

describe("exportReactLua: image asset diagnostics", () => {
  it("blocks the export and reports a diagnostic for an image reference with no approved asset id", () => {
    const document = parseUiDocument({
      version: 1,
      id: "missing-image-test",
      name: "Missing Image Test",
      root: { id: "root", type: "panel", children: [{ id: "icon1", type: "icon", image: "image:hero" }] },
      initialState: {},
      interactions: [],
      bindings: [],
      images: [{ id: "hero", name: "Hero", mimeType: "image/png", dataBase64: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=" }],
    });
    const result = exportReactLua(document, 1);
    expect(result.files).toHaveLength(0);
    expect(result.diagnostics.some((d) => d.level === "error" && d.nodeId === "icon1")).toBe(true);
  });

  it("uses an approved asset id when present, with no diagnostic", () => {
    const document = parseUiDocument({
      version: 1,
      id: "resolved-image-test",
      name: "Resolved Image Test",
      root: { id: "root", type: "panel", children: [{ id: "icon1", type: "icon", image: "image:hero" }] },
      initialState: {},
      interactions: [],
      bindings: [],
      images: [{ id: "hero", name: "Hero", mimeType: "image/png", dataBase64: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", assetId: "123456789" }],
    });
    const result = exportReactLua(document, 1);
    expect(result.files).toHaveLength(2);
    expect(result.diagnostics).toHaveLength(0);
    expect(result.files[0].source).toContain("rbxassetid://123456789");
  });

  it("emits a labeled placeholder with a warning when placeholderImages is requested", () => {
    const document = parseUiDocument({
      version: 1,
      id: "placeholder-image-test",
      name: "Placeholder Image Test",
      root: { id: "root", type: "panel", children: [{ id: "icon1", type: "icon", image: "image:hero" }] },
      initialState: {},
      interactions: [],
      bindings: [],
      images: [{ id: "hero", name: "Hero", mimeType: "image/png", dataBase64: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=" }],
    });
    const result = exportReactLua(document, 1, { placeholderImages: true });
    expect(result.files).toHaveLength(2);
    expect(result.diagnostics.some((d) => d.level === "warning" && d.nodeId === "icon1")).toBe(true);
  });
});

describe("exportReactLua: reducer data matches compileUiRuntime's semantics (Phase 2)", () => {
  const tmpDirs: string[] = [];
  afterEach(async () => {
    while (tmpDirs.length) await rm(tmpDirs.pop()!, { recursive: true, force: true });
  });
  async function workbenchFor(document: UiDocument): Promise<UiWorkbench> {
    const dir = await mkdtemp(path.join(os.tmpdir(), "buildkit-react-export-"));
    tmpDirs.push(dir);
    const workbench = createUiWorkbench(dir);
    workbench.setDocument(document, 0);
    return workbench;
  }

  it("applies set/increment/toggle atomically, matching the real workbench step by step", async () => {
    const document = parseUiDocument({
      version: 1,
      id: "reducer-basics",
      name: "Reducer Basics",
      root: {
        id: "root",
        type: "panel",
        children: [
          { id: "buy", type: "button", text: "Buy" },
          { id: "flag", type: "button", text: "Flag" },
        ],
      },
      initialState: { enabled: false, count: 0, note: "start" },
      interactions: [
        { nodeId: "buy", event: "click", actions: [{ type: "increment", key: "count" }, { type: "set", key: "note", value: "bought" }] },
        { nodeId: "flag", event: "click", actions: [{ type: "toggle", key: "enabled" }] },
      ],
      bindings: [],
      images: [],
    });
    const workbench = await workbenchFor(document);
    const { reducerData } = exportReactLua(document, 0);

    let simState: Record<string, UiScalar> = { ...reducerData.initialState };
    const steps: Array<["buy" | "flag", "click"]> = [["buy", "click"], ["buy", "click"], ["flag", "click"], ["flag", "click"], ["buy", "click"]];
    for (const [nodeId, event] of steps) {
      const revisionBefore = workbench.get().revision;
      const real = workbench.interact({ nodeId, event, expectedRevision: revisionBefore });
      simState = simulateReducer(reducerData, simState, nodeId, event);
      expect(simState).toEqual(real.state);
    }
  });

  it("passes $input through to a set action, matching the real workbench", async () => {
    const document = parseUiDocument({
      version: 1,
      id: "reducer-input",
      name: "Reducer Input",
      root: { id: "root", type: "panel", children: [{ id: "search", type: "input" }] },
      initialState: { query: "" },
      interactions: [{ nodeId: "search", event: "input", actions: [{ type: "set", key: "query", value: "$input" }] }],
      bindings: [],
      images: [],
    });
    const workbench = await workbenchFor(document);
    const { reducerData } = exportReactLua(document, 0);
    const real = workbench.interact({ nodeId: "search", event: "input", value: "sword", expectedRevision: workbench.get().revision });
    const sim = simulateReducer(reducerData, reducerData.initialState, "search", "input", "sword");
    expect(sim).toEqual(real.state);
    expect(sim.query).toBe("sword");
  });

  it("rejects an interaction on a hidden target, matching the real workbench's rejection (no state change)", async () => {
    const document = parseUiDocument({
      version: 1,
      id: "reducer-hidden-target",
      name: "Reducer Hidden Target",
      root: {
        id: "root",
        type: "panel",
        children: [{ id: "buy", type: "button", text: "Buy", visible: false }],
      },
      initialState: { count: 0 },
      interactions: [{ nodeId: "buy", event: "click", actions: [{ type: "increment", key: "count" }] }],
      bindings: [],
      images: [],
    });
    const workbench = await workbenchFor(document);
    const { reducerData } = exportReactLua(document, 0);
    expect(() => workbench.interact({ nodeId: "buy", event: "click", expectedRevision: workbench.get().revision })).toThrow(/not visible/);
    const sim = simulateReducer(reducerData, reducerData.initialState, "buy", "click");
    expect(sim).toEqual(reducerData.initialState); // rejected: unchanged state, same as the real workbench's post-throw state
  });

  it("rejects an interaction hidden by an ancestor's visibility binding, matching the real workbench", async () => {
    const document = parseUiDocument({
      version: 1,
      id: "reducer-hidden-ancestor",
      name: "Reducer Hidden Ancestor",
      root: {
        id: "root",
        type: "panel",
        children: [
          { id: "card", type: "panel", children: [{ id: "buy", type: "button", text: "Buy" }] },
        ],
      },
      initialState: { cardVisible: false, count: 0 },
      interactions: [{ nodeId: "buy", event: "click", actions: [{ type: "increment", key: "count" }] }],
      bindings: [{ nodeId: "card", property: "visible", key: "cardVisible" }],
      images: [],
    });
    const workbench = await workbenchFor(document);
    const { reducerData } = exportReactLua(document, 0);
    expect(() => workbench.interact({ nodeId: "buy", event: "click", expectedRevision: workbench.get().revision })).toThrow(/not visible/);
    const sim = simulateReducer(reducerData, reducerData.initialState, "buy", "click");
    expect(sim).toEqual(reducerData.initialState);
  });

  it("rapid duplicate purchase: no double debit once ownership hides the purchase target", async () => {
    // A buy row is visible only while "notOwned" is true; buying flips it false in
    // the same atomic action that debits coins. A queued/duplicate click after that
    // must be rejected by the hidden-target check, not silently re-applied.
    const document = parseUiDocument({
      version: 1,
      id: "reducer-duplicate-purchase",
      name: "Reducer Duplicate Purchase",
      root: {
        id: "root",
        type: "panel",
        children: [{ id: "buyRow", type: "panel", children: [{ id: "buy", type: "button", text: "Buy" }] }],
      },
      initialState: { notOwned: true, coins: 100 },
      interactions: [{ nodeId: "buy", event: "click", actions: [{ type: "set", key: "coins", value: 90 }, { type: "set", key: "notOwned", value: false }] }],
      bindings: [{ nodeId: "buyRow", property: "visible", key: "notOwned" }],
      images: [],
    });
    const workbench = await workbenchFor(document);
    const { reducerData } = exportReactLua(document, 0);

    let simState = reducerData.initialState;
    simState = simulateReducer(reducerData, simState, "buy", "click"); // first purchase succeeds
    expect(simState.coins).toBe(90);
    expect(simState.notOwned).toBe(false);
    // second, duplicate click after the target is hidden: rejected, no further debit
    simState = simulateReducer(reducerData, simState, "buy", "click");
    expect(simState.coins).toBe(90);

    const first = workbench.interact({ nodeId: "buy", event: "click", expectedRevision: workbench.get().revision });
    expect(first.state.coins).toBe(90);
    expect(() => workbench.interact({ nodeId: "buy", event: "click", expectedRevision: first.revision })).toThrow(/not visible/);
  });

  it("bakes panel-connection-generated visibility keys identically to compileUiRuntime", () => {
    const document = parseUiDocument({
      version: 1,
      id: "reducer-connections",
      name: "Reducer Connections",
      root: {
        id: "root",
        type: "panel",
        size: "fill",
        children: [
          { id: "panelA", type: "panel", children: [{ id: "next", type: "button", text: "Next" }] },
          { id: "panelB", type: "panel", visible: false, children: [{ id: "labelB", type: "label", text: "B" }] },
        ],
      },
      initialState: {},
      interactions: [],
      bindings: [],
      images: [],
      connections: [{ id: "conn1", fromPanelId: "panelA", toPanelId: "panelB", triggerNodeId: "next", hideStartingPanel: true }],
    });
    const { reducerData } = exportReactLua(document, 0);
    expect(reducerData.visibleBindingKeys.panelA).toMatch(/__ui_panel_visible_panelA/);
    expect(reducerData.visibleBindingKeys.panelB).toMatch(/__ui_panel_visible_panelB/);
    expect(reducerData.interactions["next|click"]).toBeDefined();
    const afterClick = simulateReducer(reducerData, reducerData.initialState, "next", "click");
    expect(afterClick[reducerData.visibleBindingKeys.panelA]).toBe(false);
    expect(afterClick[reducerData.visibleBindingKeys.panelB]).toBe(true);
  });

  it("bakes an explicit previewState as the demo wrapper's initial state instead of the compiled default", () => {
    const document = starterDocument();
    const result = exportReactLua(document, 1, { previewState: { status: "Preview mode" } });
    expect(result.reducerData.initialState.status).toBe("Preview mode");
    expect(result.files[0].source).toContain("Preview mode");
  });
});

describe("exportReactLua: mount example", () => {
  it("requires ReactRoblox and calls createRoot/unmount, without pulling ReactRoblox into the component module", () => {
    const result = exportReactLua(starterDocument(), 1);
    const [componentSource, mountSource] = result.files.map((f) => f.source);
    expect(mountSource).toContain("ReactRoblox");
    expect(mountSource).toContain("createRoot");
    expect(mountSource).toContain("root:unmount()");
    expect(mountSource).toContain("container:Destroy()");
    expect(componentSource).not.toContain("ReactRoblox");
  });

  it("mounts the Demo wrapper, not the bare controlled component", () => {
    const result = exportReactLua(starterDocument(), 1);
    const mountSource = result.files[1].source;
    expect(mountSource).toContain("StarterHubModule.StarterHubDemo");
  });
});
