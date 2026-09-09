import { createHash } from "node:crypto";
import { mkdir, readFile, readdir, stat } from "node:fs/promises";
import path from "node:path";
import { DATA_DIR } from "./data-paths.js";
import { writeAtomicFile } from "./atomic-file.js";
import { guiNode, isUiFontName, THEME_NAMES, THEME_PRESETS, type UiFontName } from "./gui.js";
import { validateUiImage } from "./ui-images.js";
import { EFFECT_KEYS, validateNodeEffects, validateEffectReferences, type UiEffects } from "../viewer/ui-effects.js";

export type UiScalar = string | number | boolean;

export const UI_WORKBENCH_LIMITS = Object.freeze({
  maxNodes: 512,
  maxDepth: 32,
  maxStateEntries: 256,
  maxStateKeyLength: 128,
  maxStateStringLength: 4_096,
  maxInteractions: 512,
  maxBindings: 512,
  maxActions: 2_048,
  maxActionsPerInteraction: 32,
  maxConnections: 512,
  maxPositioningPanels: 512,
  maxImages: 32,
  maxImageBytes: 20 * 1024 * 1024,
  maxImageBytesTotal: 40 * 1024 * 1024,
  maxBundleBytes: 64 * 1024 * 1024,
  maxNameLength: 160,
  maxNodeStringLength: 2_048,
  maxThemeEntries: 128,
  maxThemeStringLength: 128,
});

export const UI_WORKBENCH_DIRECTORY = "ui-workbench";
export const UI_WORKBENCH_FILE_EXTENSION = ".json";

const NODE_TYPES = [
  "panel", "label", "button", "bar", "list", "grid", "icon", "input", "divider", "spacer",
] as const;
export type UiNodeType = typeof NODE_TYPES[number];

const SCROLLABLE_NODE_TYPES = new Set<UiNodeType>(["panel", "list", "grid"]);
const CONTAINER_NODE_TYPES = new Set<UiNodeType>(["panel", "list", "grid"]);
const GRADIENT_NODE_TYPES = new Set<UiNodeType>(["label", "button", "panel", "list", "grid"]);
const DIMENSION_FIELDS = new Set(["size", "position", "offset", "cellSize"]);
const NODE_KEYS = new Set([
  ...EFFECT_KEYS,
  "id", "type", "name", "text", "title", "variant", "font", "size", "anchor", "position", "offset", "fill",
  "align", "padding", "gradient", "manualLayout", "gap", "value", "label", "showValue", "image", "placeholder", "cellSize", "bg",
  "color", "strokeColor", "cornerRadius", "strokeThickness", "transparency", "textSize", "zindex", "visible",
  "shadow", "ignoreInset", "button", "scroll", "children",
]);
const NODE_COPY_KEYS = [...NODE_KEYS].filter((key) => key !== "id" && key !== "children");
const UNSAFE_KEYS = new Set(["__proto__", "prototype", "constructor"]);
const TOP_LEVEL_KEYS = new Set([
  "version", "id", "name", "theme", "root", "initialState", "interactions", "bindings", "images", "connections", "positioning", "previewState",
]);
const THEME_GROUPS = new Set(["palette", "font", "shape", "effects"]);
const THEME_TOKEN_KEYS = {
  palette: new Set(Object.keys(THEME_PRESETS.noir.palette)),
  font: new Set(Object.keys(THEME_PRESETS.noir.font)),
  shape: new Set(Object.keys(THEME_PRESETS.noir.shape)),
  effects: new Set(Object.keys(THEME_PRESETS.noir.effects)),
} as const;
const CONNECTION_KEYS = new Set(["id", "fromPanelId", "toPanelId", "triggerNodeId", "hideStartingPanel"]);
const POSITIONING_KEYS = new Set(["panelIds", "imports"]);
const PANEL_VISIBILITY_KEY_PREFIX = "__ui_panel_visible_";
const ASSET_ID_RE = /^(?:rbxassetid:\/\/)?[1-9]\d{0,19}$/;
const RESERVED_DOCUMENT_IDS = new Set(["con", "prn", "aux", "nul", ...Array.from({ length: 9 }, (_, index) => `com${index + 1}`), ...Array.from({ length: 9 }, (_, index) => `lpt${index + 1}`)]);
const UI_HISTORY_LIMIT = 50;
const MAX_HISTORY_LABEL_LENGTH = 120;

export type UiRgb = [number, number, number];
export type UiTheme = {
  palette?: Partial<Record<"bg" | "surface" | "surfaceAlt" | "accent" | "accentText" | "text" | "textMuted" | "stroke" | "success" | "danger" | "warning", UiRgb>>;
  font?: Partial<Record<"title" | "titleSize" | "heading" | "headingSize" | "body" | "bodySize" | "caption" | "captionSize", string | number>>;
  shape?: Partial<Record<"corner" | "stroke" | "strokeTransparency" | "padding" | "gap", number>>;
  effects?: Partial<Record<"gradient" | "gradientRotation", number>> & { shadow?: boolean };
};

export type UiNode = UiEffects & {
  id: string;
  type: UiNodeType;
  name?: string;
  text?: string;
  title?: string;
  variant?: string;
  font?: UiFontName;
  size?: string;
  anchor?: string;
  position?: string;
  offset?: string;
  fill?: "vertical" | "horizontal";
  align?: "left" | "center" | "right";
  padding?: number;
  gradient?: false | { colors: [UiRgb, UiRgb]; rotation: number };
  manualLayout?: boolean;
  gap?: number;
  value?: number;
  label?: string;
  showValue?: boolean;
  image?: string;
  placeholder?: string;
  cellSize?: string;
  bg?: UiRgb;
  color?: UiRgb;
  strokeColor?: UiRgb;
  cornerRadius?: number;
  strokeThickness?: number;
  transparency?: number;
  textSize?: number;
  zindex?: number;
  visible?: boolean;
  shadow?: boolean;
  ignoreInset?: boolean;
  button?: boolean;
  scroll?: boolean;
  children?: UiNode[];
};

export type UiAction = {
  type: "set" | "increment" | "toggle";
  key: string;
  value?: UiScalar;
};

export type UiInteraction = {
  nodeId: string;
  event: "click" | "input";
  actions: UiAction[];
};

export type UiConnection = {
  id: string;
  fromPanelId: string;
  toPanelId: string;
  triggerNodeId: string;
  hideStartingPanel: boolean;
};

export type UiPositioning = {
  panelIds: string[];
  imports?: { id: string; name: string; rootId: string }[];
};

export type UiBinding = {
  nodeId: string;
  property: "text" | "visible" | "value";
  key: string;
};

export type UiImage = {
  id: string;
  name: string;
  mimeType: "image/png" | "image/jpeg";
  dataBase64: string;
  assetId?: string;
};

export type UiDocument = {
  version: 1;
  id: string;
  name: string;
  theme?: string | UiTheme;
  root: UiNode;
  initialState: Record<string, UiScalar>;
  interactions: UiInteraction[];
  bindings: UiBinding[];
  images: UiImage[];
  connections?: UiConnection[];
  positioning?: UiPositioning;
};

export type UiRuntime = {
  initialState: Record<string, UiScalar>;
  interactions: UiInteraction[];
  bindings: UiBinding[];
};

export type UiDocumentExport = UiDocument & { previewState?: Record<string, UiScalar> };

export type UiHistoryEntry = { index: number; label: string };

export type UiHistory = {
  entries: UiHistoryEntry[];
  index: number;
  canUndo: boolean;
  canRedo: boolean;
};

export type UiSnapshot = {
  revision: number;
  document: UiDocument | null;
  state: Record<string, UiScalar>;
  history: UiHistory;
  runtime?: UiRuntime;
};

export type UiDocumentSummary = { id: string; name: string };

export type UiInteractRequest = {
  nodeId: string;
  event: "click" | "input";
  value?: UiScalar;
  expectedRevision?: number;
};

export type UiWorkbench = {
  readonly directory: string;
  get(): UiSnapshot;
  setDocument(document: unknown, expectedRevision?: number, historyLabel?: string): UiSnapshot;
  interact(request: UiInteractRequest): UiSnapshot;
  setState(state: unknown, expectedRevision?: number): UiSnapshot;
  reset(expectedRevision?: number): UiSnapshot;
  undo(expectedRevision?: number): UiSnapshot;
  redo(expectedRevision?: number): UiSnapshot;
  restoreHistory(index: number, expectedRevision?: number): UiSnapshot;
  rebaseHistory(): void;
  save(name?: string, includePreviewState?: boolean): Promise<UiDocumentExport>;
  list(): Promise<UiDocumentSummary[]>;
  load(id: string, expectedRevision?: number): Promise<UiSnapshot>;
  exportDocument(includePreviewState?: boolean): UiDocumentExport;
};

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function objectKeys(value: Record<string, unknown>, field: string): string[] {
  if (Object.getOwnPropertySymbols(value).length) throw new Error(`${field} must not contain symbol keys`);
  const keys = Object.keys(value);
  for (const key of keys) if (UNSAFE_KEYS.has(key)) throw new Error(`${field} contains a prototype key: ${key}`);
  return keys;
}

