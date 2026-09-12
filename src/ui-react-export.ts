// React Lua source exporter for the portable UiDocument schema (see ui-workbench.ts).
// Pure, read-only: never writes to Studio, uploads assets, or mutates the document.
// Mirrors the node -> Instance mapping in plugin/src/90-gui.luau so the generated
// React tree matches the native renderer's visual output. Keep the two in sync by
// hand; there is no shared source of truth between Luau and TypeScript here.
//
// Scope (see REACT-LUA-COMPATIBILITY-PLAN.md):
// Phase 1 (visual): the exported component is a pure function of `props.state`
// (falls back to the compiled initial state) and calls
// `props.onInteraction(nodeId, event, value)` on click/input.
// Phase 2 (interactions, this file's `<Name>Demo` export): a standalone
// React.useReducer wrapper ports compileUiRuntime/interact()'s exact semantics --
// atomic set/increment/toggle, hidden-target and hidden-ancestor rejection, and
// `$input` passthrough -- from a baked, read-only copy of the compiled runtime.
// The generated source is a plain string artifact; it is never run on this server.

import { normalizeGuiSpec, isUiFontName, type Theme } from "./gui.js";
import { readFileSync } from "node:fs";
import { EFFECT_KEYS } from "../viewer/ui-effects.js";
import { compileUiRuntime, validateStateForRuntime, type UiDocument, type UiNode, type UiNodeType, type UiBinding, type UiRuntime, type UiAction, type UiScalar } from "./ui-workbench.js";

export type ReactExportFile = { name: string; source: string };
export type ReactExportDiagnostic = { level: "error" | "warning"; message: string; nodeId?: string };
export type ReactExportOptions = {
  /** Render a labeled gray placeholder for image:<id> refs missing an assetId instead of blocking the export. */
  placeholderImages?: boolean;
  /** Explicit preview state to bake as the demo wrapper's initial state instead of the compiled default. Validated the same way as existing preview-state handling. */
  previewState?: Record<string, UiScalar>;
  /** Emit a `<Name>.example.client.luau` mount/unmount example alongside the component. Defaults to true. */
  includeMountExample?: boolean;
  /** Include a standalone .story.luau module beside the generated component. */
  includeStory?: boolean;
};
/** Reducer data baked into the generated demo wrapper, exposed here so callers (and tests) can check action-sequence equivalence against compileUiRuntime without parsing Lua. */
export type ReactReducerData = {
  interactions: Record<string, UiAction[]>; // key: `${nodeId}|${event}`
  visibleBindingKeys: Record<string, string>; // nodeId -> state key
  staticHidden: Record<string, true>; // nodeId -> permanently hidden (visible:false, no binding)
  parents: Record<string, string>; // nodeId -> parent nodeId
  initialState: Record<string, UiScalar>;
};
export type ReactExportResult = {
  files: ReactExportFile[];
  diagnostics: ReactExportDiagnostic[];
  documentId: string;
  revision?: number;
  reducerData: ReactReducerData;
};

const EXPORTER_VERSION = 1;

// ---- safe identifiers / literals -------------------------------------------

function luaString(value: string): string {
  let out = '"';
  for (const ch of value) {
    const code = ch.codePointAt(0)!;
    if (ch === "\\") out += "\\\\";
    else if (ch === '"') out += '\\"';
    else if (ch === "\n") out += "\\n";
    else if (ch === "\r") out += "\\r";
    else if (ch === "\t") out += "\\t";
    else if (code < 0x20 || code === 0x7f) out += `\\${String(code).padStart(3, "0")}`;
    else out += ch;
  }
  return out + '"';
}

/** Node ids may contain `. : -`, which are not valid bare Lua table-key identifiers. Always use bracket-string keys. */
function luaKey(id: string): string {
  return `[${luaString(id)}]`;
}

function isSafeLuaIdentifier(name: string): boolean {
  return /^[A-Za-z_][A-Za-z0-9_]*$/.test(name) && !LUA_KEYWORDS.has(name);
}

const LUA_KEYWORDS = new Set([
  "and", "break", "do", "else", "elseif", "end", "false", "for", "function", "if", "in",
  "local", "nil", "not", "or", "repeat", "return", "then", "true", "until", "while",
]);

/** Derive a stable PascalCase Luau identifier from a validated document id (already a safe lowercase slug). */
function safeComponentName(documentId: string): string {
  const parts = documentId.split(/[^A-Za-z0-9]+/).filter(Boolean);
  const pascal = parts.map((part) => part.charAt(0).toUpperCase() + part.slice(1)).join("");
  const candidate = pascal.replace(/[^A-Za-z0-9]/g, "");
  const withPrefix = /^[0-9]/.test(candidate) ? `Ui${candidate}` : candidate;
  const safe = withPrefix.length ? withPrefix : "UiComponent";
  return isSafeLuaIdentifier(safe) ? safe : `Ui${safe.replace(/[^A-Za-z0-9]/g, "")}`;
}

// ---- dimension parsing (mirrors 90-gui.luau axisDim/parseSize/xy exactly) ---

type AxisDim = { scale: number; offset: number };

function axisDim(token: string | undefined, fallback: AxisDim): AxisDim {
  if (!token) return fallback;
  if (token === "auto") return { scale: 0, offset: 0 };
  const pct = /^(-?\d+(?:\.\d+)?)%$/.exec(token);
  if (pct) return { scale: Number(pct[1]) / 100, offset: 0 };
  const n = Number(token);
  if (Number.isFinite(n)) return { scale: 0, offset: n };
  return fallback;
}

function parseSize(size: string | undefined): { udim2: string; autoX: boolean; autoY: boolean } | null {
  if (!size) return null;
  if (size === "fill") return { udim2: "UDim2.new(1, 0, 1, 0)", autoX: false, autoY: false };
  const match = /^\s*([^,]+)\s*,\s*([^,]+)\s*$/.exec(size);
  if (!match) return null;
  const [, w, h] = match;
  const autoX = w.trim() === "auto";
  const autoY = h.trim() === "auto";
  const wd = axisDim(w.trim(), { scale: 0, offset: 100 });
  const hd = axisDim(h.trim(), { scale: 0, offset: 100 });
  return { udim2: `UDim2.new(${luaNum(wd.scale)}, ${luaNum(wd.offset)}, ${luaNum(hd.scale)}, ${luaNum(hd.offset)})`, autoX, autoY };
}

