import { compileUiRuntime, parseUiDocument, type UiDocument, type UiNode } from "./ui-workbench.js";

export type InputQaIssue = {
  severity: "error" | "warning";
  code: "invalid-document" | "invalid-target" | "small-touch-target" | "unknown-touch-target" | "not-selectable" | "missing-next-selection" | "compiled-mismatch";
  path: string;
  message: string;
};

export type InputQaReport = {
  ok: boolean;
  target: { width: number; height: number };
  controls: number;
  issues: InputQaIssue[];
  skipped: string[];
};

export type InputQaOptions = { target?: { width: number; height: number }; failOnWarnings?: boolean };

const CONTROL_TYPES = new Set(["button", "input"]);
const COMPILED_CONTROL_CLASSES = new Set(["TextButton", "ImageButton", "TextBox"]);
const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);
const issue = (severity: InputQaIssue["severity"], code: InputQaIssue["code"], path: string, message: string): InputQaIssue => ({ severity, code, path, message });

function dimension(value: unknown, base: number): number | null {
  if (typeof value !== "string") return null;
  if (value === "fill" || value === "auto") return null;
  const match = /^\s*(-?\d+(?:\.\d+)?)(%)?\s*$/.exec(value);
  if (!match) return null;
  const amount = Number(match[1]);
  return Number.isFinite(amount) ? (match[2] ? base * amount / 100 : amount) : null;
}

function dimensions(size: unknown, parent: { width: number; height: number }) {
  if (typeof size !== "string") return null;
  const parts = size.split(",");
  if (parts.length !== 2) return null;
  const width = dimension(parts[0], parent.width);
  const height = dimension(parts[1], parent.height);
  return width === null || height === null ? null : { width, height };
}

function controlsFromTree(root: unknown, path = "root", out: Array<{ node: Record<string, unknown>; path: string; parentSize: { width: number; height: number } | null }> = [], parentSize: { width: number; height: number } | null = null, compiled = false) {
  if (!isRecord(root)) return out;
  const type = String(root.type ?? "");
  const className = String(root.className ?? root.ClassName ?? "");
  const isControl = compiled ? (COMPILED_CONTROL_CLASSES.has(className) || className === "GuiButton") : (CONTROL_TYPES.has(type) || (type === "icon" && root.button === true));
  if (isControl) out.push({ node: root, path, parentSize });
  const ownSize = compiled ? null : dimensions(root.size, parentSize ?? { width: 0, height: 0 });
  const childParent = ownSize;
  if (Array.isArray(root.children)) root.children.forEach((child, index) => controlsFromTree(child, `${path}.children[${index}]`, out, childParent, compiled));
  return out;
}

function compiledControls(compiled: unknown) {
  const roots: unknown[] = [];
  if (isRecord(compiled) && compiled.root) roots.push(compiled.root);
  if (Array.isArray(compiled)) for (const op of compiled) if (isRecord(op) && isRecord(op.args) && op.args.root) roots.push(op.args.root);
  return roots.flatMap((root) => controlsFromTree(root, "root", [], null, true));
}

function compiledProperty(node: Record<string, unknown>, name: string): unknown {
  for (const container of [node, isRecord(node.properties) ? node.properties : null, isRecord(node.props) ? node.props : null]) {
    if (container && Object.hasOwn(container, name)) return container[name];
    const lower = name[0].toLowerCase() + name.slice(1);
    if (container && Object.hasOwn(container, lower)) return container[lower];
  }
  return undefined;
}

export function runInputQa(input: { document: UiDocument | unknown; compiledOps?: unknown }, options: InputQaOptions = {}): InputQaReport {
  const target = options.target ?? { width: 736, height: 414 };
  const issues: InputQaIssue[] = [];
  const skipped: string[] = ["touch injection", "gamepad simulation", "gamepad mapping is not represented by UiDocument; compiled selection readback is required"];
  if (!Number.isFinite(target.width) || !Number.isFinite(target.height) || target.width <= 0 || target.height <= 0 || target.width > 16384 || target.height > 16384) return { ok: false, target, controls: 0, issues: [issue("error", "invalid-target", "target", "target width and height must be finite positive values no larger than 16384")], skipped };
  let document: UiDocument;
  try { document = parseUiDocument(input.document); compileUiRuntime(document); }
  catch (error) { return { ok: false, target, controls: 0, issues: [issue("error", "invalid-document", "document", error instanceof Error ? error.message : String(error))], skipped }; }

  const controls = controlsFromTree(document.root, "root", [], target);
  for (const { node, path, parentSize } of controls) {
    const size = parentSize ? dimensions(node.size, parentSize) : null;
    if (!size) issues.push(issue("warning", "unknown-touch-target", path, "control size is fill/auto/implicit; verify its rendered Roblox GuiObject size on the target device"));
    else if (size.width < 44 || size.height < 44) issues.push(issue("error", "small-touch-target", path, `control touch target is ${size.width}x${size.height}px; minimum is 44x44px`));
  }

  const compiled = compiledControls(input.compiledOps);
  if (input.compiledOps === undefined) skipped.push("compiled Roblox Selectable/NextSelection readback");
  if (input.compiledOps !== undefined && compiled.length < controls.length) issues.push(issue("error", "compiled-mismatch", "compiledOps", `compiled Roblox UI exposes ${compiled.length} controls for ${controls.length} authored controls`));
  for (const { node, path } of compiled) {
    const selectable = compiledProperty(node, "Selectable");
    if (selectable !== true) issues.push(issue("error", "not-selectable", path, "compiled GuiButton/GuiObject is not Selectable"));
    const next = ["NextSelectionUp", "NextSelectionDown", "NextSelectionLeft", "NextSelectionRight"].some((key) => compiledProperty(node, key) !== undefined && compiledProperty(node, key) !== null && compiledProperty(node, key) !== "");
    if (compiled.length > 1 && !next) issues.push(issue("warning", "missing-next-selection", path, "compiled control has no NextSelection neighbor wiring"));
  }
  const blocking = issues.some((entry) => entry.severity === "error" || (options.failOnWarnings && entry.severity === "warning"));
  return { ok: !blocking, target, controls: controls.length, issues, skipped };
}