function exactKeys(value: Record<string, unknown>, allowed: Set<string>, field: string): void {
  for (const key of objectKeys(value, field)) {
    if (!allowed.has(key)) throw new Error(`${field} has unknown field: ${key}`);
  }
}

function requiredString(value: unknown, field: string, maxLength: number): string {
  if (typeof value !== "string" || value.trim() === "") throw new Error(`${field} must be a non-empty string`);
  const result = value.trim();
  if (result.length > maxLength) throw new Error(`${field} exceeds ${maxLength} characters`);
  if (/^[\u0000-\u001f\u007f]/.test(result) || /[\u0000-\u001f\u007f]/.test(result)) {
    throw new Error(`${field} contains control characters`);
  }
  return result;
}

function validateHistoryLabel(value: unknown, fallback: string): string {
  return value === undefined ? fallback : requiredString(value, "history label", MAX_HISTORY_LABEL_LENGTH);
}

function validateDocumentId(value: unknown): string {
  const id = requiredString(value, "document id", 96);
  if (!/^[a-z0-9][a-z0-9_-]{0,95}$/.test(id)) {
    throw new Error("document id must be a lowercase filename slug");
  }
  if (RESERVED_DOCUMENT_IDS.has(id)) throw new Error(`document id is reserved on Windows: ${id}`);
  return id;
}

function validateNodeId(value: unknown, field = "node id"): string {
  const id = requiredString(value, field, 128);
  if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(id)) throw new Error(`${field} must be a safe identifier`);
  return id;
}

function validateImageId(value: unknown): string {
  const id = requiredString(value, "image id", 64);
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(id)) throw new Error("image id must be a safe identifier");
  return id;
}

function validateStateKey(value: unknown, field: string): string {
  const key = requiredString(value, field, UI_WORKBENCH_LIMITS.maxStateKeyLength);
  if (/[\u0000-\u001f\u007f]/.test(key)) throw new Error(`${field} contains control characters`);
  return key;
}

function validateScalar(value: unknown, field: string): UiScalar {
  if (typeof value === "string") {
    if (value.length > UI_WORKBENCH_LIMITS.maxStateStringLength) {
      throw new Error(`${field} exceeds ${UI_WORKBENCH_LIMITS.maxStateStringLength} characters`);
    }
    return value;
  }
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "boolean") return value;
  throw new Error(`${field} must be a finite number, boolean, or string`);
}

function decodeJson(value: unknown): unknown {
  if (typeof value !== "string") return value;
  if (Buffer.byteLength(value, "utf8") > UI_WORKBENCH_LIMITS.maxBundleBytes) throw new Error("UI document exceeds bundle limit");
  try {
    return JSON.parse(value);
  } catch (error) {
    throw new Error(`Invalid UI document JSON: ${error instanceof Error ? error.message : String(error)}`);
  }
}

function validateState(value: unknown, field: string, expectedKeys?: Set<string>): Record<string, UiScalar> {
  if (!isPlainRecord(value)) throw new Error(`${field} must be an object`);
  const keys = objectKeys(value, field);
  if (keys.length > UI_WORKBENCH_LIMITS.maxStateEntries) throw new Error(`${field} exceeds ${UI_WORKBENCH_LIMITS.maxStateEntries} entries`);
  const result: Record<string, UiScalar> = {};
  for (const key of keys) {
    validateStateKey(key, `${field} key`);
    if (expectedKeys && !expectedKeys.has(key)) throw new Error(`${field} has unknown state key: ${key}`);
    if (value[key] === undefined) throw new Error(`${field}.${key} must not be undefined`);
    result[key] = validateScalar(value[key], `${field}.${key}`);
  }
  if (expectedKeys) {
    for (const key of expectedKeys) if (!Object.hasOwn(value, key)) throw new Error(`${field} is missing state key: ${key}`);
  }
  return result;
}

function validateStateTypes(state: Record<string, UiScalar>, initialState: Record<string, UiScalar>, field: string): void {
  for (const key of Object.keys(initialState)) {
    if (typeof state[key] !== typeof initialState[key]) throw new Error(`${field}.${key} must preserve its initial scalar type`);
  }
}

function finiteNumber(value: unknown, field: string, min: number, max: number): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < min || value > max) {
    throw new Error(`${field} must be a finite number between ${min} and ${max}`);
  }
  return value;
}

function validateTheme(value: unknown): string | UiTheme {
  if (typeof value === "string") {
    if (!(THEME_NAMES as readonly string[]).includes(value)) throw new Error(`unknown UI theme: ${value}`);
    return value;
  }
  if (!isPlainRecord(value)) throw new Error("theme must be a known preset name or token record");
  const result: UiTheme = {};
  const groups = objectKeys(value, "theme");
  if (groups.length > THEME_GROUPS.size) throw new Error("theme has too many groups");
  let entries = 0;
  for (const group of groups) {
    if (!THEME_GROUPS.has(group)) throw new Error(`theme has unknown group: ${group}`);
    const source = value[group];
    if (!isPlainRecord(source)) throw new Error(`theme.${group} must be an object`);
    const tokenKeys = objectKeys(source, `theme.${group}`);
    const allowed = THEME_TOKEN_KEYS[group as keyof typeof THEME_TOKEN_KEYS];
    const output: Record<string, unknown> = {};
    for (const key of tokenKeys) {
      entries += 1;
      if (entries > UI_WORKBENCH_LIMITS.maxThemeEntries || !allowed.has(key)) {
        throw new Error(`theme.${group} has an unknown token: ${key}`);
      }
      const token = source[key];
      if (token === undefined) throw new Error(`theme.${group}.${key} must not be undefined`);
      if (group === "palette") {
        if (!Array.isArray(token) || token.length !== 3) throw new Error(`theme.${group}.${key} must be an RGB triplet`);
        output[key] = token.map((channel, index) => {
          const value = finiteNumber(channel, `theme.${group}.${key}[${index}]`, 0, 255);
          if (!Number.isInteger(value)) throw new Error(`theme.${group}.${key}[${index}] must be an integer`);
          return value;
        }) as UiRgb;
      } else if (group === "font") {
        if (key.endsWith("Size")) output[key] = finiteNumber(token, `theme.${group}.${key}`, 1, 200);
        else {
          const font = requiredString(token, `theme.${group}.${key}`, UI_WORKBENCH_LIMITS.maxThemeStringLength);
          if (!isUiFontName(font)) throw new Error(`theme.${group}.${key} must be a supported font`);
          output[key] = font;
        }
      } else if (group === "shape") {
        output[key] = key === "strokeTransparency"
          ? finiteNumber(token, `theme.${group}.${key}`, 0, 1)
          : finiteNumber(token, `theme.${group}.${key}`, 0, 1_000);
      } else if (key === "gradient") {
        output[key] = finiteNumber(token, `theme.${group}.${key}`, 0, 1);
      } else if (key === "gradientRotation") {
        output[key] = finiteNumber(token, `theme.${group}.${key}`, 0, 360);
      } else {
        if (typeof token !== "boolean") throw new Error(`theme.${group}.${key} must be boolean`);
        output[key] = token;
      }
    }
    (result as Record<string, unknown>)[group] = output;
  }
  return result;
}

const VALID_ANCHORS = new Set(["center", "top", "bottom", "left", "right", "topleft", "topright", "bottomleft", "bottomright"]);

type DimensionPairOptions = {
  positive?: boolean;
  allowFill?: boolean;
  allowAuto?: boolean;
  signed?: boolean;
  percent?: boolean;
};

function normalizeDimensionPair(value: unknown, field: string, options: DimensionPairOptions = {}): string {
  if (typeof value !== "string") throw new Error(`${field} must be a dimension pair`);
  const text = value.trim();
  if (options.allowFill && text === "fill") return "fill";
  const parts = text.split(",");
  if (parts.length !== 2) throw new Error(`${field} must be "w,h"`);
  const normalized: string[] = [];
  for (const part of parts) {
    const token = part.trim();
    if (options.allowAuto && token === "auto") {
      normalized.push(token);
      continue;
    }
    const match = /^(-?\d+(?:\.\d+)?)(%)?$/.exec(token);
    if (!match) throw new Error(`${field} contains an invalid dimension`);
    const amount = Number(match[1]);
    if (!Number.isFinite(amount)) throw new Error(`${field} contains an invalid dimension`);
    const isPercent = match[2] === "%";
    if (isPercent && options.percent === false) throw new Error(`${field} does not accept percentages`);
    if (isPercent) {
      if (amount < 0) throw new Error(`${field} percentages must be non-negative`);
    } else {
      if (!options.signed && amount < 0) throw new Error(`${field} pixels must be non-negative`);
      if (Math.abs(amount) > 10_000) throw new Error(`${field} pixels must be at most 10000 in magnitude`);
    }
    if (options.positive && amount <= 0) throw new Error(`${field} dimensions must be positive`);
    normalized.push(`${match[1]}${isPercent ? "%" : ""}`);
  }
  return normalized.join(",");
}