function parseXY(value: string | undefined): [number, number] | null {
  if (!value) return null;
  const match = /^\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*$/.exec(value);
  if (!match) return null;
  return [Number(match[1]), Number(match[2])];
}

const ANCHORS: Record<string, [number, number]> = {
  center: [0.5, 0.5], top: [0.5, 0], bottom: [0.5, 1],
  left: [0, 0.5], right: [1, 0.5],
  topleft: [0, 0], topright: [1, 0], bottomleft: [0, 1], bottomright: [1, 1],
};

function luaNum(n: number): string {
  if (Number.isInteger(n)) return String(n);
  // Luau accepts JS-style decimal literals; finite values only ever reach here (validated upstream).
  return String(n);
}

function colorExpr([r, g, b]: [number, number, number]): string {
  return `Color3.fromRGB(${r}, ${g}, ${b})`;
}

function luaScalar(value: UiScalar): string {
  if (typeof value === "string") return luaString(value);
  if (typeof value === "boolean") return String(value);
  return luaNum(value);
}

function fontExpr(name: string | undefined, fallback: string): string {
  const resolved = name && isUiFontName(name) ? name : isUiFontName(fallback) ? fallback : "Gotham";
  return `Enum.Font.${resolved}`;
}

function textAlignExpr(align: string | undefined): string {
  if (align === "center") return "Enum.TextXAlignment.Center";
  if (align === "right") return "Enum.TextXAlignment.Right";
  return "Enum.TextXAlignment.Left";
}

// ---- prop table builder -----------------------------------------------------

type PropEntry = [string, string];

function propsTable(entries: PropEntry[]): string {
  if (!entries.length) return "{}";
  const body = entries.map(([key, value]) => `      ${key} = ${value},`).join("\n");
  return `{\n${body}\n    }`;
}

function childrenTable(entries: Array<[string, string]>): string | null {
  if (!entries.length) return null;
  const body = entries.map(([key, value]) => `      ${key} = ${indent(value, 6)},`).join("\n");
  return `{\n${body}\n    }`;
}

function indent(source: string, spaces: number): string {
  const pad = " ".repeat(spaces);
  return source.split("\n").map((line, i) => (i === 0 ? line : pad + line)).join("\n");
}

function createElement(className: string, props: PropEntry[], children: Array<[string, string]> = []): string {
  const propsSrc = propsTable(props);
  const childrenSrc = childrenTable(children);
  return childrenSrc
    ? `React.createElement(${luaString(className)}, ${propsSrc}, ${childrenSrc})`
    : `React.createElement(${luaString(className)}, ${propsSrc})`;
}

// ---- shared structural children (UICorner/UIStroke/UIPadding/UIGradient/layouts) --

function cornerElement(radius: number): [string, string] {
  return ["Corner", createElement("UICorner", [["CornerRadius", `UDim.new(0, ${luaNum(radius)})`]])];
}

function strokeElement(color: [number, number, number], thickness: number, transparency: number): [string, string] {
  return ["Stroke", createElement("UIStroke", [
    ["Color", colorExpr(color)],
    ["Thickness", luaNum(thickness)],
    ["Transparency", luaNum(transparency)],
    ["ApplyStrokeMode", "Enum.ApplyStrokeMode.Border"],
  ])];
}

function paddingElement(amount: number): [string, string] {
  const d = `UDim.new(0, ${luaNum(amount)})`;
  return ["Padding", createElement("UIPadding", [
    ["PaddingTop", d], ["PaddingBottom", d], ["PaddingLeft", d], ["PaddingRight", d],
  ])];
}

function gradientElement(colors: [[number, number, number], [number, number, number]], rotation: number): [string, string] {
  return ["Gradient", createElement("UIGradient", [
    ["Color", `ColorSequence.new({ ColorSequenceKeypoint.new(0, ${colorExpr(colors[0])}), ColorSequenceKeypoint.new(1, ${colorExpr(colors[1])}) })`],
    ["Rotation", luaNum(rotation)],
  ])];
}

function grayscaleGradientElement(strength: number, rotation: number): [string, string] {
  const lo = 1 - strength;
  return ["Gradient", createElement("UIGradient", [
    ["Color", `ColorSequence.new({ ColorSequenceKeypoint.new(0, Color3.new(1, 1, 1)), ColorSequenceKeypoint.new(1, Color3.new(${luaNum(lo)}, ${luaNum(lo)}, ${luaNum(lo)})) })`],
    ["Rotation", luaNum(rotation)],
  ])];
}

function listLayoutElement(direction: "vertical" | "horizontal", gap: number, align: string | undefined): [string, string] {
  const horizontalAlign = align === "center" ? "Enum.HorizontalAlignment.Center" : align === "right" ? "Enum.HorizontalAlignment.Right" : "Enum.HorizontalAlignment.Left";
  return ["Layout", createElement("UIListLayout", [
    ["FillDirection", direction === "horizontal" ? "Enum.FillDirection.Horizontal" : "Enum.FillDirection.Vertical"],
    ["Padding", `UDim.new(0, ${luaNum(gap)})`],
    ["SortOrder", "Enum.SortOrder.LayoutOrder"],
    ["HorizontalAlignment", horizontalAlign],
    ["VerticalAlignment", "Enum.VerticalAlignment.Top"],
  ])];
}

function gridLayoutElement(cellSize: [number, number], gap: number): [string, string] {
  return ["Layout", createElement("UIGridLayout", [
    ["CellSize", `UDim2.fromOffset(${luaNum(cellSize[0])}, ${luaNum(cellSize[1])})`],
    ["CellPadding", `UDim2.fromOffset(${luaNum(gap)}, ${luaNum(gap)})`],
    ["SortOrder", "Enum.SortOrder.LayoutOrder"],
  ])];
}

// ---- exporter context --------------------------------------------------------

type BindingIndex = Map<string, UiBinding>; // key: `${nodeId} ${property}`

function bindingIndex(runtime: UiRuntime): BindingIndex {
  const index: BindingIndex = new Map();
  for (const binding of runtime.bindings) index.set(`${binding.nodeId} ${binding.property}`, binding);
  return index;
}