function validateDimensionPair(value: unknown, field: string, options: DimensionPairOptions = {}): void {
  normalizeDimensionPair(value, field, options);
}

function dimensionOptions(field: string): DimensionPairOptions {
  if (field === "size") return { allowFill: true, allowAuto: true, percent: true };
  if (field === "position" || field === "offset") return { signed: true, percent: false };
  return { positive: true, percent: false };
}

function validateRgb(value: unknown, field: string): void {
  if (!Array.isArray(value) || value.length !== 3) throw new Error(`${field} must be an RGB triplet`);
  for (const [index, channel] of value.entries()) {
    if (!Number.isInteger(channel) || !Number.isFinite(channel) || channel < 0 || channel > 255) {
      throw new Error(`${field}[${index}] must be an integer from 0 to 255`);
    }
  }
}

function validateGradient(value: unknown, node: Record<string, unknown>, field: string): void {
  const nodeType = node.type as UiNodeType;
  const supported = GRADIENT_NODE_TYPES.has(nodeType)
    && !((nodeType === "panel" || nodeType === "list" || nodeType === "grid") && node.scroll === true);
  if (!supported) {
    throw new Error(`${field} is supported only on label, button, and non-scroll panel/list/grid nodes`);
  }
  if (value === false) return;
  if (!isPlainRecord(value)) throw new Error(`${field} must be false or an object`);
  exactKeys(value, new Set(["colors", "rotation"]), field);
  if (!Array.isArray(value.colors) || value.colors.length !== 2) {
    throw new Error(`${field}.colors must contain exactly two RGB triplets`);
  }
  validateRgb(value.colors[0], `${field}.colors[0]`);
  validateRgb(value.colors[1], `${field}.colors[1]`);
  finiteNumber(value.rotation, `${field}.rotation`, 0, 360);
}

function validateImageReferenceSyntax(value: unknown, field: string): void {
  if (typeof value !== "string" || value.trim() !== value || value.length === 0) throw new Error(`${field} must be an image reference`);
  if (value.startsWith("image:")) {
    validateImageId(value.slice("image:".length));
    return;
  }
  if (!ASSET_ID_RE.test(value)) throw new Error(`${field} must be image:<id> or a positive Roblox asset id`);
}

function validateNodeStyles(node: Record<string, unknown>, field: string): void {
  validateNodeEffects(node, field);
  if (Object.hasOwn(node, "bg")) validateRgb(node.bg, `${field}.bg`);
  if (Object.hasOwn(node, "color")) validateRgb(node.color, `${field}.color`);
  if (Object.hasOwn(node, "strokeColor")) validateRgb(node.strokeColor, `${field}.strokeColor`);
  if (Object.hasOwn(node, "gradient")) validateGradient(node.gradient, node, `${field}.gradient`);
  const ranges: Record<string, [number, number, boolean?]> = {
    padding: [0, 1_000], gap: [0, 1_000], value: [0, 1], cornerRadius: [0, 1_000],
    strokeThickness: [0, 100], transparency: [0, 1], textSize: [1, 200], zindex: [0, 10_000, true],
  };
  for (const [key, [min, max, integer]] of Object.entries(ranges)) if (Object.hasOwn(node, key)) {
    const number = finiteNumber(node[key], `${field}.${key}`, min, max);
    if (integer && !Number.isInteger(number)) throw new Error(`${field}.${key} must be an integer`);
  }
  if (Object.hasOwn(node, "anchor") && (typeof node.anchor !== "string" || !VALID_ANCHORS.has(node.anchor))) {
    throw new Error(`${field}.anchor is invalid`);
  }
  if (Object.hasOwn(node, "font") && !isUiFontName(node.font)) {
    throw new Error(`${field}.font must be a supported Roblox Enum.Font name`);
  }
  if (Object.hasOwn(node, "align") && (node.align !== "left" && node.align !== "center" && node.align !== "right")) {
    throw new Error(`${field}.align must be left, center, or right`);
  }
  for (const dimension of DIMENSION_FIELDS) {
    if (Object.hasOwn(node, dimension)) validateDimensionPair(node[dimension], `${field}.${dimension}`, dimensionOptions(dimension));
  }
  if (Object.hasOwn(node, "image")) validateImageReferenceSyntax(node.image, `${field}.image`);
}

function preflightGuiTree(root: unknown): void {
  const stack: Array<{ value: unknown; depth: number; path: string }> = [{ value: root, depth: 0, path: "root" }];
  const seen = new Set<object>();
  let count = 0;
  while (stack.length) {
    const current = stack.pop()!;
    if (current.depth > UI_WORKBENCH_LIMITS.maxDepth) throw new Error(`root exceeds depth ${UI_WORKBENCH_LIMITS.maxDepth}`);
    if (!isPlainRecord(current.value)) throw new Error(`${current.path} must be a GUI node object`);
    if (seen.has(current.value)) throw new Error(`${current.path} contains a repeated or cyclic GUI node`);
    seen.add(current.value);
    count += 1;
    if (count > UI_WORKBENCH_LIMITS.maxNodes) throw new Error(`root exceeds ${UI_WORKBENCH_LIMITS.maxNodes} nodes`);
    const node = current.value;
    const keys = objectKeys(node, current.path);
    for (const key of keys) {
      if (!NODE_KEYS.has(key)) throw new Error(`${current.path} has unknown field: ${key}`);
      if (node[key] === undefined) throw new Error(`${current.path}.${key} must not be undefined`);
      if (typeof node[key] === "string" && node[key].length > UI_WORKBENCH_LIMITS.maxNodeStringLength) {
        throw new Error(`${current.path}.${key} exceeds ${UI_WORKBENCH_LIMITS.maxNodeStringLength} characters`);
      }
    }
    if (!(typeof node.type === "string" && (NODE_TYPES as readonly string[]).includes(node.type))) {
      throw new Error(`${current.path}.type is not a supported GUI node type`);
    }
    if (!Object.hasOwn(node, "id")) throw new Error(`${current.path}.id is required`);
    validateNodeId(node.id, `${current.path}.id`);
    validateNodeStyles(node, current.path);
    if (Object.hasOwn(node, "scroll")) {
      if (!SCROLLABLE_NODE_TYPES.has(node.type as UiNodeType) || typeof node.scroll !== "boolean") {
        throw new Error(`${current.path}.scroll is only a boolean on panel, list, or grid nodes`);
      }
    }
    if (Object.hasOwn(node, "manualLayout")) {
      if (!CONTAINER_NODE_TYPES.has(node.type as UiNodeType) || typeof node.manualLayout !== "boolean") {
        throw new Error(`${current.path}.manualLayout is only a boolean on panel, list, or grid nodes`);
      }
    }
    if (Object.hasOwn(node, "button") && node.type !== "icon") throw new Error(`${current.path}.button is only valid on icon nodes`);
    if (Object.hasOwn(node, "ignoreInset") && current.depth !== 0) throw new Error("ignoreInset is only valid on the root node");
    if (Object.hasOwn(node, "children")) {
      if (!Array.isArray(node.children)) throw new Error(`${current.path}.children must be an array`);
      if (!CONTAINER_NODE_TYPES.has(node.type as UiNodeType)) throw new Error(`${current.path}.children is only valid on panel, list, or grid nodes`);
      if (node.children.length > UI_WORKBENCH_LIMITS.maxNodes) throw new Error(`${current.path}.children exceeds ${UI_WORKBENCH_LIMITS.maxNodes} entries`);
      for (let index = node.children.length - 1; index >= 0; index -= 1) {
        stack.push({ value: node.children[index], depth: current.depth + 1, path: `${current.path}.children[${index}]` });
      }
    }
  }
}

function normalizeGuiTree(root: unknown): UiNode {
  preflightGuiTree(root);
  const parsed = guiNode.parse(root) as Record<string, unknown>;
  const used = new Set<string>();
  const visit = (value: Record<string, unknown>, depth: number): UiNode => {
    if (depth > UI_WORKBENCH_LIMITS.maxDepth) throw new Error(`root exceeds depth ${UI_WORKBENCH_LIMITS.maxDepth}`);
    const id = validateNodeId(value.id);
    if (used.has(id)) throw new Error(`duplicate GUI node id: ${id}`);
    used.add(id);
    const output: Record<string, unknown> = { id, type: value.type };
    for (const key of NODE_COPY_KEYS) if (Object.hasOwn(value, key)) {
      output[key] = DIMENSION_FIELDS.has(key)
        ? normalizeDimensionPair(value[key], `node.${key}`, dimensionOptions(key))
        : structuredClone(value[key]);
    }
    if (Object.hasOwn(value, "children")) {
      const children = value.children as unknown[];
      output.children = children.map((child) => visit(child as Record<string, unknown>, depth + 1));
    }
    return output as UiNode;
  };
  return visit(parsed, 0);
}

function collectNodes(root: UiNode): Map<string, UiNode> {
  const nodes = new Map<string, UiNode>();
  const stack = [root];
  while (stack.length) {
    const node = stack.pop()!;
    nodes.set(node.id, node);
    if (node.children) for (let index = node.children.length - 1; index >= 0; index -= 1) stack.push(node.children[index]);
  }
  return nodes;
}

function collectNodeRelations(root: UiNode): { nodes: Map<string, UiNode>; parents: Map<string, string> } {
  const nodes = new Map<string, UiNode>();
  const parents = new Map<string, string>();
  const stack: Array<{ node: UiNode; parent?: string }> = [{ node: root }];
  while (stack.length) {
    const current = stack.pop()!;
    if (nodes.has(current.node.id)) throw new Error(`duplicate GUI node id: ${current.node.id}`);
    nodes.set(current.node.id, current.node);
    if (current.parent !== undefined) parents.set(current.node.id, current.parent);
    if (current.node.children) for (let index = current.node.children.length - 1; index >= 0; index -= 1) {
      stack.push({ node: current.node.children[index], parent: current.node.id });
    }
  }
  return { nodes, parents };
}

function isCurrentlyVisible(document: UiDocument, nodeId: string, state: Record<string, UiScalar>, bindings = document.bindings): boolean {
  const { nodes, parents } = collectNodeRelations(document.root);
  const visibleBindings = new Map(bindings.filter((binding) => binding.property === "visible").map((binding) => [binding.nodeId, binding.key]));
  let current: string | undefined = nodeId;
  while (current !== undefined) {
    const key = visibleBindings.get(current);
    if (key !== undefined) {
      if (state[key] !== true) return false;
    } else if (nodes.get(current)?.visible === false) {
      return false;
    }
    current = parents.get(current);
  }
  return true;
}

function validateImages(value: unknown): UiImage[] {
  if (!Array.isArray(value)) throw new Error("images must be an array");
  if (value.length > UI_WORKBENCH_LIMITS.maxImages) throw new Error(`images exceeds ${UI_WORKBENCH_LIMITS.maxImages}`);
  const ids = new Set<string>();
  let totalBytes = 0;
  return value.map((item, index) => {
    if (!isPlainRecord(item)) throw new Error(`images[${index}] must be an object`);
    exactKeys(item, new Set(["id", "name", "mimeType", "dataBase64", "assetId"]), `images[${index}]`);
    const id = validateImageId(item.id);
    if (ids.has(id)) throw new Error(`duplicate image id: ${id}`);
    ids.add(id);
    const name = requiredString(item.name, `images[${index}].name`, UI_WORKBENCH_LIMITS.maxNameLength);
    if (item.mimeType !== "image/png" && item.mimeType !== "image/jpeg") throw new Error(`images[${index}].mimeType is unsupported`);
    const output: UiImage = { id, name, mimeType: item.mimeType, dataBase64: item.dataBase64 as string };
    if (Object.hasOwn(item, "assetId")) {
      const assetId = requiredString(item.assetId, `images[${index}].assetId`, 128);
      if (!/^[1-9]\d{0,19}$/.test(assetId)) throw new Error(`images[${index}].assetId is not a positive Roblox asset id`);
      output.assetId = assetId;
    }
    const bytes = validateUiImage(output).byteLength;
    totalBytes += bytes;
    if (totalBytes > UI_WORKBENCH_LIMITS.maxImageBytesTotal) throw new Error("images exceed total source size limit");
    return output;
  });
}

type BindingConstraints = Map<string, Set<"visible" | "barValue">>;

function validateBindings(value: unknown, nodes: Map<string, UiNode>, initialState: Record<string, UiScalar>): { bindings: UiBinding[]; constraints: BindingConstraints } {
  if (!Array.isArray(value)) throw new Error("bindings must be an array");
  if (value.length > UI_WORKBENCH_LIMITS.maxBindings) throw new Error(`bindings exceeds ${UI_WORKBENCH_LIMITS.maxBindings}`);
  const stateKeys = new Set(Object.keys(initialState));
  const seen = new Set<string>();
  const constraints: BindingConstraints = new Map();
  const bindings = value.map((item, index) => {
    if (!isPlainRecord(item)) throw new Error(`bindings[${index}] must be an object`);
    exactKeys(item, new Set(["nodeId", "property", "key"]), `bindings[${index}]`);
    const nodeId = validateNodeId(item.nodeId, `bindings[${index}].nodeId`);
    const node = nodes.get(nodeId);
    if (!node) throw new Error(`bindings[${index}] targets an unknown node: ${nodeId}`);
    if (item.property !== "text" && item.property !== "visible" && item.property !== "value") throw new Error(`bindings[${index}].property is invalid`);
    const property = item.property as UiBinding["property"];
    const key = validateStateKey(item.key, `bindings[${index}].key`);
    if (!stateKeys.has(key)) throw new Error(`bindings[${index}] targets an unknown state key: ${key}`);
    const uniqueness = `${nodeId}\u0000${property}`;
    if (seen.has(uniqueness)) throw new Error(`duplicate binding for ${nodeId}.${property}`);
    seen.add(uniqueness);
    const initial = initialState[key];
    if (property === "visible" && typeof initial !== "boolean") throw new Error(`visible binding ${key} must use a boolean state`);
    if (property === "text" && node.type !== "label" && node.type !== "button") throw new Error(`text binding target must be a label or button: ${nodeId}`);
    if (property === "value" && node.type !== "bar" && node.type !== "input") throw new Error(`value binding target must be a bar or input: ${nodeId}`);
    if (property === "value" && node.type === "bar" && typeof initial !== "number") throw new Error(`bar value binding ${key} must use a number state`);
    if (property === "visible" || (property === "value" && node.type === "bar")) {
      const set = constraints.get(key) ?? new Set<"visible" | "barValue">();
      set.add(property === "visible" ? "visible" : "barValue");
      constraints.set(key, set);
    }
    return { nodeId, property, key };
  });
  return { bindings, constraints };
}

function validateActionValue(value: unknown, field: string): UiScalar {
  return validateScalar(value, field);
}

function validateInteractions(value: unknown, nodes: Map<string, UiNode>, initialState: Record<string, UiScalar>, constraints: BindingConstraints): UiInteraction[] {
  if (!Array.isArray(value)) throw new Error("interactions must be an array");
  if (value.length > UI_WORKBENCH_LIMITS.maxInteractions) throw new Error(`interactions exceeds ${UI_WORKBENCH_LIMITS.maxInteractions}`);
  const stateKeys = new Set(Object.keys(initialState));
  const interactions: UiInteraction[] = [];
  const seen = new Set<string>();
  let actionCount = 0;
  for (let index = 0; index < value.length; index += 1) {
    const item = value[index];
    if (!isPlainRecord(item)) throw new Error(`interactions[${index}] must be an object`);
    exactKeys(item, new Set(["nodeId", "event", "actions"]), `interactions[${index}]`);
    const nodeId = validateNodeId(item.nodeId, `interactions[${index}].nodeId`);
    const node = nodes.get(nodeId);
    if (!node) throw new Error(`interactions[${index}] targets an unknown node: ${nodeId}`);
    if (item.event !== "click" && item.event !== "input") throw new Error(`interactions[${index}].event is invalid`);
    const event = item.event as UiInteraction["event"];
    if (event === "click" && node.type !== "button" && !(node.type === "icon" && node.button === true)) {
      throw new Error(`click interaction target must be a button or button icon: ${nodeId}`);
    }
    if (event === "input" && node.type !== "input") throw new Error(`input interaction target must be an input: ${nodeId}`);
    const uniqueness = `${nodeId}\u0000${event}`;
    if (seen.has(uniqueness)) throw new Error(`duplicate interaction for ${nodeId}.${event}`);
    seen.add(uniqueness);
    if (!Array.isArray(item.actions)) throw new Error(`interactions[${index}].actions must be an array`);
    if (item.actions.length > UI_WORKBENCH_LIMITS.maxActionsPerInteraction) throw new Error(`interactions[${index}] exceeds action limit`);
    actionCount += item.actions.length;
    if (actionCount > UI_WORKBENCH_LIMITS.maxActions) throw new Error(`interactions exceed ${UI_WORKBENCH_LIMITS.maxActions} actions`);
    const actions: UiAction[] = item.actions.map((actionValue, actionIndex) => {
      if (!isPlainRecord(actionValue)) throw new Error(`interactions[${index}].actions[${actionIndex}] must be an object`);
      exactKeys(actionValue, new Set(["type", "key", "value"]), `interactions[${index}].actions[${actionIndex}]`);
      if (actionValue.type !== "set" && actionValue.type !== "increment" && actionValue.type !== "toggle") throw new Error(`interactions[${index}].actions[${actionIndex}].type is invalid`);
      const type = actionValue.type as UiAction["type"];
      const key = validateStateKey(actionValue.key, `interactions[${index}].actions[${actionIndex}].key`);
      if (!stateKeys.has(key)) throw new Error(`interactions[${index}] targets an unknown state key: ${key}`);
      const hasValue = Object.hasOwn(actionValue, "value");
      let action: UiAction = { type, key };
      if (type === "set" && !hasValue) throw new Error(`set action ${key} requires value`);
      if (type === "toggle" && hasValue) throw new Error(`toggle action ${key} does not accept value`);
      if (hasValue) {
        const actionValueScalar = validateActionValue(actionValue.value, `interactions[${index}].actions[${actionIndex}].value`);
        if (actionValueScalar === "$input" && (type !== "set" || event !== "input" || typeof initialState[key] !== "string")) {
          throw new Error("$input requires a set action on an input interaction with a string state");
        }
        if (type === "increment" && actionValueScalar !== "$input" && typeof actionValueScalar !== "number") throw new Error(`increment action ${key} requires a numeric value`);
        action = { ...action, value: actionValueScalar };
      }
      if (type === "increment" && typeof initialState[key] !== "number") throw new Error(`increment action ${key} requires a numeric state`);
      if (type === "toggle" && typeof initialState[key] !== "boolean") throw new Error(`toggle action ${key} requires a boolean state`);
      if (type === "set" && hasValue && action.value !== "$input") {
        if (typeof action.value !== typeof initialState[key]) throw new Error(`set action ${key} must preserve its initial scalar type`);
        const required = constraints.get(key);
        if (required?.has("visible") && typeof action.value !== "boolean") throw new Error(`set action ${key} must preserve visible boolean state`);
        if (required?.has("barValue") && typeof action.value !== "number") throw new Error(`set action ${key} must preserve bar numeric state`);
      }
      return action;
    });
    interactions.push({ nodeId, event, actions });
  }
  return interactions;
}