type ExportContext = {
  effects: boolean;
  theme: Theme;
  bindings: BindingIndex;
  diagnostics: ReactExportDiagnostic[];
  placeholderImages: boolean;
  document: UiDocument;
};

/** Bound text/visible/value reads props.state[key], falling back to the compiled default -- see visual translation contract rule 3 (explicit zero/false must survive). */
function stateReadExpr(ctx: ExportContext, nodeId: string, property: "text" | "visible" | "value", literalExpr: string, runtime: UiRuntime): string {
  const binding = ctx.bindings.get(`${nodeId} ${property}`);
  if (!binding) return literalExpr;
  const initial = runtime.initialState[binding.key];
  const read = `(if props.state and props.state[${luaString(binding.key)}] ~= nil then props.state[${luaString(binding.key)}] else ${luaScalar(initial)})`;
  return property === "text" ? `tostring(${read})` : read;
}

function visibleExpr(ctx: ExportContext, node: UiNode, runtime: UiRuntime): string | null {
  const binding = ctx.bindings.get(`${node.id} visible`);
  if (!binding) return node.visible === false ? "false" : null;
  if (ctx.effects) return `UiEffects.visible(${runtime.initialState[binding.key] === true ? "true" : "false"}, ${stateReadExpr(ctx, node.id, "visible", "true", runtime)})`;
  return stateReadExpr(ctx, node.id, "visible", "true", runtime);
}

// ---- per-node-type emission (mirrors buildNodeImpl in 90-gui.luau) ----------

function emitImage(ctx: ExportContext, node: UiNode, field: string): { expr: string; placeholder: boolean } {
  const raw = node.image ?? "";
  if (raw.startsWith("image:")) {
    const id = raw.slice("image:".length);
    const image = ctx.document.images.find((candidate) => candidate.id === id);
    if (image?.assetId) return { expr: luaString(`rbxassetid://${image.assetId}`), placeholder: false };
    ctx.diagnostics.push({
      level: ctx.placeholderImages ? "warning" : "error",
      message: `${field} references image "${id}" with no approved Roblox asset id; ${ctx.placeholderImages ? "using a placeholder" : "export blocked"}`,
      nodeId: node.id,
    });
    return { expr: luaString(""), placeholder: true };
  }
  const numeric = /^\d+$/.test(raw);
  return { expr: luaString(numeric ? `rbxassetid://${raw}` : raw), placeholder: false };
}

function emitCommonPostProps(node: UiNode, extra: PropEntry[]): void {
  if (node.zindex !== undefined) extra.push(["ZIndex", luaNum(node.zindex)]);
}

function emitLabel(ctx: ExportContext, node: UiNode, runtime: UiRuntime): string {
  const theme = ctx.theme;
  const variant = node.variant || "body";
  const fsize = node.textSize ?? (theme.font[`${variant}Size`] as number | undefined) ?? (theme.font.bodySize as number);
  const font = fontExpr(node.font, (theme.font[variant] as string) || (theme.font.body as string));
  const fallbackColor = node.color ? colorExpr(node.color) : variant === "caption" ? colorExpr(theme.palette.textMuted) : colorExpr(theme.palette.text);
  const textExpr = stateReadExpr(ctx, node.id, "text", luaString(node.text ?? ""), runtime);
  const props: PropEntry[] = [
    ["BackgroundTransparency", "1"],
    ["Font", font],
    ["TextSize", luaNum(fsize)],
    ["TextWrapped", "true"],
    ["RichText", "true"],
    ["Text", textExpr],
    ["TextColor3", fallbackColor],
    ["TextXAlignment", textAlignExpr(node.align)],
    ["AutomaticSize", "Enum.AutomaticSize.Y"],
    ["Size", `UDim2.new(1, 0, 0, ${luaNum(fsize + 4)})`],
  ];
  emitCommonPostProps(node, props);
  const children: Array<[string, string]> = [];
  if (node.gradient) children.push(gradientElement(node.gradient.colors, node.gradient.rotation));
  return createElement("TextLabel", props, children);
}

function emitButton(ctx: ExportContext, node: UiNode, runtime: UiRuntime): string {
  const theme = ctx.theme;
  const variant = node.variant || "primary";
  let bg: [number, number, number] | null;
  let txt: [number, number, number];
  let strokeC: [number, number, number];
  if (variant === "secondary") { bg = theme.palette.surfaceAlt; txt = theme.palette.text; strokeC = theme.palette.stroke; }
  else if (variant === "danger") { bg = theme.palette.danger; txt = [255, 255, 255]; strokeC = theme.palette.danger; }
  else if (variant === "ghost") { bg = null; txt = theme.palette.accent; strokeC = theme.palette.accent; }
  else { bg = theme.palette.accent; txt = theme.palette.accentText; strokeC = theme.palette.accent; }

  const props: PropEntry[] = [["AutoButtonColor", "true"]];
  if (variant === "ghost") props.push(["BackgroundTransparency", "1"]);
  else props.push(["BackgroundColor3", colorExpr(node.bg ?? bg!)]);
  const textExpr = stateReadExpr(ctx, node.id, "text", luaString(node.text ?? "Button"), runtime);
  const clickHandler = `function()\n        if props.onInteraction then\n          props.onInteraction(${luaString(node.id)}, "click")\n        end\n      end`;
  props.push(
    ["Text", "\"\""], // native overlay pattern: keep the button's own Text empty; a declared overlay label carries it when a gradient is present
    ["Font", fontExpr(node.font, theme.font.heading as string)],
    ["TextSize", luaNum(node.textSize ?? (theme.font.bodySize as number))],
    ["TextColor3", colorExpr(node.color ?? txt)],
    ["TextXAlignment", textAlignExpr(node.align)],
    ["Size", "UDim2.new(1, 0, 0, 40)"],
    ["[React.Event.Activated]", clickHandler],
  );
  emitCommonPostProps(node, props);
  const padding = Math.floor((node.padding ?? (theme.shape.padding as number)) * 0.5);
  const children: Array<[string, string]> = [
    cornerElement(node.cornerRadius ?? (theme.shape.corner as number)),
    strokeElement(node.strokeColor ?? strokeC, node.strokeThickness ?? (theme.shape.stroke as number), theme.shape.strokeTransparency as number),
    paddingElement(padding),
  ];
  const hasExplicitGradient = node.gradient;
  const hasThemeGradient = node.gradient === undefined && variant !== "ghost";
  if (hasExplicitGradient) children.push(gradientElement((node.gradient as { colors: [[number, number, number], [number, number, number]] }).colors, (node.gradient as { rotation: number }).rotation));
  else if (hasThemeGradient) children.push(grayscaleGradientElement(theme.effects.gradient as number, theme.effects.gradientRotation as number));

  if (hasExplicitGradient || hasThemeGradient) {
    // Declarative equivalent of addButtonTextOverlay: a second, always-on-top label carries the visible
    // text (rule 6 -- overlays must be declared through React, never inserted imperatively after mount).
    children.push(["ButtonText", createElement("TextLabel", [
      ["BackgroundTransparency", "1"],
      ["Size", "UDim2.fromScale(1, 1)"],
      ["Position", "UDim2.fromScale(0, 0)"],
      ["Active", "false"],
      ["Font", fontExpr(node.font, theme.font.heading as string)],
      ["TextSize", luaNum(node.textSize ?? (theme.font.bodySize as number))],
      ["TextColor3", colorExpr(node.color ?? txt)],
      ["TextXAlignment", textAlignExpr(node.align)],
      ["Text", textExpr],
    ])]);
  } else {
    const textIndex = props.findIndex(([key]) => key === "Text");
    props[textIndex] = ["Text", textExpr];
  }
  return createElement("TextButton", props, children);
}