function validateBoundState(state: Record<string, UiScalar>, document: UiDocument, field: string, bindings = document.bindings): void {
  const nodeMap = collectNodes(document.root);
  for (const binding of bindings) {
    const value = state[binding.key];
    const node = nodeMap.get(binding.nodeId)!;
    if (binding.property === "visible" && typeof value !== "boolean") throw new Error(`${field}.${binding.key} must be boolean for visible binding`);
    if (binding.property === "value" && node.type === "bar" && typeof value !== "number") throw new Error(`${field}.${binding.key} must be number for bar value binding`);
  }
}

export function validateStateForRuntime(value: unknown, document: UiDocument, runtime: UiRuntime, field: string): Record<string, UiScalar> {
  const state = validateState(value, field, new Set(Object.keys(runtime.initialState)));
  validateStateTypes(state, runtime.initialState, field);
  validateBoundState(state, document, field, runtime.bindings);
  return state;
}

function isDescendantOf(nodeId: string, ancestorId: string, parents: Map<string, string>): boolean {
  let current = parents.get(nodeId);
  while (current !== undefined) {
    if (current === ancestorId) return true;
    current = parents.get(current);
  }
  return false;
}

function generatedPanelVisibilityKey(panelId: string): string {
  const direct = `${PANEL_VISIBILITY_KEY_PREFIX}${panelId}`;
  if (direct.length <= UI_WORKBENCH_LIMITS.maxStateKeyLength) return direct;
  return `${PANEL_VISIBILITY_KEY_PREFIX}hash_${createHash("sha256").update(panelId).digest("hex")}`;
}

function validatePositioning(value: unknown, nodes: Map<string, UiNode>): UiPositioning {
  if (!isPlainRecord(value)) throw new Error("positioning must be an object");
  exactKeys(value, POSITIONING_KEYS, "positioning");
  if (!Array.isArray(value.panelIds)) throw new Error("positioning.panelIds must be an array");
  if (value.panelIds.length > UI_WORKBENCH_LIMITS.maxPositioningPanels) {
    throw new Error(`positioning.panelIds exceeds ${UI_WORKBENCH_LIMITS.maxPositioningPanels}`);
  }
  const ids = new Set<string>();
  const panelIds = value.panelIds.map((item, index) => {
    const id = validateNodeId(item, `positioning.panelIds[${index}]`);
    if (ids.has(id)) throw new Error(`duplicate positioning panel id: ${id}`);
    ids.add(id);
    if (nodes.get(id)?.type !== "panel") throw new Error(`positioning panel id is not an existing panel: ${id}`);
    return id;
  });
  const imports = value.imports;
  if (imports === undefined) return { panelIds };
  if (!Array.isArray(imports) || imports.length > UI_WORKBENCH_LIMITS.maxPositioningPanels) throw new Error("positioning.imports must be a bounded array");
  const importedIds = new Set<string>(), rootIds = new Set<string>();
  const parsed = imports.map((entry, index) => {
    if (!isPlainRecord(entry)) throw new Error("positioning import must be an object");
    exactKeys(entry, new Set(["id", "name", "rootId"]), "positioning import");
    const id = validateNodeId(entry.id, `positioning.imports[${index}].id`);
    const rootId = validateNodeId(entry.rootId, `positioning.imports[${index}].rootId`);
    if (importedIds.has(id) || rootIds.has(rootId)) throw new Error("duplicate positioning import");
    if (nodes.get(rootId)?.type !== "panel") throw new Error("positioning import root must be an existing panel");
    importedIds.add(id);rootIds.add(rootId);
    return { id, rootId, name: requiredString(entry.name, "positioning import name", UI_WORKBENCH_LIMITS.maxNameLength) };
  });
  return { panelIds, imports: parsed };
}

function isFullscreenStructuralPanel(node: UiNode): boolean {
  if (node.type !== "panel" || !node.children?.length || !node.children.every((child) => child.type === "panel")) return false;
  if (node.name !== undefined || node.title !== undefined || node.text !== undefined) return false;
  const size = typeof node.size === "string" ? node.size.replace(/\s/g, "") : "";
  if (node.transparency === 1 && (size === "fill" || size === "100%,100%")) return true;
  return false;
}

function authoredNodeVisible(
  nodeId: string,
  nodes: Map<string, UiNode>,
  parents: Map<string, string>,
  visibleBindings: Map<string, string>,
  initialState: Record<string, UiScalar>,
): boolean {
  let current: string | undefined = nodeId;
  while (current !== undefined) {
    const key = visibleBindings.get(current);
    if (key !== undefined) {
      if (initialState[key] !== true) return false;
    } else if (nodes.get(current)?.visible === false) {
      return false;
    }
    current = parents.get(current);
  }
  return true;
}

export function findPositioningPanelIds(document: UiDocument): string[] {
  const { nodes, parents } = collectNodeRelations(document.root);
  const panels = [...nodes.values()].filter((node) => node.type === "panel");
  const panelIds = new Set(panels.map((panel) => panel.id));
  const incoming = new Map(panels.map((panel) => [panel.id, new Set<string>()]));
  const outgoing = new Map(panels.map((panel) => [panel.id, new Set<string>()]));
  for (const connection of document.connections ?? []) {
    if (!panelIds.has(connection.fromPanelId) || !panelIds.has(connection.toPanelId)) {
      throw new Error(`UI positioning connection ${connection.id} references an unknown panel`);
    }
    incoming.get(connection.toPanelId)!.add(connection.fromPanelId);
    outgoing.get(connection.fromPanelId)!.add(connection.toPanelId);
  }

  const visibleBindings = new Map(
    document.bindings.filter((binding) => binding.property === "visible").map((binding) => [binding.nodeId, binding.key]),
  );
  let nextIndex = 0;
  const indexes = new Map<string, number>();
  const lowlinks = new Map<string, number>();
  const stack: string[] = [];
  const onStack = new Set<string>();
  const components: string[][] = [];
  const visit = (id: string): void => {
    indexes.set(id, nextIndex);
    lowlinks.set(id, nextIndex);
    nextIndex += 1;
    stack.push(id);
    onStack.add(id);
    for (const neighbor of outgoing.get(id)!) {
      if (!indexes.has(neighbor)) {
        visit(neighbor);
        lowlinks.set(id, Math.min(lowlinks.get(id)!, lowlinks.get(neighbor)!));
      } else if (onStack.has(neighbor)) {
        lowlinks.set(id, Math.min(lowlinks.get(id)!, indexes.get(neighbor)!));
      }
    }
    if (lowlinks.get(id) !== indexes.get(id)) return;
    const component: string[] = [];
    let current: string;
    do {
      current = stack.pop()!;
      onStack.delete(current);
      component.push(current);
    } while (current !== id);
    components.push(component);
  };
  for (const panel of panels) if (!indexes.has(panel.id)) visit(panel.id);

  const componentByPanel = new Map(components.flatMap((component, index) => component.map((id) => [id, index] as const)));
  const roots: string[] = [];
  for (const component of components) {
    const componentIndex = componentByPanel.get(component[0])!;
    const hasIncoming = component.some((id) => [...incoming.get(id)!].some((source) => componentByPanel.get(source) !== componentIndex));
    if (hasIncoming) continue;
    const cycle = component.length > 1 || outgoing.get(component[0])!.has(component[0]);
    if (!cycle) {
      roots.push(component[0]);
      continue;
    }
    const initiallyVisible = component.filter((id) => authoredNodeVisible(id, nodes, parents, visibleBindings, document.initialState));
    if (initiallyVisible.length !== 1) {
      throw new Error(
        `UI positioning found an ambiguous connection cycle among panels ${component.join(", ")}; exactly one initially visible panel is required (found ${initiallyVisible.length})`,
      );
    }
    roots.push(initiallyVisible[0]);
  }

  const selected = new Set(roots.filter((id) => !isFullscreenStructuralPanel(nodes.get(id)!)));
  return panels
    .filter((panel) => selected.has(panel.id))
    .filter((panel) => {
      let ancestor = parents.get(panel.id);
      while (ancestor !== undefined) {
        const ancestorNode = nodes.get(ancestor);
        if (ancestorNode?.type === "panel" && !isFullscreenStructuralPanel(ancestorNode)) return false;
        ancestor = parents.get(ancestor);
      }
      return true;
    })
    .map((panel) => panel.id);
}