function emitBar(ctx: ExportContext, node: UiNode, runtime: UiRuntime): string {
  const theme = ctx.theme;
  const valueExpr = stateReadExpr(ctx, node.id, "value", luaNum(node.value ?? 0), runtime);
  const props: PropEntry[] = [
    ["BackgroundColor3", colorExpr(node.bg ?? theme.palette.surfaceAlt)],
    ["ClipsDescendants", "true"],
    ["Size", "UDim2.new(1, 0, 0, 20)"],
  ];
  emitCommonPostProps(node, props);
  const cornerRadius = node.cornerRadius ?? (theme.shape.corner as number);
  const children: Array<[string, string]> = [
    cornerElement(cornerRadius),
    strokeElement(theme.palette.stroke, theme.shape.stroke as number, theme.shape.strokeTransparency as number),
  ];
  const fillProps: PropEntry[] = [
    ["BorderSizePixel", "0"],
    ["BackgroundColor3", colorExpr(node.color ?? theme.palette.accent)],
    ["Size", `UDim2.new(${valueExpr}, 0, 1, 0)`],
  ];
  const fillChildren: Array<[string, string]> = [cornerElement(cornerRadius), grayscaleGradientElement(theme.effects.gradient as number, theme.effects.gradientRotation as number)];
  children.push(["Fill", createElement("Frame", fillProps, fillChildren)]);
  if (node.label || node.showValue) {
    const labelText = node.showValue
      ? `${luaString(node.label ? `${node.label}  ` : "")} .. tostring(math.floor((${valueExpr}) * 100)) .. "%"`
      : luaString(node.label ?? "");
    children.push(["BarLabel", createElement("TextLabel", [
      ["BackgroundTransparency", "1"],
      ["Size", "UDim2.new(1, 0, 1, 0)"],
      ["Font", fontExpr(node.font, theme.font.caption as string)],
      ["TextSize", luaNum(theme.font.captionSize as number)],
      ["TextColor3", colorExpr(theme.palette.text)],
      ["Text", labelText],
      ["ZIndex", "2"],
    ])]);
  }
  return createElement("Frame", props, children);
}

function emitIcon(ctx: ExportContext, node: UiNode, runtime: UiRuntime): string {
  const theme = ctx.theme;
  const { expr: imageExpr, placeholder } = emitImage(ctx, node, `node ${node.id}.image`);
  const className = node.button ? "ImageButton" : "ImageLabel";
  const props: PropEntry[] = [];
  if (node.bg) {
    props.push(["BackgroundColor3", colorExpr(node.bg)]);
  } else if (placeholder && ctx.placeholderImages) {
    props.push(["BackgroundColor3", colorExpr(theme.palette.surfaceAlt)]);
  } else {
    props.push(["BackgroundTransparency", "1"]);
  }
  props.push(["Image", imageExpr], ["Size", "UDim2.new(0, 48, 0, 48)"]);
  if (node.button) {
    const clickHandler = `function()\n        if props.onInteraction then\n          props.onInteraction(${luaString(node.id)}, "click")\n        end\n      end`;
    props.push(["[React.Event.Activated]", clickHandler]);
  }
  emitCommonPostProps(node, props);
  const children: Array<[string, string]> = [];
  if (node.bg || (placeholder && ctx.placeholderImages)) children.push(cornerElement(node.cornerRadius ?? (theme.shape.corner as number)));
  return createElement(className, props, children);
}

function emitInput(ctx: ExportContext, node: UiNode, runtime: UiRuntime): string {
  const theme = ctx.theme;
  const textExpr = `tostring(${stateReadExpr(ctx, node.id, "value", luaString(node.text ?? ""), runtime)})`;
  const changeHandler = `function(rbx)\n        if props.onInteraction then\n          props.onInteraction(${luaString(node.id)}, "input", rbx.Text)\n        end\n      end`;
  const props: PropEntry[] = [
    ["BackgroundColor3", colorExpr(node.bg ?? theme.palette.surfaceAlt)],
    ["Text", textExpr],
    ["PlaceholderText", luaString(node.placeholder ?? "")],
    ["PlaceholderColor3", colorExpr(theme.palette.textMuted)],
    ["Font", fontExpr(node.font, theme.font.body as string)],
    ["TextSize", luaNum(node.textSize ?? (theme.font.bodySize as number))],
    ["TextColor3", colorExpr(node.color ?? theme.palette.text)],
    ["TextXAlignment", textAlignExpr(node.align)],
    ["ClearTextOnFocus", "false"],
    ["Size", "UDim2.new(1, 0, 0, 40)"],
    ["[React.Change.Text]", changeHandler],
  ];
  emitCommonPostProps(node, props);
  const children: Array<[string, string]> = [
    cornerElement(node.cornerRadius ?? (theme.shape.corner as number)),
    strokeElement(node.strokeColor ?? theme.palette.stroke, node.strokeThickness ?? (theme.shape.stroke as number), theme.shape.strokeTransparency as number),
    paddingElement(Math.floor((node.padding ?? (theme.shape.padding as number)) * 0.6)),
  ];
  return createElement("TextBox", props, children);
}