function validateConnections(
  value: unknown,
  document: UiDocument,
  nodes: Map<string, UiNode>,
  parents: Map<string, string>,
): UiConnection[] {
  if (!Array.isArray(value)) throw new Error("connections must be an array");
  if (value.length > UI_WORKBENCH_LIMITS.maxConnections) {
    throw new Error(`connections exceeds ${UI_WORKBENCH_LIMITS.maxConnections}`);
  }
  const ids = new Set<string>();
  const tuples = new Set<string>();
  const visibleBindings = new Map(
    document.bindings.filter((binding) => binding.property === "visible").map((binding) => [binding.nodeId, binding.key]),
  );
  const connections: UiConnection[] = [];
  const groups = new Map<string, UiConnection[]>();
  for (let index = 0; index < value.length; index += 1) {
    const item = value[index];
    if (!isPlainRecord(item)) throw new Error(`connections[${index}] must be an object`);
    exactKeys(item, CONNECTION_KEYS, `connections[${index}]`);
    const id = validateNodeId(item.id, `connections[${index}].id`);
    if (ids.has(id)) throw new Error(`duplicate UI connection id: ${id}`);
    ids.add(id);
    const fromPanelId = validateNodeId(item.fromPanelId, `connections[${index}].fromPanelId`);
    const toPanelId = validateNodeId(item.toPanelId, `connections[${index}].toPanelId`);
    const triggerNodeId = validateNodeId(item.triggerNodeId, `connections[${index}].triggerNodeId`);
    if (typeof item.hideStartingPanel !== "boolean") throw new Error(`connections[${index}].hideStartingPanel must be a boolean`);
    const tuple = `${fromPanelId}\u0000${toPanelId}\u0000${triggerNodeId}`;
    if (tuples.has(tuple)) throw new Error(`duplicate UI connection tuple: ${fromPanelId} -> ${toPanelId} via ${triggerNodeId}`);
    tuples.add(tuple);
    if (fromPanelId === toPanelId) throw new Error(`connection ${id} source and target panels must be distinct`);
    const source = nodes.get(fromPanelId);
    const target = nodes.get(toPanelId);
    const trigger = nodes.get(triggerNodeId);
    if (!source || source.type !== "panel") throw new Error(`connection ${id} source panel is invalid: ${fromPanelId}`);
    if (!target || target.type !== "panel") throw new Error(`connection ${id} target panel is invalid: ${toPanelId}`);
    if (!trigger || (trigger.type !== "button" && !(trigger.type === "icon" && trigger.button === true))) {
      throw new Error(`connection ${id} trigger must be a button or button icon: ${triggerNodeId}`);
    }
    if (!isDescendantOf(triggerNodeId, fromPanelId, parents)) {
      throw new Error(`connection ${id} trigger must descend from source panel: ${triggerNodeId}`);
    }
    if (isDescendantOf(fromPanelId, toPanelId, parents) || isDescendantOf(toPanelId, fromPanelId, parents)) {
      throw new Error(`connection ${id} source and target panels may not be ancestors or descendants`);
    }
    const connection = { id, fromPanelId, toPanelId, triggerNodeId, hideStartingPanel: item.hideStartingPanel };
    connections.push(connection);
    const group = groups.get(triggerNodeId) ?? [];
    group.push(connection);
    groups.set(triggerNodeId, group);
  }

  const sharesDestinationVisibility = (sourceKey: string, destinationPanelId: string): boolean => {
    let current: string | undefined = destinationPanelId;
    while (current !== undefined) {
      if (visibleBindings.get(current) === sourceKey) return true;
      current = parents.get(current);
    }
    return false;
  };
  for (const group of groups.values()) {
    for (const hidden of group) {
      if (!hidden.hideStartingPanel) continue;
      const sourceKey = visibleBindings.get(hidden.fromPanelId);
      for (const destination of group) {
        if (sourceKey !== undefined && sharesDestinationVisibility(sourceKey, destination.toPanelId)) {
          throw new Error(`connection ${hidden.id} cannot hide source because its visible state key is shared by the destination or an ancestor: ${sourceKey}`);
        }
        if (isDescendantOf(destination.toPanelId, hidden.fromPanelId, parents)) {
          throw new Error(`connection ${hidden.id} cannot hide source because it is an ancestor of a destination in the same trigger group: ${destination.toPanelId}`);
        }
      }
    }
  }
  return connections;
}

function compileUiRuntimeInternal(document: UiDocument): UiRuntime {
  const { nodes, parents } = collectNodeRelations(document.root);
  const initialState = validateState(document.initialState, "initialState");
  const baseBindings = validateBindings(document.bindings, nodes, initialState);
  const baseInteractions = validateInteractions(document.interactions, nodes, initialState, baseBindings.constraints);
  const checkedDocument: UiDocument = {
    ...document,
    initialState,
    interactions: baseInteractions,
    bindings: baseBindings.bindings,
  };
  if (document.connections === undefined) {
    validateBoundState(initialState, checkedDocument, "initialState");
    return {
      initialState,
      interactions: baseInteractions,
      bindings: baseBindings.bindings,
    };
  }

  const connections = validateConnections(document.connections, checkedDocument, nodes, parents);
  const runtimeInitialState: Record<string, UiScalar> = { ...initialState };
  const runtimeBindings = baseBindings.bindings.map((binding) => ({ ...binding }));
  const panelKeys = new Map<string, string>();
  const visibleBindings = new Map(
    runtimeBindings.filter((binding) => binding.property === "visible").map((binding) => [binding.nodeId, binding.key]),
  );
  const generatedKeys = new Set<string>();
  const panelIds = new Set(connections.flatMap((connection) => [connection.fromPanelId, connection.toPanelId]));
  for (const panelId of panelIds) {
    const existingKey = visibleBindings.get(panelId);
    if (existingKey !== undefined) {
      panelKeys.set(panelId, existingKey);
      continue;
    }
    const key = generatedPanelVisibilityKey(panelId);
    if (Object.hasOwn(runtimeInitialState, key) || generatedKeys.has(key)) {
      throw new Error(`generated panel visibility state key collides with authored state: ${key}`);
    }
    generatedKeys.add(key);
    panelKeys.set(panelId, key);
    runtimeInitialState[key] = nodes.get(panelId)!.visible !== false;
    runtimeBindings.push({ nodeId: panelId, property: "visible", key });
  }

  const runtimeInteractions = baseInteractions.map((interaction) => ({
    ...interaction,
    actions: interaction.actions.map((action) => ({ ...action })),
  }));
  const interactionsByTrigger = new Map(runtimeInteractions.filter((interaction) => interaction.event === "click").map((interaction) => [interaction.nodeId, interaction]));
  const groups = new Map<string, UiConnection[]>();
  for (const connection of connections) {
    const group = groups.get(connection.triggerNodeId) ?? [];
    group.push(connection);
    groups.set(connection.triggerNodeId, group);
  }
  for (const group of groups.values()) {
    const resolved = group.map((connection) => {
      const sourceKey = panelKeys.get(connection.fromPanelId);
      const targetKey = panelKeys.get(connection.toPanelId);
      if (!sourceKey || !targetKey) throw new Error(`connection ${connection.id} has an unusable panel visibility state`);
      return { connection, sourceKey, targetKey };
    });
    const graphActions: UiAction[] = [];
    const hiddenSources = new Set<string>();
    const shownTargets = new Set<string>();
    for (const { connection, sourceKey } of resolved) {
      if (connection.hideStartingPanel && !hiddenSources.has(sourceKey)) {
        hiddenSources.add(sourceKey);
        graphActions.push({ type: "set", key: sourceKey, value: false });
      }
    }
    for (const { targetKey } of resolved) {
      if (!shownTargets.has(targetKey)) {
        shownTargets.add(targetKey);
        graphActions.push({ type: "set", key: targetKey, value: true });
      }
    }
    const triggerNodeId = group[0].triggerNodeId;
    const existing = interactionsByTrigger.get(triggerNodeId);
    if (existing) {
      existing.actions.push(...graphActions);
    } else {
      const interaction: UiInteraction = { nodeId: triggerNodeId, event: "click", actions: graphActions };
      runtimeInteractions.push(interaction);
      interactionsByTrigger.set(triggerNodeId, interaction);
    }
  }

  const checkedInitialState = validateState(runtimeInitialState, "runtime.initialState");
  const checkedBindings = validateBindings(runtimeBindings, nodes, checkedInitialState);
  const checkedInteractions = validateInteractions(runtimeInteractions, nodes, checkedInitialState, checkedBindings.constraints);
  const runtimeDocument = { ...checkedDocument, initialState: checkedInitialState, bindings: checkedBindings.bindings };
  validateBoundState(checkedInitialState, runtimeDocument, "runtime.initialState", checkedBindings.bindings);
  return {
    initialState: checkedInitialState,
    interactions: checkedInteractions,
    bindings: checkedBindings.bindings,
  };
}

export function compileUiRuntime(document: UiDocument): UiRuntime {
  return compileUiRuntimeInternal(document);
}

function validateDocumentValue(value: unknown): { document: UiDocument; previewState?: Record<string, UiScalar> } {
  const decoded = decodeJson(value);
  if (!isPlainRecord(decoded)) throw new Error("Invalid UI document: expected an object");
  exactKeys(decoded, TOP_LEVEL_KEYS, "UI document");
  if (decoded.version !== 1) throw new Error("Unsupported UI document version");
  const id = validateDocumentId(decoded.id);
  const name = requiredString(decoded.name, "document name", UI_WORKBENCH_LIMITS.maxNameLength);
  const theme = Object.hasOwn(decoded, "theme") ? validateTheme(decoded.theme) : undefined;
  const initialState = validateState(decoded.initialState, "initialState");
  const root = normalizeGuiTree(decoded.root);
  const { nodes, parents } = collectNodeRelations(root);
  const images = validateImages(decoded.images);
  const imageIds = new Set(images.map((image) => image.id));
  validateEffectReferences(root, initialState, imageIds);
  for (const node of nodes.values()) {
    if (node.image?.startsWith("image:")) {
      const imageId = node.image.slice("image:".length);
      if (!imageIds.has(imageId)) throw new Error(`node ${node.id} references unknown image: ${imageId}`);
    }
  }
  const bindingResult = validateBindings(decoded.bindings, nodes, initialState);
  const positioning = Object.hasOwn(decoded, "positioning")
    ? validatePositioning(decoded.positioning, nodes)
    : undefined;
  const document: UiDocument = {
    version: 1,
    id,
    name,
    ...(theme === undefined ? {} : { theme }),
    root,
    initialState,
    interactions: validateInteractions(decoded.interactions, nodes, initialState, bindingResult.constraints),
    bindings: bindingResult.bindings,
    images,
    ...(positioning === undefined ? {} : { positioning }),
    ...(Object.hasOwn(decoded, "connections")
      ? { connections: validateConnections(decoded.connections, {
        version: 1,
        id,
        name,
        ...(theme === undefined ? {} : { theme }),
        root,
        initialState,
        interactions: [],
        bindings: bindingResult.bindings,
        images,
        ...(positioning === undefined ? {} : { positioning }),
      }, nodes, parents) }
      : {}),
  };
  const runtime = compileUiRuntimeInternal(document);
  const previewState = Object.hasOwn(decoded, "previewState")
    ? validateState(decoded.previewState, "previewState", new Set(Object.keys(runtime.initialState)))
    : undefined;
  validateBoundState(runtime.initialState, document, "runtime.initialState", runtime.bindings);
  if (previewState) {
    validateStateTypes(previewState, runtime.initialState, "previewState");
    validateBoundState(previewState, document, "previewState", runtime.bindings);
  }
  const bytes = Buffer.byteLength(JSON.stringify(previewState ? { ...document, previewState } : document), "utf8");
  if (bytes > UI_WORKBENCH_LIMITS.maxBundleBytes) throw new Error("UI document exceeds bundle limit");
  return { document, ...(previewState === undefined ? {} : { previewState }) };
}

export function parseUiDocument(value: unknown): UiDocument {
  return structuredClone(validateDocumentValue(value).document);
}

function checkRevision(current: number, expected: number | undefined): void {
  if (expected === undefined) return;
  if (!Number.isInteger(expected) || expected < 0) throw new Error("expectedRevision must be a non-negative integer");
  if (expected !== current) throw new Error(`UI workbench revision mismatch: expected ${expected}, current ${current}`);
}

function documentPath(directory: string, id: string): string {
  const cleanId = validateDocumentId(id);
  const target = path.resolve(directory, `${cleanId}${UI_WORKBENCH_FILE_EXTENSION}`);
  if (path.dirname(target) !== path.resolve(directory)) throw new Error("invalid UI document path");
  return target;
}

async function readBundleFile(filePath: string): Promise<unknown> {
  const metadata = await stat(filePath);
  if (!metadata.isFile() || !Number.isSafeInteger(metadata.size) || metadata.size < 1 || metadata.size > UI_WORKBENCH_LIMITS.maxBundleBytes) {
    throw new Error(`UI document file exceeds ${UI_WORKBENCH_LIMITS.maxBundleBytes} bytes`);
  }
  const text = await readFile(filePath, "utf8");
  if (Buffer.byteLength(text, "utf8") !== metadata.size) throw new Error("UI document changed while it was being read");
  try {
    return JSON.parse(text);
  } catch (error) {
    throw new Error(`Invalid saved UI document JSON: ${error instanceof Error ? error.message : String(error)}`);
  }
}

type UiHistoryPoint = { index: number; label: string; document: UiDocument };

function documentsEqual(left: UiDocument, right: UiDocument): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

function createUiHistory() {
  let points: UiHistoryPoint[] = [];
  let cursor = -1;
  let nextIndex = 0;

  const point = (document: UiDocument, label: string): UiHistoryPoint => ({
    index: nextIndex++,
    label,
    document: structuredClone(document),
  });

  const trim = (): void => {
    if (points.length <= UI_HISTORY_LIMIT) return;
    const removed = points.length - UI_HISTORY_LIMIT;
    points = points.slice(removed);
    cursor -= removed;
  };

  const reset = (document: UiDocument, label: string): void => {
    points = [point(document, label)];
    cursor = 0;
  };

  const record = (before: UiDocument, after: UiDocument, label: string): boolean => {
    if (documentsEqual(before, after)) return false;
    if (cursor < 0) {
      reset(before, "Initial document");
    } else {
      points = points.slice(0, cursor + 1);
      if (!documentsEqual(points[cursor].document, before)) {
        points.push(point(before, "Current document"));
        cursor += 1;
      }
    }
    points.push(point(after, label));
    cursor += 1;
    trim();
    return true;
  };

  const targetAt = (position: number): { position: number; document: UiDocument } | null => {
    if (position < 0 || position >= points.length) return null;
    return { position, document: structuredClone(points[position].document) };
  };

  const targetOffset = (offset: number): { position: number; document: UiDocument } | null => targetAt(cursor + offset);

  const targetIndex = (index: number): { position: number; document: UiDocument } | null => {
    if (!Number.isInteger(index) || index < 0) return null;
    const position = points.findIndex((candidate) => candidate.index === index);
    return position < 0 ? null : targetAt(position);
  };

  const select = (position: number): void => {
    if (position < 0 || position >= points.length) throw new Error("UI history position is invalid");
    cursor = position;
  };

  const snapshot = (): UiHistory => ({
    entries: points.map(({ index, label }) => ({ index, label })),
    index: cursor < 0 ? -1 : points[cursor].index,
    canUndo: cursor > 0,
    canRedo: cursor >= 0 && cursor < points.length - 1,
  });

  return { record, reset, targetOffset, targetIndex, select, snapshot };
}