function emitDivider(node: UiNode, theme: Theme): string {
  const props: PropEntry[] = [
    ["BackgroundColor3", colorExpr(node.color ?? theme.palette.stroke)],
    ["BackgroundTransparency", luaNum(node.transparency ?? 0.3)],
    ["BorderSizePixel", "0"],
    ["Size", `UDim2.new(1, 0, 0, ${luaNum(node.strokeThickness ?? 1)})`],
  ];
  emitCommonPostProps(node, props);
  return createElement("Frame", props);
}

function emitSpacer(node: UiNode, theme: Theme): string {
  const props: PropEntry[] = [
    ["BackgroundTransparency", "1"],
    ["Size", `UDim2.new(1, 0, 0, ${luaNum(node.gap ?? (theme.shape.gap as number))})`],
  ];
  emitCommonPostProps(node, props);
  return createElement("Frame", props);
}

function emitContainer(ctx: ExportContext, node: UiNode, runtime: UiRuntime): string {
  const theme = ctx.theme;
  const t = node.type;
  const scroll = node.scroll === true && (t === "panel" || t === "list" || t === "grid");
  const manualLayout = node.manualLayout === true;
  const className = scroll ? "ScrollingFrame" : node.mask === "rounded" || node.mask === "ellipse" ? "CanvasGroup" : "Frame";
  const props: PropEntry[] = [];
  if (scroll) {
    const scrollAxis = t === "grid" ? "xy" : node.fill === "horizontal" ? "x" : "y";
    props.push(
      ["ScrollBarThickness", "6"],
      ["CanvasSize", "UDim2.new(0, 0, 0, 0)"],
      ["AutomaticCanvasSize", scrollAxis === "xy" ? "Enum.AutomaticSize.XY" : scrollAxis === "x" ? "Enum.AutomaticSize.X" : "Enum.AutomaticSize.Y"],
      ["ScrollingDirection", scrollAxis === "xy" ? "Enum.ScrollingDirection.XY" : scrollAxis === "x" ? "Enum.ScrollingDirection.X" : "Enum.ScrollingDirection.Y"],
    );
  }
  if (t === "list") {
    if (node.bg) props.push(["BackgroundColor3", colorExpr(node.bg)]);
    else props.push(["BackgroundTransparency", "1"]);
  } else {
    props.push(["BackgroundColor3", colorExpr(node.bg ?? theme.palette.surface)]);
  }
  props.push(["Size", "UDim2.new(0, 300, 0, 200)"]);
  emitCommonPostProps(node, props);

  const children: Array<[string, string]> = [];
  if (t !== "list") {
    children.push(
      cornerElement(node.cornerRadius ?? (theme.shape.corner as number)),
      strokeElement(node.strokeColor ?? theme.palette.stroke, node.strokeThickness ?? (theme.shape.stroke as number), theme.shape.strokeTransparency as number),
    );
  }
  if (!manualLayout) children.push(paddingElement(node.padding ?? (theme.shape.padding as number)));

  const gradientEligible = node.scroll !== true;
  if (gradientEligible) {
    if (node.gradient) {
      children.push(gradientElement(node.gradient.colors, node.gradient.rotation));
    } else if (node.gradient === undefined && t !== "list") {
      children.push(grayscaleGradientElement(theme.effects.gradient as number, theme.effects.gradientRotation as number));
    }
  }

  let childLayoutDir: "vertical" | "horizontal" | "grid" | null = manualLayout ? null : (node.fill as "vertical" | "horizontal" | undefined) ?? null;
  if (node.title && !childLayoutDir && !manualLayout) childLayoutDir = "vertical";

  if (t === "grid" && !manualLayout) {
    const cellSize = parseXY(node.cellSize) ?? [100, 100];
    children.push(gridLayoutElement(cellSize as [number, number], node.gap ?? (theme.shape.gap as number)));
    (node.children ?? []).forEach((child, index) => {
      children.push([luaKey(child.id), withLayoutOrder(emitNode(ctx, child, "grid", runtime), index + 1)]);
    });
  } else {
    if (childLayoutDir) children.push(listLayoutElement(childLayoutDir, node.gap ?? (theme.shape.gap as number), node.align));
    if (node.title) {
      const titlePadding = node.padding ?? (theme.shape.padding as number);
      children.push(["Title", createElement("TextLabel", [
        ["BackgroundTransparency", "1"],
        ["Size", `UDim2.new(1, 0, 0, ${luaNum((theme.font.headingSize as number) + 6)})`],
        ["Font", fontExpr(node.font, theme.font.heading as string)],
        ["TextSize", luaNum(theme.font.headingSize as number)],
        ["TextColor3", colorExpr(theme.palette.text)],
        ["Text", luaString(node.title ?? "")],
        ["TextXAlignment", "Enum.TextXAlignment.Left"],
        ["LayoutOrder", "-1"],
        ...(manualLayout ? [["Position", `UDim2.fromOffset(${luaNum(titlePadding)}, ${luaNum(titlePadding)})`] as PropEntry] : []),
      ])]);
    }
    (node.children ?? []).forEach((child, index) => {
      children.push([luaKey(child.id), withLayoutOrder(emitNode(ctx, child, childLayoutDir, runtime), index + 1)]);
    });
  }

  if (node.shape || node.texture || node.dropShadow || node.highlight) {
    const modifiers = new Set(["Corner", "Stroke", "Gradient"]);
    const content = children.filter(([key]) => !modifiers.has(key));
    return createElement(className, props, [
      ...children.filter(([key]) => modifiers.has(key)),
      ["BuildKitUiContent", createElement("Frame", [["Name", luaString("BuildKitUiContent")], ["BackgroundTransparency", "1"], ["BorderSizePixel", "0"], ["Size", "UDim2.fromScale(1, 1)"], ["ZIndex", luaNum((node.zindex ?? 1) + 1)]], content)],
    ]);
  }
  return createElement(className, props, children);
}