export function createUiWorkbench(directory = path.join(DATA_DIR, UI_WORKBENCH_DIRECTORY)): UiWorkbench {
  const resolvedDirectory = path.resolve(directory);
  let revision = 0;
  let document: UiDocument | null = null;
  let runtime: UiRuntime | null = null;
  let state: Record<string, UiScalar> = {};
  const history = createUiHistory();

  const snapshot = (): UiSnapshot => {
    const base = {
      revision,
      document: document === null ? null : structuredClone(document),
      state: structuredClone(state),
      history: history.snapshot(),
    };
    return runtime && document?.connections !== undefined && document.connections.length > 0
      ? { ...base, runtime: structuredClone(runtime) }
      : base;
  };

  const setDocument = (value: unknown, expectedRevision?: number, historyLabel?: string): UiSnapshot => {
    checkRevision(revision, expectedRevision);
    const parsed = parseUiDocument(value);
    const compiled = compileUiRuntime(parsed);
    const label = validateHistoryLabel(historyLabel, parsed.name);
    const previous = document;
    const changed = previous === null || !documentsEqual(previous, parsed);
    if (changed) {
      if (previous === null || previous.id !== parsed.id) history.reset(parsed, label);
      else history.record(previous, parsed, label);
    }
    document = parsed;
    runtime = compiled;
    state = structuredClone(compiled.initialState);
    revision += 1;
    return snapshot();
  };

  const interact = (request: UiInteractRequest): UiSnapshot => {
    if (!isPlainRecord(request)) throw new Error("interaction request must be an object");
    checkRevision(revision, request.expectedRevision);
    if (document === null) throw new Error("UI workbench has no document");
    if (runtime === null) throw new Error("UI workbench runtime is unavailable");
    const nodeId = validateNodeId(request.nodeId, "interaction nodeId");
    if (request.event !== "click" && request.event !== "input") throw new Error("interaction event is invalid");
    if (request.event === "click" && Object.hasOwn(request, "value")) throw new Error("click interactions do not accept input value");
    if (Object.hasOwn(request, "value") && request.value !== undefined) validateScalar(request.value, "interaction value");
    const target = collectNodeRelations(document.root).nodes.get(nodeId);
    if (!target) throw new Error(`interaction targets an unknown node: ${nodeId}`);
    if (request.event === "click" && target.type !== "button" && !(target.type === "icon" && target.button === true)) {
      throw new Error(`click interaction target must be a button or button icon: ${nodeId}`);
    }
    if (request.event === "input" && target.type !== "input") throw new Error(`input interaction target must be an input: ${nodeId}`);
    if (!isCurrentlyVisible(document, nodeId, state, runtime.bindings)) throw new Error(`interaction target is not visible: ${nodeId}`);
    const interaction = runtime.interactions.find((item) => item.nodeId === nodeId && item.event === request.event);
    if (!interaction) throw new Error(`no ${request.event} interaction is defined for node ${nodeId}`);
    const next = structuredClone(state);
    for (const action of interaction.actions) {
      const rawValue = action.value === "$input"
        ? (request.value === undefined ? (() => { throw new Error("input interaction requires value for $input action"); })() : request.value)
        : action.value;
      if (action.type === "set") {
        const updated = validateScalar(rawValue, `action ${action.key}`);
        if (typeof updated !== typeof runtime.initialState[action.key]) throw new Error(`set action ${action.key} must preserve its initial scalar type`);
        next[action.key] = updated;
      } else if (action.type === "increment") {
        const amount = rawValue === undefined ? 1 : validateScalar(rawValue, `action ${action.key} increment`);
        const current = next[action.key];
        if (typeof current !== "number" || typeof amount !== "number") throw new Error(`increment action ${action.key} requires numeric state and amount`);
        const updated = current + amount;
        if (!Number.isFinite(updated)) throw new Error(`increment action ${action.key} overflowed`);
        next[action.key] = updated;
      } else {
        if (typeof next[action.key] !== "boolean") throw new Error(`toggle action ${action.key} requires boolean state`);
        next[action.key] = !next[action.key];
      }
    }
    validateBoundState(next, document, "state", runtime.bindings);
    state = next;
    revision += 1;
    return snapshot();
  };

  const setState = (value: unknown, expectedRevision?: number): UiSnapshot => {
    checkRevision(revision, expectedRevision);
    if (document === null) throw new Error("UI workbench has no document");
    if (runtime === null) throw new Error("UI workbench runtime is unavailable");
    const next = validateStateForRuntime(value, document, runtime, "state");
    state = next;
    revision += 1;
    return snapshot();
  };

  const reset = (expectedRevision?: number): UiSnapshot => {
    checkRevision(revision, expectedRevision);
    if (document === null) throw new Error("UI workbench has no document");
    if (runtime === null) throw new Error("UI workbench runtime is unavailable");
    state = structuredClone(runtime.initialState);
    revision += 1;
    return snapshot();
  };

  const restoreHistoryDocument = (target: { position: number; document: UiDocument }): UiSnapshot => {
    const parsed = parseUiDocument(target.document);
    const compiled = compileUiRuntime(parsed);
    history.select(target.position);
    document = parsed;
    runtime = compiled;
    state = structuredClone(compiled.initialState);
    revision += 1;
    return snapshot();
  };

  const undo = (expectedRevision?: number): UiSnapshot => {
    checkRevision(revision, expectedRevision);
    if (document === null) throw new Error("UI workbench has no document");
    const target = history.targetOffset(-1);
    if (!target) throw new Error("UI workbench cannot undo");
    return restoreHistoryDocument(target);
  };

  const redo = (expectedRevision?: number): UiSnapshot => {
    checkRevision(revision, expectedRevision);
    if (document === null) throw new Error("UI workbench has no document");
    const target = history.targetOffset(1);
    if (!target) throw new Error("UI workbench cannot redo");
    return restoreHistoryDocument(target);
  };

  const restoreHistory = (index: number, expectedRevision?: number): UiSnapshot => {
    checkRevision(revision, expectedRevision);
    if (document === null) throw new Error("UI workbench has no document");
    const target = history.targetIndex(index);
    if (!target) throw new Error(`UI history entry not found: ${index}`);
    return restoreHistoryDocument(target);
  };

  const rebaseHistory = (): void => {
    if (document !== null) history.reset(document, document.name);
  };

  const exportDocument = (includePreviewState = false): UiDocumentExport => {
    if (document === null) throw new Error("UI workbench has no document");
    if (runtime === null) throw new Error("UI workbench runtime is unavailable");
    validateStateForRuntime(state, document, runtime, "state");
    const exported = structuredClone(document) as UiDocumentExport;
    if (includePreviewState) exported.previewState = structuredClone(state);
    const bytes = Buffer.byteLength(JSON.stringify(exported), "utf8");
    if (bytes > UI_WORKBENCH_LIMITS.maxBundleBytes) throw new Error("UI document exceeds bundle limit");
    return exported;
  };

  const save = async (name?: string, includePreviewState = false): Promise<UiDocumentExport> => {
    const exported = exportDocument(includePreviewState);
    if (name !== undefined) {
      exported.name = requiredString(name, "document name", UI_WORKBENCH_LIMITS.maxNameLength);
      const checked = parseUiDocument(exported);
      exported.name = checked.name;
    }
    await mkdir(resolvedDirectory, { recursive: true });
    const encoded = `${JSON.stringify(exported, null, 2)}\n`;
    if (Buffer.byteLength(encoded, "utf8") > UI_WORKBENCH_LIMITS.maxBundleBytes) throw new Error("UI document exceeds bundle limit");
    await writeAtomicFile(documentPath(resolvedDirectory, exported.id), encoded, { mode: 0o600 });
    return structuredClone(exported);
  };

  const list = async (): Promise<UiDocumentSummary[]> => {
    await mkdir(resolvedDirectory, { recursive: true });
    const summaries: UiDocumentSummary[] = [];
    for (const entry of await readdir(resolvedDirectory, { withFileTypes: true })) {
      if (!entry.isFile() || path.extname(entry.name).toLowerCase() !== UI_WORKBENCH_FILE_EXTENSION) continue;
      try {
        const raw = await readBundleFile(path.join(resolvedDirectory, entry.name));
        const parsed = validateDocumentValue(raw).document;
        if (entry.name !== `${parsed.id}${UI_WORKBENCH_FILE_EXTENSION}`) continue;
        summaries.push({ id: parsed.id, name: parsed.name });
      } catch {
        // Invalid or unrelated JSON in the directory is not a workbench document.
      }
    }
    return summaries.sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
  };

  const load = async (id: string, expectedRevision?: number): Promise<UiSnapshot> => {
    checkRevision(revision, expectedRevision);
    const cleanId = validateDocumentId(id);
    const raw = await readBundleFile(documentPath(resolvedDirectory, cleanId));
    const parsed = validateDocumentValue(raw);
    if (parsed.document.id !== cleanId) throw new Error(`UI document id does not match filename: ${cleanId}`);
    let result = setDocument(parsed.document, expectedRevision, parsed.document.name);
    if (parsed.previewState !== undefined) result = setState(parsed.previewState, result.revision);
    return result;
  };

  return {
    directory: resolvedDirectory,
    get: snapshot,
    setDocument,
    interact,
    setState,
    reset,
    undo,
    redo,
    restoreHistory,
    rebaseHistory,
    save,
    list,
    load,
    exportDocument,
  };
}