/** Sets LayoutOrder on an already-built element's outer props table via a lightweight source rewrite. */
function withLayoutOrder(elementSrc: string, order: number): string {
  return elementSrc.replace(/^(UiEffects\.element\()?React\.createElement\(([^,]+), \{\n/, (_match, wrapper, className) => `${wrapper || ""}React.createElement(${className}, {\n      LayoutOrder = ${order},\n`);
}

function applyPlacementAndSize(elementSrc: string, node: UiNode, inLayout: boolean, visible: string | null): string {
  const extra: PropEntry[] = [["Name", luaString(node.name || node.id)]];
  if (visible !== null) extra.push(["Visible", visible]);
  const size = parseSize(node.size);
  if (size) {
    extra.push(["Size", size.udim2]);
    if (size.autoX || size.autoY) {
      extra.push(["AutomaticSize", size.autoX && size.autoY ? "Enum.AutomaticSize.XY" : size.autoX ? "Enum.AutomaticSize.X" : "Enum.AutomaticSize.Y"]);
    } else {
      extra.push(["AutomaticSize", "Enum.AutomaticSize.None"]);
    }
  }
  if (node.transparency !== undefined && node.type !== "divider" && node.type !== "label") {
    extra.push(["BackgroundTransparency", luaNum(node.transparency)]);
  }
  if (!inLayout) {
    const point = parseXY(node.position);
    if (point) {
      extra.push(["AnchorPoint", "Vector2.new(0, 0)"], ["Position", `UDim2.fromOffset(${luaNum(point[0])}, ${luaNum(point[1])})`]);
    } else {
      const anchor = ANCHORS[node.anchor ?? "center"];
      if (anchor) {
        const offset = parseXY(node.offset) ?? [0, 0];
        extra.push(["AnchorPoint", `Vector2.new(${luaNum(anchor[0])}, ${luaNum(anchor[1])})`]);
        extra.push(["Position", `UDim2.new(${luaNum(anchor[0])}, ${luaNum(offset[0])}, ${luaNum(anchor[1])}, ${luaNum(offset[1])})`]);
      }
    }
  }
  if (!extra.length) return elementSrc;
  // Replace only the outer table's single-line defaults; nested children are indented further.
  for (const [key] of extra) elementSrc = elementSrc.replace(new RegExp(`^ {6}${key} = [^\\n]*,\\n`, "m"), "");
  return elementSrc.replace(/^React\.createElement\(([^,]+), \{\n/, () => {
    const lines = extra.map(([key, value]) => `      ${key} = ${value},`).join("\n");
    const className = /^React\.createElement\(([^,]+),/.exec(elementSrc)![1];
    return `React.createElement(${className}, {\n${lines}\n`;
  });
}

function emitNode(ctx: ExportContext, node: UiNode, layoutDir: "vertical" | "horizontal" | "grid" | null, runtime: UiRuntime): string {
  const type: UiNodeType = node.type;
  const element = type === "label" ? emitLabel(ctx, node, runtime)
    : type === "button" ? emitButton(ctx, node, runtime)
    : type === "bar" ? emitBar(ctx, node, runtime)
    : type === "icon" ? emitIcon(ctx, node, runtime)
    : type === "input" ? emitInput(ctx, node, runtime)
    : type === "divider" ? emitDivider(node, ctx.theme)
    : type === "spacer" ? emitSpacer(node, ctx.theme)
    : emitContainer(ctx, node, runtime);
  const placed = applyPlacementAndSize(element, node, layoutDir !== null, visibleExpr(ctx, node, runtime));
  return ctx.effects ? `UiEffects.element(${placed.replace(/^(React\.createElement\([^,]+, \{\n)/, `$1      [React.Ref] = function(value) effectNodes.current[${luaString(node.id)}] = value end,\n`)}, ${luaString(node.id)}, EFFECT_ROOT, EFFECT_THEME)` : placed;
}

function luaData(value: unknown): string {
  if (value === null || value === undefined) return "nil";
  if (typeof value === "string") return luaString(value);
  if (typeof value === "number") return luaNum(value);
  if (typeof value === "boolean") return value ? "true" : "false";
  if (Array.isArray(value)) return `{ ${value.map(luaData).join(", ")} }`;
  return `{ ${Object.entries(value as Record<string, unknown>).map(([key, item]) => `[${luaString(key)}] = ${luaData(item)}`).join(", ")} }`;
}

function effectsDocument(ctx: ExportContext, root: UiNode): UiNode {
  const node = structuredClone(root);
  if (node.texture?.kind === "image") {
    const resolved = emitImage(ctx, { ...node, image: node.texture.image }, "background texture");
    // Missing assets are already diagnosed above; placeholders do not invent asset IDs.
    if (resolved.placeholder) {
      delete node.texture;
      // Placeholder rendering cannot animate an absent image; keep unrelated tracks.
      for (const clip of node.animations || []) for (const frame of clip.keyframes) { delete frame.values.textureOffset; delete frame.values.textureOpacity; }
      node.animations = node.animations?.filter(clip => Object.keys(clip.keyframes[0].values).length);
    }
    else {
      const raw = node.texture.image!;
      node.texture.image = raw.startsWith("image:") ? `rbxassetid://${ctx.document.images.find(image => image.id === raw.slice(6))!.assetId}` : /^\d+$/.test(raw) ? `rbxassetid://${raw}` : raw;
    }
  }
  if (node.children) node.children = node.children.map(child => effectsDocument(ctx, child));
  return node;
}

function effectsHooks(): string {
  return `  local effectNodes = React.useRef({})
  local effectController = React.useRef(nil)
  React.useEffect(function()
    local controller = UiEffects.runtime(EFFECT_ROOT, effectNodes.current, props.state or INITIAL_STATE, EFFECT_THEME)
    effectController.current = controller
    return function() controller.destroy(); effectController.current = nil end
  end, {})
  React.useEffect(function()
    local controller = effectController.current
    if not controller then return end
    local state = props.state or INITIAL_STATE
    for nodeId, key in pairs(VISIBLE_BINDINGS) do
      local value = state[key]
      if value == nil then value = INITIAL_STATE[key] end
      controller.setVisible(nodeId, value == true)
    end
    controller.updateState(state)
  end, { props.state })
`;
}

// ---- reducer data (Phase 2: standalone demo wrapper) -------------------------

/**
 * Baked, read-only mirror of what compileUiRuntime/interact() need at runtime:
 * per-node parent chain, visibility bindings/static-hidden flags, and the
 * action lists per (nodeId, event). Structure is fixed at export time (it's the
 * document's own tree); only `state` varies at runtime.
 */
function buildReducerData(document: UiDocument, runtime: UiRuntime): ReactReducerData {
  const parents: Record<string, string> = {};
  const nodesById = new Map<string, UiNode>();
  const stack: Array<{ node: UiNode; parent?: string }> = [{ node: document.root }];
  while (stack.length) {
    const { node, parent } = stack.pop()!;
    nodesById.set(node.id, node);
    if (parent !== undefined) parents[node.id] = parent;
    for (const child of node.children ?? []) stack.push({ node: child, parent: node.id });
  }
  const visibleBindingKeys: Record<string, string> = {};
  for (const binding of runtime.bindings) {
    if (binding.property === "visible") visibleBindingKeys[binding.nodeId] = binding.key;
  }
  const staticHidden: Record<string, true> = {};
  for (const node of nodesById.values()) {
    if (node.visible === false && !visibleBindingKeys[node.id]) staticHidden[node.id] = true;
  }
  const interactions: Record<string, UiAction[]> = {};
  for (const interaction of runtime.interactions) {
    interactions[`${interaction.nodeId}|${interaction.event}`] = interaction.actions;
  }
  return { interactions, visibleBindingKeys, staticHidden, parents, initialState: runtime.initialState };
}

/**
 * Pure JS/TS mirror of the generated Lua reducer below, over the exact same
 * `ReactReducerData`. Exists so callers/tests can check action-sequence
 * equivalence against `compileUiRuntime`/`interact()` without a Luau runtime;
 * keep this and the emitted Lua (`emitReducerFunctions`) in lockstep by hand.
 */
export function simulateReducer(data: ReactReducerData, state: Record<string, UiScalar>, nodeId: string, event: "click" | "input", value?: UiScalar): Record<string, UiScalar> {
  let current: string | undefined = nodeId;
  while (current !== undefined) {
    const bindingKey = data.visibleBindingKeys[current];
    if (bindingKey !== undefined) {
      if (state[bindingKey] !== true) return state;
    } else if (data.staticHidden[current]) {
      return state;
    }
    current = data.parents[current];
  }
  const actions = data.interactions[`${nodeId}|${event}`];
  if (!actions) return state;
  const next = { ...state };
  for (const action of actions) {
    const rawValue = action.value === "$input" ? value : action.value;
    if (action.type === "set") {
      next[action.key] = rawValue as UiScalar;
    } else if (action.type === "increment") {
      const amount = typeof rawValue === "number" ? rawValue : 1;
      next[action.key] = (next[action.key] as number) + amount;
    } else {
      next[action.key] = !next[action.key];
    }
  }
  return next;
}

function luaRecordTable<T>(entries: Array<[string, T]>, valueExpr: (value: T) => string): string {
  if (!entries.length) return "{}";
  const sorted = [...entries].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const body = sorted.map(([key, value]) => `    ${luaKey(key)} = ${valueExpr(value)},`).join("\n");
  return `{\n${body}\n  }`;
}

function luaActionListExpr(actions: UiAction[]): string {
  const items = actions.map((action) => {
    const fields = [`type = ${luaString(action.type)}`, `key = ${luaString(action.key)}`];
    if (Object.hasOwn(action, "value")) fields.push(`value = ${luaScalar(action.value as UiScalar)}`);
    return `{ ${fields.join(", ")} }`;
  });
  return `{ ${items.join(", ")} }`;
}

function emitReducerData(data: ReactReducerData): string {
  const interactions = luaRecordTable(Object.entries(data.interactions), luaActionListExpr);
  const visibleBindings = luaRecordTable(Object.entries(data.visibleBindingKeys), (key) => luaString(key));
  const staticHidden = luaRecordTable(Object.entries(data.staticHidden), () => "true");
  const parents = luaRecordTable(Object.entries(data.parents), (parentId) => luaString(parentId));
  const initialState = luaRecordTable(Object.entries(data.initialState), luaScalar);
  return [
    `local INTERACTIONS = ${interactions}`,
    `local VISIBLE_BINDINGS = ${visibleBindings}`,
    `local STATIC_HIDDEN = ${staticHidden}`,
    `local NODE_PARENTS = ${parents}`,
    `local INITIAL_STATE = ${initialState}`,
  ].join("\n");
}

/**
 * The reducer itself: hidden-target/hidden-ancestor rejection, then one atomic
 * pass over the interaction's actions. Mirrors ui-workbench.ts's `interact()`
 * exactly, minus the type-guard throws (the baked document/actions are already
 * validated at export time, so a mismatch here can't happen) -- see
 * `simulateReducer` above for the equivalence-tested TS mirror.
 */
function emitReducerFunctions(): string {
  return `local function isVisible(nodeId, state)
  local current = nodeId
  while current ~= nil do
    local key = VISIBLE_BINDINGS[current]
    if key ~= nil then
      if state[key] ~= true then
        return false
      end
    elseif STATIC_HIDDEN[current] then
      return false
    end
    current = NODE_PARENTS[current]
  end
  return true
end

local function reduceInteraction(state, nodeId, event, value)
  if not isVisible(nodeId, state) then
    return state
  end
  local actions = INTERACTIONS[nodeId .. "|" .. event]
  if actions == nil then
    return state
  end
  local next = {}
  for k, v in pairs(state) do
    next[k] = v
  end
  for _, action in ipairs(actions) do
    local rawValue = action.value
    if rawValue == "$input" then
      rawValue = value
    end
    if action.type == "set" then
      next[action.key] = rawValue
    elseif action.type == "increment" then
      local amount = rawValue
      if amount == nil then
        amount = 1
      end
      next[action.key] = next[action.key] + amount
    else
      next[action.key] = not next[action.key]
    end
  end
  return next
end`;
}

function emitDemoComponent(componentName: string): string {
  return `local function ${componentName}Demo(props)
  props = props or {}
  local initialState = props.initialState or INITIAL_STATE
  local state, dispatch = React.useReducer(function(prevState, action)
    return reduceInteraction(prevState, action.nodeId, action.event, action.value)
  end, initialState)
  local onInteraction = React.useCallback(function(nodeId, event, value)
    dispatch({ nodeId = nodeId, event = event, value = value })
  end, {})
  return React.createElement(${componentName}, {
    state = state,
    onInteraction = onInteraction,
  })
end`;
}

function emitMountExample(componentName: string, generatedFileName: string): string {
  const moduleName = generatedFileName.replace(/\.luau$/, "");
  return `--!strict
-- Generated by BuildKit's React Lua exporter. Re-exporting this document REPLACES this file.
-- Mount/unmount example for ${componentName}Demo. Copy the pattern into your own
-- LocalScript rather than depending on this file's name, path, or being run as-is.
--
-- EDIT ME: this assumes the generated component module sits next to this script
-- (a common Rojo layout) and that this script runs on the client with a PlayerGui
-- available. Adjust both requires/paths for your project.
local ReplicatedStorage = game:GetService("ReplicatedStorage")
local Players = game:GetService("Players")
local React = require(ReplicatedStorage.Packages.React)
local ReactRoblox = require(ReplicatedStorage.Packages.ReactRoblox)
local ${componentName}Module = require(script.Parent:WaitForChild(${luaString(moduleName)}))

local playerGui = Players.LocalPlayer:WaitForChild("PlayerGui")
local container = Instance.new("ScreenGui")
container.Name = ${luaString(`${componentName}Mount`)}
container.ResetOnSpawn = false
container.Parent = playerGui

local root = ReactRoblox.createRoot(container)
root:render(React.createElement(${componentName}Module.${componentName}Demo))

-- Tear the mounted UI down cleanly. Never leave a mounted root or its container
-- behind (e.g. on script cleanup, place teardown, or re-mounting with a
-- different target). A LocalScript's return value can't be called by anything
-- else, so this wires cleanup to the script instance's own removal instead of
-- returning a dangling callback -- copy the *pattern* (call both root:unmount()
-- and container:Destroy() together), not this exact trigger, into your own
-- lifecycle hook.
local function unmount()
  root:unmount()
  container:Destroy()
end
script.Destroying:Connect(unmount)
`;
}

// ---- top-level document export -----------------------------------------------

function fileHeader(document: UiDocument, revision: number | undefined): string {
  const lines = [
    "--!strict",
    "-- Generated by BuildKit's React Lua exporter. Re-exporting this document REPLACES this file.",
    "-- Do not hand-edit; put handwritten host/controller code in a separate module.",
    `-- Source document: ${document.id}${revision !== undefined ? ` (revision ${revision})` : ""}`,
    `-- Exporter version: ${EXPORTER_VERSION}`,
    "--",
    "-- EDIT ME: point this at your project's React Lua module (e.g. a Wally/Rojo Packages folder).",
    "local ReplicatedStorage = game:GetService(\"ReplicatedStorage\")",
    "local React = require(ReplicatedStorage.Packages.React)",
    "",
  ];
  return lines.join("\n");
}

/**
 * Export a validated UiDocument to React Lua source. Pure and read-only: does not
 * write to Studio, upload assets, mutate the document, or run the generated code.
 *
 * Returns one `<Name>.generated.luau` module exporting `{ <Name> = <controlled
 * view>, <Name>Demo = <standalone reducer-backed wrapper> }`, plus an optional
 * `<Name>.example.client.luau` mount/unmount example (see `includeMountExample`).
 */
export function exportReactLua(document: UiDocument, revision: number | undefined, options: ReactExportOptions = {}): ReactExportResult {
  const runtime = compileUiRuntime(document);
  const theme = normalizeGuiSpec({ name: document.name, theme: document.theme, root: document.root }).theme as Theme;
  const hasEffects = (node: UiNode): boolean => EFFECT_KEYS.some(key => Object.hasOwn(node, key)) || (node.children ?? []).some(hasEffects);
  const ctx: ExportContext = {
    effects: hasEffects(document.root),
    theme,
    bindings: bindingIndex(runtime),
    diagnostics: [],
    placeholderImages: options.placeholderImages === true,
    document,
  };

  const bodySrc = emitNode(ctx, document.root, null, runtime);
  const componentName = safeComponentName(document.id);
  const effectRoot = ctx.effects ? effectsDocument(ctx, document.root) : null;

  const reducerData = buildReducerData(document, runtime);
  if (options.previewState !== undefined) {
    reducerData.initialState = validateStateForRuntime(options.previewState, document, runtime, "previewState");
  }

  const source = `${fileHeader(document, revision)}
${emitReducerData(reducerData)}
${effectRoot ? `local UiEffects = require(script.Parent:WaitForChild(${luaString(`${componentName}.effects`)}))\nlocal EFFECT_ROOT = ${luaData(effectRoot)}\nlocal EFFECT_THEME = ${luaData(theme)}\n` : ""}

local function ${componentName}(props)
  props = props or {}
${ctx.effects ? effectsHooks() : ""}
  return ${indent(bodySrc, 2)}
end

${emitReducerFunctions()}

${emitDemoComponent(componentName)}

return { ${componentName} = ${componentName}, ${componentName}Demo = ${componentName}Demo }
`;

  const errorCount = ctx.diagnostics.filter((d) => d.level === "error").length;
  if (errorCount > 0) {
    return { files: [], diagnostics: ctx.diagnostics, documentId: document.id, revision, reducerData };
  }
  const generatedFileName = `${componentName}.generated.luau`;
  const files: ReactExportFile[] = [{ name: generatedFileName, source }];
  if (ctx.effects) files.push({ name: `${componentName}.effects.luau`, source: readFileSync(new URL("../plugin/src/92-ui-effects.luau", import.meta.url), "utf8") });
  if (options.includeStory === true) {
    files.push({ name: `${componentName}.story.luau`, source: `-- Generated HUD story; edit the BuildKit document and re-export.\nlocal React = require(game:GetService("ReplicatedStorage").Packages.React)\nlocal Hud = require(script.Parent:WaitForChild(${luaString(`${componentName}.generated`)}))\nreturn { story = function() return React.createElement(Hud.${componentName}Demo) end }\n` });
  }
  if (options.includeMountExample !== false) {
    files.push({ name: `${componentName}.example.client.luau`, source: emitMountExample(componentName, generatedFileName) });
  }
  return { files, diagnostics: ctx.diagnostics, documentId: document.id, revision, reducerData };
}
