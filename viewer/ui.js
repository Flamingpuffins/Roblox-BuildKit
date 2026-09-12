import { mountUiLibrary, createUiLibrary } from "./ui-library-panel.js";
import { positioningLayers, positioningLayerDocument } from "./ui-positioning.js";
import { EFFECT_KEYS, validateNodeEffects, validateEffectReferences } from "./ui-effects.js";
import { applyVisualEffects } from "./ui-effects-renderer.js";
import { createUiMotion } from "./ui-motion.js";
import { createEffectsEditor } from "./ui-effects-editor.js";
mountUiLibrary(document.getElementById("shared-ui-library"));
const positioningStyles=document.createElement("link");positioningStyles.rel="stylesheet";positioningStyles.href="./ui-positioning.css";document.head.append(positioningStyles);
import { setupPanelLayout } from "./panel-layout.js";
import { applyWorkbenchNavigation } from "./workbench-nav.js";
import { hexToRgb, hslToRgb, rgbToHex, rgbToHsl } from "./color-wheel.js";

import { listElementActionLinks, removeElementAction, upsertElementAction } from "./ui-actions.js";

const NODE_TYPES = ["panel", "label", "button", "bar", "list", "grid", "icon", "input", "divider", "spacer"];
const SCROLL_TYPES = new Set(["panel", "list", "grid"]);
const MANUAL_LAYOUT_TYPES = new Set(["panel", "list", "grid"]);
const GRADIENT_TYPES = new Set(["label", "button", "panel", "list", "grid"]);
const ALIGN_TYPES = new Set(["label", "button", "input", "panel", "list", "grid"]);
const SCALAR_TYPES = new Set(["string", "number", "boolean"]);
const TOP_LEVEL_KEYS = new Set(["version", "id", "name", "theme", "root", "initialState", "interactions", "bindings", "images", "previewState", "connections", "positioning"]);
const NODE_KEYS = new Set([
  ...EFFECT_KEYS,
  "type", "id", "name", "text", "title", "variant", "size", "anchor", "position", "offset", "fill", "align",
  "padding", "gap", "value", "label", "showValue", "image", "placeholder", "cellSize", "bg", "color",
  "strokeColor", "gradient", "manualLayout", "cornerRadius", "strokeThickness", "transparency", "textSize", "font", "zindex", "visible", "shadow",
  "ignoreInset", "button", "children", "scroll",
]);
const FONT_OPTIONS = Object.freeze([
  "Arial", "ArialBold", "SourceSans", "SourceSansBold", "Gotham", "GothamBold", "GothamBlack", "Oswald",
  "Roboto", "RobotoCondensed", "RobotoMono", "Ubuntu", "Nunito", "BuilderSans", "BuilderSansBold",
  "BuilderSansExtraBold", "Code", "Bodoni", "Garamond", "Merriweather", "Cartoon", "Fantasy", "SciFi", "Creepster",
]);
const FONT_NAME_SET = new Set(FONT_OPTIONS);
const FONT_CSS = Object.freeze({
  Arial: { family: "Arial, sans-serif", weight: 400 },
  ArialBold: { family: "Arial, sans-serif", weight: 700 },
  SourceSans: { family: "'Source Sans 3', 'Source Sans Pro', Arial, sans-serif", weight: 400 },
  SourceSansBold: { family: "'Source Sans 3', 'Source Sans Pro', Arial, sans-serif", weight: 700 },
  Gotham: { family: "Gotham, Montserrat, Arial, sans-serif", weight: 400 },
  GothamBold: { family: "Gotham, Montserrat, Arial, sans-serif", weight: 700 },
  GothamBlack: { family: "Gotham, Montserrat, Arial, sans-serif", weight: 900 },
  Oswald: { family: "Oswald, 'Arial Narrow', Arial, sans-serif", weight: 400 },
  Roboto: { family: "Roboto, Arial, sans-serif", weight: 400 },
  RobotoCondensed: { family: "'Roboto Condensed', 'Arial Narrow', Arial, sans-serif", weight: 400 },
  RobotoMono: { family: "'Roboto Mono', Consolas, monospace", weight: 400 },
  Ubuntu: { family: "Ubuntu, Arial, sans-serif", weight: 400 },
  Nunito: { family: "Nunito, Arial, sans-serif", weight: 400 },
  BuilderSans: { family: "'Builder Sans', Arial, sans-serif", weight: 400 },
  BuilderSansBold: { family: "'Builder Sans', Arial, sans-serif", weight: 700 },
  BuilderSansExtraBold: { family: "'Builder Sans', Arial, sans-serif", weight: 800 },
  Code: { family: "Consolas, 'Courier New', monospace", weight: 400 },
  Bodoni: { family: "Bodoni 72, Didot, 'Times New Roman', serif", weight: 400 },
  Garamond: { family: "Garamond, 'Times New Roman', serif", weight: 400 },
  Merriweather: { family: "Merriweather, Georgia, serif", weight: 400 },
  Cartoon: { family: "'Comic Sans MS', 'Trebuchet MS', sans-serif", weight: 400 },
  Fantasy: { family: "fantasy", weight: 400 },
  SciFi: { family: "'Arial Narrow', Arial, sans-serif", weight: 400 },
  Creepster: { family: "Creepster, 'Comic Sans MS', fantasy", weight: 400 },
});
const FONT_LABELS = Object.freeze({
  Arial: "Arial", ArialBold: "Arial Bold", SourceSans: "Source Sans", SourceSansBold: "Source Sans Bold",
  Gotham: "Gotham", GothamBold: "Gotham Bold", GothamBlack: "Gotham Black", Oswald: "Oswald", Roboto: "Roboto",
  RobotoCondensed: "Roboto Condensed", RobotoMono: "Roboto Mono", Ubuntu: "Ubuntu", Nunito: "Nunito",
  BuilderSans: "Builder Sans", BuilderSansBold: "Builder Sans Bold", BuilderSansExtraBold: "Builder Sans Extra Bold",
  Code: "Code", Bodoni: "Bodoni", Garamond: "Garamond", Merriweather: "Merriweather", Cartoon: "Cartoon",
  Fantasy: "Fantasy", SciFi: "Sci-Fi", Creepster: "Creepster",
});
const NODE_NUMBER_RANGES = Object.freeze({
  padding: [0, 1000], gap: [0, 1000], value: [0, 1], cornerRadius: [0, 1000],
  strokeThickness: [0, 100], transparency: [0, 1], textSize: [1, 200], zindex: [0, 10000],
});
const APPEARANCE_CAPABILITIES = Object.freeze({
  label: new Set(["color", "gradient", "textSize", "font"]),
  panel: new Set(["bg", "gradient", "strokeColor", "strokeThickness", "cornerRadius", "transparency"]),
  grid: new Set(["bg", "gradient", "strokeColor", "strokeThickness", "cornerRadius", "transparency"]),
  button: new Set(["bg", "color", "gradient", "strokeColor", "strokeThickness", "cornerRadius", "transparency", "textSize", "font"]),
  input: new Set(["bg", "color", "strokeColor", "strokeThickness", "cornerRadius", "transparency", "textSize", "font"]),
  icon: new Set(["bg", "cornerRadius", "transparency"]),
  list: new Set(["bg", "gradient", "transparency"]),
  bar: new Set(["bg", "color", "cornerRadius", "transparency"]),
  divider: new Set(["color", "transparency", "strokeThickness"]),
});
const ANCHORS = {
  center: [0.5, 0.5], top: [0.5, 0], bottom: [0.5, 1], left: [0, 0.5], right: [1, 0.5],
  topleft: [0, 0], topright: [1, 0], bottomleft: [0, 1], bottomright: [1, 1],
};
const MAX_IMAGE_BYTES = 20 * 1024 * 1024;
const POLL_MS = 1800;
const uiMotion = createUiMotion({ resolveTheme, resolveImage: imageSource });
const effectsEditor = createEffectsEditor({
  host: document.getElementById("inspector-layout"),
  onChange: () => touchInspectorEdit(), onError: message => message ? editorError(message) : clearEditorError(), motion: uiMotion,
  openImages: () => { document.getElementById("positioning-library-button")?.click(); document.querySelector('[data-library-bucket="images"]')?.click(); document.getElementById("image-file")?.focus(); },
});
const CAPTURE_MODE = new URLSearchParams(window.location.search).get("capture") === "1";
const CONNECTIONS_MODE = new URLSearchParams(window.location.search).get("mode") === "connections";

if (CAPTURE_MODE) document.documentElement.classList.add("capture-mode");

const THEME_PRESETS = {
  noir: {
    palette: {
      bg: [18, 18, 22], surface: [30, 30, 38], surfaceAlt: [42, 42, 52], accent: [212, 175, 55], accentText: [18, 18, 22],
      text: [235, 235, 240], textMuted: [150, 150, 165], stroke: [90, 90, 105], danger: [200, 90, 80],
    },
    font: { title: "Oswald", titleSize: 30, heading: "GothamBold", headingSize: 22, body: "Gotham", bodySize: 16, caption: "Gotham", captionSize: 13 },
    shape: { corner: 4, stroke: 1, padding: 14, gap: 10 },
    effects: { gradient: 0.1, gradientRotation: 90, shadow: true },
  },
  clean: {
    palette: {
      bg: [245, 246, 248], surface: [255, 255, 255], surfaceAlt: [238, 240, 244], accent: [45, 120, 245], accentText: [255, 255, 255],
      text: [25, 28, 34], textMuted: [120, 128, 140], stroke: [210, 214, 222], danger: [225, 75, 75],
    },
    font: { title: "GothamBold", titleSize: 28, heading: "GothamBold", headingSize: 20, body: "Gotham", bodySize: 16, caption: "Gotham", captionSize: 13 },
    shape: { corner: 10, stroke: 1, padding: 14, gap: 10 },
    effects: { gradient: 0.04, gradientRotation: 90, shadow: true },
  },
  neon: {
    palette: {
      bg: [8, 8, 14], surface: [18, 16, 28], surfaceAlt: [28, 24, 44], accent: [0, 229, 255], accentText: [4, 4, 10],
      text: [233, 233, 245], textMuted: [130, 140, 170], stroke: [0, 229, 255], danger: [255, 70, 120],
    },
    font: { title: "GothamBlack", titleSize: 30, heading: "GothamBold", headingSize: 22, body: "Gotham", bodySize: 16, caption: "Gotham", captionSize: 13 },
    shape: { corner: 6, stroke: 1.5, padding: 14, gap: 10 },
    effects: { gradient: 0.18, gradientRotation: 90, shadow: false },
  },
};

const STARTER_DOCUMENT = {
  version: 1,
  id: "starter-ui",
  name: "Starter UI",
  theme: "noir",
  root: {
    id: "starter-root",
    type: "panel",
    size: "300,200",
    anchor: "center",
    fill: "vertical",
    padding: 16,
    gap: 10,
    children: [
      { id: "starter-title", type: "label", text: "Welcome", variant: "title" },
      { id: "starter-status", type: "label", text: "Ready" },
      { id: "starter-button", type: "button", text: "Try it" },
    ],
  },
  initialState: { status: "Ready" },
  interactions: [{ nodeId: "starter-button", event: "click", actions: [{ type: "set", key: "status", value: "It works!" }] }],
  bindings: [{ nodeId: "starter-status", property: "text", key: "status" }],
  images: [],
};

function camelCaseId(id) {
  return id.replace(/-([a-z])/g, (_match, letter) => letter.toUpperCase());
}

const ui = Object.fromEntries([
  "document-editor", "document-errors", "document-dirty", "document-size", "state-editor", "state-errors", "state-dirty", "state-size",
  "preview-empty", "preview-root", "preview-viewport", "preview-note", "connection-canvas", "renderer-pan-layer", "roblox-screen-mock", "connection-dot", "connection-label", "revision-label",
  "status-indicator", "status-message", "status-detail", "apply-document-button", "apply-state-button", "new-ui-button", "starter-template-button", "refresh-button", "toolbar-undo", "toolbar-redo", "discard-button", "reset-button",
  "publish-button", "save-name", "include-preview-state", "save-button", "list-button", "library-select", "load-button", "export-button",
  "export-format", "react-export-results", "react-export-diagnostics", "react-export-files",
  "import-file", "image-file", "image-guidance", "image-list", "settings-card", "settings-status", "open-cloud-key", "creator-type",
  "creator-id", "auto-upload-images", "comfy-url", "hunyuan-url", "bridge-token", "bridge-token-status", "auto-qa", "save-settings-button", "settings-help", "preview-mode-edit", "preview-mode-try", "viewport-preset",
  "data-menu", "data-menu-button", "connections-view", "connection-wires", "interaction-wires", "interaction-port-layer", "interaction-editor", "interaction-form", "interaction-source", "interaction-target", "interaction-property", "interaction-operation", "interaction-value", "interaction-key", "interaction-save", "interaction-delete", "interaction-cancel", "interaction-errors", "connection-form", "connection-source",
  "connection-target", "connection-trigger", "connection-hide-starting", "connection-save-button", "connection-delete-button", "connection-clear-button", "connection-errors",
  "positioning-view", "positioning-status", "positioning-overlay-topbar", "positioning-overlay-chat", "positioning-overlay-player-list", "positioning-overlay-backpack", "positioning-overlay-hotbar", "positioning-overlay-touchpad",
  "explorer-tree", "explorer-selection", "add-node-type", "add-panel-button", "delete-node-button", "inspector-panel", "inspector-type", "inspector-align", "inspector-position",
  "inspector-size", "inspector-offset", "inspector-anchor", "inspector-visible", "inspector-color-wheel", "inspector-color-marker", "inspector-color-target", "inspector-color-value", "inspector-color-brightness", "inspector-color-lightness-value", "inspector-color-lightness-help",
  "inspector-gradient-mode", "inspector-gradient-stop", "inspector-gradient-rotation", "inspector-gradient-help", "inspector-gradient-warning", "inspector-gradient-remove-base", "inspector-text-size", "inspector-font", "inspector-stroke-thickness", "inspector-corner-radius", "inspector-transparency",
  "inspector-padding", "inspector-gap", "inspector-zindex", "editor-layer-up", "editor-layer-down", "inspector-undo", "inspector-errors", "history", "history-controls", "history-undo", "history-redo", "history-position", "history-list",
  "library-tabs", "library-category-list", "library-category-filter", "library-documents-view", "library-items", "library-images-view", "reusable-image-list", "new-category-name", "create-category-button", "save-bucket", "save-category", "move-category-button",
].map((id) => [camelCaseId(id), document.getElementById(id)]));

let serverRevision = 0;
let serverDocument = null;
let serverState = {};
let serverTheme = null;
let draftDocument = null;
let draftState = null;
let documentDirty = false;
let stateDirty = false;
let pollTimer = 0;
let connected = false;
let nodeElements = new Map();
let positioningLayer = 1;
let positioningInfo = { layers: [], nodeLayers: {}, diagnostics: [] };
const positioningHiddenPanels = new Set();
let positioningDocumentId=null;
let renderedDocumentKey = "";
let serverRuntime = null;
let documentBaseRevision = null;
let stateBaseRevision = null;
let mutationTail = Promise.resolve();
const queuedInputs = new Map();
const INSPECTOR_AUTOSAVE_MS = 240;
let inspectorAutosaveTimer = 0;
let inspectorSaveInFlight = null;
let inspectorSaveRequested = false;
let inspectorSelectionRequest = null;
let inspectorModeRequest = null;
let inspectorColorGestureActive = false;
const imageUploadStatus = new Map();
let previewPan = { x: 0, y: 0 };
let previewMode = CAPTURE_MODE ? "try" : "edit";
let viewportPreset = "pc";
let fitScale = 1;
let overlayDevice = "";
let tryRuntimeStarted = false;
let selectedNodeId = null;
let selectedNodeIds = new Set();
const editorHiddenNodeIds = new Set();
let editorHiddenDocumentId = null;
const EXPLORER_WIRE_VISIBILITY_KEY = "buildkit-ui-hidden-wires";
const hiddenWireKeys = new Set();
try {
  const storedWireKeys = JSON.parse(localStorage.getItem(EXPLORER_WIRE_VISIBILITY_KEY) || "[]");
  if (Array.isArray(storedWireKeys)) for (const key of storedWireKeys) if (typeof key === "string") hiddenWireKeys.add(key);
} catch {}

function explorerWireKey(documentValue, kind, wire) {
  if (!documentValue || !wire) return "";
  if (kind === "connection") return JSON.stringify([documentValue.id || "", kind, wire.id || ""]);
  return JSON.stringify([
    documentValue.id || "",
    kind,
    wire.sourceId || "",
    wire.event || "",
    wire.actionIndex ?? null,
    wire.targetId || "",
    wire.property || "",
  ]);
}

function persistExplorerWireVisibility() {
  try { localStorage.setItem(EXPLORER_WIRE_VISIBILITY_KEY, JSON.stringify([...hiddenWireKeys])); } catch {}
}

function setExplorerWireHidden(documentValue, kind, wire, hidden) {
  const key = explorerWireKey(documentValue, kind, wire);
  if (!key) return;
  if (hidden) hiddenWireKeys.add(key);
  else hiddenWireKeys.delete(key);
  persistExplorerWireVisibility();
  renderExplorer(documentValue);
  if (CONNECTIONS_MODE && ui.connectionWires) renderConnectionWires(documentValue);
  if (ui.interactionWires) renderInteractionWires(documentValue);
}

let suppressNextPreviewClick = false;
let suppressPreviewClickTimer = 0;
let dragState = null;
let inspectorEdit = null;
let connectionDraft = { fromPanelId: "", toPanelId: "", triggerNodeId: "", hideStartingPanel: false };
let editingConnectionId = null;
let connectionBaseRevision = null;
let connectionLink = null;
let connectionWiresFrame = 0;
let interactionWiresFrame = 0;
const sharedLibrary = createUiLibrary(document.getElementById("shared-ui-library"), { loadLibraryItem, deleteLibraryItem, renderReusableImages, previewHud: previewLibraryHud, addHud: addLibraryHud });
let reusableImages = [];
let panelLayoutController = null;
let editorSelectionOutline = null;
let editorResizeHandles = new Map();
let inlineEdit = null;
let interactionDraft = null;
let inspectorColorNodeId = null;
let inspectorColorTarget = "color";
let inspectorColorDrafts = new Map();
let inspectorColorHsl = new Map();
let inspectorColorTouched = new Set();
let inspectorGradientDraftSet = false;
let inspectorGradientDraft;
let inspectorGradientStop = "start";
let pendingExplorerMove = null;
let historyState = { available: false, entries: [], index: null, canUndo: false, canRedo: false };
let historyActionInFlight = false;
const MIN_NODE_SIZE = 24;
const MAX_NODE_COUNT = 512;
const MAX_NODE_DEPTH = 32;
const MAX_BINDING_COUNT = 512;

const VIEWPORT_PRESETS = {
  pc: { width: 1920, height: 1080 },
  mobile: { width: 736, height: 414 },
  console: { width: 1920, height: 1080 },
};

function applyPreviewPan() {
  if (CAPTURE_MODE || (!CONNECTIONS_MODE && previewMode === "edit")) previewPan = { x: 0, y: 0 };
  const target = ui.rendererPanLayer || ui.previewRoot;
  if (target) target.style.translate = `${previewPan.x}px ${previewPan.y}px`;
  if (CONNECTIONS_MODE && ui.connectionWires) renderConnectionWires(renderSourceDocument());
  if (ui.interactionWires) renderInteractionWires(renderSourceDocument());
  if (!CAPTURE_MODE) updateEditorSelection(renderSourceDocument());
}

function resetPreviewPan() {
  previewPan = { x: 0, y: 0 };
  applyPreviewPan();
}

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isScalar(value) {
  return value !== null && SCALAR_TYPES.has(typeof value) && (typeof value !== "number" || Number.isFinite(value));
}

function fail(path, message) {
  throw new Error(`${path}: ${message}`);
}

function checkKeys(value, allowed, path) {
  for (const key of Object.keys(value)) if (!allowed.has(key)) fail(path, `unknown property '${key}'`);
}

function checkString(value, path) {
  if (typeof value !== "string") fail(path, "must be a string");
  return value;
}

function checkRgb(value, path) {
  if (!Array.isArray(value) || value.length !== 3 || !value.every((entry) => typeof entry === "number" && Number.isInteger(entry) && entry >= 0 && entry <= 255)) {
    fail(path, "must be an RGB array of three numbers");
  }
}

function gradientSupportedNode(node) {
  return Boolean(node && GRADIENT_TYPES.has(node.type) && (!SCROLL_TYPES.has(node.type) || node.scroll !== true));
}

function validateGradient(value, node, path) {
  if (!gradientSupportedNode(node)) fail(path, "is supported only on label, button, and non-scroll panel/list/grid nodes");
  if (value === false) return;
  if (!isRecord(value)) fail(path, "must be false or an object");
  checkKeys(value, new Set(["colors", "rotation"]), path);
  if (!Array.isArray(value.colors) || value.colors.length !== 2) fail(`${path}.colors`, "must contain exactly two RGB triplets");
  checkRgb(value.colors[0], `${path}.colors[0]`);
  checkRgb(value.colors[1], `${path}.colors[1]`);
  if (typeof value.rotation !== "number" || !Number.isFinite(value.rotation) || value.rotation < 0 || value.rotation > 360) {
    fail(`${path}.rotation`, "must be a finite number between 0 and 360");
  }
}

function validateState(value, path = "state") {
  if (!isRecord(value)) fail(path, "must be an object");
  for (const [key, entry] of Object.entries(value)) if (!isScalar(entry)) fail(`${path}.${key}`, "must be a string, number, or boolean");
  return value;
}

function validateDocument(value) {
  if (!isRecord(value)) fail("document", "must be an object");
  checkKeys(value, TOP_LEVEL_KEYS, "document");
  if (value.version !== 1) fail("document.version", "must be 1");
  checkString(value.id, "document.id");
  checkString(value.name, "document.name");
  if (value.theme !== undefined && typeof value.theme !== "string" && !isRecord(value.theme)) fail("document.theme", "must be a string or object");
  if (!isRecord(value.root)) fail("document.root", "must be a guiNode object");
  validateState(value.initialState, "document.initialState");
  if (!Array.isArray(value.interactions)) fail("document.interactions", "must be an array");
  if (!Array.isArray(value.bindings)) fail("document.bindings", "must be an array");
  if (!Array.isArray(value.images)) fail("document.images", "must be an array");
  if (value.previewState !== undefined) validateState(value.previewState, "document.previewState");

  const ids = new Set();
  const nodeInfo = new Map();
  const parents = new Map();
  const imageRefs = [];
  function visitNode(node, path, parentId = null) {
    if (!isRecord(node)) fail(path, "must be an object");
    checkKeys(node, NODE_KEYS, path);
    validateNodeEffects(node, path);
    const id = checkString(node.id, `${path}.id`).trim();
    if (!id) fail(`${path}.id`, "must not be empty");
    if (ids.has(id)) fail(`${path}.id`, `duplicate node id '${id}'`);
    ids.add(id);
    if (!NODE_TYPES.includes(node.type)) fail(`${path}.type`, `must be one of ${NODE_TYPES.join(", ")}`);
    nodeInfo.set(id, { type: node.type, button: node.button === true });
    if (parentId) parents.set(id, parentId);
    if (node.scroll !== undefined) {
      if (typeof node.scroll !== "boolean") fail(`${path}.scroll`, "must be boolean");
      if (!SCROLL_TYPES.has(node.type)) fail(`${path}.scroll`, "is only valid on panel, list, and grid nodes");
    }
    if (node.manualLayout !== undefined) {
      if (!MANUAL_LAYOUT_TYPES.has(node.type)) fail(`${path}.manualLayout`, "is only valid on panel, list, and grid nodes");
      if (typeof node.manualLayout !== "boolean") fail(`${path}.manualLayout`, "must be boolean");
    }
    for (const key of ["name", "text", "title", "variant", "size", "anchor", "position", "offset", "align", "label", "image", "placeholder", "cellSize"]) {
      if (node[key] !== undefined && typeof node[key] !== "string") fail(`${path}.${key}`, "must be a string");
    }
    if (node.fill !== undefined && node.fill !== "vertical" && node.fill !== "horizontal") fail(`${path}.fill`, "must be vertical or horizontal");
    for (const [key, [minimum, maximum]] of Object.entries(NODE_NUMBER_RANGES)) {
      if (node[key] === undefined) continue;
      if (typeof node[key] !== "number" || !Number.isFinite(node[key]) || node[key] < minimum || node[key] > maximum) {
        fail(`${path}.${key}`, `must be a finite number between ${minimum} and ${maximum}`);
      }
      if (key === "zindex" && !Number.isInteger(node[key])) fail(`${path}.${key}`, "must be an integer");
    }
    if (node.font !== undefined && (typeof node.font !== "string" || !FONT_NAME_SET.has(node.font))) {
      fail(`${path}.font`, "must be a supported Roblox Enum.Font name");
    }
    for (const key of ["showValue", "visible", "shadow", "ignoreInset", "button"]) {
      if (node[key] !== undefined && typeof node[key] !== "boolean") fail(`${path}.${key}`, "must be boolean");
    }
    for (const key of ["bg", "color", "strokeColor"]) if (node[key] !== undefined) checkRgb(node[key], `${path}.${key}`);
    if (node.gradient !== undefined) validateGradient(node.gradient, node, `${path}.gradient`);
    if (node.children !== undefined) {
      if (!Array.isArray(node.children)) fail(`${path}.children`, "must be an array");
      node.children.forEach((child, index) => visitNode(child, `${path}.children[${index}]`, id));
    }
    if (node.image !== undefined) imageRefs.push({ path: `${path}.image`, value: node.image });
  }
  visitNode(value.root, "document.root");

  const imageIds = new Set();
  value.images.forEach((image, index) => {
    const path = `document.images[${index}]`;
    if (!isRecord(image)) fail(path, "must be an object");
    checkKeys(image, new Set(["id", "name", "mimeType", "dataBase64", "assetId"]), path);
    const id = checkString(image.id, `${path}.id`).trim();
    if (!id) fail(`${path}.id`, "must not be empty");
    if (imageIds.has(id)) fail(`${path}.id`, `duplicate image id '${id}'`);
    imageIds.add(id);
    checkString(image.name, `${path}.name`);
    if (image.mimeType !== "image/png" && image.mimeType !== "image/jpeg") fail(`${path}.mimeType`, "must be image/png or image/jpeg");
    checkString(image.dataBase64, `${path}.dataBase64`);
    if (image.assetId !== undefined && (typeof image.assetId !== "string" && typeof image.assetId !== "number" || typeof image.assetId === "number" && !Number.isFinite(image.assetId))) {
      fail(`${path}.assetId`, "must be a string or finite number");
    }
  });
  for (const ref of imageRefs) {
    if (ref.value.startsWith("image:") && !imageIds.has(ref.value.slice("image:".length))) fail(ref.path, `unknown portable image '${ref.value}'`);
  }
  validateEffectReferences(value.root, value.initialState, imageIds);

  value.interactions.forEach((interaction, index) => {
    const path = `document.interactions[${index}]`;
    if (!isRecord(interaction)) fail(path, "must be an object");
    checkKeys(interaction, new Set(["nodeId", "event", "actions"]), path);
    const nodeId = checkString(interaction.nodeId, `${path}.nodeId`);
    if (!ids.has(nodeId)) fail(`${path}.nodeId`, `unknown node id '${nodeId}'`);
    if (interaction.event !== "click" && interaction.event !== "input") fail(`${path}.event`, "must be click or input");
    const info = nodeInfo.get(nodeId);
    if (interaction.event === "click" && info?.type !== "button" && !(info?.type === "icon" && info.button)) fail(`${path}.event`, "click interaction requires a button or clickable icon node");
    if (interaction.event === "input" && info?.type !== "input") fail(`${path}.event`, "input interaction requires an input node");
    if (!Array.isArray(interaction.actions)) fail(`${path}.actions`, "must be an array");
    interaction.actions.forEach((action, actionIndex) => {
      const actionPath = `${path}.actions[${actionIndex}]`;
      if (!isRecord(action)) fail(actionPath, "must be an object");
      checkKeys(action, new Set(["type", "key", "value"]), actionPath);
      if (!["set", "increment", "toggle"].includes(action.type)) fail(`${actionPath}.type`, "must be set, increment, or toggle");
      const key = checkString(action.key, `${actionPath}.key`);
      if (!key) fail(`${actionPath}.key`, "must not be empty");
      if (action.type === "set" && action.value === undefined) fail(`${actionPath}.value`, "set action requires value");
      if (action.type === "toggle" && action.value !== undefined) fail(`${actionPath}.value`, "toggle action does not accept value");
      if (action.value !== undefined && action.value !== "$input" && !isScalar(action.value)) fail(`${actionPath}.value`, "must be a scalar or '$input'");
      if (action.type === "increment" && action.value !== undefined && typeof action.value !== "number") fail(`${actionPath}.value`, "increment action requires a numeric value");
      if (action.type === "increment" && typeof value.initialState[key] !== "number") fail(`${actionPath}.key`, "increment action requires a numeric state");
      if (action.type === "toggle" && typeof value.initialState[key] !== "boolean") fail(`${actionPath}.key`, "toggle action requires a boolean state");
      if (action.type === "set" && action.value === "$input" && (interaction.event !== "input" || typeof value.initialState[key] !== "string")) fail(`${actionPath}.value`, "$input requires an input interaction and string state");
      if (action.type === "set" && action.value !== "$input" && action.value !== undefined && typeof action.value !== typeof value.initialState[key]) fail(`${actionPath}.value`, "set action must preserve its initial state type");
    });
  });

  value.bindings.forEach((binding, index) => {
    const path = `document.bindings[${index}]`;
    if (!isRecord(binding)) fail(path, "must be an object");
    checkKeys(binding, new Set(["nodeId", "property", "key"]), path);
    const nodeId = checkString(binding.nodeId, `${path}.nodeId`);
    if (!ids.has(nodeId)) fail(`${path}.nodeId`, `unknown node id '${nodeId}'`);
    if (!["text", "visible", "value"].includes(binding.property)) fail(`${path}.property`, "must be text, visible, or value");
    checkString(binding.key, `${path}.key`);
    const info = nodeInfo.get(nodeId);
    if (binding.property === "text" && info?.type !== "label" && info?.type !== "button") fail(`${path}.property`, "text binding requires a label or button node");
    if (binding.property === "value" && info?.type !== "bar" && info?.type !== "input") fail(`${path}.property`, "value binding requires a bar or input node");
    if (!Object.prototype.hasOwnProperty.call(value.initialState, binding.key)) fail(`${path}.key`, `unknown state key '${binding.key}'`);
    if (binding.property === "visible" && typeof value.initialState[binding.key] !== "boolean") fail(`${path}.key`, "visible binding requires a boolean state");
    if (binding.property === "value" && info?.type === "bar" && typeof value.initialState[binding.key] !== "number") fail(`${path}.key`, "bar value binding requires a number state");
  });

  if (value.positioning !== undefined) {
    if (!isRecord(value.positioning)) fail("document.positioning", "must be an object");
    checkKeys(value.positioning, new Set(["panelIds", "imports"]), "document.positioning");
    if (!Array.isArray(value.positioning.panelIds)) fail("document.positioning.panelIds", "must be an array");
    if (value.positioning.panelIds.length > 512) fail("document.positioning.panelIds", "must contain at most 512 panels");
    const positioningIds = new Set();
    value.positioning.panelIds.forEach((panelId, index) => {
      const id = checkString(panelId, `document.positioning.panelIds[${index}]`).trim();
      if (!id) fail(`document.positioning.panelIds[${index}]`, "must not be empty");
      if (positioningIds.has(id)) fail(`document.positioning.panelIds[${index}]`, `duplicate panel id '${id}'`);
      positioningIds.add(id);
      if (nodeInfo.get(id)?.type !== "panel") fail(`document.positioning.panelIds[${index}]`, "must reference an existing panel node");
    });
    if(value.positioning.imports!==undefined) {
      if(!Array.isArray(value.positioning.imports)||value.positioning.imports.length>512)fail("document.positioning.imports","must be a bounded array");
      const ids=new Set(),roots=new Set();
      for(const item of value.positioning.imports) {
        if(!isRecord(item))fail("document.positioning.imports","must contain objects");
        checkKeys(item,new Set(["id","name","rootId"]),"positioning import");
        checkString(item.id,"import id");checkString(item.name,"import name");checkString(item.rootId,"import rootId");
        if(ids.has(item.id)||roots.has(item.rootId)||nodeInfo.get(item.rootId)?.type!=="panel")fail("positioning import","requires unique ids and existing panel roots");
        ids.add(item.id);roots.add(item.rootId);
      }
    }
  }

  if (value.connections !== undefined) {
    if (!Array.isArray(value.connections)) fail("document.connections", "must be an array");
    const connectionIds = new Set();
    const connectionTuples = new Set();
    const isDescendant = (nodeId, ancestorId) => {
      let current = parents.get(nodeId);
      while (current) {
        if (current === ancestorId) return true;
        current = parents.get(current);
      }
      return false;
    };
    value.connections.forEach((connection, index) => {
      const path = `document.connections[${index}]`;
      if (!isRecord(connection)) fail(path, "must be an object");
      checkKeys(connection, new Set(["id", "fromPanelId", "toPanelId", "triggerNodeId", "hideStartingPanel"]), path);
      const id = checkString(connection.id, `${path}.id`).trim();
      if (!id) fail(`${path}.id`, "must not be empty");
      if (connectionIds.has(id)) fail(`${path}.id`, `duplicate connection id '${id}'`);
      connectionIds.add(id);
      const fromPanelId = checkString(connection.fromPanelId, `${path}.fromPanelId`);
      const toPanelId = checkString(connection.toPanelId, `${path}.toPanelId`);
      const triggerNodeId = checkString(connection.triggerNodeId, `${path}.triggerNodeId`);
      if (nodeInfo.get(fromPanelId)?.type !== "panel") fail(`${path}.fromPanelId`, "must reference a panel node");
      if (nodeInfo.get(toPanelId)?.type !== "panel") fail(`${path}.toPanelId`, "must reference a panel node");
      if (fromPanelId === toPanelId) fail(path, "source and destination panels must differ");
      if (isDescendant(fromPanelId, toPanelId) || isDescendant(toPanelId, fromPanelId)) fail(path, "source and destination panels cannot be ancestors");
      const trigger = nodeInfo.get(triggerNodeId);
      if (!trigger || (trigger.type !== "button" && !(trigger.type === "icon" && trigger.button))) fail(`${path}.triggerNodeId`, "must reference a button or button icon");
      if (!isDescendant(triggerNodeId, fromPanelId)) fail(`${path}.triggerNodeId`, "must be a descendant of the source panel");
      const tuple = `${fromPanelId}\u0000${toPanelId}\u0000${triggerNodeId}`;
      if (connectionTuples.has(tuple)) fail(path, "duplicate connection source, destination, and trigger tuple");
      connectionTuples.add(tuple);
      if (typeof connection.hideStartingPanel !== "boolean") fail(`${path}.hideStartingPanel`, "must be boolean");
    });
  }
  return value;
}

function scrollAxis(node) {
  if (!node.scroll) return null;
  if (node.type === "grid") return "xy";
  return node.fill === "horizontal" ? "x" : "y";
}

function cloneJson(value) {
  return JSON.parse(JSON.stringify(value));
}

function jsonKey(value) {
  try { return JSON.stringify(value); } catch { return ""; }
}

function pretty(value) {
  return value === null || value === undefined ? "" : JSON.stringify(value, null, 2);
}

function parseEditor(text, label, validator) {
  if (!text.trim()) fail(label, "is empty");
  let value;
  try { value = JSON.parse(text); } catch (error) { fail(label, `invalid JSON: ${error instanceof Error ? error.message : String(error)}`); }
  return validator(value);
}

function setStatus(message, kind = "") {
  ui.statusMessage.textContent = message;
  ui.statusIndicator.className = `status-indicator${kind ? ` ${kind}` : ""}`;
}

function setConnection(ok, message) {
  connected = ok;
  ui.connectionDot.className = `connection-dot ${ok ? "connected" : "error"}`;
  ui.connectionLabel.textContent = message;
  if (isRecord(window.__buildkitUiReady)) window.__buildkitUiReady = { revision: serverRevision, rendered: true, connected };
}

function publishReady() {
  window.__buildkitUiRevision = serverRevision;
  window.__buildkitUiReady = { revision: serverRevision, rendered: true, connected };
}

function setHistoryState(value) {
  if (!isRecord(value) || !Array.isArray(value.entries)) return false;
  const entries = value.entries
    .filter((entry) => isRecord(entry) && Number.isInteger(entry.index) && typeof entry.label === "string")
    .map((entry) => ({ index: entry.index, label: entry.label }));
  if (entries.length !== value.entries.length || !Number.isInteger(value.index)) return false;
  historyState = {
    available: true,
    entries,
    index: value.index,
    canUndo: value.canUndo === true,
    canRedo: value.canRedo === true,
  };
  return true;
}

function renderHistory() {
  const entries = historyState.entries;
  const current = historyState.index;
  const currentPosition = entries.findIndex((entry) => entry.index === current);
  const position = historyState.available
    ? entries.length ? (currentPosition >= 0 ? `Current: ${currentPosition + 1}/${entries.length}` : `${entries.length} saved states`) : "No history yet"
    : "History unavailable";
  if (ui.historyPosition) ui.historyPosition.textContent = position;
  const busy = historyActionInFlight || Boolean(inspectorSaveInFlight);
  for (const [button, enabled, requiresHistory] of [
    [ui.toolbarUndo, historyState.canUndo, true],
    [ui.historyUndo, historyState.canUndo, true],
    [ui.inspectorUndo, Boolean(inspectorEdit) || historyState.canUndo, false],
    [ui.toolbarRedo, historyState.canRedo, true],
    [ui.historyRedo, historyState.canRedo, true],
  ]) if (button) button.disabled = busy || !enabled || (requiresHistory && !historyState.available);
  if (!ui.historyList) return;
  ui.historyList.replaceChildren();
  if (!historyState.available) {
    ui.historyList.innerHTML = '<p class="empty">History is unavailable in this server.</p>';
    return;
  }
  if (!entries.length) {
    ui.historyList.innerHTML = '<p class="empty">No UI edits yet.</p>';
    return;
  }
  entries.forEach((entry, positionIndex) => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = `history-entry${entry.index === current ? " current" : ""}`;
    button.title = entry.index === current ? "Current UI state" : `Restore state ${positionIndex + 1}`;
    button.disabled = busy || entry.index === current;
    const label = document.createElement("span");
    label.className = "history-entry-label";
    label.textContent = entry.label;
    const meta = document.createElement("span");
    meta.className = "history-entry-meta";
    meta.textContent = `#${positionIndex + 1}`;
    button.append(label, meta);
    button.addEventListener("click", () => { void requestHistoryAction("restoreHistory", { index: entry.index }, button); });
    ui.historyList.append(button);
  });
}

function updateUi() {
  ui.revisionLabel.textContent = `rev ${serverRevision}`;
  ui.documentDirty.hidden = !documentDirty;
  ui.stateDirty.hidden = !stateDirty;
  ui.documentSize.textContent = serverDocument || draftDocument ? `${JSON.stringify(draftDocument ?? serverDocument).length.toLocaleString()} chars` : "empty";
  ui.stateSize.textContent = `${Object.keys(draftState ?? serverState).length} ${Object.keys(draftState ?? serverState).length === 1 ? "key" : "keys"}`;
  ui.statusDetail.textContent = documentDirty || stateDirty ? "Local edits kept until applied" : serverDocument ? `revision ${serverRevision}` : "No template loaded";
  renderInspector(draftDocument ?? serverDocument);
  renderHistory();
}

function mergeTheme(base, override) {
  const result = cloneJson(base);
  if (!isRecord(override)) return result;
  for (const [key, value] of Object.entries(override)) {
    if (isRecord(value) && isRecord(result[key])) result[key] = { ...result[key], ...value };
    else result[key] = value;
  }
  return result;
}

function resolveTheme(documentTheme) {
  const input = documentTheme ?? serverTheme ?? "noir";
  if (typeof input === "string") return cloneJson(THEME_PRESETS[input] ?? THEME_PRESETS.noir);
  return mergeTheme(THEME_PRESETS.noir, input);
}

function rgb(value, fallback) {
  if (!Array.isArray(value) || value.length !== 3) return fallback;
  return `rgb(${value.map((entry) => Math.max(0, Math.min(255, Number(entry) || 0))).join(", ")})`;
}

function rgba(value, fallback, alpha = 1) {
  if (!Array.isArray(value) || value.length !== 3) return fallback;
  return `rgba(${value.map((entry) => Math.max(0, Math.min(255, Number(entry) || 0))).join(", ")}, ${Math.max(0, Math.min(1, alpha))})`;
}

function applyFontStyle(element, fontName) {
  const font = FONT_CSS[fontName];
  if (!element || !font) return;
  element.style.fontFamily = font.family;
  element.style.fontWeight = String(font.weight);
}

function textFontFor(node, theme) {
  if (node?.font) return node.font;
  const font = theme?.font || {};
  if (node?.type === "label") {
    const variant = node.variant || "body";
    return font[variant] || font.body;
  }
  if (node?.type === "button") return font.heading || font.body;
  if (node?.type === "input") return font.body;
  return null;
}

function parseXY(value) {
  const match = typeof value === "string" && value.match(/^\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*$/);
  return match ? [Number(match[1]), Number(match[2])] : null;
}

function cssDimension(value) {
  if (value === "auto") return "auto";
  if (typeof value === "string" && /^-?\d+(?:\.\d+)?%$/.test(value)) return value;
  if (typeof value === "string" && /^-?\d+(?:\.\d+)?$/.test(value)) return `${value}px`;
  return null;
}

function applySize(element, node, parentLayout) {
  if (node.size === "fill") {
    element.style.width = "100%";
    element.style.height = "100%";
    return;
  } else if (typeof node.size === "string") {
    const parts = node.size.split(",").map((part) => part.trim());
    if (parts.length === 2) {
      const width = cssDimension(parts[0]);
      const height = cssDimension(parts[1]);
      if (width) element.style.width = width;
      if (height) element.style.height = height;
    }
    return;
  }

  if (node.type === "panel" || node.type === "list" || node.type === "grid") {
    if (parentLayout === "vertical" || parentLayout === "horizontal") element.style.width = "100%";
    else {
      element.style.width = "300px";
      element.style.height = "200px";
    }
  } else if (node.type === "icon") {
    element.style.width = "48px";
    element.style.height = "48px";
  } else if (node.type === "button" || node.type === "input") {
    element.style.width = "100%";
    element.style.height = "40px";
  } else if (node.type === "bar") {
    element.style.width = "100%";
    element.style.height = "20px";
  } else if (node.type === "divider") {
    element.style.width = "100%";
    element.style.height = "1px";
  } else if (parentLayout === "vertical") {
    element.style.width = "100%";
  }
}

function applyPlacement(element, node, inLayout) {
  if (inLayout) return;
  element.style.position = "absolute";
  const position = parseXY(node.position);
  if (position) {
    element.style.left = `${position[0]}px`;
    element.style.top = `${position[1]}px`;
    element.style.transform = "none";
    return;
  }
  const anchor = ANCHORS[node.anchor || "center"] || ANCHORS.center;
  const offset = parseXY(node.offset) || [0, 0];
  element.style.left = `${anchor[0] * 100}%`;
  element.style.top = `${anchor[1] * 100}%`;
  element.style.marginLeft = `${offset[0]}px`;
  element.style.marginTop = `${offset[1]}px`;
  element.style.transform = `translate(${-anchor[0] * 100}%, ${-anchor[1] * 100}%)`;
}

function themeGradientSpec(theme) {
  const effects = theme?.effects || {};
  const intensity = Math.max(0, Math.min(1, Number(effects.gradient ?? 0.1) || 0));
  const low = Math.round(255 * (1 - intensity));
  return { colors: [[255, 255, 255], [low, low, low]], rotation: Math.max(0, Math.min(360, Number(effects.gradientRotation ?? 90) || 0)) };
}

function gradientSpecFor(node, theme) {
  if (!gradientSupportedNode(node)) return null;
  if (Object.prototype.hasOwnProperty.call(node, "gradient")) return node.gradient === false ? false : node.gradient;
  if (node.type === "panel" || node.type === "grid" || (node.type === "button" && node.variant !== "ghost")) return themeGradientSpec(theme);
  return null;
}

function multiplyGradientStop(base, tint) {
  return base.map((channel, index) => Math.round(Math.max(0, Math.min(255, Number(channel) || 0)) * (Math.max(0, Math.min(255, Number(tint[index]) || 0)) / 255)));
}

function gradientCss(value, base, alpha = 1) {
  const first = multiplyGradientStop(base, value.colors[0]);
  const second = multiplyGradientStop(base, value.colors[1]);
  const angle = (90 + Number(value.rotation || 0)) % 360;
  return `linear-gradient(${angle}deg, ${rgba(first, "transparent", alpha)} 0%, ${rgba(second, "transparent", alpha)} 100%)`;
}

function applyNodeGradient(element, node, theme) {
  const value = gradientSpecFor(node, theme);
  if (value === null || value === false) return;
  const bgBase = node.bg || themeColorFor({ theme }, node, "bg");
  const textBase = node.color || themeColorFor({ theme }, node, "color");
  const bgAlpha = Math.max(0, Math.min(1, 1 - Number(node.transparency ?? 0)));
  const noBackground = !node.bg && ((node.type === "list") || (node.type === "button" && node.variant === "ghost"));
  const bgGradient = gradientCss(value, bgBase, noBackground ? 0 : bgAlpha);
  const textGradient = gradientCss(value, textBase, 1);
  if (node.type === "label") {
    element.style.backgroundImage = textGradient;
    element.style.backgroundClip = "text";
    element.style.webkitBackgroundClip = "text";
    element.style.color = "transparent";
  } else if (node.type === "button") {
    element.style.backgroundImage = bgGradient;
    element.style.backgroundClip = "padding-box";
    element.style.webkitBackgroundClip = "padding-box";
  } else if (bgAlpha > 0 && !noBackground) {
    element.style.backgroundImage = bgGradient;
    element.style.backgroundClip = "padding-box";
  }
}

function applyThemeVariables(theme) {
  const palette = theme.palette || {};
  const shape = theme.shape || {};
  const vars = {
    "--ui-bg": rgb(palette.bg, "rgb(18, 18, 22)"),
    "--ui-surface": rgb(palette.surface, "rgb(30, 30, 38)"),
    "--ui-surface-alt": rgb(palette.surfaceAlt, "rgb(42, 42, 52)"),
    "--ui-accent": rgb(palette.accent, "rgb(212, 175, 55)"),
    "--ui-accent-text": rgb(palette.accentText, "rgb(18, 18, 22)"),
    "--ui-text": rgb(palette.text, "rgb(235, 235, 240)"),
    "--ui-text-muted": rgb(palette.textMuted, "rgb(150, 150, 165)"),
    "--ui-stroke": rgb(palette.stroke, "rgb(90, 90, 105)"),
    "--ui-danger": rgb(palette.danger, "rgb(200, 90, 80)"),
    "--ui-corner": `${Number(shape.corner) || 4}px`,
    "--ui-padding": `${Number(shape.padding) || 14}px`,
    "--ui-gap": `${Number(shape.gap) || 10}px`,
  };
  for (const [key, value] of Object.entries(vars)) ui.previewRoot.style.setProperty(key, value);
}

function imageSource(reference, documentValue) {
  if (typeof reference !== "string") return null;
  if (reference.startsWith("image:")) {
    const image = documentValue.images.find((entry) => entry.id === reference.slice("image:".length));
    return image?.dataBase64 ? `data:${image.mimeType};base64,${image.dataBase64}` : null;
  }
  const match = reference.match(/^(?:rbxassetid:\/\/)?(\d+)$/i);
  return match ? `./asset/${match[1]}` : null;
}

function makeImage(node, documentValue) {
  const source = imageSource(node.image, documentValue);
  if (!source) {
    const placeholder = document.createElement("span");
    placeholder.className = "ui-node ui-icon ui-icon-placeholder";
    placeholder.textContent = "image";
    return placeholder;
  }
  const image = document.createElement("img");
  image.className = "ui-node ui-icon";
  image.src = source;
  image.alt = node.name || "UI image";
  image.addEventListener("error", () => { image.alt = `${node.name || "UI image"} unavailable`; });
  return image;
}

function editorShowsAllNodes() {
  return CONNECTIONS_MODE && !CAPTURE_MODE && previewMode === "edit";
}

function editorDocumentIdentity(documentValue) {
  return typeof documentValue?.id === "string" && documentValue.id ? documentValue.id : null;
}

function editorOverlayHidesNode(nodeId, documentValue = null) {
  const activeDocument = documentValue ?? draftDocument ?? serverDocument;
  return previewMode === "edit"
    && !CAPTURE_MODE
    && editorHiddenDocumentId !== null
    && editorHiddenDocumentId === editorDocumentIdentity(activeDocument)
    && editorHiddenNodeIds.has(nodeId);
}

function reconcileEditorHiddenNodes(documentValue) {
  const documentId = editorDocumentIdentity(documentValue);
  if (!documentId || editorHiddenDocumentId !== documentId) {
    editorHiddenNodeIds.clear();
    editorHiddenDocumentId = documentId;
    return;
  }
  const relations = documentRelations(documentValue);
  for (const nodeId of editorHiddenNodeIds) {
    const node = relations.nodes.get(nodeId);
    if (!node || nodeVisibilityState(documentValue, node)) editorHiddenNodeIds.delete(nodeId);
  }
}

function applyCommonStyles(element, node, theme, inLayout, parentLayout) {
  element.dataset.nodeId = node.id;
  element.dataset.nodeType = node.type;
  element.classList.add("ui-node", `ui-${node.type}`);
  if (node.name && node.type !== "button") element.setAttribute("aria-label", node.name);
  if (node.zindex !== undefined) element.style.zIndex = String(node.zindex);
  if (node.visible === false && (!editorShowsAllNodes() || editorOverlayHidesNode(node.id))) element.hidden = true;
  if (node.bg) element.style.backgroundColor = rgba(node.bg, "transparent", 1 - Math.max(0, Math.min(1, node.transparency ?? 0)));
  else if (node.transparency !== undefined) element.style.backgroundColor = `rgba(0, 0, 0, ${1 - Math.max(0, Math.min(1, node.transparency))})`;
  if (node.color) element.style.color = rgb(node.color, "inherit");
  applySize(element, node, parentLayout);
  applyPlacement(element, node, inLayout);
  if (SCROLL_TYPES.has(node.type) && node.scroll) element.classList.add(`ui-scroll-${scrollAxis(node)}`);
  const shape = theme.shape || {};
  if (node.padding !== undefined) element.style.padding = `${node.padding}px`;
  if (node.manualLayout === true && MANUAL_LAYOUT_TYPES.has(node.type)) {
    element.style.padding = "0px";
    element.style.setProperty("--ui-padding", "0px");
  }
  if (node.gap !== undefined) element.style.gap = `${node.gap}px`;
  if (node.cornerRadius !== undefined) element.style.borderRadius = `${node.cornerRadius}px`;
  if (node.strokeThickness !== undefined) element.style.borderWidth = `${node.strokeThickness}px`;
  if (node.strokeColor) element.style.borderColor = rgb(node.strokeColor, "transparent");
  if (node.shadow === false) element.style.boxShadow = "none";
  applyFontStyle(element, textFontFor(node, theme));
  if (node.type === "label") {
    const variant = node.variant || "body";
    element.classList.add(`ui-variant-${variant}`);
    element.style.fontSize = `${node.textSize ?? theme.font?.[`${variant}Size`] ?? theme.font?.bodySize ?? 16}px`;
  }
  if (node.type === "button") element.classList.add(`ui-variant-${node.variant || "primary"}`);
  if ((node.type === "button" || node.type === "input") && node.textSize !== undefined) element.style.fontSize = `${node.textSize}px`;
  if ((node.type === "label" || node.type === "button" || node.type === "input") && node.align) element.style.textAlign = node.align === "center" ? "center" : node.align === "right" ? "right" : "left";
  if (node.type === "bar") element.classList.add("ui-bar");
  if (node.type === "spacer" && node.gap !== undefined && !node.size) element.style.height = `${node.gap}px`;
  if (node.type === "divider" && node.strokeThickness !== undefined) element.style.height = `${node.strokeThickness}px`;
  if (node.padding === undefined && SCROLL_TYPES.has(node.type)) element.style.setProperty("--ui-padding", `${shape.padding || 14}px`);
  applyNodeGradient(element, node, theme);
}

function layoutFor(node) {
  if (node.manualLayout === true && MANUAL_LAYOUT_TYPES.has(node.type)) return null;
  if (node.type === "grid") return "grid";
  if (node.fill) return node.fill;
  if (node.title) return "vertical";
  return null;
}

function buildNode(node, theme, documentValue, parentLayout = null) {
  const layoutDirection = layoutFor(node);
  const inLayout = parentLayout !== null;
  let element;
  if (node.type === "button") {
    element = document.createElement("button");
    element.type = "button";
    element.textContent = node.text || node.label || "Button";
  } else if (node.type === "input") {
    element = document.createElement("input");
    element.type = "text";
    element.value = node.text || "";
    element.placeholder = node.placeholder || "";
    element.setAttribute("aria-label", node.name || node.placeholder || "UI input");
  } else if (node.type === "icon") {
    element = node.button ? document.createElement("button") : document.createElement("span");
    if (node.button) {
      element.type = "button";
      element.classList.add("ui-icon-button");
      element.setAttribute("aria-label", node.name || "UI icon button");
    }
    element.append(makeImage(node, documentValue));
  } else if (node.type === "label") {
    element = document.createElement("span");
    element.textContent = node.text || "";
  } else if (node.type === "bar") {
    element = document.createElement("div");
    const fill = document.createElement("span");
    fill.className = "ui-bar-fill";
    const label = document.createElement("span");
    label.className = "ui-bar-label";
    element.append(fill, label);
    const value = Math.max(0, Math.min(1, Number(node.value) || 0));
    fill.style.width = `${value * 100}%`;
    const labelText = node.label || "";
    element.dataset.barLabel = labelText;
    element.dataset.barShowValue = node.showValue ? "true" : "false";
    label.style.fontSize = `${theme.font?.captionSize || 13}px`;
    applyFontStyle(label, node.font || theme.font?.caption);
    label.textContent = node.showValue ? `${labelText}${labelText ? "  " : ""}${Math.floor(value * 100)}%` : labelText;
  } else if (node.type === "divider") {
    element = document.createElement("hr");
  } else {
    element = document.createElement("div");
  }

  applyCommonStyles(element, node, theme, inLayout, parentLayout);
  if (!CAPTURE_MODE && node.id === documentValue.root.id && artificialScreenRoot(documentValue)) delete element.dataset.nodeId;
  if (node.type === "panel") {
    element.dataset.panelNodeId = node.id;
    element.classList.add("rendered-panel");
  }
  nodeElements.set(node.id, element);
  if (node.type === "panel" || node.type === "list" || node.type === "grid") {
    if (layoutDirection === "grid") {
      element.style.display = "grid";
      const cell = parseXY(node.cellSize) || [100, 100];
      element.style.gridTemplateColumns = `repeat(auto-fill, ${Math.max(1, cell[0])}px)`;
      element.style.gridAutoRows = `${Math.max(1, cell[1])}px`;
      element.style.gap = `${node.gap ?? theme.shape?.gap ?? 10}px`;
      element.style.alignContent = "start";
    } else if (layoutDirection) {
      element.style.display = "flex";
      element.style.flexDirection = layoutDirection === "horizontal" ? "row" : "column";
      element.style.gap = `${node.gap ?? theme.shape?.gap ?? 10}px`;
      element.style.alignItems = node.align === "center" ? "center" : node.align === "right" ? "flex-end" : "flex-start";
      element.style.alignContent = "flex-start";
    }
    if (node.title) {
      const title = document.createElement("span");
      title.className = "ui-node-title";
      title.textContent = node.title;
      title.style.color = "var(--ui-text)";
      title.style.fontSize = `${theme.font?.headingSize || 22}px`;
      title.style.fontWeight = "750";
      applyFontStyle(title, node.font || theme.font?.heading);
      if (node.manualLayout === true) {
        const padding = Math.max(0, Number(node.padding ?? theme.shape?.padding ?? 14) || 0);
        title.style.position = "absolute";
        title.style.left = `${padding}px`;
        title.style.top = `${padding}px`;
        title.style.width = `calc(100% - ${padding * 2}px)`;
        title.style.margin = "0";
      } else title.style.flex = "0 0 auto";
      element.append(title);
    }
    const childLayout = node.manualLayout === true ? null : (layoutDirection === "grid" ? "grid" : layoutDirection);
    for (const child of node.children || []) element.append(buildNode(child, theme, documentValue, childLayout));
  }
  applyVisualEffects(element, node, theme, reference => imageSource(reference, documentValue));
  return element;
}

function bindingValue(value, state) {
  return Object.prototype.hasOwnProperty.call(state, value) ? state[value] : undefined;
}

function runtimeFor(documentValue, runtimeSource = documentValue) {
  if (!documentValue) return { initialState: {}, interactions: [], bindings: [] };
  if (runtimeSource === serverDocument && isRecord(serverRuntime)) {
    return {
      initialState: isRecord(serverRuntime.initialState) ? serverRuntime.initialState : documentValue.initialState,
      interactions: Array.isArray(serverRuntime.interactions) ? serverRuntime.interactions : documentValue.interactions,
      bindings: Array.isArray(serverRuntime.bindings) ? serverRuntime.bindings : documentValue.bindings,
    };
  }
  return { initialState: documentValue.initialState, interactions: documentValue.interactions, bindings: documentValue.bindings };
}

function applyBarValue(element, value) {
  const fill = element.querySelector(".ui-bar-fill");
  if (fill) fill.style.width = `${Math.max(0, Math.min(1, Number(value) || 0)) * 100}%`;
  const label = element.querySelector(".ui-bar-label");
  if (label && element.dataset.barShowValue === "true") {
    const text = element.dataset.barLabel || "";
    label.textContent = `${text}${text ? "  " : ""}${Math.floor(Math.max(0, Math.min(1, Number(value) || 0)) * 100)}%`;
  }
}

function applyBinding(binding, state) {
  const element = nodeElements.get(binding.nodeId);
  if (!element) return;
  const value = bindingValue(binding.key, state);
  if (value === undefined) return;
  if (binding.property === "visible") {
    const hidden = editorOverlayHidesNode(binding.nodeId) || (!editorShowsAllNodes() && (value === false || value === 0 || value === ""));
    if (!uiMotion.visible(binding.nodeId, !hidden)) element.hidden = hidden;
  } else if (binding.property === "value") {
    if (element instanceof HTMLInputElement) {
      if (document.activeElement !== element) element.value = String(value);
    }
    else if (element.classList.contains("ui-bar")) applyBarValue(element, value);
    else element.dataset.value = String(value);
  } else if (element instanceof HTMLInputElement) {
    if (document.activeElement !== element) element.value = String(value);
  } else if (element.classList.contains("ui-bar")) {
    const label = element.querySelector(".ui-bar-label");
    if (label) label.textContent = String(value);
  } else if (element.classList.contains("ui-icon") || element.classList.contains("ui-icon-button")) {
    element.setAttribute("aria-label", String(value));
  } else {
    const background = element.querySelector(":scope > .ui-visual-background");
    element.textContent = String(value);
    if (background) element.prepend(background);
  }
}

function renderImages(documentValue) {
  if (!ui.imageList) return;
  ui.imageList.replaceChildren();
  if (!documentValue) {
    if (ui.imageGuidance) ui.imageGuidance.textContent = "Import an image after a valid document is loaded. Then use its image:<id> reference on an icon or root icon node.";
    return;
  }
  for (const image of documentValue.images) {
    const row = document.createElement("div");
    row.className = "image-row";
    const thumb = document.createElement("img");
    thumb.className = "image-thumb";
    thumb.src = `data:${image.mimeType};base64,${image.dataBase64}`;
    thumb.alt = "";
    const meta = document.createElement("div");
    meta.className = "image-meta";
    const name = document.createElement("strong");
    name.textContent = image.name;
    const ref = document.createElement("code");
    ref.textContent = `image:${image.id}`;
    const status = document.createElement("span");
    const uploadState = imageUploadStatus.get(image.id) ?? (image.assetId === undefined ? "idle" : "approved");
    status.className = "image-status";
    status.textContent = uploadState === "approved" ? `approved${image.assetId === undefined ? "" : ` · asset ${image.assetId}`}` : uploadState;
    meta.append(name, ref, status);
    const button = document.createElement("button");
    button.type = "button";
    button.dataset.imageId = image.id;
    button.textContent = uploadState === "pending" ? "Uploadingâ€¦" : uploadState === "rejected" ? "Retry upload" : image.assetId === undefined ? "Upload" : "Re-upload";
    button.disabled = uploadState === "pending";
    row.append(thumb, meta, button);
    ui.imageList.append(row);
  }
  if (ui.imageGuidance) ui.imageGuidance.textContent = "Use a reference such as image:logo on an icon or root icon node, then apply the document before uploading or publishing.";
}

function positioningRenderDocument(documentValue) {
  if(positioningDocumentId!==documentValue?.id) { positioningHiddenPanels.clear();positioningLayer=1;positioningDocumentId=documentValue?.id; }
  positioningInfo = positioningLayers(documentValue);
  positioningLayer = Math.max(1, Math.min(positioningLayer, positioningInfo.layers.length));
  const select = document.getElementById("positioning-layer");
  select.replaceChildren(...positioningInfo.layers.map(layer => { const option=document.createElement("option");option.value=String(layer.index);option.textContent=`Layer ${layer.index} · ${layer.panelIds.length} panels`;return option; }));
  select.value=String(positioningLayer);
  select.disabled=previewMode!=="edit" || !positioningInfo.layers.length;
  document.getElementById("positioning-layer-previous").disabled=positioningLayer<=1;
  document.getElementById("positioning-layer-next").disabled=positioningLayer>=positioningInfo.layers.length;
  return positioningLayerDocument(documentValue, positioningLayer, positioningInfo);
}

function applyPositioningLayerVisibility(documentValue, layer) {
  const panelIds = new Set(positioningInfo.layers.flatMap(item => item.panelIds));
  for (const [id, element] of nodeElements) {
    if (panelIds.has(id)) element.hidden = positioningHiddenPanels.has(id) && positioningInfo.nodeLayers[id] === layer;
    if (positioningInfo.nodeLayers[id] !== layer) { element.hidden=false;delete element.dataset.nodeId;nodeElements.delete(id); }
  }
}

function changePositioningLayer(value) {
  if (guardInspectorEdit("switching positioning layers") || hasLocalEdits("Apply or discard local edits before switching layers")) return false;
  if (inlineEdit && !cancelInlineEdit()) return false;
  positioningLayer=Math.max(1,Math.min(Number(value)||1,positioningInfo.layers.length));
  selectedNodeId=null;selectedNodeIds.clear();renderPreview();return true;
}

function tryStartingPanelIds(documentValue) {
  return positioningLayers(documentValue).layers[0]?.panelIds ?? [];
}

function applyTryStartingPanelVisibility(documentValue) {
  if (!documentValue || CAPTURE_MODE || previewMode !== "try" || tryRuntimeStarted) return;
  const startingIds = new Set(tryStartingPanelIds(documentValue));
  for (const id of positioningLayers(documentValue).layers.flatMap(layer => layer.panelIds)) {
    if (startingIds.has(id)) continue;
    const element = nodeElements.get(id);
    if (element) element.hidden = true;
  }
}

function renderSourceDocument() {
  if (CAPTURE_MODE || previewMode === "try") return serverDocument;
  return draftDocument ?? serverDocument;
}

function renderPreview() {
  uiMotion.dispose();
  const sourceDocument = renderSourceDocument();
  const positioning = !CONNECTIONS_MODE && !CAPTURE_MODE;
  const positioningEditor = positioning && previewMode === "edit";
  // Editing is a layer-only view; Try builds the
  // canonical tree but masks every non-root panel until a panel transition;
  // keeping those nodes mounted lets the runtime reveal the destination
  // without rebuilding the authored surface from a different document shape.
  const documentValue = positioningEditor
    ? positioningRenderDocument(sourceDocument)
    : sourceDocument;
  const state = previewMode === "edit" && !CAPTURE_MODE ? (draftState ?? serverState) : serverState;
  applyPositioningSurface(sourceDocument);
  nodeElements = new Map();
  if (!sourceDocument) {
    renderedDocumentKey = "";
    ui.previewRoot.replaceChildren();
    ui.previewRoot.hidden = true;
    ui.previewEmpty.hidden = positioning;
    if (ui.positioningEmpty) ui.positioningEmpty.hidden = !positioning;
    if (ui.positioningStatus) ui.positioningStatus.textContent = "Load or add a HUD from the UI library.";
    if (ui.connectionWires) ui.connectionWires.replaceChildren();
    if (ui.interactionWires) renderInteractionWires(null);
    renderImages(null);
    renderExplorer(null);
    renderConnections(null);
    applyPreviewMode();
    updateUi();
    return;
  }
  try { validateDocument(sourceDocument); } catch (error) {
    setStatus(error instanceof Error ? error.message : String(error), "error");
    return;
  }
  if (positioning && !documentValue) {
    renderedDocumentKey = "";
    ui.previewRoot.replaceChildren();
    ui.previewRoot.hidden = true;
    ui.previewEmpty.hidden = true;
    if (ui.positioningEmpty) ui.positioningEmpty.hidden = false;
    if (ui.positioningStatus) ui.positioningStatus.textContent = "No panels to position. Add a HUD from the UI library.";
    if (ui.connectionWires) ui.connectionWires.replaceChildren();
    if (ui.interactionWires) renderInteractionWires(null);
    renderImages(sourceDocument);
    renderExplorer(sourceDocument);
    renderConnections(sourceDocument);
    applyPreviewMode();
    applyViewportPreset();
    updateUi();
    return;
  }
  ui.previewEmpty.hidden = true;
  if (ui.positioningEmpty) ui.positioningEmpty.hidden = true;
  ui.previewRoot.hidden = false;
  ui.previewRoot.replaceChildren();
  const theme = resolveTheme(documentValue.theme);
  applyThemeVariables(theme);
  if (positioningEditor && positioningLayer > 1) {
    const previous=positioningLayerDocument(sourceDocument,positioningLayer-1,positioningInfo);
    if (previous) {
      const ghost=document.createElement("div");ghost.className="positioning-ghost";ghost.dataset.layer=String(positioningLayer-1);ghost.inert=true;ghost.setAttribute("aria-hidden","true");
      ghost.append(buildNode(previous.root,theme,previous));
      for (const binding of runtimeFor(previous,sourceDocument).bindings) applyBinding(binding,state);
      applyPositioningLayerVisibility(previous,positioningLayer-1);
      ghost.querySelectorAll("[data-node-id]").forEach(element=>{element.dataset.ghostNodeId=element.dataset.nodeId;delete element.dataset.nodeId;});
      ui.previewRoot.append(ghost);nodeElements=new Map();
    }
  }
  ui.previewRoot.append(buildNode(documentValue.root, theme, documentValue));
  const runtime = runtimeFor(documentValue, sourceDocument);
  for (const binding of runtime.bindings) applyBinding(binding, state);
  if (positioningEditor) applyPositioningLayerVisibility(documentValue, positioningLayer);
  applyTryStartingPanelVisibility(sourceDocument);
  uiMotion.mount(sourceDocument, nodeElements, state, previewMode === "try" && !CAPTURE_MODE);
  renderedDocumentKey = jsonKey(sourceDocument);
  renderImages(sourceDocument);
  renderExplorer(sourceDocument);
  renderConnections(sourceDocument);
  if (ui.positioningStatus) ui.positioningStatus.textContent = positioningEditor
    ? `Layer ${positioningLayer} of ${positioningInfo.layers.length}. ${positioningLayer > 1 ? `Layer ${positioningLayer-1} is translucent.` : "Base HUD."} ${positioningInfo.diagnostics.join(" ")}`
    : positioning ? "Try starts at connection roots and follows the authored UI runtime." : previewMode === "try" && !tryRuntimeStarted
      ? "Try starts at panels with no incoming connection."
      : "Connections uses the full authored document.";
  applyPreviewMode();
  applyViewportPreset();
  updateRendererPopovers(documentValue);
  updateEditorSelection(documentValue);
  renderInteractionWires(documentValue);
  syncCanvasTextEditor();
  updateUi();
}

function editorHasFocus(editor) {
  return document.activeElement === editor;
}

function snapshotOf(data) {
  if (!isRecord(data)) return null;
  if (isRecord(data.snapshot) && ("revision" in data.snapshot || "document" in data.snapshot || "state" in data.snapshot || "history" in data.snapshot)) return data.snapshot;
  if ("revision" in data || "document" in data || "state" in data || "theme" in data || "history" in data) return data;
  return null;
}

function acceptSnapshot(data, { source = "action", forceDocument = false, forceState = false } = {}) {
  const snapshot = snapshotOf(data);
  if (!snapshot) return false;
  const incomingRevision = Number(snapshot.revision);
  if (Number.isInteger(incomingRevision) && incomingRevision < serverRevision) return false;
  const previousDocumentKey = jsonKey(serverDocument);
  const previousThemeKey = jsonKey(serverTheme);
  const previousStateKey = jsonKey(serverState);
  const previousRuntimeKey = jsonKey(serverRuntime);
  const incomingDocumentChanged = Object.prototype.hasOwnProperty.call(snapshot, "document") && jsonKey(snapshot.document) !== previousDocumentKey;
  if (incomingDocumentChanged && !documentDirty && interactionDraft) closeInteractionEditor();
  if (incomingDocumentChanged && !documentDirty && (editingConnectionId || connectionLink || connectionDraft.fromPanelId || connectionDraft.toPanelId || connectionDraft.triggerNodeId)) {
    if (connectionLink) cancelConnectionLink();
    resetConnectionSelection();
    if (source === "poll") setStatus("The document changed remotely; reselect a connection", "error");
  }
  if (Number.isInteger(incomingRevision)) serverRevision = incomingRevision;
  if (Object.prototype.hasOwnProperty.call(snapshot, "history")) setHistoryState(snapshot.history);
  if (Object.prototype.hasOwnProperty.call(snapshot, "theme")) serverTheme = snapshot.theme;
  if (Object.prototype.hasOwnProperty.call(snapshot, "runtime")) serverRuntime = snapshot.runtime;
  else if (Object.prototype.hasOwnProperty.call(snapshot, "document") && jsonKey(snapshot.document) !== previousDocumentKey) serverRuntime = null;
  if (Object.prototype.hasOwnProperty.call(snapshot, "document")) {
    if (snapshot.document !== null) validateDocument(snapshot.document);
    if (incomingDocumentChanged && pendingExplorerMove) clearPendingExplorerMove("Document changed; move cancelled");
    serverDocument = snapshot.document;
    if (incomingDocumentChanged) {
      tryRuntimeStarted = false;
    }
    reconcileEditorHiddenNodes(serverDocument);
    const protect = documentDirty || editorHasFocus(ui.documentEditor);
    if (forceDocument || !protect) {
      draftDocument = null;
      documentDirty = false;
      documentBaseRevision = null;
      ui.documentEditor.value = pretty(serverDocument);
      ui.documentErrors.textContent = "";
    }
  }
  if (Object.prototype.hasOwnProperty.call(snapshot, "state")) {
    validateState(snapshot.state, "server state");
    serverState = snapshot.state;
    const protect = stateDirty || editorHasFocus(ui.stateEditor);
    if (forceState || !protect) {
      draftState = null;
      stateDirty = false;
      stateBaseRevision = null;
      ui.stateEditor.value = pretty(serverState) || "{}";
      ui.stateErrors.textContent = "";
    }
  }
  const activeDocument = draftDocument ?? serverDocument;
  const activeDocumentKey = jsonKey(activeDocument);
  const documentChanged = previousDocumentKey !== jsonKey(serverDocument);
  const themeChanged = previousThemeKey !== jsonKey(serverTheme);
  const stateChanged = previousStateKey !== jsonKey(serverState);
  const runtimeChanged = previousRuntimeKey !== jsonKey(serverRuntime);
  const canRenderServerDocument = !documentDirty;
  if ((canRenderServerDocument && (documentChanged || themeChanged || runtimeChanged || activeDocumentKey !== renderedDocumentKey)) || (nodeElements.size === 0 && !documentDirty)) {
    renderPreview();
  } else if (!stateDirty && stateChanged && activeDocument && activeDocumentKey === renderedDocumentKey) {
    for (const binding of runtimeFor(activeDocument).bindings) applyBinding(binding, serverState);
    applyTryStartingPanelVisibility(activeDocument);
    uiMotion.updateState(serverState);
  }
  updateUi();
  return true;
}

async function requestJson(path, options = {}) {
  const response = await fetch(path, {
    cache: "no-store",
    ...options,
    headers: { accept: "application/json", ...(options.headers || {}) },
  });
  const text = await response.text();
  let data = {};
  try { data = text ? JSON.parse(text) : {}; } catch { throw new Error(`HTTP ${response.status}: invalid JSON response`); }
  if (!response.ok || data?.ok === false) {
    const error = new Error(data?.error || `HTTP ${response.status}`);
    error.status = response.status;
    throw error;
  }
  return data;
}

async function getState(source = "poll") {
  const data = await requestJson(`./ui/state?revision=${serverRevision}`);
  if (data.unchanged === true) {
    const revision = Number(data.revision);
    if (Number.isInteger(revision) && revision >= serverRevision) serverRevision = revision;
    if (Object.prototype.hasOwnProperty.call(data, "history")) setHistoryState(data.history);
    updateUi();
  } else {
    acceptSnapshot(data, { source });
  }
  setConnection(true, "Connected");
  if (CAPTURE_MODE) publishReady();
  return data;
}

async function postAction(action, payload = {}, expectedRevision = serverRevision) {
  return requestJson("./ui/action", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ action, expectedRevision, ...payload }),
  });
}

function actionLabel(action) {
  return ({ setDocument: "Update document", setState: "Apply state", reset: "Reset preview", publish: "Send to Studio", save: "Save", load: "Load", upload: "Upload", createCategory: "Create category", setCategory: "Move document", reuseImage: "Reuse image", undo: "Undo", redo: "Redo", restoreHistory: "Restore history" })[action] || action;
}

async function performAction(action, payload, options = {}) {
  const button = options.button;
  if (button) button.disabled = true;
  const label = actionLabel(action);
  setStatus(`${label}…`);
  try {
    const data = await postAction(action, payload, options.expectedRevision ?? serverRevision);
    if (action === "list") {
      renderLibrary(data);
    } else if (action === "createCategory" || action === "setCategory") {
      if (Array.isArray(data.categories)) {
        sharedLibrary.setCategories(data.categories.filter((category) => typeof category === "string"));
        renderLibraryControls();
      }
      if (action === "createCategory") ui.newCategoryName.value = "";
    } else if (snapshotOf(data)) {
      acceptSnapshot(data, { source: "action", forceDocument: options.forceDocument === true, forceState: options.forceState === true });
      if (action === "reset" && previewMode === "try") {
        tryRuntimeStarted = false;
        renderPreview();
      }
    }
    if (options.success !== null) setStatus(options.success ?? `${label} complete`, "ok");
    return data;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    setStatus(error?.status === 409 ? `${label} conflict: ${message}. Refresh or discard local edits.` : `${label} failed: ${message}`, "error");
    throw error;
  } finally {
    if (button) button.disabled = false;
  }
}

function runAction(action, payload = {}, options = {}) {
  if (action === "interact" && payload.event === "input") {
    const key = `${payload.nodeId}\0${payload.event}`;
    const pending = queuedInputs.get(key);
    if (pending) {
      pending.payload = { ...payload };
      return pending.promise;
    }
    const job = { payload: { ...payload }, promise: null };
    job.promise = mutationTail.then(() => {
      queuedInputs.delete(key);
      return performAction(action, job.payload, options);
    });
    queuedInputs.set(key, job);
    mutationTail = job.promise.catch(() => {});
    return job.promise;
  }
  const promise = mutationTail.then(() => performAction(action, payload, options));
  mutationTail = promise.catch(() => {});
  return promise;
}

async function requestHistoryAction(action, payload = {}, button = null) {
  if (action !== "undo" && action !== "redo" && action !== "restoreHistory") return false;
  if (inspectorEdit) {
    const saved = await flushInspectorAutosave();
    if (!saved || inspectorEdit) return false;
  }
  if (documentDirty || stateDirty) {
    setStatus("Apply or discard local edits before changing history", "error");
    return false;
  }
  if (!historyState.available || historyActionInFlight) return false;
  if ((action === "undo" && !historyState.canUndo) || (action === "redo" && !historyState.canRedo)) return false;
  historyActionInFlight = true;
  renderHistory();
  try {
    await runAction(action, payload, {
      button,
      expectedRevision: serverRevision,
      forceDocument: true,
      forceState: true,
      success: action === "restoreHistory" ? "History state restored" : action === "undo" ? "Undid UI edit" : "Redid UI edit",
    });
    return true;
  } catch {
    return false;
  } finally {
    historyActionInFlight = false;
    renderHistory();
  }
}

function readDocumentDraft() {
  try { return parseEditor(ui.documentEditor.value, "document", validateDocument); }
  catch (error) { ui.documentErrors.textContent = error instanceof Error ? error.message : String(error); throw error; }
}

function readStateDraft() {
  try { return validateState(ui.stateEditor.value.trim() ? JSON.parse(ui.stateEditor.value) : {}, "state"); }
  catch (error) { ui.stateErrors.textContent = error instanceof Error ? error.message : String(error); throw error; }
}

function previewLibraryHud(item, button) { return loadLibraryItem(item, button, true); }

async function deleteLibraryItem(item, button) {
  try {
    await runAction("deleteLibrary", { id: item.id, bucket: item.bucket }, { button, success: "Library item deleted; saved bundle moved to local trash" });
    await runAction("list", {}, { success: "Library refreshed" });
  } catch { /* runAction reports errors without changing the open document. */ }
}

async function addLibraryHud(item, button) {
  if(guardInspectorEdit("adding a library HUD")||hasLocalEdits("Apply or discard edits before adding a HUD"))return;
  try {
    const result=await runAction("importLibrary",{id:item.id,bucket:item.bucket},{button,forceDocument:true,forceState:true,success:"HUD added to Positioning"});
    if(result?.warnings?.length)setStatus(result.warnings.join(" "),"ok");
  } catch { /* runAction reports the error, without replacing the current document. */ }
}

async function loadLibraryItem(item, button = null, preview = false) {
  if (!item || guardInspectorEdit("loading a library document")) return;
  if (hasLocalEdits("Apply or discard local edits before loading a library document")) return;
  if (inlineEdit && !cancelInlineEdit()) return;
  try {
    if (item.type === "react") {
      await openLibraryReact({ action: "libraryLoad", id: item.id, bucket: item.bucket });
      return;
    }
    await runAction("load", { id: item.id, bucket: item.bucket }, {
      button,
      forceDocument: true,
      forceState: true,
      success: "Document loaded",
    });
    if (preview) await openLibraryReact({ action: "select", source: "hud" });
  } catch { /* runAction already reports the failure */ }
}

async function openLibraryReact(args) {
  try {
    const response = await fetch("/react/action", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(args) });
    const result = await response.json();
    if (!response.ok || result.ok === false) throw Error(result.error || "Could not open React story; restart BuildKit if the server is outdated");
    window.top.location.assign("./react.html");
  } catch (error) { setStatus(error.message, "error"); throw error; }
}

function selectedLibraryItem() { return sharedLibrary.selected(); }
function renderLibraryControls() { sharedLibrary.renderControls(); }
function renderLibrary(data) { sharedLibrary.render(data); }

function normalizedReusableImage(item) {
  if (!isRecord(item) || typeof item.id !== "string" || !/^[a-f0-9]{64}$/i.test(item.id)) return null;
  if (item.mimeType !== "image/png" && item.mimeType !== "image/jpeg") return null;
  return {
    id: item.id,
    name: typeof item.name === "string" && item.name ? item.name : item.id,
    mimeType: item.mimeType,
    ...(typeof item.assetId === "string" || typeof item.assetId === "number" ? { assetId: item.assetId } : {}),
    ...(Number.isFinite(Number(item.bytes)) ? { bytes: Number(item.bytes) } : {}),
  };
}

function imageDataUrl(image) {
  return image?.dataBase64 && (image.mimeType === "image/png" || image.mimeType === "image/jpeg")
    ? `data:${image.mimeType};base64,${image.dataBase64}`
    : "";
}

async function previewLibraryImage(imageId, imageElement) {
  try {
    const data = await postAction("libraryImage", { id: imageId }, serverRevision);
    const source = imageDataUrl(data?.image);
    if (!source) throw new Error("image preview did not include image data");
    imageElement.src = source;
    imageElement.hidden = false;
  } catch (error) {
    setStatus(`Image preview failed: ${error instanceof Error ? error.message : String(error)}`, "error");
  }
}

async function reuseLibraryImage(imageId, button = null) {
  if (guardInspectorEdit("reusing a library image")) return;
  if (hasLocalEdits("Apply or discard local edits before reusing a library image")) return;
  try {
    await runAction("reuseImage", { id: imageId }, {
      button,
      expectedRevision: serverRevision,
      forceDocument: true,
      forceState: true,
      success: "Image reused in the current document",
    });
    await refreshReusableImages();
  } catch { /* runAction already reports the failure */ }
}

function renderReusableImages() {
  if (!ui.reusableImageList) return;
  ui.reusableImageList.replaceChildren();
  if (!reusableImages.length) {
    const empty = document.createElement("span");
    empty.className = "muted-readout";
    empty.textContent = "No reusable images found";
    ui.reusableImageList.append(empty);
    return;
  }
  for (const image of reusableImages) {
    const card = document.createElement("article");
    card.className = "reusable-image-card";
    card.dataset.imageId = image.id;
    const preview = document.createElement("img");
    preview.className = "library-image-preview";
    preview.alt = image.name;
    preview.hidden = true;
    const meta = document.createElement("div");
    meta.className = "library-image-meta";
    const name = document.createElement("strong");
    name.textContent = image.name;
    const details = document.createElement("code");
    details.textContent = `${image.mimeType}${image.bytes !== undefined ? ` · ${image.bytes.toLocaleString()} bytes` : ""}${image.assetId !== undefined ? ` · asset ${image.assetId}` : ""}`;
    meta.append(name, details);
    const actions = document.createElement("div");
    actions.className = "button-row";
    const previewButton = document.createElement("button");
    previewButton.type = "button";
    previewButton.textContent = "Preview";
    previewButton.onclick = () => void previewLibraryImage(image.id, preview);
    const useButton = document.createElement("button");
    useButton.type = "button";
    useButton.textContent = "Use";
    useButton.onclick = () => void reuseLibraryImage(image.id, useButton);
    actions.append(previewButton, useButton);
    const remove = document.createElement('button'); remove.textContent = 'Delete';
    remove.onclick = async () => {
      if (!confirm(`Delete "${image.name}" from the reusable image library? Saved-document references are protected; open documents and Roblox assets remain unchanged.`)) return;
      try { await runAction('deleteImage', {id:image.id}, {button:remove,success:'Library image deleted'}); await refreshReusableImages(); } catch { /* runAction reports errors */ }
    };
    actions.append(remove);
    card.append(preview, meta, actions);
    ui.reusableImageList.append(card);
  }
}

function downloadJson(name, value) {
  const blob = new Blob([JSON.stringify(value, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  URL.revokeObjectURL(url);
}

function downloadText(name, text) {
  const blob = new Blob([text], { type: "text/plain" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  URL.revokeObjectURL(url);
}

function hasLocalEdits(message = "Apply local edits first") {
  if (documentDirty || stateDirty) {
    setStatus(message, "error");
    return true;
  }
  return false;
}

function markDocumentDirty() {
  if (!documentDirty) documentBaseRevision = serverRevision;
  documentDirty = true;
}

function markStateDirty() {
  if (!stateDirty) stateBaseRevision = serverRevision;
  stateDirty = true;
}

function discardLocalEdits() {
  if (inlineEdit && !cancelInlineEdit()) return;
  if (inspectorAutosaveTimer) {
    window.clearTimeout(inspectorAutosaveTimer);
    inspectorAutosaveTimer = 0;
  }
  inspectorSaveRequested = false;
  inspectorSelectionRequest = null;
  inspectorModeRequest = null;
  draftDocument = null;
  draftState = null;
  documentDirty = false;
  stateDirty = false;
  documentBaseRevision = null;
  stateBaseRevision = null;
  inspectorEdit = null;
  ui.documentEditor.value = pretty(serverDocument);
  ui.stateEditor.value = pretty(serverState) || "{}";
  ui.documentErrors.textContent = "";
  ui.stateErrors.textContent = "";
  renderPreview();
  setStatus("Local edits discarded; showing canonical state", "ok");
}

async function loadStarterTemplate(button) {
  if (guardInspectorEdit("replacing the document")) return;
  if ((serverDocument || documentDirty || stateDirty) && !window.confirm("Replace the current UI with the starter template?")) return;
  if (inlineEdit && !cancelInlineEdit()) return;
  const documentValue = cloneJson(STARTER_DOCUMENT);
  const state = cloneJson(documentValue.initialState);
  draftDocument = documentValue;
  draftState = state;
  documentDirty = true;
  stateDirty = true;
  documentBaseRevision = serverRevision;
  stateBaseRevision = serverRevision;
  ui.documentEditor.value = pretty(documentValue);
  ui.stateEditor.value = pretty(state);
  ui.documentErrors.textContent = "";
  ui.stateErrors.textContent = "";
  renderPreview();
  try {
    await runAction("setDocument", { document: documentValue }, {
      button,
      expectedRevision: documentBaseRevision,
      forceDocument: true,
      forceState: true,
      success: "Starter template loaded",
    });
  } catch { /* runAction already reports the failure */ }
}

function nextImageId(documentValue) {
  const base = `image-${Date.now().toString(36)}`;
  let id = base;
  let suffix = 2;
  while (documentValue.images.some((image) => image.id === id)) id = `${base}-${suffix++}`;
  return id;
}

function readFileAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("could not read image file"));
    reader.onload = () => resolve(String(reader.result));
    reader.readAsDataURL(file);
  });
}

async function importImage(file) {
  if (!file) return;
  if (guardInspectorEdit("importing an image")) return;
  if (file.type !== "image/png" && file.type !== "image/jpeg") return setStatus("Image must be PNG or JPEG", "error");
  if (file.size > MAX_IMAGE_BYTES) return setStatus("Image exceeds the 20 MiB limit", "error");
  const current = draftDocument ?? serverDocument;
  if (!current) return setStatus("Load or apply a UiDocument before importing an image", "error");
  try {
    const dataUrl = await readFileAsDataUrl(file);
    const next = cloneJson(current);
    const comma = dataUrl.indexOf(",");
    if (comma < 0) throw new Error("image data is not a data URL");
    next.images.push({ id: nextImageId(next), name: file.name, mimeType: file.type, dataBase64: dataUrl.slice(comma + 1) });
    validateDocument(next);
    draftDocument = next;
    markDocumentDirty();
    ui.documentEditor.value = pretty(next);
    ui.documentErrors.textContent = "";
    renderPreview();
    setStatus(`Embedded ${file.name}; use its image:${next.images[next.images.length - 1].id} reference`, "ok");
  } catch (error) {
    setStatus(`Image import failed: ${error instanceof Error ? error.message : String(error)}`, "error");
  }
}

async function uploadImage(imageId) {
  if (hasLocalEdits("Apply the document before uploading an image")) return;
  if (!serverDocument?.images.some((image) => image.id === imageId)) return setStatus(`Unknown image '${imageId}'`, "error");
  imageUploadStatus.set(imageId, "pending");
  renderImages(serverDocument);
  const button = [...ui.imageList.querySelectorAll("button")].find((entry) => entry.dataset.imageId === imageId);
  try {
    const data = await runAction("upload", { imageId }, { button, success: null });
    const response = data.upload ?? data;
    const status = response?.status;
    const assetId = response?.assetId;
    if ((status === "approved" || status === "ready") && assetId !== undefined) {
      imageUploadStatus.set(imageId, "approved");
      setStatus(`Image ${imageId} approved as asset ${assetId}`, "ok");
    } else if (status === "pending") {
      imageUploadStatus.set(imageId, "pending");
      setStatus(`Image ${imageId} upload is pending`, "");
    } else {
      imageUploadStatus.set(imageId, "rejected");
      setStatus(`Image ${imageId} upload status is ${typeof status === "string" ? status : "unknown"}; no asset was confirmed`, "error");
    }
    renderImages(serverDocument);
  } catch {
    imageUploadStatus.set(imageId, "rejected");
    renderImages(serverDocument);
  }
}

async function loadSettings() {
  try {
    const data = await requestJson(`./ui/settings?read=${Date.now()}`);
    const settings = data.settings ?? data;
    if (settings.creatorType === "user" || settings.creatorType === "group") ui.creatorType.value = settings.creatorType;
    if (settings.creatorId !== undefined) ui.creatorId.value = String(settings.creatorId || "");
    ui.autoUploadImages.checked = settings.autoUploadImages === true;
    if (settings.comfyUrl !== undefined) ui.comfyUrl.value = settings.comfyUrl || "";
    if (settings.hunyuanUrl !== undefined) ui.hunyuanUrl.value = settings.hunyuanUrl || "";
    ui.autoQa.checked = settings.autoQA !== false;
    ui.bridgeTokenStatus.textContent = settings.bridgeTokenSet ? "set" : "not set";
    ui.settingsStatus.textContent = settings.openCloudKeySet ? "Key is set" : "No key set";
    ui.settingsHelp.textContent = "Keys are write-only";
  } catch (error) {
    ui.settingsStatus.textContent = "Unavailable";
    setStatus(`Settings unavailable: ${error instanceof Error ? error.message : String(error)}`, "error");
  }
}

async function performSaveSettings() {
  const creatorId = ui.creatorId.value.trim();
  if (!creatorId) return setStatus("Creator ID is required", "error");
  const payload = {
    creatorType: ui.creatorType.value, creatorId, autoUploadImages: ui.autoUploadImages.checked,
    comfyUrl: ui.comfyUrl.value.trim(), hunyuanUrl: ui.hunyuanUrl.value.trim(), autoQA: ui.autoQa.checked,
  };
  if (ui.openCloudKey.value) payload.openCloudKey = ui.openCloudKey.value;
  const bridgeToken = ui.bridgeToken.value;
  if (bridgeToken) payload.bridgeToken = bridgeToken;
  ui.saveSettingsButton.disabled = true;
  setStatus("Saving settings…");
  try {
    const data = await requestJson("./ui/settings", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
    });
    const settings = data.settings ?? data;
    if (settings.snapshot) acceptSnapshot(settings.snapshot, { source: "action" });
    ui.openCloudKey.value = "";
    ui.bridgeToken.value = "";
    ui.settingsStatus.textContent = settings.openCloudKeySet ? "Key is set" : "Saved";
    ui.bridgeTokenStatus.textContent = settings.bridgeTokenSet ? "set" : "not set";
    // Push plugin-local keys to the connected Studio plugin (best-effort: it may be offline).
    const pluginPushes = [];
    if (bridgeToken) pluginPushes.push(["bridgeToken", bridgeToken]);
    pluginPushes.push(["autoQA", ui.autoQa.checked]);
    let pluginNote = "";
    for (const [key, value] of pluginPushes) {
      try {
        await requestJson("./plugin/settings", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ key, value }),
        });
      } catch {
        pluginNote = " (Studio plugin offline — reconnect Studio to apply)";
        break;
      }
    }
    setStatus(`Settings saved${pluginNote}`, pluginNote ? "error" : "ok");
  } catch (error) {
    setStatus(`Settings failed: ${error instanceof Error ? error.message : String(error)}`, "error");
  } finally {
    ui.saveSettingsButton.disabled = false;
  }
}

function saveSettings() {
  const promise = mutationTail.then(() => performSaveSettings());
  mutationTail = promise.catch(() => {});
  return promise;
}

async function refreshLibrary() {
  try { await runAction("list", {}, { button: ui.listButton, success: "Library refreshed" }); }
  catch { /* runAction already reports the failure */ }
}

async function refreshReusableImages() {
  if (!ui.reusableImageList && !ui.libraryImagesView) return;
  try {
    const data = await postAction("listImages", {}, serverRevision);
    reusableImages = Array.isArray(data?.images) ? data.images.map(normalizedReusableImage).filter(Boolean) : [];
    renderReusableImages();
  } catch (error) {
    reusableImages = [];
    renderReusableImages();
    setStatus(`Images refresh failed: ${error instanceof Error ? error.message : String(error)}`, "error");
  }
}

async function refreshState() {
  try {
    await getState("manual");
    setStatus("Canonical state refreshed", "ok");
  } catch (error) {
    setConnection(false, "Offline");
    setStatus(`Refresh failed: ${error instanceof Error ? error.message : String(error)}`, "error");
  }
}

async function poll() {
  try { await getState("poll"); }
  catch (error) {
    setConnection(false, "Offline");
    if (!connected) setStatus(`Simulation unavailable: ${error instanceof Error ? error.message : String(error)}`, "error");
  } finally {
    pollTimer = window.setTimeout(poll, POLL_MS);
  }
}

function interactionFor(documentValue, nodeId, eventName) {
  return runtimeFor(documentValue).interactions.find((entry) => entry.nodeId === nodeId && entry.event === eventName);
}

async function interact(nodeId, eventName, value) {
  if (documentDirty || stateDirty) return setStatus("Apply the document and state before interacting", "error");
  const documentValue = serverDocument;
  if (!interactionFor(documentValue, nodeId, eventName)) {
    if (eventName === "click") uiMotion.trigger("action", nodeId);
    return;
  }
  const transition = previewMode === "try" && eventName === "click"
    ? documentValue?.connections?.find((connection) => connection.triggerNodeId === nodeId) || null
    : null;
  const payload = { nodeId, event: eventName };
  if (eventName === "input") payload.value = value;
  const previousTryStarted = tryRuntimeStarted;
  if (transition) tryRuntimeStarted = true;
  try {
    await runAction("interact", payload, { success: "Interaction applied" });
    if (eventName === "click") uiMotion.trigger("action", nodeId);
    if (transition && previewMode === "try") {
      requestAnimationFrame(() => centerTryPanel(transition.toPanelId));
    }
  }
  catch { tryRuntimeStarted = previousTryStarted; /* runAction already reports the failure */ }
}

function documentRelations(documentValue) {
  const nodes = new Map();
  const parents = new Map();
  const visit = (node, parentId = null) => {
    nodes.set(node.id, node);
    if (parentId) parents.set(node.id, parentId);
    for (const child of node.children || []) visit(child, node.id);
  };
  if (documentValue?.root) visit(documentValue.root);
  return { nodes, parents };
}

function isContainerNode(node) {
  return node && SCROLL_TYPES.has(node.type);
}

function isGeometryLocked(documentValue, nodeId) {
  const { nodes, parents } = documentRelations(documentValue);
  for (let id = nodeId; id; id = parents.get(id)) if (nodes.get(id)?.locked) return true;
  return false;
}

function isDescendantOf(relations, nodeId, ancestorId) {
  let current = relations.parents.get(nodeId);
  while (current) {
    if (current === ancestorId) return true;
    current = relations.parents.get(current);
  }
  return false;
}

function descendantIds(documentValue, nodeId) {
  const relations = documentRelations(documentValue);
  return [...relations.nodes.keys()].filter((id) => id === nodeId || isDescendantOf(relations, id, nodeId));
}

function uniqueId(documentValue, base) {
  const ids = documentRelations(documentValue).nodes;
  let id = base;
  let index = 2;
  while (ids.has(id)) id = `${base}-${index++}`;
  return id;
}

function uniqueConnectionId(documentValue) {
  const ids = new Set((documentValue.connections || []).map((connection) => connection.id));
  let id = "connection-1";
  let index = 2;
  while (ids.has(id)) id = `connection-${index++}`;
  return id;
}

function artificialScreenRoot(documentValue) {
  const root = documentValue?.root;
  if (!root || root.type !== "panel" || root.size !== "fill") return false;
  if (root.padding !== 0 || root.gap !== 0 || root.cornerRadius !== 0 || root.strokeThickness !== 0 || root.transparency !== 1 || root.shadow !== false) return false;
  return /^(?:screen|hud|ui)(?:[-_]screen)?[-_]root(?:[-_]\d+)?$/i.test(root.id);
}

function graphPanels(documentValue) {
  if (!documentValue) return [];
  const relations = documentRelations(documentValue);
  return [...relations.nodes.values()].filter((node) => node.type === "panel" && !(node === documentValue.root && artificialScreenRoot(documentValue)));
}

function nodeLabel(node) {
  return node.name || node.id;
}

function triggerLabel(node) {
  return node.text || node.name || node.id;
}

function editorError(message) {
  if (ui.inspectorErrors) ui.inspectorErrors.textContent = message || "";
  setStatus(message, "error");
}

function clearEditorError() {
  if (ui.inspectorErrors) ui.inspectorErrors.textContent = "";
}

function restoreEditorState(previous) {
  draftDocument = previous.draftDocument;
  documentDirty = previous.documentDirty;
  documentBaseRevision = previous.documentBaseRevision;
  ui.documentEditor.value = previous.editorValue;
  ui.documentErrors.textContent = previous.documentErrors;
  renderPreview();
}

async function commitEditorDocument(next, { success = "Document applied", button = null, previous = null, expectedRevision = null, historyLabel = success } = {}) {
  validateDocument(next);
  const before = previous || {
    draftDocument: draftDocument ? cloneJson(draftDocument) : null,
    documentDirty,
    documentBaseRevision,
    editorValue: ui.documentEditor.value,
    documentErrors: ui.documentErrors.textContent,
  };
  draftDocument = cloneJson(next);
  markDocumentDirty();
  ui.documentEditor.value = pretty(next);
  ui.documentErrors.textContent = "";
  renderPreview();
  try {
    return await runAction("setDocument", { document: next, historyLabel }, {
      button,
      expectedRevision: expectedRevision ?? documentBaseRevision ?? serverRevision,
      forceDocument: true,
      success,
    });
  } catch (error) {
    restoreEditorState(before);
    throw error;
  }
}

function parseEditorPosition(value, field, allowEmpty = true) {
  const text = String(value || "").trim();
  if (!text && allowEmpty) return null;
  const pair = parseXY(text);
  if (!pair) throw new Error(`${field} must be two pixel values such as 24,48`);
  return pair.map((entry) => Number(entry.toFixed(2))).join(",");
}

function parseEditorSize(value) {
  const text = String(value || "").trim();
  if (!text) return null;
  if (text === "fill") return text;
  const parts = text.split(",").map((part) => part.trim());
  if (parts.length !== 2 || parts.some((part) => !/^(?:auto|-?\d+(?:\.\d+)?%?)$/.test(part))) throw new Error("size must be w,h, auto, or fill");
  return parts.join(",");
}

function inspectorGeometryChanged(documentValue, node, position, size) {
  if (position === null && size === null) return false;
  const baseDocument = inspectorEdit?.baseDocument || documentValue;
  const baseNode = documentRelations(baseDocument).nodes.get(node.id) || node;
  const basePlacement = placementUnitFor(baseDocument, node.id)?.unit || baseNode;
  if (position !== null) {
    const requested = parseXY(position);
    const authored = parseXY(basePlacement.position);
    if (!requested || !authored || requested.some((value, index) => Math.abs(value - authored[index]) > 0.01)) return true;
  }
  if (size !== null) {
    if (size === "fill" || basePlacement.size === "fill") return size !== basePlacement.size;
    const requested = parseXY(size);
    const authored = parseXY(basePlacement.size);
    if (!requested || !authored || requested.some((value, index) => Math.abs(value - authored[index]) > 0.01)) return true;
  }
  return false;
}

function sameRgb(left, right) {
  return Array.isArray(left) && Array.isArray(right) && left.length === 3 && right.length === 3
    && left.every((value, index) => value === right[index]);
}

function inspectorBaseNode(documentValue, nodeId) {
  const baseDocument = inspectorEdit?.baseDocument || documentValue;
  return baseDocument ? documentRelations(baseDocument).nodes.get(nodeId) || null : null;
}

function appearanceCapabilities(node) {
  const capabilities = new Set(APPEARANCE_CAPABILITIES[node?.type] || []);
  if (node?.type === "button" && node.variant === "ghost") capabilities.delete("bg");
  if (!gradientSupportedNode(node)) capabilities.delete("gradient");
  return capabilities;
}

function toggleInspectorField(field, visible, disabled = !visible) {
  if (!field) return;
  const label = field.closest("label");
  if (label) label.hidden = !visible;
  field.disabled = disabled;
}

function themeColorFor(documentValue, node, target) {
  const palette = resolveTheme(documentValue?.theme).palette || {};
  const fallback = {
    bg: [30, 30, 38],
    color: [235, 235, 240],
    strokeColor: [90, 90, 105],
  };
  const get = (key) => Array.isArray(palette[key]) ? [...palette[key]] : fallback[key] || [0, 0, 0];
  const variant = node?.variant || "primary";
  if (target === "color") {
    if (node?.type === "button") {
      if (variant === "danger") return [255, 255, 255];
      if (variant === "ghost") return get("accent");
      if (variant === "primary") return get("accentText");
    }
    if (node?.type === "bar") return get("accent");
    if (node?.type === "divider") return get("stroke");
    if (node?.type === "label" && node.variant === "caption") return get("textMuted");
    return get("text");
  }
  if (target === "bg" && node?.type === "button") {
    if (variant === "danger") return get("danger");
    if (variant === "ghost") return get("bg");
    if (variant === "primary") return get("accent");
    return get("surfaceAlt");
  }
  if (target === "bg" && node?.type === "icon") return get("surface");
  if (target === "bg" && (node?.type === "panel" || node?.type === "list" || node?.type === "grid")) return get("surface");
  if (target === "strokeColor" && node?.type === "button") {
    if (variant === "danger") return get("danger");
    if (variant === "ghost" || variant === "primary") return get("accent");
  }
  return get(target);
}

function inspectorColorValue(documentValue, node, target) {
  if (inspectorColorDrafts.has(target)) {
    const draft = inspectorColorDrafts.get(target);
    return Array.isArray(draft) ? [...draft] : themeColorFor(documentValue, node, target);
  }
  return Array.isArray(node?.[target]) ? [...node[target]] : themeColorFor(documentValue, node, target);
}

function inspectorGradientValue(documentValue, node) {
  if (inspectorGradientDraftSet) {
    if (inspectorGradientDraft === false) return false;
    if (isRecord(inspectorGradientDraft)) return cloneJson(inspectorGradientDraft);
    return themeGradientSpec(resolveTheme(documentValue?.theme));
  }
  if (node && Object.prototype.hasOwnProperty.call(node, "gradient")) return node.gradient === false ? false : cloneJson(node.gradient);
  return themeGradientSpec(resolveTheme(documentValue?.theme));
}

function inspectorGradientMode(documentValue, node) {
  if (inspectorGradientDraftSet) {
    if (inspectorGradientDraft === false) return "solid";
    if (isRecord(inspectorGradientDraft)) return "gradient";
    return "theme";
  }
  if (node && Object.prototype.hasOwnProperty.call(node, "gradient")) return node.gradient === false ? "solid" : "gradient";
  return "theme";
}

function inspectorColorEditorKey(documentValue, node) {
  return inspectorColorTarget === "gradient" && inspectorGradientMode(documentValue, node) === "gradient"
    ? `gradient:${inspectorGradientStop}`
    : inspectorColorTarget;
}

function inspectorGradientBaseTarget(node) {
  return node?.type === "label" ? "color" : "bg";
}

function clearInspectorAppearanceDrafts({ resetColorModel = false } = {}) {
  inspectorColorDrafts = new Map();
  inspectorColorTouched = new Set();
  inspectorGradientDraftSet = false;
  inspectorGradientDraft = undefined;
  if (resetColorModel) inspectorColorHsl = new Map();
}

function resetInspectorAppearance(nodeId = null) {
  inspectorColorNodeId = nodeId;
  inspectorColorTarget = "color";
  inspectorGradientStop = "start";
  clearInspectorAppearanceDrafts({ resetColorModel: true });
}

function cacheInspectorColorHsl(key, color) {
  const source = jsonKey(color);
  const current = rgbToHsl(color);
  const cached = inspectorColorHsl.get(key);
  const hsl = cached?.source === source
    ? { h: cached.h, s: cached.s, l: current.l, source }
    : { ...current, source };
  inspectorColorHsl.set(key, hsl);
  return hsl;
}

function recordInspectorColor(documentValue, node, target, value) {
  if (!appearanceCapabilities(node).has(target)) return false;
  const baseNode = inspectorBaseNode(documentValue, node.id) || node;
  const hasBase = Array.isArray(baseNode?.[target]);
  const unchanged = value === null ? !hasBase : hasBase && sameRgb(baseNode[target], value);
  inspectorColorTouched.add(target);
  if (unchanged) inspectorColorDrafts.delete(target);
  else {
    if (!inspectorEdit) beginInspectorEdit();
    inspectorColorDrafts.set(target, value === null ? null : [...value]);
  }
  if (inspectorEdit) {
    inspectorEdit.version = Number(inspectorEdit.version || 0) + 1;
    scheduleInspectorAutosave();
  }
  const effective = value || themeColorFor(documentValue, node, target);
  cacheInspectorColorHsl(target, effective);
  return !unchanged;
}

function recordInspectorGradient(documentValue, node, value) {
  if (!appearanceCapabilities(node).has("gradient")) return false;
  const baseNode = inspectorBaseNode(documentValue, node.id) || node;
  const hasBase = Object.prototype.hasOwnProperty.call(baseNode, "gradient");
  const unchanged = value === undefined ? !hasBase : hasBase && jsonKey(baseNode.gradient) === jsonKey(value);
  if (unchanged) {
    inspectorGradientDraftSet = false;
    inspectorGradientDraft = undefined;
  } else {
    if (!inspectorEdit) beginInspectorEdit();
    inspectorGradientDraftSet = true;
    inspectorGradientDraft = value === undefined ? undefined : cloneJson(value);
  }
  if (inspectorEdit) {
    inspectorEdit.version = Number(inspectorEdit.version || 0) + 1;
    scheduleInspectorAutosave();
  }
  return !unchanged;
}

function recordInspectorGradientColor(documentValue, node, stop, value) {
  const gradient = inspectorGradientValue(documentValue, node);
  const base = gradient && gradient !== false ? gradient : themeGradientSpec(resolveTheme(documentValue?.theme));
  const colors = [Array.isArray(base.colors?.[0]) ? [...base.colors[0]] : [255, 255, 255], Array.isArray(base.colors?.[1]) ? [...base.colors[1]] : [0, 0, 0]];
  colors[stop === "end" ? 1 : 0] = value || colors[stop === "end" ? 1 : 0];
  recordInspectorGradient(documentValue, node, { colors, rotation: Number(base.rotation) || 0 });
  inspectorColorTouched.add(`gradient:${stop}`);
  const gradientColor = colors[stop === "end" ? 1 : 0];
  cacheInspectorColorHsl(`gradient:${stop}`, gradientColor);
}

function renderInspectorColorControls(documentValue, node, { syncHex = false } = {}) {
  const capabilities = appearanceCapabilities(node);
  const normalColorTargets = ["color", "bg", "strokeColor"].filter((target) => capabilities.has(target));
  const hasGradient = Boolean(node && capabilities.has("gradient"));
  const colorTargets = [...normalColorTargets, ...(hasGradient ? ["gradient"] : [])];
  const hasColor = colorTargets.length > 0;
  const colorEditor = ui.inspectorColorWheel?.closest(".inspector-color-editor");
  if (colorEditor) colorEditor.hidden = !hasColor;
  const gradientEditor = ui.inspectorGradientMode?.closest(".inspector-gradient-controls");
  if (gradientEditor) gradientEditor.hidden = !hasGradient;
  const enabled = Boolean(node && (hasColor || hasGradient));
  for (const field of [ui.inspectorColorWheel, ui.inspectorColorMarker, ui.inspectorColorValue, ui.inspectorColorBrightness]) {
    if (field && "disabled" in field) field.disabled = !enabled;
  }
  if (ui.inspectorColorTarget) ui.inspectorColorTarget.disabled = !hasColor;
  if (ui.inspectorGradientMode) ui.inspectorGradientMode.disabled = !hasGradient;
  if (!ui.inspectorColorWheel) return;
  ui.inspectorColorWheel.setAttribute("aria-disabled", String(!enabled));
  if (!enabled) {
    if (ui.inspectorColorValue) ui.inspectorColorValue.value = "";
    if (ui.inspectorColorBrightness) ui.inspectorColorBrightness.value = "100";
    if (ui.inspectorColorLightnessValue) ui.inspectorColorLightnessValue.textContent = "100%";
    if (ui.inspectorColorLightnessHelp) ui.inspectorColorLightnessHelp.textContent = "50% is vivid; 100% is white for every hue.";
    ui.inspectorColorWheel.style.background = "";
    if (ui.inspectorGradientMode) ui.inspectorGradientMode.value = "theme";
    if (ui.inspectorGradientRotation) ui.inspectorGradientRotation.value = "";
    const stopLabel = ui.inspectorGradientStop?.closest("label");
    if (stopLabel) stopLabel.hidden = true;
    if (ui.inspectorGradientWarning) ui.inspectorGradientWarning.hidden = true;
    return;
  }
  const mode = hasGradient ? inspectorGradientMode(documentValue, node) : "solid";
  const gradient = hasGradient ? inspectorGradientValue(documentValue, node) : null;
  const activeGradient = mode === "gradient" && gradient && gradient !== false;
  if (inspectorColorTarget === "gradient" && !activeGradient) inspectorColorTarget = normalColorTargets[0] || "";
  if (!colorTargets.includes(inspectorColorTarget)) inspectorColorTarget = normalColorTargets[0] || colorTargets[0];
  const editingGradient = inspectorColorTarget === "gradient" && Boolean(activeGradient);
  for (const option of ui.inspectorColorTarget?.options || []) {
    const supported = colorTargets.includes(option.value) && (option.value !== "gradient" || Boolean(activeGradient));
    option.hidden = !colorTargets.includes(option.value);
    option.disabled = !supported;
    if (option.value === "color") option.textContent = "Text color";
    if (option.value === "strokeColor") option.textContent = "Border";
  }
  if (ui.inspectorColorTarget) ui.inspectorColorTarget.value = inspectorColorTarget;
  const activeKey = editingGradient ? `gradient:${inspectorGradientStop}` : inspectorColorTarget;
  const color = editingGradient
    ? [...gradient.colors[inspectorGradientStop === "end" ? 1 : 0]]
    : inspectorColorValue(documentValue, node, inspectorColorTarget);
  const hsl = cacheInspectorColorHsl(activeKey, color);
  if (ui.inspectorGradientMode) ui.inspectorGradientMode.value = mode;
  if (ui.inspectorGradientStop) {
    ui.inspectorGradientStop.disabled = !editingGradient;
    ui.inspectorGradientStop.value = inspectorGradientStop;
  }
  const stopLabel = ui.inspectorGradientStop?.closest("label");
  if (stopLabel) stopLabel.hidden = !editingGradient;
  if (ui.inspectorGradientRotation) {
    ui.inspectorGradientRotation.disabled = !hasGradient || !activeGradient;
    const preserveRotation = !syncHex && document.activeElement === ui.inspectorGradientRotation;
    if (!preserveRotation) ui.inspectorGradientRotation.value = activeGradient ? String(Number(gradient.rotation) || 0) : "";
  }
  if (ui.inspectorGradientHelp) {
    ui.inspectorGradientHelp.textContent = mode === "gradient"
      ? editingGradient ? "Edit the start/end gradient color; the base tint can darken it." : "Custom gradient uses the selected base tint; choose Gradient color to edit its stops."
      : mode === "solid" ? "Solid disables the gradient; normal color targets remain editable." : "Theme default follows the current theme.";
  }
  const baseTarget = inspectorGradientBaseTarget(node);
  const baseTinted = Boolean(activeGradient && capabilities.has(baseTarget) && !sameRgb(inspectorColorValue(documentValue, node, baseTarget), [255, 255, 255]));
  if (ui.inspectorGradientWarning) ui.inspectorGradientWarning.hidden = !baseTinted;
  if (ui.inspectorGradientRemoveBase) ui.inspectorGradientRemoveBase.disabled = !baseTinted;
  const preserveHex = !syncHex && document.activeElement === ui.inspectorColorValue;
  if (ui.inspectorColorValue && !preserveHex) ui.inspectorColorValue.value = rgbToHex(color);
  const lightnessPercent = Math.round(hsl.l * 100);
  if (ui.inspectorColorBrightness) ui.inspectorColorBrightness.value = String(lightnessPercent);
  if (ui.inspectorColorLightnessValue) ui.inspectorColorLightnessValue.textContent = `${lightnessPercent}%`;
  if (ui.inspectorColorLightnessHelp) ui.inspectorColorLightnessHelp.textContent = lightnessPercent === 0
    ? "0% is black; hue is stored until lightness rises."
    : lightnessPercent === 100 ? "100% is white; lower lightness to see hue." : lightnessPercent === 50 ? "50% is vivid." : lightnessPercent === 75 ? "75% is pastel." : "Change lightness to control tint strength.";
  const wheelLightness = `${lightnessPercent}%`;
  const wheelNeutral = `hsl(0 0% ${wheelLightness})`;
  const wheelHues = [0, 60, 120, 180, 240, 300, 360].map((hue) => `hsl(${hue} 100% ${wheelLightness})`).join(", ");
  ui.inspectorColorWheel.style.background = `radial-gradient(circle at center, ${wheelNeutral} 0%, hsl(0 0% ${wheelLightness} / 0) 69%), conic-gradient(${wheelHues})`;
  ui.inspectorColorWheel.setAttribute("aria-valuenow", String(Math.round(hsl.h)));
  ui.inspectorColorWheel.setAttribute("aria-valuetext", rgbToHex(color));
  const radius = 34;
  const angle = (hsl.h - 90) * Math.PI / 180;
  const center = 41;
  if (ui.inspectorColorMarker) {
    ui.inspectorColorMarker.style.left = `${center + Math.cos(angle) * radius * hsl.s}px`;
    ui.inspectorColorMarker.style.top = `${center + Math.sin(angle) * radius * hsl.s}px`;
  }
}

function updateInspectorColorFromHsl(documentValue, node, hsl) {
  const nextHsl = { h: Number(hsl.h) || 0, s: Math.max(0, Math.min(1, Number(hsl.s) || 0)), l: Math.max(0, Math.min(1, Number(hsl.l) || 0)) };
  const color = hslToRgb(nextHsl);
  const activeKey = inspectorColorEditorKey(documentValue, node);
  if (activeKey.startsWith("gradient:")) recordInspectorGradientColor(documentValue, node, inspectorGradientStop, color);
  else recordInspectorColor(documentValue, node, inspectorColorTarget, color);
  inspectorColorHsl.set(activeKey, { ...nextHsl, source: jsonKey(color) });
  clearEditorError();
  renderInspectorColorControls(documentValue, node, { syncHex: true });
}

function updateInspectorColorFromWheel(event) {
  const documentValue = draftDocument ?? serverDocument;
  const node = selectedNode(documentValue);
  if (!node || !ui.inspectorColorWheel || ui.inspectorColorWheel.getAttribute("aria-disabled") === "true") return;
  const rect = ui.inspectorColorWheel.getBoundingClientRect();
  const centerX = rect.left + rect.width / 2;
  const centerY = rect.top + rect.height / 2;
  const dx = event.clientX - centerX;
  const dy = event.clientY - centerY;
  const radius = Math.max(1, Math.min(rect.width, rect.height) / 2 - 7);
  const distance = Math.min(radius, Math.hypot(dx, dy));
  const key = inspectorColorEditorKey(documentValue, node);
  const currentValue = key.startsWith("gradient:")
    ? inspectorGradientValue(documentValue, node).colors[inspectorGradientStop === "end" ? 1 : 0]
    : inspectorColorValue(documentValue, node, inspectorColorTarget);
  const current = inspectorColorHsl.get(key) || { ...rgbToHsl(currentValue), source: jsonKey(currentValue) };
  const hue = (Math.atan2(dy, dx) * 180 / Math.PI + 90 + 360) % 360;
  updateInspectorColorFromHsl(documentValue, node, { h: hue, s: distance / radius, l: current.l });
}

function parseOptionalInspectorNumber(field, label, minimum, maximum) {
  if (field?.validity?.badInput) throw new Error(`${label} must be a finite number between ${minimum} and ${maximum}`);
  const text = String(field?.value ?? "").trim();
  if (!text) return null;
  const value = Number(text);
  if (!Number.isFinite(value) || value < minimum || value > maximum) {
    throw new Error(`${label} must be a finite number between ${minimum} and ${maximum}`);
  }
  return value;
}

function syncInspectorFontOptions() {
  if (!ui.inspectorFont) return;
  const selected = ui.inspectorFont.value;
  ui.inspectorFont.replaceChildren();
  const themeOption = document.createElement("option");
  themeOption.value = "";
  themeOption.textContent = "Theme default";
  ui.inspectorFont.append(themeOption);
  for (const font of FONT_OPTIONS) {
    const option = document.createElement("option");
    option.value = font;
    option.textContent = FONT_LABELS[font] || font;
    ui.inspectorFont.append(option);
  }
  ui.inspectorFont.value = FONT_NAME_SET.has(selected) ? selected : "";
}

function selectedNode(documentValue) {
  return documentValue ? documentRelations(documentValue).nodes.get(selectedNodeId) || null : null;
}

function ensureEditorChrome() {
  if (!ui.previewViewport) return;
  if (!editorSelectionOutline) {
    editorSelectionOutline = document.createElement("div");
    editorSelectionOutline.className = "editor-selection-outline";
    editorSelectionOutline.hidden = true;
    editorSelectionOutline.setAttribute("aria-hidden", "true");
    ui.previewViewport.append(editorSelectionOutline);
  }
  if (!editorResizeHandles.size) {
    for (const edge of ["nw", "ne", "sw", "se"]) {
      const handle = document.createElement("button");
      handle.type = "button";
      handle.className = "editor-resize-handle";
      handle.dataset.resizeEdge = edge;
      handle.hidden = true;
      handle.setAttribute("aria-label", `Resize selected element ${edge}`);
      handle.addEventListener("pointerdown", (event) => {
        const nodeElement = selectedNodeId ? nodeElements.get(selectedNodeId) : null;
        if (!nodeElement) return;
        event.preventDefault();
        event.stopPropagation();
        startNodeDrag(event, nodeElement, edge);
      });
      editorResizeHandles.set(edge, handle);
      ui.previewViewport.append(handle);
    }
  }
}

function hideEditorChrome() {
  ensureEditorChrome();
  if (editorSelectionOutline) editorSelectionOutline.hidden = true;
  for (const handle of editorResizeHandles.values()) handle.hidden = true;
}

function setRendererRect(element, rect, containerRect, padding = 0) {
  if (!element) return;
  element.style.left = `${Math.round(rect.left - containerRect.left - padding)}px`;
  element.style.top = `${Math.round(rect.top - containerRect.top - padding)}px`;
  element.style.width = `${Math.max(1, Math.round(rect.width + padding * 2))}px`;
  element.style.height = `${Math.max(1, Math.round(rect.height + padding * 2))}px`;
}

function avoidPopoverOverlap(panel, nodeElement) {
  if (!nodeElement) return;
  const viewportRect = ui.previewViewport?.getBoundingClientRect();
  const nodeRect = nodeElement.getBoundingClientRect();
  const panelRect = panel.getBoundingClientRect();
  if (!viewportRect || !nodeRect.width || !nodeRect.height || !panelRect.width) return;
  const intersects = nodeRect.left < panelRect.right && nodeRect.right > panelRect.left && nodeRect.top < panelRect.bottom && nodeRect.bottom > panelRect.top;
  if (!intersects) return;
  const margin = 14;
  const width = panelRect.width;
  const leftSpace = nodeRect.left - viewportRect.left - margin;
  const rightSpace = viewportRect.right - nodeRect.right - margin;
  if (leftSpace >= width) {
    panel.style.left = `${margin}px`;
    panel.style.right = "auto";
    return;
  }
  const bestSpace = Math.max(leftSpace, rightSpace, 0);
  if (bestSpace >= 160) {
    panel.style.width = `${Math.max(160, bestSpace)}px`;
    if (leftSpace >= rightSpace) { panel.style.left = `${margin}px`; panel.style.right = "auto"; }
    return;
  }
  panel.style.left = `${margin}px`;
  panel.style.right = `${margin}px`;
  panel.style.width = "auto";
  panel.style.top = `${Math.max(margin, nodeRect.bottom - viewportRect.top + 8)}px`;
}

function updateRendererPopovers(documentValue) {
  const editing = previewMode === "edit" && !CAPTURE_MODE;
  const interactionOpen = Boolean(interactionDraft);
  const node = selectedNode(documentValue);
  const nodeElement = node ? nodeElements.get(node.id) : null;
  const showInspector = editing && !interactionOpen && !editingConnectionId && !connectionLink && Boolean(node && nodeElement && (CONNECTIONS_MODE || !nodeElement.closest("[hidden]")));
  if (ui.inspectorPanel) {
    ui.inspectorPanel.hidden = !showInspector;
    if (showInspector) {
      for (const property of ["left", "top", "right", "bottom", "width"]) ui.inspectorPanel.style.removeProperty(property);
      avoidPopoverOverlap(ui.inspectorPanel, nodeElement);
    }
  }
  const showConnection = editing && !interactionOpen && CONNECTIONS_MODE && Boolean(editingConnectionId);
  if (ui.connectionsView) {
    ui.connectionsView.hidden = !showConnection;
    if (showConnection) for (const property of ["left", "top", "right", "bottom"]) ui.connectionsView.style.removeProperty(property);
  }
}

function updateEditorSelection(documentValue) {
  ensureEditorChrome();
  const editing = previewMode === "edit" && !CAPTURE_MODE;
  const node = selectedNode(documentValue);
  const element = node ? nodeElements.get(node.id) : null;
  const viewportRect = ui.previewViewport?.getBoundingClientRect();
  if (!editing || editingConnectionId || !node || !element || element.hidden || !viewportRect) {
    hideEditorChrome();
    return;
  }
  const rect = element.getBoundingClientRect();
  if (!rect.width || !rect.height) {
    hideEditorChrome();
    return;
  }
  setRendererRect(editorSelectionOutline, rect, viewportRect, 2);
  editorSelectionOutline.hidden = false;
  for (const [edge, handle] of editorResizeHandles) {
    handle.hidden = false;
    handle.dataset.nodeId = node.id;
    handle.style.left = `${Math.round(rect.left - viewportRect.left + (edge.includes("e") ? rect.width : 0) - 6)}px`;
    handle.style.top = `${Math.round(rect.top - viewportRect.top + (edge.includes("s") ? rect.height : 0) - 6)}px`;
  }
}

function beginInspectorEdit() {
  const documentValue = draftDocument ?? serverDocument;
  if (!documentValue || !selectedNodeId) return;
  if (!inspectorEdit) {
    inspectorEdit = {
      nodeId: selectedNodeId,
      baseRevision: documentBaseRevision ?? serverRevision,
      baseDocument: cloneJson(documentValue),
      version: 0,
    };
    if (!draftDocument) draftDocument = cloneJson(documentValue);
    markDocumentDirty();
    updateUi();
  }
}

function scheduleInspectorAutosave({ immediate = false } = {}) {
  if (inspectorAutosaveTimer) {
    window.clearTimeout(inspectorAutosaveTimer);
    inspectorAutosaveTimer = 0;
  }
  if (!inspectorEdit) return;
  if (inspectorColorGestureActive && !immediate) return;
  if (immediate) {
    void flushInspectorAutosave();
    return;
  }
  inspectorAutosaveTimer = window.setTimeout(() => {
    inspectorAutosaveTimer = 0;
    void flushInspectorAutosave();
  }, INSPECTOR_AUTOSAVE_MS);
}

function touchInspectorEdit({ immediate = false } = {}) {
  beginInspectorEdit();
  if (!inspectorEdit) return;
  inspectorEdit.version = Number(inspectorEdit.version || 0) + 1;
  scheduleInspectorAutosave({ immediate });
}

async function flushInspectorAutosave() {
  if (inspectorAutosaveTimer) {
    window.clearTimeout(inspectorAutosaveTimer);
    inspectorAutosaveTimer = 0;
  }
  if (!inspectorEdit) return true;
  if (inspectorSaveInFlight) {
    const request = inspectorSaveInFlight;
    if (inspectorEdit && inspectorEdit.version > request.version) inspectorSaveRequested = true;
    const saved = await request.promise;
    if (inspectorSaveRequested && inspectorEdit) {
      inspectorSaveRequested = false;
      return flushInspectorAutosave();
    }
    return saved;
  }
  return applyInspector({ autosave: true });
}

function discardInspectorEdit(message = "Inspector edits discarded") {
  if (inspectorAutosaveTimer) {
    window.clearTimeout(inspectorAutosaveTimer);
    inspectorAutosaveTimer = 0;
  }
  inspectorSaveRequested = false;
  inspectorEdit = null;
  draftDocument = null;
  documentDirty = false;
  documentBaseRevision = null;
  ui.documentEditor.value = pretty(serverDocument);
  ui.documentErrors.textContent = "";
  clearEditorError();
  renderPreview();
  setStatus(message, "ok");
}

function guardInspectorEdit(action) {
  if (!inspectorEdit) return false;
  editorError(`Inspector changes are pending; fix invalid input, wait for autosave, or use Undo before ${action}`);
  return true;
}

function nodeVisibilityState(documentValue, node) {
  const binding = documentValue?.bindings?.find((entry) => entry.nodeId === node?.id && entry.property === "visible");
  return binding ? documentValue.initialState[binding.key] === true : node?.visible !== false;
}

function explorerEyeIcon(visible) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("width", "14");
  svg.setAttribute("height", "14");
  svg.setAttribute("aria-hidden", "true");
  svg.focusable = "false";
  const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  path.setAttribute("fill", "none");
  path.setAttribute("stroke", "currentColor");
  path.setAttribute("stroke-width", "1.8");
  path.setAttribute("stroke-linecap", "round");
  path.setAttribute("stroke-linejoin", "round");
  path.setAttribute("d", visible ? "M2.5 12s3.5-6 9.5-6 9.5 6 9.5 6-3.5 6-9.5 6-9.5-6-9.5-6Z" : "M3 3l18 18M10.6 5.9A10.2 10.2 0 0 1 12 5.8c6 0 9.5 6.2 9.5 6.2a18 18 0 0 1-3.1 3.6M6.4 6.8C3.9 8.3 2.5 12 2.5 12s3.5 6 9.5 6c1.1 0 2.1-.2 3-.5");
  svg.append(path);
  if (visible) {
    const pupil = document.createElementNS("http://www.w3.org/2000/svg", "circle");
    pupil.setAttribute("cx", "12");
    pupil.setAttribute("cy", "12");
    pupil.setAttribute("r", "2.5");
    pupil.setAttribute("fill", "currentColor");
    svg.append(pupil);
  }
  return svg;
}

function cancelInlineEdit() {
  if (!inlineEdit || inlineEdit.committing) return false;
  const edit = inlineEdit;
  const nodeId = edit.nodeId;
  edit.committing = true;
  if (edit.kind === "text") removeCanvasTextEditor();
  inlineEdit = null;
  renderExplorer(draftDocument ?? serverDocument);
  ui.explorerTree?.querySelector(`[data-explorer-node-id="${CSS.escape(nodeId)}"]`)?.focus();
  return true;
}

async function commitExplorerNameEdit() {
  if (!inlineEdit || inlineEdit.kind !== "name" || inlineEdit.committing) return false;
  const edit = inlineEdit;
  const value = String(edit.element?.value ?? edit.value ?? "").trim();
  if (!value) {
    setStatus("Name cannot be empty", "error");
    edit.element?.focus();
    return false;
  }
  const documentValue = draftDocument ?? serverDocument;
  const next = cloneJson(documentValue);
  const node = documentRelations(next).nodes.get(edit.nodeId);
  if (!node) return false;
  node.name = value;
  edit.value = value;
  edit.committing = true;
  try {
    await commitEditorDocument(next, { success: "Name saved", historyLabel: "Rename node", expectedRevision: edit.baseRevision });
    if (inlineEdit !== edit) return true;
    inlineEdit = null;
    selectedNodeId = edit.nodeId;
    selectedNodeIds = new Set([edit.nodeId]);
    renderExplorer(serverDocument);
    return true;
  } catch (error) {
    edit.committing = false;
    edit.value = value;
    if (edit.element) {
      edit.element.value = value;
      edit.element.focus();
      edit.element.select();
    }
    if (error?.status !== 409) editorError(error instanceof Error ? error.message : String(error));
    return false;
  }
}

function startExplorerNameEdit(nodeId) {
  if (CAPTURE_MODE || previewMode !== "edit" || inlineEdit?.committing) return;
  if (guardInspectorEdit("renaming a node") || hasLocalEdits("Apply or discard local edits before renaming nodes")) return;
  if (inlineEdit) {
    if (inlineEdit.kind === "name" && inlineEdit.nodeId === nodeId) return inlineEdit.element?.focus();
    cancelInlineEdit();
  }
  const documentValue = draftDocument ?? serverDocument;
  const node = documentRelations(documentValue).nodes.get(nodeId);
  const button = ui.explorerTree?.querySelector(`[data-explorer-node-id="${CSS.escape(nodeId)}"]`);
  const row = button?.closest(".explorer-row");
  if (!node || !button || !row) return;
  const input = document.createElement("input");
  input.type = "text";
  input.className = "inline-node-name";
  input.dataset.inlineNodeName = nodeId;
  input.maxLength = 128;
  input.value = node.name || "";
  input.setAttribute("aria-label", `Rename ${nodeLabel(node)}`);
  inlineEdit = { kind: "name", nodeId, value: input.value, element: input, committing: false, baseRevision: serverRevision };
  button.hidden = true;
  row.insertBefore(input, row.firstChild);
  input.addEventListener("input", () => { if (inlineEdit?.element === input) inlineEdit.value = input.value; });
  input.addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      event.preventDefault();
      event.stopPropagation();
      void commitExplorerNameEdit();
    } else if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      cancelInlineEdit();
    }
  });
  input.addEventListener("blur", () => { if (inlineEdit?.element === input) void commitExplorerNameEdit(); });
  input.focus();
  input.select();
}

async function toggleExplorerVisibility(nodeId) {
  if (guardInspectorEdit("changing visibility")) return false;
  const documentValue = draftDocument ?? serverDocument;
  const node = documentRelations(documentValue).nodes.get(nodeId);
  if (!node) return false;
  reconcileEditorHiddenNodes(documentValue);
  const next = cloneJson(documentValue);
  const target = documentRelations(next).nodes.get(nodeId);
  const binding = next.bindings.find((entry) => entry.nodeId === nodeId && entry.property === "visible");
  const nextVisible = !nodeVisibilityState(documentValue, node);
  const wasEditorHidden = editorHiddenNodeIds.has(nodeId);
  if (binding) next.initialState[binding.key] = nextVisible;
  else target.visible = nextVisible;
  if (nextVisible) editorHiddenNodeIds.delete(nodeId);
  else {
    editorHiddenDocumentId = editorDocumentIdentity(next);
    editorHiddenNodeIds.add(nodeId);
  }
  try {
    await commitEditorDocument(next, { success: nextVisible ? "Node shown" : "Node hidden", historyLabel: "Toggle visibility" });
    selectedNodeId = nodeId;
    selectedNodeIds = new Set([nodeId]);
    renderExplorer(serverDocument);
    return true;
  } catch (error) {
    if (wasEditorHidden) editorHiddenNodeIds.add(nodeId);
    else editorHiddenNodeIds.delete(nodeId);
    if (error?.status !== 409) editorError(error instanceof Error ? error.message : String(error));
    return false;
  }
}

function explorerWiresBySource(documentValue) {
  const grouped = new Map();
  const relations = documentRelations(documentValue);
  const add = (sourceId, entry) => {
    if (!relations.nodes.has(sourceId)) return;
    const entries = grouped.get(sourceId) || [];
    entries.push(entry);
    grouped.set(sourceId, entries);
  };
  for (const record of interactionRecords(documentValue)) {
    const target = relations.nodes.get(record.targetId);
    if (!target) continue;
    add(record.sourceId, {
      kind: "interaction",
      wire: record,
      key: explorerWireKey(documentValue, "interaction", record),
      label: `${record.event} → ${nodeLabel(target)}.${record.property}`,
    });
  }
  for (const connection of documentValue.connections || []) {
    const target = relations.nodes.get(connection.toPanelId);
    if (!target) continue;
    add(connection.fromPanelId, {
      kind: "connection",
      wire: connection,
      key: explorerWireKey(documentValue, "connection", connection),
      label: `connection → ${nodeLabel(target)}`,
    });
  }
  return grouped;
}

function buildExplorerWireRow(documentValue, entry) {
  const hidden = hiddenWireKeys.has(entry.key);
  const row = document.createElement("div");
  row.className = "explorer-wire-row";
  row.dataset.explorerWireKey = entry.key;
  row.dataset.wireKind = entry.kind;
  row.dataset.wireSource = entry.wire.sourceId || entry.wire.fromPanelId || "";
  row.dataset.wireTarget = entry.wire.targetId || entry.wire.toPanelId || "";
  const select = document.createElement("button");
  select.type = "button";
  select.className = "explorer-wire-select";
  select.dataset.explorerWireKey = entry.key;
  select.dataset.wireKind = entry.kind;
  select.dataset.wireSource = row.dataset.wireSource;
  select.dataset.wireTarget = row.dataset.wireTarget;
  select.textContent = entry.label;
  select.title = hidden ? `${entry.label} (hidden)` : entry.label;
  select.setAttribute("aria-label", `Select ${entry.label}`);
  select.onclick = (event) => {
    event.preventDefault();
    event.stopPropagation();
    if (entry.kind === "connection") selectConnection(entry.wire.id);
    else openInteractionEditor(entry.wire);
  };
  const visibility = document.createElement("button");
  visibility.type = "button";
  visibility.className = "explorer-wire-visibility";
  visibility.dataset.explorerWireKey = entry.key;
  visibility.dataset.wireKind = entry.kind;
  visibility.dataset.wireSource = row.dataset.wireSource;
  visibility.dataset.wireTarget = row.dataset.wireTarget;
  visibility.replaceChildren(explorerEyeIcon(!hidden));
  visibility.title = hidden ? "Show wire" : "Hide wire";
  visibility.setAttribute("aria-label", `${visibility.title}: ${entry.label}`);
  visibility.setAttribute("aria-pressed", String(!hidden));
  visibility.onclick = (event) => {
    event.preventDefault();
    event.stopPropagation();
    setExplorerWireHidden(documentValue, entry.kind, entry.wire, !hidden);
  };
  row.append(select, visibility);
  return row;
}

function renderPositioningExplorer(documentValue) {
  const info=positioningLayers(documentValue), relations=documentRelations(documentValue);
  const groups=documentValue.positioning?.imports?.length ? documentValue.positioning.imports : [{id:documentValue.id,name:documentValue.name,rootId:documentValue.root.id}];
  ui.explorerTree.setAttribute("aria-label","Imported UIs and positioning layers");
  ui.explorerTree.removeAttribute("role");
  for (const group of groups) {
    const section=document.createElement("details");section.open=true;section.className="positioning-ui-group";section.dataset.positioningUi=group.id;
    const title=document.createElement("summary");title.textContent=group.name;section.append(title);
    for (const layer of info.layers) {
      const ids=layer.panelIds.filter(id=>id===group.rootId || isDescendantOf(relations,id,group.rootId));
      if(!ids.length)continue;
      const branch=document.createElement("div");branch.className="positioning-explorer-layer";branch.dataset.layer=String(layer.index);
      branch.dataset.state=layer.index===positioningLayer?"current":layer.index===positioningLayer-1?"previous":"hidden";
      const heading=document.createElement("button");heading.type="button";heading.textContent=`Layer ${layer.index} · ${branch.dataset.state === "previous" ? "translucent" : branch.dataset.state}`;
      heading.onclick=()=>changePositioningLayer(layer.index);branch.append(heading);
      for (const id of ids) {
        const node=relations.nodes.get(id), hidden=positioningHiddenPanels.has(id);
        const row=document.createElement("div");row.className="positioning-panel-row";row.dataset.visualHidden=String(hidden);
        const select=document.createElement("button");select.type="button";select.textContent=nodeLabel(node);select.dataset.explorerNodeId=id;select.onclick=event=>selectExplorerNode(id,event);
        const eye=document.createElement("button");eye.type="button";eye.dataset.positioningHide=id;eye.replaceChildren(explorerEyeIcon(!hidden));eye.setAttribute("aria-pressed",String(!hidden));
        eye.setAttribute("aria-label",`${hidden?"Show":"Hide"} ${nodeLabel(node)} in editor only`);
        eye.onclick=()=>{if(guardInspectorEdit("hiding a panel in the editor"))return;if(hidden)positioningHiddenPanels.delete(id);else positioningHiddenPanels.add(id);renderPreview();};
        row.append(select,eye);branch.append(row);
      }
      section.append(branch);
    }
    ui.explorerTree.append(section);
  }
}

const collapsedExplorerNodes = new Set();
function renderExplorer(documentValue) {
  if (!ui.explorerTree) return;
  const layered=!CONNECTIONS_MODE&&!CAPTURE_MODE;
  document.getElementById("positioning-explorer-mode-label").hidden=!layered;
  if (inlineEdit?.kind === "name") {
    renderInspector(documentValue);
    return;
  }
  ui.explorerTree.replaceChildren();
  if (!documentValue) {
    selectedNodeId = null;
    selectedNodeIds = new Set();
    renderInspector(null);
    return;
  }
  if (layered && document.getElementById("positioning-explorer-mode").value === "layers") {
    renderPositioningExplorer(documentValue);renderInspector(documentValue);return;
  }
  ui.explorerTree.setAttribute("role","tree");ui.explorerTree.setAttribute("aria-label","UI node hierarchy");
  if (pendingExplorerMove && pendingExplorerMove.documentKey !== jsonKey(documentValue)) clearPendingExplorerMove();
  const relations = documentRelations(documentValue);
  const hiddenRoot = artificialScreenRoot(documentValue);
  if (hiddenRoot) {
    selectedNodeIds.delete(documentValue.root.id);
    if (selectedNodeId === documentValue.root.id) selectedNodeId = null;
  }
  if (!relations.nodes.has(selectedNodeId)) {
    selectedNodeId = hiddenRoot ? null : documentValue.root.id;
    selectedNodeIds = hiddenRoot ? new Set() : new Set([selectedNodeId]);
  }
  const wiresBySource = explorerWiresBySource(documentValue);
  const build = (node, level) => {
    const item = document.createElement("div");
    item.className = "explorer-item";
    item.setAttribute("role", "treeitem");
    item.setAttribute("aria-level", String(level));
    const row = document.createElement("div");
    row.className = "explorer-row";
    const button = document.createElement("button");
    button.type = "button";
    button.className = `explorer-node${selectedNodeIds.has(node.id) ? " selected" : ""}${pendingExplorerMove?.nodeId === node.id ? " dragging" : ""}${pendingExplorerMove?.targetId === node.id ? " drop-target" : ""}`;
    button.draggable = true;
    button.dataset.explorerNodeId = node.id;
    button.setAttribute("aria-selected", String(selectedNodeId === node.id));
    button.title = `${node.type} · ${node.id}`;
    button.textContent = `${node.type === "panel" ? "▣" : node.type === "button" || (node.type === "icon" && node.button) ? "◉" : "·"} ${nodeLabel(node)}`;
    button.onclick = (event) => selectExplorerNode(node.id, event);
    const visibility = document.createElement("button");
    visibility.type = "button";
    visibility.className = "explorer-visibility";
    visibility.dataset.explorerVisibilityNodeId = node.id;
    const visible = nodeVisibilityState(documentValue, node);
    visibility.replaceChildren(explorerEyeIcon(visible));
    visibility.title = visible ? "Hide node" : "Show node";
    visibility.setAttribute("aria-label", `${visibility.title}: ${nodeLabel(node)}`);
    visibility.setAttribute("aria-pressed", String(visible));
    visibility.onclick = (event) => { event.preventDefault(); event.stopPropagation(); void toggleExplorerVisibility(node.id); };
    const rename = document.createElement("button");
    rename.type = "button";
    rename.className = "explorer-rename";
    rename.dataset.explorerRenameNodeId = node.id;
    rename.textContent = "✎";
    rename.title = `Rename ${nodeLabel(node)}`;
    rename.setAttribute("aria-label", rename.title);
    rename.onclick = (event) => { event.preventDefault(); event.stopPropagation(); startExplorerNameEdit(node.id); };
    const expandable = Boolean(node.children?.length || wiresBySource.get(node.id)?.length);
    if (expandable) {
      const toggle = document.createElement('button'); toggle.className = 'explorer-collapse'; toggle.type = 'button';
      toggle.dataset.collapseNode = node.id;
      const collapsed = collapsedExplorerNodes.has(node.id);
      toggle.textContent = collapsed ? '▸' : '▾'; toggle.setAttribute('aria-label', `${collapsed ? 'Expand' : 'Collapse'} ${nodeLabel(node)}`);
      toggle.setAttribute('aria-expanded', String(!collapsed)); item.setAttribute('aria-expanded', String(!collapsed));
      toggle.onclick = () => { if (collapsed) collapsedExplorerNodes.delete(node.id); else collapsedExplorerNodes.add(node.id); renderExplorer(documentValue); ui.explorerTree.querySelector(`[data-collapse-node="${CSS.escape(node.id)}"]`)?.focus(); };
      row.append(toggle);
    }
    row.append(button, visibility, rename);
    item.append(row);
    if (node.children?.length) {
      const children = document.createElement("div");
      children.className = "explorer-children";
      children.hidden = collapsedExplorerNodes.has(node.id);
      for (const child of node.children) children.append(build(child, level + 1));
      item.append(children);
    }
    const wires = wiresBySource.get(node.id);
    if (wires?.length) {
      const wireList = document.createElement("div");
      wireList.className = "explorer-wires";
      wireList.hidden = collapsedExplorerNodes.has(node.id);
      for (const entry of wires) wireList.append(buildExplorerWireRow(documentValue, entry));
      item.append(wireList);
    }
    return item;
  };
  if (hiddenRoot) {
    for (const child of documentValue.root.children || []) ui.explorerTree.append(build(child, 1));
  } else ui.explorerTree.append(build(documentValue.root, 1));
  renderInspector(documentValue);
}

function selectExplorerNode(nodeId, event = {}) {
  const documentValue = draftDocument ?? serverDocument;
  if (!documentValue || artificialScreenRoot(documentValue) && nodeId === documentValue.root.id) return;
  if (!CONNECTIONS_MODE && !CAPTURE_MODE && previewMode === "edit") {
    const layer=positioningInfo.nodeLayers[nodeId];
    if (layer && layer!==positioningLayer && !changePositioningLayer(layer)) return;
  }
  if (inspectorEdit && inspectorEdit.nodeId !== nodeId) {
    const request = { nodeId, event: { ctrlKey: Boolean(event.ctrlKey), metaKey: Boolean(event.metaKey), shiftKey: Boolean(event.shiftKey) } };
    inspectorSelectionRequest = request;
    void flushInspectorAutosave().then((saved) => {
      if (inspectorSelectionRequest !== request) return;
      inspectorSelectionRequest = null;
      if (saved && !inspectorEdit) selectExplorerNode(request.nodeId, request.event);
    });
    return;
  }
  if (!connectionLink && editingConnectionId) {
    resetConnectionSelection();
    renderConnections(documentValue);
  }
  if (interactionDraft) closeInteractionEditor();
  if (event.ctrlKey || event.metaKey || event.shiftKey) {
    if (selectedNodeIds.has(nodeId)) selectedNodeIds.delete(nodeId);
    else selectedNodeIds.add(nodeId);
    if (!selectedNodeIds.size) selectedNodeIds.add(nodeId);
  } else {
    selectedNodeIds = new Set([nodeId]);
  }
  selectedNodeId = nodeId;
  // Keep the clicked element alive so native double-click and keyboard focus survive selection.
  ui.explorerTree?.querySelectorAll("button[data-explorer-node-id]").forEach((button) => {
    button.classList.toggle("selected", selectedNodeIds.has(button.dataset.explorerNodeId));
    button.setAttribute("aria-selected", String(selectedNodeId === button.dataset.explorerNodeId));
  });
  renderInspector(documentValue);
}

function renderInspector(documentValue) {
  if (!ui.inspectorType) return;
  const node = selectedNode(documentValue);
  const capabilities = appearanceCapabilities(node);
  const layoutNode = placementUnitFor(documentValue, node?.id)?.unit || node;
  const canAlign = Boolean(node && ALIGN_TYPES.has(node.type));
  const canLayout = Boolean(node && isContainerNode(node));
  const appearanceDetails = ui.inspectorColorWheel?.closest("details");
  if (appearanceDetails) appearanceDetails.hidden = !node || !capabilities.size;
  const layoutDetails = ui.inspectorPadding?.closest("details");
  if (layoutDetails) layoutDetails.hidden = !canLayout;
  const fields = [ui.inspectorAlign, ui.inspectorPosition, ui.inspectorSize, ui.inspectorOffset, ui.inspectorAnchor, ui.inspectorVisible, ui.inspectorZindex];
  for (const field of fields) if (field) field.disabled = !node;
  if (ui.inspectorAlign) ui.inspectorAlign.disabled = !canAlign;
  if (ui.inspectorZindex) ui.inspectorZindex.disabled = !node;
  toggleInspectorField(ui.inspectorPadding, canLayout, !canLayout);
  toggleInspectorField(ui.inspectorGap, canLayout, !canLayout);
  toggleInspectorField(ui.inspectorTextSize, Boolean(node && capabilities.has("textSize")), !node || !capabilities.has("textSize"));
  toggleInspectorField(ui.inspectorFont, Boolean(node && capabilities.has("font")), !node || !capabilities.has("font"));
  toggleInspectorField(ui.inspectorStrokeThickness, Boolean(node && capabilities.has("strokeThickness")), !node || !capabilities.has("strokeThickness"));
  toggleInspectorField(ui.inspectorCornerRadius, Boolean(node && capabilities.has("cornerRadius")), !node || !capabilities.has("cornerRadius"));
  toggleInspectorField(ui.inspectorTransparency, Boolean(node && capabilities.has("transparency")), !node || !capabilities.has("transparency"));
  const preservePending = inspectorEdit?.nodeId === node?.id;
  effectsEditor.render(node, documentValue, preservePending);
  if (inspectorColorNodeId !== node?.id) resetInspectorAppearance(node?.id || null);
  else if (!preservePending) clearInspectorAppearanceDrafts();
  if (!node) {
    ui.inspectorType.textContent = "Nothing selected";
    if (ui.inspectorAlign) ui.inspectorAlign.value = "";
    ui.inspectorPosition.value = "";
    ui.inspectorSize.value = "";
    ui.inspectorOffset.value = "";
    ui.inspectorAnchor.value = "center";
    if (ui.inspectorZindex) ui.inspectorZindex.value = "1";
    ui.inspectorVisible.checked = false;
    if (ui.inspectorTextSize) ui.inspectorTextSize.value = "";
    if (ui.inspectorFont) ui.inspectorFont.value = "";
    if (ui.inspectorStrokeThickness) ui.inspectorStrokeThickness.value = "";
    if (ui.inspectorCornerRadius) ui.inspectorCornerRadius.value = "";
    if (ui.inspectorTransparency) ui.inspectorTransparency.value = "";
    if (ui.inspectorPadding) ui.inspectorPadding.value = "";
    if (ui.inspectorGap) ui.inspectorGap.value = "";
  } else {
    const visibleBinding = documentValue.bindings.find((binding) => binding.nodeId === node.id && binding.property === "visible");
    ui.inspectorType.textContent = `${node.type} · ${node.id}`;
    if (!preservePending) {
      if (ui.inspectorAlign) ui.inspectorAlign.value = node.align || "";
      ui.inspectorPosition.value = layoutNode?.position || "";
      ui.inspectorSize.value = layoutNode?.size || "";
      ui.inspectorOffset.value = node.offset || "";
      ui.inspectorAnchor.value = node.anchor || "center";
      if (ui.inspectorZindex) ui.inspectorZindex.value = String(Number.isInteger(node.zindex) ? node.zindex : 1);
      ui.inspectorVisible.checked = visibleBinding ? documentValue.initialState[visibleBinding.key] === true : node.visible !== false;
      if (ui.inspectorTextSize) ui.inspectorTextSize.value = node.textSize === undefined ? "" : String(node.textSize);
      if (ui.inspectorFont) ui.inspectorFont.value = node.font || "";
      if (ui.inspectorStrokeThickness) ui.inspectorStrokeThickness.value = node.strokeThickness === undefined ? "" : String(node.strokeThickness);
      if (ui.inspectorCornerRadius) ui.inspectorCornerRadius.value = node.cornerRadius === undefined ? "" : String(node.cornerRadius);
      if (ui.inspectorTransparency) ui.inspectorTransparency.value = node.transparency === undefined ? "" : String(node.transparency);
      if (ui.inspectorPadding) ui.inspectorPadding.value = canLayout && node.padding !== undefined ? String(node.padding) : "";
      if (ui.inspectorGap) ui.inspectorGap.value = canLayout && node.gap !== undefined ? String(node.gap) : "";
    }
  }
  renderInspectorColorControls(documentValue, node);
  const rootId = documentValue?.root.id;
  if (ui.explorerSelection) ui.explorerSelection.textContent = selectedNodeIds.size ? `${selectedNodeIds.size} selected` : "No selection";
  if (ui.deleteNodeButton) ui.deleteNodeButton.disabled = !node || node.id === rootId;
  if (ui.editorLayerUp) ui.editorLayerUp.disabled = !node;
  if (ui.editorLayerDown) ui.editorLayerDown.disabled = !node;
  if (ui.inspectorUndo) ui.inspectorUndo.disabled = !node || (!historyState.available && !inspectorEdit) || (!historyState.canUndo && !inspectorEdit);
  updateRendererPopovers(documentValue);
  updateEditorSelection(documentValue);
}

function inlineTextNode(node) {
  return Boolean(node && ["label", "button", "input"].includes(node.type));
}

function syncCanvasTextEditor() {
  if (inlineEdit?.kind !== "text" || !inlineEdit.element) return;
  const element = nodeElements.get(inlineEdit.nodeId);
  const viewportRect = ui.previewViewport?.getBoundingClientRect();
  const rect = element?.getBoundingClientRect();
  if (!element || !viewportRect || !rect || !rect.width || !rect.height) {
    inlineEdit.element.hidden = true;
    return;
  }
  const style = getComputedStyle(element);
  Object.assign(inlineEdit.element.style, {
    left: `${Math.round(rect.left - viewportRect.left)}px`,
    top: `${Math.round(rect.top - viewportRect.top)}px`,
    width: `${Math.max(24, Math.round(rect.width))}px`,
    height: `${Math.max(24, Math.round(rect.height))}px`,
    fontFamily: style.fontFamily,
    fontSize: style.fontSize,
    fontWeight: style.fontWeight,
    lineHeight: style.lineHeight,
    textAlign: style.textAlign,
    color: style.color,
  });
  inlineEdit.element.hidden = false;
}

function removeCanvasTextEditor() {
  if (inlineEdit?.kind === "text") inlineEdit.element?.remove();
}

function parseInlineBoundValue(raw, currentValue) {
  if (typeof currentValue === "number" || typeof currentValue === "boolean") {
    return parseInteractionValue(raw, currentValue, "click", "set");
  }
  return String(raw ?? "");
}

async function commitCanvasTextEdit() {
  if (!inlineEdit || inlineEdit.kind !== "text" || inlineEdit.committing) return false;
  const edit = inlineEdit;
  const value = String(edit.element?.value ?? edit.value ?? "");
  edit.value = value;
  const documentValue = draftDocument ?? serverDocument;
  const next = cloneJson(documentValue);
  const node = documentRelations(next).nodes.get(edit.nodeId);
  if (!node) return false;
  const bindings = next.bindings.filter((entry) => entry.nodeId === edit.nodeId && (entry.property === "text" || entry.property === "value"));
  const boundValues = new Map();
  try {
    for (const binding of bindings) {
      boundValues.set(binding.key, parseInlineBoundValue(value, next.initialState[binding.key]));
    }
  } catch (error) {
    if (error instanceof Error) editorError(error.message);
    else editorError(String(error));
    edit.element?.focus();
    edit.element?.select();
    return false;
  }
  node.text = value;
  for (const binding of bindings) next.initialState[binding.key] = boundValues.get(binding.key);
  edit.committing = true;
  try {
    await commitEditorDocument(next, { success: "Text saved", historyLabel: "Edit node text", expectedRevision: edit.baseRevision });
    if (inlineEdit !== edit) return true;
    inlineEdit = null;
    edit.element?.remove();
    selectedNodeId = edit.nodeId;
    selectedNodeIds = new Set([edit.nodeId]);
    renderPreview();
    return true;
  } catch (error) {
    edit.committing = false;
    edit.value = value;
    if (edit.element) {
      edit.element.value = value;
      edit.element.hidden = false;
      edit.element.focus();
      edit.element.select();
    }
    if (error?.status !== 409) editorError(error instanceof Error ? error.message : String(error));
    return false;
  }
}

function startCanvasTextEdit(nodeId, event = null) {
  if (CAPTURE_MODE || previewMode !== "edit" || inlineEdit?.committing) return;
  if (guardInspectorEdit("editing node text") || hasLocalEdits("Apply or discard local edits before editing node text")) return;
  event?.preventDefault();
  event?.stopPropagation();
  if (inlineEdit) {
    if (inlineEdit.kind === "text" && inlineEdit.nodeId === nodeId) return inlineEdit.element?.focus();
    cancelInlineEdit();
  }
  const documentValue = draftDocument ?? serverDocument;
  const node = documentRelations(documentValue).nodes.get(nodeId);
  const element = nodeElements.get(nodeId);
  if (!inlineTextNode(node) || !element) return;
  const input = document.createElement("input");
  input.type = "text";
  input.className = "inline-node-text";
  input.dataset.inlineNodeText = nodeId;
  input.maxLength = 2000;
  const binding = documentValue.bindings.find((entry) => entry.nodeId === nodeId && (entry.property === "text" || entry.property === "value"));
  const seededValue = binding ? documentValue.initialState[binding.key] : node.text ?? "";
  input.value = String(seededValue ?? "");
  input.setAttribute("aria-label", `Edit text for ${nodeLabel(node)}`);
  inlineEdit = { kind: "text", nodeId, value: input.value, element: input, committing: false, baseRevision: serverRevision };
  input.addEventListener("pointerdown", (nextEvent) => { nextEvent.stopPropagation(); });
  input.addEventListener("click", (nextEvent) => { nextEvent.stopPropagation(); });
  input.addEventListener("input", () => { if (inlineEdit?.element === input) inlineEdit.value = input.value; });
  input.addEventListener("keydown", (nextEvent) => {
    if (nextEvent.key === "Enter" && !nextEvent.shiftKey) {
      nextEvent.preventDefault();
      nextEvent.stopPropagation();
      void commitCanvasTextEdit();
    } else if (nextEvent.key === "Escape") {
      nextEvent.preventDefault();
      nextEvent.stopPropagation();
      cancelInlineEdit();
    }
  });
  input.addEventListener("blur", () => { if (inlineEdit?.element === input) void commitCanvasTextEdit(); });
  ui.previewViewport.append(input);
  syncCanvasTextEditor();
  input.focus();
  input.select();
}

function clearPendingExplorerMove(message = "") {
  pendingExplorerMove = null;
  ui.explorerTree?.querySelectorAll(".dragging, .drop-target").forEach((button) => button.classList.remove("dragging", "drop-target"));
  if (message) setStatus(message, "error");
}

function explorerMoveRoot(documentValue, nodeId) {
  const placement = placementUnitFor(documentValue, nodeId);
  return placement?.wrapper && placement.child.id === nodeId ? placement.wrapper.id : nodeId;
}

function canExplorerMove(documentValue, nodeId, targetId) {
  if (!documentValue || !nodeId || !targetId) return false;
  if (isGeometryLocked(documentValue, nodeId) || isGeometryLocked(documentValue, targetId)) return false;
  const relations = documentRelations(documentValue);
  const rootId = explorerMoveRoot(documentValue, nodeId);
  const target = relations.nodes.get(targetId);
  if (!target || !isContainerNode(target) || rootId === documentValue.root.id || rootId === targetId) return false;
  if (isDescendantOf(relations, targetId, rootId)) return false;
  return relations.parents.get(rootId) !== targetId;
}

async function moveExplorerNode(nodeId, targetId) {
  if (hasLocalEdits("Apply or discard local edits before moving nodes")) return false;
  const documentValue = draftDocument ?? serverDocument;
  if (!canExplorerMove(documentValue, nodeId, targetId)) {
    clearPendingExplorerMove("Choose a different container for the move");
    return false;
  }
  const rootId = explorerMoveRoot(documentValue, nodeId);
  const relations = documentRelations(documentValue);
  const parentId = relations.parents.get(rootId);
  const parent = relations.nodes.get(parentId);
  const target = relations.nodes.get(targetId);
  if (!parent?.children || !target) return false;
  const next = cloneJson(documentValue);
  const nextRelations = documentRelations(next);
  const nextParent = nextRelations.nodes.get(parentId);
  const nextTarget = nextRelations.nodes.get(targetId);
  const moving = nextParent.children.find((child) => child.id === rootId);
  if (!moving) return false;
  if (manualPlacementContainer(documentValue, target) && nextTarget.manualLayout !== true) {
    snapshotContainerToManual(next, documentValue, targetId);
  }
  const placedTarget = documentRelations(next).nodes.get(targetId);
  nextParent.children = nextParent.children.filter((child) => child.id !== rootId);
  placedTarget.children = [...(placedTarget.children || []), moving];
  if (placedTarget.manualLayout === true) {
    const bounds = manualContainerBounds(documentValue, targetId);
    const sourceUnitNode = relations.nodes.get(rootId);
    const movingElement = nodeElements.get(isGeneratedLayoutSlot(sourceUnitNode) ? sourceUnitNode.children[0].id : rootId);
    const rect = movingElement?.getBoundingClientRect();
    const scale = bounds.scale;
    const sourceIsWrapper = isGeneratedLayoutSlot(sourceUnitNode);
    const childSize = sourceIsWrapper ? parseXY(moving.children?.[0]?.size) : null;
    const size = sourceIsWrapper
      ? [rect?.width ? rect.width / scale : childSize?.[0] || MIN_NODE_SIZE, rect?.height ? rect.height / scale : childSize?.[1] || MIN_NODE_SIZE]
      : (parseXY(moving.size) || [rect?.width ? rect.width / scale : MIN_NODE_SIZE, rect?.height ? rect.height / scale : MIN_NODE_SIZE]);
    const placement = sourceIsWrapper
      ? { container: placedTarget, unit: moving, child: moving.children[0], wrapper: moving }
      : placementUnitFor(next, rootId);
    if (!placement) return false;
    setPlacementUnitGeometry(placement, clampManualPlacement(placedTarget, bounds, manualPadding(next, placedTarget), manualPadding(next, placedTarget), size[0], size[1], next));
  }
  try {
    validateDocument(next);
    await commitEditorDocument(next, { success: "Node moved" });
    clearPendingExplorerMove();
    selectedNodeId = nodeId;
    selectedNodeIds = new Set([nodeId]);
    renderExplorer(serverDocument);
    return true;
  } catch (error) {
    clearPendingExplorerMove();
    if (error?.status !== 409) editorError(`Could not move node: ${error instanceof Error ? error.message : String(error)}`);
    return false;
  }
}

function previewCameraCenter() {
  const rect = ui.previewViewport?.getBoundingClientRect();
  if (!rect || !rect.width || !rect.height) return null;
  return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2, viewport: rect };
}

function visiblePreviewElement(nodeId, documentValue) {
  return nodeElements.get(nodeId)
    || (nodeId === documentValue?.root?.id ? (ui.rendererPanLayer || ui.previewRoot) : null);
}

function centerTryPanel(panelId) {
  if (previewMode !== "try" || !panelId) return false;
  const element = nodeElements.get(panelId);
  const viewport = ui.previewViewport?.getBoundingClientRect();
  const panel = element?.getBoundingClientRect();
  if (!element || !viewport || !panel || !panel.width || !panel.height) return false;
  const dx = viewport.left + viewport.width / 2 - (panel.left + panel.width / 2);
  const dy = viewport.top + viewport.height / 2 - (panel.top + panel.height / 2);
  if (Math.abs(dx) > 0.5 || Math.abs(dy) > 0.5) {
    previewPan = { x: previewPan.x + dx, y: previewPan.y + dy };
    applyPreviewPan();
  }
  return true;
}

function previewElementBounds(element) {
  const rect = element?.getBoundingClientRect();
  if (!rect || !rect.width || !rect.height) return null;
  const scale = Math.max(0.0001, fitScale);
  const border = elementBorderMetrics(element);
  return {
    left: rect.left + border.left * scale,
    top: rect.top + border.top * scale,
    width: Math.max(1, rect.width / scale - border.left - border.right),
    height: Math.max(1, rect.height / scale - border.top - border.bottom),
    scale,
    rect,
  };
}

function previewRectVisible(rect, viewport) {
  return Boolean(rect && viewport && rect.right > viewport.left && rect.left < viewport.right && rect.bottom > viewport.top && rect.top < viewport.bottom);
}

function addNodeCameraPlacement(nextDocument, sourceDocument, parent, node) {
  const center = previewCameraCenter();
  if (!center) throw new Error("The preview camera is not measurable yet");
  const sourceRelations = documentRelations(sourceDocument);
  const sourceParent = sourceRelations.nodes.get(parent.id) || parent;
  const parentIsScreenRoot = artificialScreenRoot(nextDocument) && parent.id === nextDocument.root.id;
  const parentIsNewScreenRoot = parentIsScreenRoot && !sourceRelations.nodes.has(parent.id);
  let bounds = null;
  const sourceElement = parentIsScreenRoot ? (ui.rendererPanLayer || ui.previewRoot) : visiblePreviewElement(sourceParent.id, sourceDocument);
  const sourceRect = sourceElement?.getBoundingClientRect();
  if (!sourceRect || !sourceRect.width || !sourceRect.height || (!parentIsScreenRoot && !previewRectVisible(sourceRect, center.viewport))) {
    throw new Error("The selected parent is outside the visible preview; pan it into view before adding a node");
  }
  if (parentIsNewScreenRoot) {
    bounds = previewElementBounds(sourceElement);
  } else if (sourceParent.manualLayout === true || isAutoLayoutContainer(sourceParent)) {
    bounds = manualContainerBounds(sourceDocument, sourceParent.id);
    if (sourceParent.manualLayout !== true) snapshotContainerToManual(nextDocument, sourceDocument, sourceParent.id);
  } else {
    bounds = previewElementBounds(sourceElement);
  }
  if (!bounds) throw new Error("The selected parent is not measurable yet");
  const size = parseXY(node.size) || [MIN_NODE_SIZE, MIN_NODE_SIZE];
  const desiredX = (center.x - bounds.left) / bounds.scale - size[0] / 2;
  const desiredY = (center.y - bounds.top) / bounds.scale - size[1] / 2;
  if (sourceParent.manualLayout === true || isAutoLayoutContainer(sourceParent) || (nextDocument === sourceDocument && isContainerNode(sourceParent) && sourceParent.manualLayout === true)) {
    const nextParent = documentRelations(nextDocument).nodes.get(sourceParent.id) || sourceParent;
    const placement = placementUnitFor(nextDocument, node.id);
    if (!placement) throw new Error("The new node has no editable placement in its parent");
    setPlacementUnitGeometry(placement, clampManualPlacement(nextParent, bounds, desiredX, desiredY, size[0], size[1], nextDocument));
  } else {
    node.position = `${Math.round(desiredX)},${Math.round(desiredY)}`;
  }
  return { clamped: desiredX < 0 || desiredY < 0 || desiredX + size[0] > bounds.width || desiredY + size[1] > bounds.height };
}

async function addPanel(type = ui.addNodeType?.value || "panel") {
  const shape = type.startsWith("shape:") ? type.slice(6) : null;
  if (shape) type = "panel";
  const allowedTypes = new Set(["panel", "button", "label", "icon"]);
  if (!allowedTypes.has(type)) type = "panel";
  const typeLabel = type[0].toUpperCase() + type.slice(1);
  if (guardInspectorEdit(`adding a ${typeLabel.toLowerCase()}`)) return;
  const documentValue = draftDocument ?? serverDocument;
  if (!documentValue) return editorError("Load a UiDocument before adding a node");
  const next = cloneJson(documentValue);
  let parent = documentRelations(next).nodes.get(selectedNodeId);
  if (!isContainerNode(parent)) parent = next.root;
  if (type === "panel" && parent === next.root && next.root.type === "panel" && !artificialScreenRoot(next)) {
    const child = next.root;
    const hasIgnoreInset = typeof child.ignoreInset === "boolean";
    const ignoreInset = child.ignoreInset;
    delete child.ignoreInset;
    next.root = {
      id: uniqueId(next, "hud-screen-root"),
      type: "panel",
      size: "fill",
      padding: 0,
      gap: 0,
      cornerRadius: 0,
      strokeThickness: 0,
      transparency: 1,
      shadow: false,
      ...(hasIgnoreInset ? { ignoreInset } : {}),
      children: [child],
    };
    parent = next.root;
  }
  if (!isContainerNode(parent)) return editorError("The selected node cannot contain children");
  const defaults = {
    panel: { type: "panel", name: "Panel", size: "260,160", padding: 0, gap: 8, children: [] },
    button: { type: "button", name: "Button", text: "Button", size: "160,40" },
    label: { type: "label", name: "Label", text: "Label", size: "160,28" },
    icon: { type: "icon", name: "Icon", size: "48,48" },
  };
  const node = { id: uniqueId(next, type), ...defaults[type] };
  if (shape) {
    Object.assign(node, { name: shape[0].toUpperCase() + shape.slice(1), size: "120,120", gradient: false, shadow: false, padding: 0, shape: { kind: shape, ...(shape === "polygon" ? { points: [[0, 0], [100, 0], [75, 100], [25, 100]] } : shape === "path" ? { path: "M 0 50 Q 50 0 100 50 Q 50 100 0 50 Z" } : {}) } });
  }
  parent.children = [...(parent.children || []), node];
  try {
    const placement = addNodeCameraPlacement(next, documentValue, parent, node);
    validateDocument(next);
    await commitEditorDocument(next, { success: `${typeLabel} added` });
    selectedNodeId = node.id;
    selectedNodeIds = new Set([node.id]);
    renderExplorer(serverDocument);
    if (placement.clamped) setStatus(`${typeLabel} added at the visible parent boundary`, "ok");
  } catch (error) {
    if (error instanceof Error && !ui.inspectorErrors.textContent) editorError(`Could not add ${typeLabel.toLowerCase()}: ${error.message}`);
  }
}

async function adjustSelectedLayer(delta) {
  if (guardInspectorEdit("changing layer order")) return false;
  const documentValue = draftDocument ?? serverDocument;
  const node = selectedNode(documentValue);
  if (!documentValue || !node) return false;
  const next = cloneJson(documentValue);
  const target = documentRelations(next).nodes.get(node.id);
  const current = Number.isInteger(target.zindex) ? target.zindex : 1;
  target.zindex = Math.max(0, Math.min(10000, current + (delta < 0 ? -1 : 1)));
  try {
    await commitEditorDocument(next, { success: `Layer ${target.zindex}`, historyLabel: "Change layer" });
    selectedNodeId = node.id;
    selectedNodeIds = new Set([node.id]);
    renderExplorer(serverDocument);
    return true;
  } catch (error) {
    if (error?.status !== 409) editorError(error instanceof Error ? error.message : String(error));
    return false;
  }
}

async function removeSelectedNode() {
  if (guardInspectorEdit("removing a node")) return;
  const documentValue = draftDocument ?? serverDocument;
  const node = selectedNode(documentValue);
  if (!documentValue || !node || node.id === documentValue.root.id) return;
  const placement = placementUnitFor(documentValue, node.id);
  const removalRoot = placement?.wrapper && placement.child.id === node.id ? placement.wrapper : node;
  const removed = new Set(descendantIds(documentValue, removalRoot.id));
  const relations = documentRelations(documentValue);
  const parent = relations.nodes.get(relations.parents.get(removalRoot.id));
  if (!parent?.children) return editorError("The selected node has no editable parent");
  const next = cloneJson(documentValue);
  const nextParent = documentRelations(next).nodes.get(parent.id);
  nextParent.children = nextParent.children.filter((child) => child.id !== removalRoot.id);
  if (next.positioning?.panelIds) {
    next.positioning.panelIds = next.positioning.panelIds.filter((panelId) => !removed.has(panelId));
    if(next.positioning.imports)next.positioning.imports=next.positioning.imports.filter(item=>!removed.has(item.rootId));
  }
  // Anything authored against the removed nodes goes with them; one undo brings the whole set back.
  const drops = { interactions: 0, bindings: 0, connections: 0 };
  for (const remaining of documentRelations(next).nodes.values()) if (remaining.animations) remaining.animations = remaining.animations.filter(clip => !clip.sourceId || !removed.has(clip.sourceId));
  next.interactions = next.interactions.filter((interaction) => {
    if (!removed.has(interaction.nodeId)) return true;
    drops.interactions++;
    return false;
  });
  next.bindings = next.bindings.filter((binding) => {
    if (!removed.has(binding.nodeId)) return true;
    drops.bindings++;
    return false;
  });
  if (Array.isArray(next.connections)) {
    next.connections = next.connections.filter((connection) => {
      if (!removed.has(connection.fromPanelId) && !removed.has(connection.toPanelId) && !removed.has(connection.triggerNodeId)) return true;
      drops.connections++;
      return false;
    });
  }
  const alsoRemoved = Object.entries(drops)
    .filter(([, count]) => count > 0)
    .map(([kind, count]) => `${count} ${count === 1 ? kind.slice(0, -1) : kind}`)
    .join(", ");
  try {
    validateDocument(next);
    await commitEditorDocument(next, {
      success: alsoRemoved ? `Node removed with ${alsoRemoved} — undo restores them` : "Node removed",
      historyLabel: "Remove node",
    });
    selectedNodeId = parent.id;
    selectedNodeIds = new Set([parent.id]);
    renderExplorer(serverDocument);
  } catch (error) {
    if (error instanceof Error && !ui.inspectorErrors.textContent) editorError(`Could not remove node: ${error.message}`);
  }
}

async function applyInspector({ autosave = false } = {}) {
  const editAtStart = inspectorEdit;
  const saveVersion = editAtStart?.version ?? 0;
  const documentValue = draftDocument ?? serverDocument;
  const node = selectedNode(documentValue);
  if (!documentValue || !node) return true;
  const next = cloneJson(documentValue);
  try {
    let target = documentRelations(next).nodes.get(node.id);
    effectsEditor.apply(target);
    const capabilities = appearanceCapabilities(target);
    const position = parseEditorPosition(ui.inspectorPosition.value, "position");
    const offset = parseEditorPosition(ui.inspectorOffset.value, "offset");
    const size = parseEditorSize(ui.inspectorSize.value);
    const authoredPlacement = placementUnitFor(documentValue, node.id)?.unit || node;
    if (isGeometryLocked(next, node.id) && (position !== parseEditorPosition(authoredPlacement.position, "position") || offset !== parseEditorPosition(node.offset, "offset") || size !== parseEditorSize(authoredPlacement.size) || ui.inspectorAnchor.value !== (node.anchor || "center"))) throw new Error("Unlock this node or its locked parent before changing geometry");
    const align = ALIGN_TYPES.has(target.type) ? String(ui.inspectorAlign?.value || "").trim() : "";
    const zindex = parseOptionalInspectorNumber(ui.inspectorZindex, "layer", 0, 10000);
    const textSize = capabilities.has("textSize") ? parseOptionalInspectorNumber(ui.inspectorTextSize, "text size", 1, 200) : null;
    const strokeThickness = capabilities.has("strokeThickness") ? parseOptionalInspectorNumber(ui.inspectorStrokeThickness, "stroke thickness", 0, 100) : null;
    const cornerRadius = capabilities.has("cornerRadius") ? parseOptionalInspectorNumber(ui.inspectorCornerRadius, "corner radius", 0, 1000) : null;
    const transparency = capabilities.has("transparency") ? parseOptionalInspectorNumber(ui.inspectorTransparency, "transparency", 0, 1) : null;
    const padding = isContainerNode(target) ? parseOptionalInspectorNumber(ui.inspectorPadding, "padding", 0, 1000) : null;
    const gap = isContainerNode(target) ? parseOptionalInspectorNumber(ui.inspectorGap, "gap", 0, 1000) : null;
    const font = capabilities.has("font") ? String(ui.inspectorFont?.value ?? "").trim() : "";
    if (font && !FONT_NAME_SET.has(font)) throw new Error("font must be one of the supported Roblox Enum.Font names");
    const colorValues = new Map();
    const touchedColors = new Set([...inspectorColorTouched, ...inspectorColorDrafts.keys()]);
    for (const colorTarget of touchedColors) {
      if (!capabilities.has(colorTarget) || colorTarget === "gradient" || colorTarget.startsWith("gradient:")) continue;
      if (inspectorColorDrafts.has(colorTarget)) {
        const draft = inspectorColorDrafts.get(colorTarget);
        colorValues.set(colorTarget, Array.isArray(draft) ? [...draft] : null);
      } else if (colorTarget === inspectorColorTarget) colorValues.set(colorTarget, hexToRgb(ui.inspectorColorValue?.value));
    }
    const unitBefore = placementUnitFor(documentValue, node.id);
    const layoutChanged = isContainerNode(target)
      && (padding === null ? target.padding !== undefined : padding !== target.padding);
    const needsManualPlacement = Boolean(unitBefore && inspectorGeometryChanged(documentValue, node, position, size));
    const conversionContainer = layoutChanged && manualContainerEligible(documentValue, target, padding === null ? undefined : padding)
      ? target
      : needsManualPlacement && unitBefore && manualPlacementContainer(documentValue, unitBefore.container) ? unitBefore.container : null;
    if (conversionContainer) {
      snapshotContainerToManual(next, documentValue, conversionContainer.id);
      target = documentRelations(next).nodes.get(node.id);
    }
    const unit = placementUnitFor(next, node.id);
    const manualUnit = unit && (manualPlacementContainer(documentValue, unit.container) || unit.wrapper);
    if (manualUnit && needsManualPlacement) {
      const placement = ensureManualPlacement(next, documentValue, node.id);
      const bounds = manualContainerBounds(documentValue, placement.container.id);
      const currentPosition = parseXY(placement.unit.position);
      const currentSize = parseXY(placement.unit.size);
      const requestedPosition = position ? parseXY(position) : currentPosition;
      const requestedSize = size ? parseXY(size) : currentSize;
      if (!requestedPosition || !requestedSize || !requestedSize.every((entry) => Number.isFinite(entry) && entry > 0)) {
        throw new Error("manual-layout nodes require numeric position and size values");
      }
      setPlacementUnitGeometry(placement, clampManualPlacement(placement.container, bounds, requestedPosition[0], requestedPosition[1], requestedSize[0], requestedSize[1], next));
      delete target.offset;
    } else {
      if (position) target.position = position;
      else delete target.position;
      if (offset) target.offset = offset;
      else delete target.offset;
      if (size) target.size = size;
      else delete target.size;
    }
    if (ALIGN_TYPES.has(target.type)) {
      if (align) target.align = align;
      else delete target.align;
    }
    target.anchor = ui.inspectorAnchor.value;
    if (zindex === null) delete target.zindex;
    else {
      if (!Number.isInteger(zindex)) throw new Error("layer must be a whole number between 0 and 10000");
      target.zindex = zindex;
    }
    target.visible = ui.inspectorVisible.checked;
    if (isContainerNode(target)) {
      if (padding === null) delete target.padding;
      else target.padding = padding;
      if (gap === null) delete target.gap;
      else target.gap = gap;
      if (target.manualLayout === true) clampManualContainerChildren(next, target.id);
    }
    if (capabilities.has("textSize")) {
      if (textSize === null) delete target.textSize;
      else target.textSize = textSize;
    }
    if (capabilities.has("font")) {
      if (font) target.font = font;
      else delete target.font;
    }
    if (capabilities.has("strokeThickness")) {
      if (strokeThickness === null) delete target.strokeThickness;
      else target.strokeThickness = strokeThickness;
    }
    if (capabilities.has("cornerRadius")) {
      if (cornerRadius === null) delete target.cornerRadius;
      else target.cornerRadius = cornerRadius;
    }
    if (capabilities.has("transparency")) {
      if (transparency === null) delete target.transparency;
      else target.transparency = transparency;
    }
    for (const [colorTarget, value] of colorValues) {
      if (value === null) delete target[colorTarget];
      else target[colorTarget] = [...value];
    }
    if (capabilities.has("gradient") && inspectorGradientDraftSet) {
      const mode = ui.inspectorGradientMode?.value || "theme";
      if (mode === "theme") delete target.gradient;
      else if (mode === "solid") target.gradient = false;
      else {
        const draft = inspectorGradientDraft && inspectorGradientDraft !== false ? cloneJson(inspectorGradientDraft) : themeGradientSpec(resolveTheme(documentValue.theme));
        const rotation = parseOptionalInspectorNumber(ui.inspectorGradientRotation, "gradient rotation", 0, 360);
        target.gradient = { colors: [ [...draft.colors[0]], [...draft.colors[1]] ], rotation: rotation === null ? Number(draft.rotation) || 0 : rotation };
      }
    }
    const visibleBinding = next.bindings.find((binding) => binding.nodeId === target.id && binding.property === "visible");
    if (visibleBinding) next.initialState[visibleBinding.key] = ui.inspectorVisible.checked;
    validateDocument(next);
    if (editAtStart?.baseDocument && jsonKey(next) === jsonKey(editAtStart.baseDocument)) {
      inspectorEdit = null;
      draftDocument = null;
      documentDirty = false;
      documentBaseRevision = null;
      renderPreview();
      return true;
    }
    const expectedRevision = editAtStart?.nodeId === node.id ? editAtStart.baseRevision : documentBaseRevision ?? serverRevision;
    const commitPromise = commitEditorDocument(next, {
      expectedRevision,
      success: "Inspector updated",
      historyLabel: "Inspector updated",
    });
    const saved = (async () => {
      try {
        await commitPromise;
        if (inspectorEdit !== editAtStart) return true;
        if (editAtStart && editAtStart.version !== saveVersion) {
          inspectorEdit = {
            nodeId: editAtStart.nodeId,
            baseRevision: serverRevision,
            baseDocument: cloneJson(serverDocument),
            version: editAtStart.version,
          };
          draftDocument = cloneJson(serverDocument);
          documentBaseRevision = serverRevision;
          documentDirty = true;
          ui.documentErrors.textContent = "";
          return true;
        }
        inspectorEdit = null;
        renderInspector(serverDocument);
        return true;
      } catch (error) {
        if (error?.status !== 409) editorError(error instanceof Error ? error.message : String(error));
        return false;
      } finally {
        if (inspectorSaveInFlight?.promise === saved) inspectorSaveInFlight = null;
        renderHistory();
      }
    })();
    inspectorSaveInFlight = { promise: saved, edit: editAtStart, version: saveVersion };
    return await saved;
  } catch (error) {
    if (error?.status !== 409) editorError(error instanceof Error ? error.message : String(error));
    return false;
  }
}

function descendantTriggers(documentValue, panelId) {
  const relations = documentRelations(documentValue);
  return [...relations.nodes.values()].filter((node) => (node.type === "button" || (node.type === "icon" && node.button === true)) && isDescendantOf(relations, node.id, panelId));
}

function panelAncestorId(documentValue, nodeId) {
  const relations = documentRelations(documentValue);
  let current = relations.parents.get(nodeId);
  while (current) {
    const node = relations.nodes.get(current);
    if (node?.type === "panel") return current;
    current = relations.parents.get(current);
  }
  return null;
}

function setConnectionError(message) {
  if (ui.connectionErrors) ui.connectionErrors.textContent = message || "";
  if (message) setStatus(message, "error");
}

function clearConnectionError() {
  if (ui.connectionErrors) ui.connectionErrors.textContent = "";
}

function updateConnectionTriggerOptions(documentValue) {
  if (!ui.connectionTrigger) return;
  const current = connectionDraft.triggerNodeId;
  ui.connectionTrigger.replaceChildren();
  const triggers = connectionDraft.fromPanelId ? descendantTriggers(documentValue, connectionDraft.fromPanelId) : [];
  for (const node of triggers) {
    const option = document.createElement("option");
    option.value = node.id;
    option.textContent = `${triggerLabel(node)} (${node.id})`;
    ui.connectionTrigger.append(option);
  }
  if (triggers.some((node) => node.id === current)) ui.connectionTrigger.value = current;
  else if (triggers.length) {
    connectionDraft.triggerNodeId = triggers[0].id;
    ui.connectionTrigger.value = triggers[0].id;
  } else connectionDraft.triggerNodeId = "";
}

function populateConnectionSelects(documentValue) {
  if (!ui.connectionSource || !ui.connectionTarget) return;
  const panels = graphPanels(documentValue);
  const fill = (select, values, placeholder) => {
    const current = select.value;
    select.replaceChildren();
    const empty = document.createElement("option");
    empty.value = "";
    empty.textContent = placeholder;
    select.append(empty);
    for (const node of values) {
      const option = document.createElement("option");
      option.value = node.id;
      option.textContent = `${nodeLabel(node)} (${node.id})`;
      select.append(option);
    }
    if ([...select.options].some((option) => option.value === current)) select.value = current;
  };
  fill(ui.connectionSource, panels, "Choose source panel");
  fill(ui.connectionTarget, panels.filter((node) => node.id !== connectionDraft.fromPanelId), "Choose destination panel");
  ui.connectionSource.value = connectionDraft.fromPanelId;
  ui.connectionTarget.value = connectionDraft.toPanelId;
  updateConnectionTriggerOptions(documentValue);
  if (ui.connectionHideStarting) ui.connectionHideStarting.checked = connectionDraft.hideStartingPanel === true;
  if (ui.connectionSaveButton) ui.connectionSaveButton.textContent = editingConnectionId ? "Update connection" : "Create connection";
  if (ui.connectionDeleteButton) ui.connectionDeleteButton.disabled = !editingConnectionId;
}

function setConnectionLinking(active) {
  document.documentElement.classList.toggle("connection-linking", active);
  ui.previewViewport?.classList.toggle("connection-linking", active);
}

function cancelConnectionLink() {
  if (!connectionLink) return;
  connectionLink = null;
  setConnectionLinking(false);
  clearConnectionError();
  renderConnectionWires(renderSourceDocument());
}

function beginConnectionLink(panelId) {
  if (guardInspectorEdit("starting a connection")) return;
  const documentValue = draftDocument ?? serverDocument;
  const panel = graphPanels(documentValue).find((candidate) => candidate.id === panelId);
  if (!panel) return;
  if (interactionDraft) closeInteractionEditor();
  const trigger = descendantTriggers(documentValue, panelId)[0];
  if (!trigger) {
    connectionLink = null;
    setConnectionLinking(false);
    setConnectionError("This panel has no descendant trigger button. Add a button or button icon before linking.");
    return;
  }
  resetConnectionSelection();
  connectionBaseRevision = documentBaseRevision ?? serverRevision;
  selectedNodeId = null;
  selectedNodeIds = new Set();
  connectionLink = { fromPanelId: panelId, triggerNodeId: trigger.id };
  connectionDraft = { fromPanelId: panelId, toPanelId: "", triggerNodeId: trigger.id, hideStartingPanel: false };
  setConnectionLinking(true);
  clearConnectionError();
  renderConnections(documentValue);
  setStatus(`Linking from ${nodeLabel(panel)}. Choose another panel port.`, "ok");
}

async function completeConnectionLink(panelId) {
  if (!connectionLink) return;
  const current = connectionLink;
  const documentValue = draftDocument ?? serverDocument;
  if (!documentValue || panelId === current.fromPanelId) {
    setConnectionError("Choose a port on another panel to create the connection.");
    return;
  }
  const target = graphPanels(documentValue).find((panel) => panel.id === panelId);
  const trigger = descendantTriggers(documentValue, current.fromPanelId).find((node) => node.id === current.triggerNodeId);
  if (!target || !trigger) {
    setConnectionError("The selected target is not a valid panel for this connection.");
    return;
  }
  const next = cloneJson(documentValue);
  next.connections = Array.isArray(next.connections) ? next.connections : [];
  const connection = {
    id: uniqueConnectionId(next),
    fromPanelId: current.fromPanelId,
    toPanelId: target.id,
    triggerNodeId: trigger.id,
    hideStartingPanel: false,
  };
  next.connections.push(connection);
  connectionLink = null;
  setConnectionLinking(false);
  try {
    validateDocument(next);
    await commitEditorDocument(next, {
      expectedRevision: connectionBaseRevision ?? documentBaseRevision ?? serverRevision,
      success: "Connection created",
    });
    editingConnectionId = connection.id;
    connectionDraft = { fromPanelId: connection.fromPanelId, toPanelId: connection.toPanelId, triggerNodeId: connection.triggerNodeId, hideStartingPanel: false };
    connectionBaseRevision = null;
    renderConnections(serverDocument);
  } catch (error) {
    setConnectionError(error instanceof Error ? error.message : String(error));
    renderConnections(draftDocument ?? serverDocument);
  }
}

function selectConnection(connectionId) {
  if (guardInspectorEdit("editing connections")) return;
  if (interactionDraft) closeInteractionEditor();
  const documentValue = draftDocument ?? serverDocument;
  const connection = documentValue?.connections?.find((item) => item.id === connectionId);
  if (!connection) return;
  editingConnectionId = connection.id;
  connectionBaseRevision = documentBaseRevision ?? serverRevision;
  connectionDraft = { fromPanelId: connection.fromPanelId, toPanelId: connection.toPanelId, triggerNodeId: connection.triggerNodeId, hideStartingPanel: connection.hideStartingPanel };
  connectionLink = null;
  setConnectionLinking(false);
  selectedNodeId = null;
  selectedNodeIds = new Set();
  renderConnections(documentValue);
  updateRendererPopovers(documentValue);
}

function renderConnectionWires(documentValue) {
  if (connectionWiresFrame) { cancelAnimationFrame(connectionWiresFrame); connectionWiresFrame = 0; }
  if (!ui.connectionWires || !ui.connectionCanvas) return;
  if (!CONNECTIONS_MODE || CAPTURE_MODE || previewMode !== "edit" || !documentValue) {
    ui.connectionWires.replaceChildren();
    return;
  }
  const draw = () => {
    const canvasRect = ui.connectionCanvas.getBoundingClientRect();
    const width = Math.max(1, canvasRect.width);
    const height = Math.max(1, canvasRect.height);
    ui.connectionWires.setAttribute("viewBox", `0 0 ${width} ${height}`);
    ui.connectionWires.replaceChildren();
    const endpointVisible = (element, rect) => Boolean(element && rect.width > 0 && rect.height > 0 && (previewMode === "edit" || !element.hidden));

    const defs = document.createElementNS("http://www.w3.org/2000/svg", "defs");
    for (const [id, fill] of [["connection-arrow", "context-stroke"], ["connection-arrow-selected", "#ffd84d"]]) {
      const marker = document.createElementNS("http://www.w3.org/2000/svg", "marker");
      marker.id = id;
      marker.setAttribute("viewBox", "0 0 10 10");
      marker.setAttribute("refX", "8");
      marker.setAttribute("refY", "5");
      marker.setAttribute("markerWidth", "6");
      marker.setAttribute("markerHeight", "6");
      marker.setAttribute("orient", "auto-start-reverse");
      const arrow = document.createElementNS("http://www.w3.org/2000/svg", "path");
      arrow.setAttribute("d", "M 0 0 L 10 5 L 0 10 z");
      arrow.setAttribute("fill", fill);
      marker.append(arrow);
      defs.append(marker);
    }
    ui.connectionWires.append(defs);

    const addHandle = (panel, rect, side) => {
      const handle = document.createElementNS("http://www.w3.org/2000/svg", "circle");
      handle.classList.add("connection-handle", "connection-port", `connection-handle-${side}`);
      handle.dataset.panelNodeId = panel.id;
      handle.dataset.panelId = panel.id;
      handle.dataset.connectionHandle = side;
      handle.dataset.connectionPort = side;
      handle.setAttribute("cx", String((side === "source" ? rect.right : rect.left) - canvasRect.left));
      handle.setAttribute("cy", String(rect.top + rect.height / 2 - canvasRect.top));
      handle.setAttribute("r", "6");
      handle.tabIndex = 0;
      handle.setAttribute("role", "button");
      handle.setAttribute("aria-label", `${side} handle for ${nodeLabel(panel)}`);
      const selectedConnection = documentValue.connections?.find((connection) => connection.id === editingConnectionId);
      const selected = connectionLink
        ? connectionLink.fromPanelId === panel.id && side === "source"
        : Boolean(selectedConnection && ((side === "source" && selectedConnection.fromPanelId === panel.id) || (side === "target" && selectedConnection.toPanelId === panel.id)));
      handle.classList.toggle("selected", selected);
      handle.setAttribute("aria-pressed", String(selected));
      handle.setAttribute("aria-selected", String(selected));
      const activateHandle = (event) => {
        if (event.type === "keydown" && event.key !== "Enter" && event.key !== " ") return;
        event.preventDefault();
        event.stopPropagation();
        if (connectionLink) void completeConnectionLink(panel.id);
        else if (side === "source") beginConnectionLink(panel.id);
      };
      handle.addEventListener("click", activateHandle);
      handle.addEventListener("keydown", activateHandle);
      ui.connectionWires.append(handle);
    };

    const connections = (documentValue?.connections || []).filter((connection) => !hiddenWireKeys.has(explorerWireKey(documentValue, "connection", connection)));
    const sourceFanoutCounts = new Map();
    for (const connection of connections) sourceFanoutCounts.set(connection.fromPanelId, (sourceFanoutCounts.get(connection.fromPanelId) || 0) + 1);
    const sourceFanoutIndexes = new Map();
    for (const connection of connections) {
      const siblingCount = sourceFanoutCounts.get(connection.fromPanelId) || 1;
      const siblingIndex = sourceFanoutIndexes.get(connection.fromPanelId) || 0;
      sourceFanoutIndexes.set(connection.fromPanelId, siblingIndex + 1);
      const from = nodeElements.get(connection.fromPanelId);
      const to = nodeElements.get(connection.toPanelId);
      if (!from || !to) continue;
      const fromRect = from.getBoundingClientRect();
      const toRect = to.getBoundingClientRect();
      if (!endpointVisible(from, fromRect) || !endpointVisible(to, toRect)) continue;
      const x1 = fromRect.right - canvasRect.left;
      const y1 = fromRect.top + fromRect.height / 2 - canvasRect.top;
      const x2 = toRect.left - canvasRect.left;
      const y2 = toRect.top + toRect.height / 2 - canvasRect.top;
      const laneOffset = (siblingIndex - (siblingCount - 1) / 2) * 36;
      const controlY = (y1 + y2) / 2 + laneOffset;
      const backward = x2 < x1;
      const curve = Math.max(36, Math.abs(x2 - x1) * 0.45);
      const backwardBend = 72;
      const pathData = `M ${x1} ${y1} C ${x1 + curve} ${backward ? controlY - backwardBend : controlY}, ${x2 - curve} ${backward ? controlY - backwardBend : controlY}, ${x2} ${y2}`;
      const selectWire = (event) => {
        if (event.type === "keydown" && event.key !== "Enter" && event.key !== " ") return;
        event.preventDefault();
        event.stopPropagation();
        selectConnection(connection.id);
      };
      const hit = document.createElementNS("http://www.w3.org/2000/svg", "path");
      hit.classList.add("connection-wire-hit");
      hit.dataset.connectionId = connection.id;
      hit.setAttribute("d", pathData);
      hit.tabIndex = 0;
      hit.setAttribute("role", "button");
      hit.setAttribute("aria-label", `${connection.fromPanelId} to ${connection.toPanelId}`);
      hit.addEventListener("click", selectWire);
      hit.addEventListener("keydown", selectWire);
      const line = document.createElementNS("http://www.w3.org/2000/svg", "path");
      line.classList.add("connection-wire");
      const selected = editingConnectionId === connection.id;
      if (selected) line.classList.add("selected");
      line.dataset.connectionId = connection.id;
      line.setAttribute("d", pathData);
      line.setAttribute("marker-end", `url(#${selected ? "connection-arrow-selected" : "connection-arrow"})`);
      line.setAttribute("aria-hidden", "true");
      ui.connectionWires.append(hit, line);
    }

    for (const panel of graphPanels(documentValue)) {
      const element = nodeElements.get(panel.id);
      if (!element) continue;
      const rect = element.getBoundingClientRect();
      if (!endpointVisible(element, rect)) continue;
      element.dataset.panelNodeId = panel.id;
      element.classList.add("connection-rendered-panel");
      addHandle(panel, rect, "source");
      addHandle(panel, rect, "target");
    }
    connectionWiresFrame = 0;
  };
  connectionWiresFrame = requestAnimationFrame(draw);
}

function renderConnections(documentValue) {
  populateConnectionSelects(documentValue);
  renderConnectionWires(documentValue);
  renderInteractionWires(documentValue);
  populateInteractionEditor();
  renderInspector(documentValue);
  updateRendererPopovers(documentValue);
}

async function saveConnection(event) {
  event.preventDefault();
  if (guardInspectorEdit("editing connections")) return;
  clearConnectionError();
  const documentValue = draftDocument ?? serverDocument;
  const fromPanelId = ui.connectionSource.value;
  const toPanelId = ui.connectionTarget.value;
  const triggerNodeId = ui.connectionTrigger.value;
  if (!documentValue || !fromPanelId || !toPanelId || !triggerNodeId) return setConnectionError("Choose a source, destination, and descendant trigger button");
  const next = cloneJson(documentValue);
  next.connections = Array.isArray(next.connections) ? next.connections : [];
  const connection = { id: editingConnectionId || uniqueConnectionId(next), fromPanelId, toPanelId, triggerNodeId, hideStartingPanel: ui.connectionHideStarting.checked };
  const existingIndex = next.connections.findIndex((item) => item.id === connection.id);
  if (existingIndex >= 0) next.connections[existingIndex] = connection;
  else next.connections.push(connection);
  try {
    validateDocument(next);
    await commitEditorDocument(next, {
      button: ui.connectionSaveButton,
      expectedRevision: connectionBaseRevision ?? documentBaseRevision ?? serverRevision,
      success: existingIndex >= 0 ? "Connection updated" : "Connection created",
    });
    editingConnectionId = connection.id;
    connectionDraft = { fromPanelId, toPanelId, triggerNodeId, hideStartingPanel: connection.hideStartingPanel };
    connectionBaseRevision = null;
    renderConnections(serverDocument);
  } catch (error) {
    setConnectionError(error instanceof Error ? error.message : String(error));
  }
}

async function deleteConnection() {
  if (!editingConnectionId) return;
  if (guardInspectorEdit("editing connections")) return;
  const documentValue = draftDocument ?? serverDocument;
  const next = cloneJson(documentValue);
  next.connections = (next.connections || []).filter((connection) => connection.id !== editingConnectionId);
  try {
    validateDocument(next);
    await commitEditorDocument(next, {
      button: ui.connectionDeleteButton,
      expectedRevision: connectionBaseRevision ?? documentBaseRevision ?? serverRevision,
      success: "Connection deleted",
    });
    editingConnectionId = null;
    connectionBaseRevision = null;
    connectionDraft = { fromPanelId: "", toPanelId: "", triggerNodeId: "", hideStartingPanel: false };
    renderConnections(serverDocument);
  } catch (error) {
    setConnectionError(error instanceof Error ? error.message : String(error));
  }
}

function resetConnectionSelection() {
  editingConnectionId = null;
  connectionBaseRevision = null;
  connectionDraft = { fromPanelId: "", toPanelId: "", triggerNodeId: "", hideStartingPanel: false };
}

function interactionSourceNodes(documentValue) {
  const relations = documentRelations(documentValue);
  return [...relations.nodes.values()].filter((node) => node.type === "button" || node.type === "input" || (node.type === "icon" && node.button === true));
}

function interactionTargetProperties(node) {
  // A panel is a navigation surface, not an interaction endpoint. Keeping its
  // only affordance as a connection handle prevents panel cards from growing a
  // second, ambiguous authoring port; content inside the panel remains targetable.
  if (!node || node.type === "panel") return [];
  const properties = ["visible"];
  if (node.type === "label" || node.type === "button") properties.unshift("text");
  if (node.type === "bar" || node.type === "input") properties.push("value");
  return properties;
}

function interactionStateDefault(node, property) {
  if (property === "visible") return node?.visible !== false;
  if (property === "value") return node?.type === "bar" ? Math.max(0, Math.min(1, Number(node.value) || 0)) : String(node?.text || "");
  return String(node?.text || "");
}

function interactionBinding(documentValue, nodeId, property) {
  return documentValue?.bindings?.find((binding) => binding.nodeId === nodeId && binding.property === property) || null;
}

function interactionValueType(documentValue, node, property) {
  const binding = interactionBinding(documentValue, node?.id, property);
  if (binding && Object.prototype.hasOwnProperty.call(documentValue.initialState, binding.key)) return typeof documentValue.initialState[binding.key];
  return typeof interactionStateDefault(node, property);
}

function interactionOperations(documentValue, node, property, eventName) {
  const type = interactionValueType(documentValue, node, property);
  const operations = ["set"];
  if (type === "number") operations.push("increment");
  if (type === "boolean") operations.push("toggle");
  return eventName === "input" && type === "string" ? operations : operations;
}

function interactionRecords(documentValue) {
  if (!documentValue) return [];
  try {
    return listElementActionLinks(documentValue).map((link) => {
      const interactionIndex = documentValue.interactions.findIndex((entry) => entry.nodeId === link.sourceId && entry.event === link.event);
      const action = interactionIndex >= 0 ? documentValue.interactions[interactionIndex]?.actions?.[link.actionIndex] : null;
      const bindingIndex = documentValue.bindings.findIndex((entry) => entry.nodeId === link.targetId && entry.property === link.property && entry.key === link.key);
      return { ...link, action, interactionIndex, bindingIndex };
    });
  } catch {
    return [];
  }
}

function interactionRecordMatches(left, right) {
  return Boolean(left && right && left.sourceId === right.sourceId && left.event === right.event && left.actionIndex === right.actionIndex && left.interactionIndex === right.interactionIndex);
}

function setInteractionError(message) {
  if (ui.interactionErrors) ui.interactionErrors.textContent = message || "";
  if (message) setStatus(message, "error");
}

function clearInteractionError() {
  if (ui.interactionErrors) ui.interactionErrors.textContent = "";
}

function interactionSourceLabel(documentValue, node) {
  const eventName = node?.type === "input" ? "input" : "click";
  const panelId = panelAncestorId(documentValue, node?.id);
  const panel = panelId ? documentRelations(documentValue).nodes.get(panelId) : null;
  return `${nodeLabel(node)} (${eventName}${panel ? ` · ${nodeLabel(panel)} panel` : ""})`;
}

function populateInteractionEditor() {
  const draft = interactionDraft;
  if (!ui.interactionEditor) return;
  const visible = Boolean(draft && previewMode === "edit" && !CAPTURE_MODE);
  ui.interactionEditor.hidden = !visible;
  if (!visible) return;
  const documentValue = draftDocument ?? serverDocument;
  const relations = documentRelations(documentValue);
  const sources = interactionSourceNodes(documentValue);
  const sourceSelect = ui.interactionSource;
  if (sourceSelect) {
    const current = draft.sourceId;
    sourceSelect.replaceChildren();
    for (const node of sources) {
      const option = document.createElement("option");
      option.value = node.id;
      option.textContent = interactionSourceLabel(documentValue, node);
      sourceSelect.append(option);
    }
    if (sources.some((node) => node.id === current)) sourceSelect.value = current;
    else if (sources.length) { sourceSelect.value = sources[0].id; draft.sourceId = sources[0].id; draft.event = sources[0].type === "input" ? "input" : "click"; }
  }
  const targetSelect = ui.interactionTarget;
  if (targetSelect) {
    const current = draft.targetId;
    targetSelect.replaceChildren();
    const targets = [...relations.nodes.values()].filter((node) => !isArtificialScreenRootNode(documentValue, node) && interactionTargetProperties(node).length);
    const empty = document.createElement("option");
    empty.value = "";
    empty.textContent = "Choose target node";
    targetSelect.append(empty);
    for (const node of targets) {
      const option = document.createElement("option");
      option.value = node.id;
      const panelId = panelAncestorId(documentValue, node.id);
      const panel = panelId ? relations.nodes.get(panelId) : null;
      option.textContent = `${nodeLabel(node)} (${node.type}${panel ? ` · ${nodeLabel(panel)} panel` : ""})`;
      targetSelect.append(option);
    }
    if (targets.some((node) => node.id === current)) targetSelect.value = current;
  }
  const target = relations.nodes.get(draft.targetId);
  const properties = interactionTargetProperties(target);
  if (ui.interactionProperty) {
    const current = draft.property;
    ui.interactionProperty.replaceChildren();
    for (const property of properties) {
      const option = document.createElement("option");
      option.value = property;
      option.textContent = property[0].toUpperCase() + property.slice(1);
      ui.interactionProperty.append(option);
    }
    draft.property = properties.includes(current) ? current : properties[0] || "visible";
    ui.interactionProperty.value = draft.property;
    ui.interactionProperty.disabled = !target;
  }
  const operations = interactionOperations(documentValue, target, draft.property, draft.event);
  if (ui.interactionOperation) {
    const current = draft.operation;
    ui.interactionOperation.replaceChildren();
    for (const operation of operations) {
      const option = document.createElement("option");
      option.value = operation;
      option.textContent = operation[0].toUpperCase() + operation.slice(1);
      ui.interactionOperation.append(option);
    }
    draft.operation = operations.includes(current) ? current : operations[0] || "set";
    ui.interactionOperation.value = draft.operation;
    ui.interactionOperation.disabled = !target;
  }
  if (ui.interactionValue) {
    ui.interactionValue.value = draft.value ?? "";
    ui.interactionValue.disabled = !target || draft.operation === "toggle";
    ui.interactionValue.placeholder = draft.event === "input" ? "State value or $input" : "State value";
  }
  const binding = target ? interactionBinding(documentValue, target.id, draft.property) : null;
  if (ui.interactionKey) ui.interactionKey.textContent = binding ? `State key: ${binding.key}` : target ? "A state key will be created on save." : "Choose a target to create a state binding.";
  if (ui.interactionDelete) ui.interactionDelete.disabled = draft.actionIndex === null || draft.actionIndex === undefined;
}

function openInteractionEditor({ sourceId = "", targetId = "", property = "", operation = "set", value = "", action = null, actionIndex = null, interactionIndex = null, event = "click" } = {}) {
  const documentValue = draftDocument ?? serverDocument;
  if (!documentValue || CAPTURE_MODE || previewMode !== "edit") return;
  if (connectionLink) cancelConnectionLink();
  if (editingConnectionId) {
    resetConnectionSelection();
    renderConnectionWires(documentValue);
  }
  const source = documentRelations(documentValue).nodes.get(sourceId);
  const target = documentRelations(documentValue).nodes.get(targetId);
  const sourceEvent = source?.type === "input" ? "input" : event === "input" ? "input" : "click";
  operation = action?.type || operation;
  if (value === "" && action?.value !== undefined) value = String(action.value);
  const targetProperty = property || interactionTargetProperties(target)[0] || "visible";
  const binding = target ? interactionBinding(documentValue, target.id, targetProperty) : null;
  let draftValue = value;
  if (draftValue === "" && actionIndex !== null && interactionIndex !== null) {
    const action = documentValue.interactions[interactionIndex]?.actions?.[actionIndex];
    if (action?.value !== undefined) draftValue = String(action.value);
    else if (action?.type === "increment") draftValue = "1";
  }
  interactionDraft = { sourceId, targetId, property: targetProperty, operation, value: draftValue, actionIndex, interactionIndex, event: sourceEvent };
  clearInteractionError();
  populateInteractionEditor();
  updateRendererPopovers(documentValue);
  renderInteractionWires(documentValue);
}

function closeInteractionEditor() {
  interactionDraft = null;
  clearInteractionError();
  if (ui.interactionEditor) ui.interactionEditor.hidden = true;
  updateRendererPopovers(renderSourceDocument());
  renderInteractionWires(renderSourceDocument());
}

function parseInteractionValue(raw, currentValue, eventName, operation) {
  const value = String(raw ?? "").trim();
  if (operation === "toggle") return undefined;
  if (value === "$input") {
    if (eventName !== "input" || typeof currentValue !== "string") throw new Error("$input requires an input source and string state");
    return "$input";
  }
  if (typeof currentValue === "number") {
    const number = Number(value);
    if (!Number.isFinite(number)) throw new Error("Value must be a finite number");
    return number;
  }
  if (typeof currentValue === "boolean") {
    if (value !== "true" && value !== "false") throw new Error("Value must be true or false");
    return value === "true";
  }
  return value;
}

async function saveInteraction(event) {
  event?.preventDefault();
  if (!interactionDraft) return false;
  if (guardInspectorEdit("editing interactions") || hasLocalEdits("Apply or discard local edits before editing interactions")) return false;
  clearInteractionError();
  const documentValue = draftDocument ?? serverDocument;
  const sourceId = ui.interactionSource?.value || interactionDraft.sourceId;
  const targetId = ui.interactionTarget?.value || interactionDraft.targetId;
  const property = ui.interactionProperty?.value || interactionDraft.property;
  const operation = ui.interactionOperation?.value || interactionDraft.operation;
  const valueText = ui.interactionValue?.value ?? interactionDraft.value ?? "";
  const relations = documentRelations(documentValue);
  const source = relations.nodes.get(sourceId);
  const target = relations.nodes.get(targetId);
  const eventName = source?.type === "input" ? "input" : "click";
  if (!source || !interactionSourceNodes(documentValue).some((node) => node.id === sourceId)) return setInteractionError("Choose a button, button icon, or input source");
  if (!target || !interactionTargetProperties(target).includes(property)) return setInteractionError("Choose a compatible target property");
  try {
    const binding = interactionBinding(documentValue, targetId, property);
    const currentValue = binding ? documentValue.initialState[binding.key] : interactionStateDefault(target, property);
    if (!interactionOperations(documentValue, target, property, eventName).includes(operation)) throw new Error("That operation is not compatible with the target state type");
    const options = { sourceId, event: eventName, targetId, property, type: operation };
    if (operation === "set") options.value = parseInteractionValue(valueText, currentValue, eventName, operation);
    else if (operation === "increment") options.value = valueText === "" ? 1 : parseInteractionValue(valueText, currentValue, eventName, operation);
    if (interactionDraft.actionIndex !== null && interactionDraft.actionIndex !== undefined) options.actionIndex = interactionDraft.actionIndex;
    const next = upsertElementAction(documentValue, options);
    await commitEditorDocument(next, { success: "Interaction saved", historyLabel: "Edit interaction" });
    closeInteractionEditor();
    return true;
  } catch (error) {
    setInteractionError(error instanceof Error ? error.message : String(error));
    return false;
  }
}

async function deleteInteraction() {
  if (!interactionDraft || interactionDraft.actionIndex === null || interactionDraft.actionIndex === undefined) return false;
  if (guardInspectorEdit("deleting interactions") || hasLocalEdits("Apply or discard local edits before deleting interactions")) return false;
  const documentValue = draftDocument ?? serverDocument;
  try {
    const next = removeElementAction(documentValue, { sourceId: interactionDraft.sourceId, event: interactionDraft.event, actionIndex: interactionDraft.actionIndex });
    await commitEditorDocument(next, { success: "Interaction deleted", historyLabel: "Delete interaction" });
    closeInteractionEditor();
    return true;
  } catch (error) {
    setInteractionError(error instanceof Error ? error.message : String(error));
    return false;
  }
}

function interactionCanvasPoint(element, side, canvasRect) {
  const rect = element?.getBoundingClientRect();
  if (!rect || !rect.width || !rect.height) return null;
  return {
    x: (side === "right" ? rect.right : rect.left) - canvasRect.left,
    y: rect.top + rect.height / 2 - canvasRect.top,
    rect,
  };
}

function interactionPath(from, to, laneOffset = 0) {
  const backward = to.x < from.x;
  const curve = Math.max(32, Math.abs(to.x - from.x) * 0.42);
  const controlY = (from.y + to.y) / 2 + laneOffset;
  const bend = backward ? 64 : 0;
  return `M ${from.x} ${from.y} C ${from.x + curve} ${controlY - bend}, ${to.x - curve} ${controlY - bend}, ${to.x} ${to.y}`;
}

function renderInteractionWires(documentValue) {
  if (interactionWiresFrame) { cancelAnimationFrame(interactionWiresFrame); interactionWiresFrame = 0; }
  if (!ui.interactionWires || !ui.interactionPortLayer || !ui.connectionCanvas) return;
  const editing = previewMode === "edit" && !CAPTURE_MODE;
  if (!editing || !documentValue) {
    ui.interactionWires.replaceChildren();
    ui.interactionPortLayer.replaceChildren();
    return;
  }
  const draw = () => {
    if (!ui.interactionWires || !ui.interactionPortLayer || !ui.connectionCanvas) return;
    const canvasRect = ui.connectionCanvas.getBoundingClientRect();
    const width = Math.max(1, canvasRect.width);
    const height = Math.max(1, canvasRect.height);
    ui.interactionWires.setAttribute("viewBox", `0 0 ${width} ${height}`);
    ui.interactionWires.replaceChildren();
    ui.interactionPortLayer.replaceChildren();
    const relations = documentRelations(documentValue);
    const records = interactionRecords(documentValue);
    const sourceNodes = interactionSourceNodes(documentValue);
    const targetNodes = [...relations.nodes.values()].filter((node) => !isArtificialScreenRootNode(documentValue, node) && interactionTargetProperties(node).length);
    const endpointVisible = (element, point) => Boolean(element && point && point.rect.width > 0 && point.rect.height > 0 && !element.hidden);
    const portPoints = new Map();
    const addPort = (port, node, point, metadata = {}) => {
      if (!point) return;
      const button = document.createElement("button");
      button.type = "button";
      button.className = "interaction-port";
      button.dataset.interactionPort = port;
      button.dataset.interactionNodeId = node.id;
      if (metadata.property) button.dataset.interactionProperty = metadata.property;
      if (metadata.event) button.dataset.interactionEvent = metadata.event;
      if (metadata.key) button.dataset.interactionKey = metadata.key;
      button.style.left = `${Math.round(point.x)}px`;
      button.style.top = `${Math.round(point.y + (metadata.offsetY || 0))}px`;
      button.tabIndex = 0;
      button.setAttribute("aria-label", metadata.label || `${port} for ${nodeLabel(node)}`);
      button.setAttribute("aria-pressed", "false");
      const activate = (event) => {
        if (event.type === "keydown" && event.key !== "Enter" && event.key !== " ") return;
        event.preventDefault();
        event.stopPropagation();
        if (port === "source") {
          const existing = records.find((record) => record.sourceId === node.id && record.event === (metadata.event || (node.type === "input" ? "input" : "click")));
          if (existing) openInteractionEditor(existing);
          else openInteractionEditor({ sourceId: node.id, event: metadata.event || (node.type === "input" ? "input" : "click") });
        } else if (port === "target") {
          if (interactionDraft?.sourceId) {
            interactionDraft.targetId = node.id;
            interactionDraft.property = metadata.property || interactionTargetProperties(node)[0] || "visible";
            populateInteractionEditor();
            renderInteractionWires(documentValue);
          } else {
            openInteractionEditor({ targetId: node.id, property: metadata.property || interactionTargetProperties(node)[0] || "visible" });
          }
        } else if (port === "binding") {
          const existing = records.find((record) => record.targetId === node.id && record.property === metadata.property && record.action.key === metadata.key);
          if (existing) openInteractionEditor(existing);
          else openInteractionEditor({ targetId: node.id, property: metadata.property });
        }
      };
      let suppressNextClick = false;
      button.addEventListener("click", (event) => {
        if (suppressNextClick) { suppressNextClick = false; return; }
        activate(event);
      });
      button.addEventListener("keydown", activate);
      button._interactionActivate = activate;
      if (port === "source") {
        button.addEventListener("pointerdown", (event) => {
          if (event.button !== 0) return;
          event.preventDefault();
          event.stopPropagation();
          const onUp = (upEvent) => {
            document.removeEventListener("pointerup", onUp);
            document.removeEventListener("pointercancel", onUp);
            suppressNextClick = true;
            const dropElement = document.elementFromPoint(upEvent.clientX, upEvent.clientY);
            const dropPort = dropElement instanceof Element ? dropElement.closest("[data-interaction-port]") : null;
            activate(upEvent);
            const dropKind = dropPort?.dataset.interactionPort;
            if (dropPort && dropPort !== button && (dropKind === "target" || dropKind === "binding") && typeof dropPort._interactionActivate === "function") {
              dropPort._interactionActivate(upEvent);
            }
          };
          document.addEventListener("pointerup", onUp, { once: true });
          document.addEventListener("pointercancel", onUp, { once: true });
        });
      }
      ui.interactionPortLayer.append(button);
    };
    for (const node of sourceNodes) {
      const element = nodeElements.get(node.id);
      const point = interactionCanvasPoint(element, "right", canvasRect);
      if (!endpointVisible(element, point)) continue;
      const eventName = node.type === "input" ? "input" : "click";
      portPoints.set(`source:${node.id}`, point);
      addPort("source", node, point, { event: eventName, label: `Connect ${eventName} source ${nodeLabel(node)}` });
    }
    for (const node of targetNodes) {
      const element = nodeElements.get(node.id);
      const basePoint = interactionCanvasPoint(element, "left", canvasRect);
      let point = basePoint;
       if (!endpointVisible(element, point)) continue;
      const property = interactionTargetProperties(node)[0] || "visible";
      portPoints.set(`target:${node.id}`, point);
      addPort("target", node, point, { property, label: `Connect target ${nodeLabel(node)} ${property}` });
    }
    const defs = document.createElementNS("http://www.w3.org/2000/svg", "defs");
    const marker = document.createElementNS("http://www.w3.org/2000/svg", "marker");
    marker.id = "interaction-arrow";
    marker.setAttribute("viewBox", "0 0 10 10");
    marker.setAttribute("refX", "8");
    marker.setAttribute("refY", "5");
    marker.setAttribute("markerWidth", "6");
    marker.setAttribute("markerHeight", "6");
    marker.setAttribute("orient", "auto");
    const arrow = document.createElementNS("http://www.w3.org/2000/svg", "path");
    arrow.setAttribute("d", "M 0 0 L 10 5 L 0 10 z");
    arrow.setAttribute("fill", "context-stroke");
    marker.append(arrow);
    defs.append(marker);
    ui.interactionWires.append(defs);
    const addWire = (pathData, metadata, binding = false) => {
      const hit = document.createElementNS("http://www.w3.org/2000/svg", "path");
      hit.setAttribute("d", pathData);
      hit.classList.add("interaction-wire-hit");
      hit.dataset.interactionSourceId = metadata.sourceId || "";
      hit.dataset.interactionTargetId = metadata.targetId || "";
      hit.dataset.interactionProperty = metadata.property || "";
      if (metadata.actionIndex !== undefined) hit.dataset.interactionActionIndex = String(metadata.actionIndex);
      hit.tabIndex = 0;
      hit.setAttribute("role", "button");
      hit.setAttribute("aria-label", metadata.label || "Edit interaction");
      const activate = (event) => {
        if (event.type === "keydown" && event.key !== "Enter" && event.key !== " ") return;
        event.preventDefault();
        event.stopPropagation();
        openInteractionEditor(metadata);
      };
      hit.addEventListener("click", activate);
      hit.addEventListener("keydown", activate);
      const line = document.createElementNS("http://www.w3.org/2000/svg", "path");
      line.classList.add("interaction-wire");
      if (binding) line.classList.add("binding");
      if (interactionRecordMatches(interactionDraft, metadata)) line.classList.add("selected");
      line.setAttribute("d", pathData);
      line.setAttribute("marker-end", "url(#interaction-arrow)");
      line.setAttribute("aria-hidden", "true");
      ui.interactionWires.append(hit, line);
    };
    const visibleRecords = records.filter((record) => !hiddenWireKeys.has(explorerWireKey(documentValue, "interaction", record)));
    const sourceLaneCounts = new Map();
    for (const record of visibleRecords) sourceLaneCounts.set(record.sourceId, (sourceLaneCounts.get(record.sourceId) || 0) + 1);
    const sourceLaneIndexes = new Map();
    for (const record of visibleRecords) {
      const from = portPoints.get(`source:${record.sourceId}`);
      const to = portPoints.get(`target:${record.targetId}`);
      const sourceElement = nodeElements.get(record.sourceId);
      const targetElement = nodeElements.get(record.targetId);
      if (!endpointVisible(sourceElement, from) || !endpointVisible(targetElement, to)) continue;
      const count = sourceLaneCounts.get(record.sourceId) || 1;
      const index = sourceLaneIndexes.get(record.sourceId) || 0;
      sourceLaneIndexes.set(record.sourceId, index + 1);
      const lane = (index - (count - 1) / 2) * 18;
      addWire(interactionPath(from, to, lane), { ...record, label: `${record.sourceId} ${record.event} → ${record.targetId}.${record.property}` });
    }
    interactionWiresFrame = 0;
  };
  interactionWiresFrame = requestAnimationFrame(draw);
}

function clearConnectionSelection() {
  cancelConnectionLink();
  resetConnectionSelection();
  clearConnectionError();
  renderConnections(draftDocument ?? serverDocument);
}

function applyPreviewMode() {
  const editing = previewMode === "edit" && !CAPTURE_MODE;
  const positioning = !CONNECTIONS_MODE && !CAPTURE_MODE;
  suppressNextPreviewClick = false;
  if (suppressPreviewClickTimer) {
    window.clearTimeout(suppressPreviewClickTimer);
    suppressPreviewClickTimer = 0;
  }
  if (!editing) {
    cancelConnectionLink();
    if (editingConnectionId) resetConnectionSelection();
    if (ui.dataMenu) ui.dataMenu.open = false;
  }
  document.documentElement.classList.toggle("preview-mode-edit", editing);
  document.documentElement.classList.toggle("preview-mode-try", !editing);
  document.documentElement.classList.toggle("connections-mode", CONNECTIONS_MODE && !CAPTURE_MODE);
  document.documentElement.classList.toggle("positioning-mode", positioning);
  ui.previewModeEdit?.classList.toggle("active", editing);
  ui.previewModeTry?.classList.toggle("active", !editing);
  ui.previewModeEdit?.setAttribute("aria-pressed", String(editing));
  ui.previewModeTry?.setAttribute("aria-pressed", String(!editing));
  if (ui.previewViewport) ui.previewViewport.hidden = false;
  if (ui.connectionsView) {
    ui.connectionsView.dataset.modeVisible = String(CONNECTIONS_MODE && !CAPTURE_MODE);
  }
  if (ui.connectionWires) ui.connectionWires.hidden = !editing || !CONNECTIONS_MODE || CAPTURE_MODE;
  if (ui.interactionWires) ui.interactionWires.hidden = !editing || CAPTURE_MODE;
  if (ui.interactionPortLayer) ui.interactionPortLayer.hidden = !editing || CAPTURE_MODE;
  if (ui.interactionEditor && !editing) ui.interactionEditor.hidden = true;
  if (ui.positioningView) {
    ui.positioningView.dataset.modeVisible = String(positioning);
  }
  if (ui.robloxScreenMock) ui.robloxScreenMock.hidden = !positioning;
  if (ui.previewNote) ui.previewNote.hidden = false;
  if (ui.previewRoot) ui.previewRoot.classList.toggle("editor-mode", editing);
  updateRendererPopovers(renderSourceDocument());
  updateEditorSelection(renderSourceDocument());
}

function applyViewportPreset() {
  const preset = !CONNECTIONS_MODE && !CAPTURE_MODE ? VIEWPORT_PRESETS[viewportPreset] : null;
  if (!ui.previewRoot) return;
  const stage = ui.connectionCanvas;
  const panLayer = ui.rendererPanLayer;
  const contentTop = Math.max(0, Number.parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--mock-content-top")) || 0);
  if (!preset) {
    fitScale = 1;
    if (stage) {
      stage.style.width = ""; stage.style.height = ""; stage.style.inset = "";
      stage.style.left = ""; stage.style.top = ""; stage.style.right = ""; stage.style.bottom = ""; stage.style.transform = "";
    }
    if (panLayer) {
      panLayer.style.width = ""; panLayer.style.height = ""; panLayer.style.inset = "";
      panLayer.style.left = ""; panLayer.style.top = ""; panLayer.style.right = ""; panLayer.style.bottom = ""; panLayer.style.transform = "";
    }
    if (ui.robloxScreenMock) { ui.robloxScreenMock.style.width = ""; ui.robloxScreenMock.style.height = ""; }
    ui.previewRoot.style.width = "";
    ui.previewRoot.style.height = "";
    ui.previewRoot.dataset.viewportPreset = "responsive";
  } else {
    const viewport = ui.previewViewport?.getBoundingClientRect();
    const availableWidth = Math.max(1, viewport?.width || preset.width);
    const availableHeight = Math.max(1, viewport?.height || preset.height);
    fitScale = Math.min(availableWidth / preset.width, availableHeight / preset.height);
    const fittedWidth = preset.width * fitScale;
    const fittedHeight = preset.height * fitScale;
    if (stage) {
      stage.style.inset = "auto";
      stage.style.width = `${fittedWidth}px`; stage.style.height = `${fittedHeight}px`;
      stage.style.left = "50%"; stage.style.top = "50%"; stage.style.right = "auto"; stage.style.bottom = "auto";
      stage.style.transform = "translate(-50%, -50%)";
    }
    if (panLayer) {
      panLayer.style.inset = "auto";
      panLayer.style.width = `${preset.width}px`; panLayer.style.height = `${preset.height}px`;
      panLayer.style.left = "0px"; panLayer.style.top = "0px"; panLayer.style.right = "auto"; panLayer.style.bottom = "auto";
      panLayer.style.transformOrigin = "0 0";
      panLayer.style.transform = `scale(${fitScale})`;
    }
    if (ui.robloxScreenMock) {
      ui.robloxScreenMock.style.width = `${preset.width}px`;
      ui.robloxScreenMock.style.height = `${preset.height}px`;
    }
    ui.previewRoot.style.width = `${preset.width}px`;
    ui.previewRoot.style.height = `${Math.max(1, preset.height - contentTop)}px`;
    ui.previewRoot.dataset.viewportPreset = viewportPreset;
  }
  document.documentElement.dataset.hudDevice = preset ? viewportPreset : "";
  applyPreviewPan();
}

function applyPositioningSurface(documentValue) {
  const positioning = !CONNECTIONS_MODE && !CAPTURE_MODE;
  const device = positioning ? viewportPreset : "";
  document.documentElement.dataset.hudDevice = device;
  if (device && device !== overlayDevice) {
    overlayDevice = device;
    const defaults = {
      pc: { topbar: true, chat: true, "player-list": true, backpack: false, hotbar: true, touchpad: false },
      mobile: { topbar: true, chat: true, "player-list": false, backpack: false, hotbar: true, touchpad: true },
      console: { topbar: true, chat: true, "player-list": false, backpack: false, hotbar: true, touchpad: false },
    }[device];
    for (const [name, checked] of Object.entries(defaults || {})) {
      const control = ui[`positioningOverlay${name.split("-").map((part) => part[0].toUpperCase() + part.slice(1)).join("")}`];
      if (control) control.checked = checked;
    }
  }
  const ignoreInset = documentValue?.root?.ignoreInset === true;
  document.documentElement.style.setProperty("--mock-content-top", positioning && !ignoreInset ? "42px" : "0px");
  document.documentElement.dataset.ignoreGuiInset = String(ignoreInset);
  const overlays = [
    ["topbar", ui.positioningOverlayTopbar],
    ["chat", ui.positioningOverlayChat],
    ["player-list", ui.positioningOverlayPlayerList],
    ["backpack", ui.positioningOverlayBackpack],
    ["hotbar", ui.positioningOverlayHotbar],
    ["touchpad", ui.positioningOverlayTouchpad],
  ];
  for (const [name, control] of overlays) {
    const overlay = document.querySelector(`[data-mock-overlay="${name}"]`);
    const mobileOnly = name === "touchpad" && device !== "mobile";
    if (control && name === "touchpad") {
      control.disabled = mobileOnly;
      control.closest("label")?.toggleAttribute("hidden", mobileOnly);
      if (mobileOnly) control.checked = false;
    }
    if (overlay) overlay.hidden = mobileOnly || (control ? !control.checked : false);
  }
  const jump = document.querySelector('[data-mock-overlay="jump"]');
  if (jump) jump.hidden = positioning && device !== "mobile";
}

function autoLayoutParent(documentValue, nodeId) {
  if (!documentValue) return null;
  const relations = documentRelations(documentValue);
  const parentId = relations.parents.get(nodeId);
  const parent = parentId ? relations.nodes.get(parentId) : null;
  if (!parent || !isAutoLayoutContainer(parent)) return null;
  return { parentId, parent };
}

function isAutoLayoutContainer(node) {
  return Boolean(node && isContainerNode(node) && node.manualLayout !== true && (layoutFor(node) || node.type === "list" || node.type === "grid"));
}

function isArtificialScreenRootNode(documentValue, node) {
  return Boolean(node && documentValue?.root && node.id === documentValue.root.id && artificialScreenRoot(documentValue));
}

function manualContainerEligible(documentValue, node, paddingOverride = undefined) {
  if (!node || !isContainerNode(node) || isArtificialScreenRootNode(documentValue, node)) return false;
  const padding = paddingOverride === undefined ? manualPadding(documentValue, node) : Math.max(0, Math.min(1000, Number(paddingOverride) || 0));
  return padding > 0;
}

function manualPlacementContainer(documentValue, node) {
  if (!node || isArtificialScreenRootNode(documentValue, node)) return false;
  return node.manualLayout === true || isAutoLayoutContainer(node) || manualContainerEligible(documentValue, node);
}

const GENERATED_LAYOUT_SLOT_ID = /^layout-slot(?:-\d+)?$/;

function isGeneratedLayoutSlot(node) {
  if (!node || node.type !== "panel" || !GENERATED_LAYOUT_SLOT_ID.test(node.id)) return false;
  const allowedKeys = new Set(["id", "type", "size", "position", "padding", "gap", "cornerRadius", "strokeThickness", "transparency", "shadow", "visible", "children"]);
  if (Object.keys(node).some((key) => !allowedKeys.has(key))) return false;
  if (node.position !== undefined && !parseXY(node.position)) return false;
  if (node.padding !== 0 || node.gap !== 0 || node.cornerRadius !== 0 || node.strokeThickness !== 0 || node.transparency !== 1 || node.shadow !== false) return false;
  if (!Array.isArray(node.children) || node.children.length !== 1) return false;
  const child = node.children[0];
  const wrapperSize = parseXY(node.size);
  return Boolean(child && isRecord(child) && wrapperSize);
}

function placementUnitFor(documentValue, nodeId) {
  const relations = documentRelations(documentValue);
  const node = relations.nodes.get(nodeId);
  const parent = relations.nodes.get(relations.parents.get(nodeId));
  if (!node || !parent) return null;
  if (isGeneratedLayoutSlot(node) && isContainerNode(parent)) {
    const child = node.children[0];
    return child ? { container: parent, unit: node, child, wrapper: node } : null;
  }
  if (isGeneratedLayoutSlot(parent)) {
    const container = relations.nodes.get(relations.parents.get(parent.id));
    if (isContainerNode(container)) return { container, unit: parent, child: node, wrapper: parent };
  }
  if (isContainerNode(parent)) return { container: parent, unit: node, child: node, wrapper: null };
  return null;
}

function manualPadding(documentValue, container) {
  const theme = resolveTheme(documentValue?.theme);
  return Math.max(0, Math.min(1000, Number(container?.padding ?? theme.shape?.padding ?? 14) || 0));
}

function elementBorderMetrics(element) {
  const style = element ? getComputedStyle(element) : null;
  return {
    left: Number.parseFloat(style?.borderLeftWidth || "0") || 0,
    right: Number.parseFloat(style?.borderRightWidth || "0") || 0,
    top: Number.parseFloat(style?.borderTopWidth || "0") || 0,
    bottom: Number.parseFloat(style?.borderBottomWidth || "0") || 0,
  };
}

function manualContainerBounds(documentValue, containerId, sizeOverride = null) {
  const element = nodeElements.get(containerId);
  const rect = element?.getBoundingClientRect();
  if (!rect || !rect.width || !rect.height) throw new Error("The selected container is not measurable yet");
  const border = elementBorderMetrics(element);
  const scale = Math.max(0.0001, fitScale);
  const width = sizeOverride?.width === undefined ? rect.width / scale - border.left - border.right : Number(sizeOverride.width) - border.left - border.right;
  const height = sizeOverride?.height === undefined ? rect.height / scale - border.top - border.bottom : Number(sizeOverride.height) - border.top - border.bottom;
  return {
    width: Math.max(1, width),
    height: Math.max(1, height),
    left: rect.left + border.left * scale,
    top: rect.top + border.top * scale,
    scale,
  };
}

function clampManualPlacement(container, bounds, x, y, width, height, documentValue = renderSourceDocument()) {
  const padding = manualPadding(documentValue, container);
  const availableWidth = bounds.width - padding * 2;
  const availableHeight = bounds.height - padding * 2;
  if (availableWidth < MIN_NODE_SIZE || availableHeight < MIN_NODE_SIZE) throw new Error("Container padding leaves no usable inner area");
  const safeWidth = Math.min(availableWidth, Math.max(MIN_NODE_SIZE, Number(width) || MIN_NODE_SIZE));
  const safeHeight = Math.min(availableHeight, Math.max(MIN_NODE_SIZE, Number(height) || MIN_NODE_SIZE));
  const maxX = Math.max(padding, bounds.width - padding - safeWidth);
  const maxY = Math.max(padding, bounds.height - padding - safeHeight);
  const fixed = (value) => Number(Number(value).toFixed(2));
  return {
    x: fixed(Math.max(padding, Math.min(maxX, Number(x) || 0))),
    y: fixed(Math.max(padding, Math.min(maxY, Number(y) || 0))),
    width: fixed(safeWidth),
    height: fixed(safeHeight),
  };
}

function setPlacementUnitGeometry(unit, geometry) {
  unit.unit.position = `${geometry.x},${geometry.y}`;
  unit.unit.size = `${geometry.width},${geometry.height}`;
  delete unit.unit.offset;
  if (unit.wrapper) {
    unit.child.position = "0,0";
    unit.child.size = `${geometry.width},${geometry.height}`;
    delete unit.child.offset;
  }
}

function snapshotContainerToManual(nextDocument, sourceDocument, containerId) {
  const sourceRelations = documentRelations(sourceDocument);
  const sourceContainer = sourceRelations.nodes.get(containerId);
  const nextRelations = documentRelations(nextDocument);
  const nextContainer = nextRelations.nodes.get(containerId);
  if (!sourceContainer || !nextContainer || !manualPlacementContainer(sourceDocument, sourceContainer) || sourceContainer.manualLayout === true || !Array.isArray(sourceContainer.children)) return;
  const bounds = manualContainerBounds(sourceDocument, containerId);
  const scale = bounds.scale;
  for (const sourceChild of sourceContainer.children) {
    const sourceUnit = sourceChild;
    const sourceElement = nodeElements.get(isGeneratedLayoutSlot(sourceUnit) ? sourceUnit.children[0].id : sourceUnit.id);
    const rect = sourceElement?.getBoundingClientRect();
    const fallbackSize = parseXY(sourceUnit.size) || [MIN_NODE_SIZE, MIN_NODE_SIZE];
    const width = rect?.width ? rect.width / scale : fallbackSize[0];
    const height = rect?.height ? rect.height / scale : fallbackSize[1];
    const x = rect?.width ? (rect.left - bounds.left) / scale : parseXY(sourceUnit.position)?.[0] ?? manualPadding(sourceDocument, sourceContainer);
    const y = rect?.height ? (rect.top - bounds.top) / scale : parseXY(sourceUnit.position)?.[1] ?? manualPadding(sourceDocument, sourceContainer);
    const nextRelations = documentRelations(nextDocument);
    const nextUnit = nextRelations.nodes.get(sourceUnit.id);
    const sourceIsWrapper = isGeneratedLayoutSlot(sourceUnit);
    const nextChild = sourceIsWrapper ? nextRelations.nodes.get(sourceUnit.children[0].id) : nextUnit;
    if (!nextUnit || !nextChild) continue;
    const geometry = { x: Number(Number(x).toFixed(2)), y: Number(Number(y).toFixed(2)), width: Number(Number(width).toFixed(2)), height: Number(Number(height).toFixed(2)) };
    const nextPlacement = sourceIsWrapper
      ? { container: nextContainer, unit: nextUnit, child: nextChild, wrapper: nextUnit }
      : placementUnitFor(nextDocument, sourceUnit.id) || { container: nextContainer, unit: nextUnit, child: nextUnit, wrapper: null };
    setPlacementUnitGeometry(nextPlacement, geometry);
  }
  nextContainer.manualLayout = true;
}

function ensureManualPlacement(nextDocument, sourceDocument, nodeId) {
  let unit = placementUnitFor(nextDocument, nodeId);
  if (!unit) return null;
  if (manualPlacementContainer(sourceDocument, unit.container) && unit.container.manualLayout !== true) {
    snapshotContainerToManual(nextDocument, sourceDocument, unit.container.id);
    unit = placementUnitFor(nextDocument, nodeId);
  }
  return unit;
}

function clampManualContainerChildren(documentValue, containerId, sizeOverride = null) {
  const relations = documentRelations(documentValue);
  const container = relations.nodes.get(containerId);
  if (!container?.manualLayout || !Array.isArray(container.children)) return;
  const bounds = manualContainerBounds(documentValue, containerId, sizeOverride);
  for (const child of container.children) {
    const unit = placementUnitFor(documentValue, child.id);
    const position = parseXY(unit?.unit.position);
    const size = parseXY(unit?.unit.size);
    if (!unit || !position || !size) continue;
    setPlacementUnitGeometry(unit, clampManualPlacement(container, bounds, position[0], position[1], size[0], size[1], documentValue));
  }
}

function startNodeDrag(event, explicitElement = null, resizeEdge = "") {
  if (CAPTURE_MODE || previewMode !== "edit" || event.button !== 0 || !(event.target instanceof Element)) return;
  if (hasLocalEdits(resizeEdge ? "Apply or discard local edits before resizing nodes" : "Apply or discard local edits before dragging nodes")) return;
  const authoredNode = event.target.closest("[data-node-id]");
  const editorBoundary = event.target.closest("[data-connection-port], [data-connection-handle], [data-connection-id], [data-interaction-port], [data-interaction-source-id], .renderer-popover");
  const nativeEditorControl = event.target.closest("button, input, select, textarea, a, summary, [contenteditable=\"true\"]");
  if (!explicitElement && (event.defaultPrevented || editorBoundary || (nativeEditorControl && (!authoredNode || nativeEditorControl.matches("input, select, textarea, [contenteditable=\"true\"]"))))) return;
  const element = explicitElement || event.target.closest("[data-node-id]");
  const documentValue = draftDocument ?? serverDocument;
  if (!element || !documentValue) return;
  const nodeId = element.dataset.nodeId;
  const node = documentRelations(documentValue).nodes.get(nodeId);
  const nodeElement = nodeElements.get(nodeId) || element;
  if (isGeometryLocked(documentValue, nodeId)) { selectExplorerNode(nodeId, event); return editorError("Unlock this node or its locked parent in Transform & compositing before moving or resizing it"); }
  if (!node || nodeId === documentValue.root.id && artificialScreenRoot(documentValue)) return selectExplorerNode(nodeId, event);
  const placement = placementUnitFor(documentValue, nodeId);
  const manualPlacement = Boolean(placement && (manualPlacementContainer(documentValue, placement.container) || placement.wrapper));
  const visualElement = manualPlacement
    ? (nodeElements.get(placement.wrapper ? placement.child.id : placement.unit.id) || nodeElement)
    : nodeElement;
  event.preventDefault();
  event.stopPropagation();
  selectExplorerNode(nodeId, event);
  const nodeRect = visualElement.getBoundingClientRect();
  if (!nodeRect.width || !nodeRect.height) return;
  const scale = Math.max(0.0001, fitScale);
  const bounds = manualPlacement ? manualContainerBounds(documentValue, placement.container.id) : null;
  const placementNode = manualPlacement ? placement.unit : node;
  const legacyWrapper = Boolean(manualPlacement && placement.wrapper);
  const position = legacyWrapper ? null : parseXY(placementNode.position);
  const offset = parseXY(node.offset) || [0, 0];
  const measuredX = bounds ? (nodeRect.left - bounds.left) / scale : 0;
  const measuredY = bounds ? (nodeRect.top - bounds.top) / scale : 0;
  const placementKind = manualPlacement ? "manual-unit" : position ? "position" : "offset";
  const basePlacement = legacyWrapper ? [measuredX, measuredY] : position || (manualPlacement ? [measuredX, measuredY] : offset);
  const size = legacyWrapper ? null : (parseXY(placementNode.size) || parseXY(node.size));
  const baseWidth = legacyWrapper ? nodeRect.width / scale : (size && Number.isFinite(size[0]) ? size[0] : nodeRect.width / scale);
  const baseHeight = legacyWrapper ? nodeRect.height / scale : (size && Number.isFinite(size[1]) ? size[1] : nodeRect.height / scale);
  const baseDocument = cloneJson(documentValue);
  const startX = event.clientX;
  const startY = event.clientY;
  dragState = {
    nodeId, baseDocument, baseX: basePlacement[0], baseY: basePlacement[1], baseWidth, baseHeight,
    placementKind, resizeEdge, scale, startX, startY, element: nodeElement, moved: false,
    visualElement, containerId: manualPlacement ? placement.container.id : null, bounds, transientPreview: false,
    expectedRevision: documentBaseRevision ?? serverRevision,
    previous: {
      draftDocument: draftDocument ? cloneJson(draftDocument) : null,
      documentDirty,
      documentBaseRevision,
      editorValue: ui.documentEditor.value,
      documentErrors: ui.documentErrors.textContent,
    },
  };
  visualElement.classList.add("editor-dragging");
  dragState.pointerCaptureElement = visualElement;
  try { visualElement.setPointerCapture?.(event.pointerId); } catch {}
  const move = (nextEvent) => {
    if (!dragState) return;
    const current = dragState;
    const dx = Math.round((nextEvent.clientX - current.startX) / current.scale);
    const dy = Math.round((nextEvent.clientY - current.startY) / current.scale);
    let widthDelta = 0;
    let heightDelta = 0;
    let leftDelta = 0;
    let topDelta = 0;
    let width = current.baseWidth;
    let height = current.baseHeight;
    if (current.resizeEdge) {
      const resizedNode = documentRelations(current.baseDocument).nodes.get(current.nodeId);
      const containerPadding = resizedNode?.manualLayout === true ? manualPadding(current.baseDocument, resizedNode) : 0;
      const border = elementBorderMetrics(current.visualElement);
      const minimumWidth = Math.max(MIN_NODE_SIZE, containerPadding * 2 + MIN_NODE_SIZE + border.left + border.right);
      const minimumHeight = Math.max(MIN_NODE_SIZE, containerPadding * 2 + MIN_NODE_SIZE + border.top + border.bottom);
      width = Math.max(minimumWidth, current.baseWidth + (current.resizeEdge.includes("w") ? -dx : dx));
      height = Math.max(minimumHeight, current.baseHeight + (current.resizeEdge.includes("n") ? -dy : dy));
      widthDelta = width - current.baseWidth;
      heightDelta = height - current.baseHeight;
      leftDelta = current.resizeEdge.includes("w") ? -widthDelta : 0;
      topDelta = current.resizeEdge.includes("n") ? -heightDelta : 0;
    } else {
      leftDelta = dx;
      topDelta = dy;
    }
    if (!leftDelta && !topDelta && !widthDelta && !heightDelta) return;
    current.moved = true;
    const nextDocument = cloneJson(current.baseDocument);
    const nextNode = documentRelations(nextDocument).nodes.get(current.nodeId);
    const nextPlacement = current.placementKind === "manual-unit"
      ? ensureManualPlacement(nextDocument, current.baseDocument, current.nodeId)
      : null;
    if (current.placementKind === "manual-unit" && !nextPlacement) return;
    let resizedGeometry = null;
    if (current.resizeEdge) {
      if (current.placementKind === "manual-unit") {
        const geometry = clampManualPlacement(nextPlacement.container, current.bounds, current.baseX + leftDelta, current.baseY + topDelta, width, height);
        setPlacementUnitGeometry(nextPlacement, geometry);
        resizedGeometry = geometry;
      } else {
        nextNode.size = `${Math.round(width)},${Math.round(height)}`;
        current.element.style.width = `${Math.round(width)}px`;
        current.element.style.height = `${Math.round(height)}px`;
        resizedGeometry = { width, height };
      }
    }
    if (current.resizeEdge && nextNode?.manualLayout === true && resizedGeometry) {
      clampManualContainerChildren(nextDocument, nextNode.id, resizedGeometry);
    }
    if (current.placementKind === "manual-unit") {
      if (!current.resizeEdge) {
        const geometry = clampManualPlacement(nextPlacement.container, current.bounds, current.baseX + leftDelta, current.baseY + topDelta, current.baseWidth, current.baseHeight);
        setPlacementUnitGeometry(nextPlacement, geometry);
      }
      draftDocument = nextDocument;
      markDocumentDirty();
      ui.documentEditor.value = pretty(nextDocument);
      ui.documentErrors.textContent = "";
      current.nextDocument = nextDocument;
      current.transientPreview = true;
      renderPreview();
      current.element = nodeElements.get(current.nodeId) || current.element;
      current.visualElement = nodeElements.get(nextPlacement.unit.id) || current.visualElement;
      return;
    }
    if (current.placementKind === "position") {
      const x = Math.round(current.baseX + leftDelta);
      const y = Math.round(current.baseY + topDelta);
      nextNode.position = `${x},${y}`;
      current.element.style.position = "absolute";
      current.element.style.left = `${x}px`;
      current.element.style.top = `${y}px`;
      current.element.style.marginLeft = "0px";
      current.element.style.marginTop = "0px";
      current.element.style.transform = "none";
    } else {
      const anchor = ANCHORS[nextNode.anchor || "center"] || ANCHORS.center;
      const x = Math.round(current.baseX + leftDelta + anchor[0] * widthDelta);
      const y = Math.round(current.baseY + topDelta + anchor[1] * heightDelta);
      nextNode.offset = `${x},${y}`;
      current.element.style.marginLeft = `${x}px`;
      current.element.style.marginTop = `${y}px`;
    }
    current.nextDocument = nextDocument;
    renderConnectionWires(current.baseDocument);
    updateEditorSelection(documentValue);
  };
  const finish = (cancelled = false) => {
    if (!dragState) return;
    const current = dragState;
    dragState = null;
    current.element.classList.remove("editor-dragging");
    try { current.pointerCaptureElement?.releasePointerCapture?.(event.pointerId); } catch {}
    document.removeEventListener("pointermove", move);
    document.removeEventListener("pointerup", onUp);
    document.removeEventListener("pointercancel", onCancel);
    suppressNextPreviewClick = current.moved;
    if (suppressPreviewClickTimer) window.clearTimeout(suppressPreviewClickTimer);
    suppressPreviewClickTimer = current.moved ? window.setTimeout(() => {
      suppressNextPreviewClick = false;
      suppressPreviewClickTimer = 0;
    }, 0) : 0;
    if (!cancelled && current.moved && current.nextDocument) {
      void commitEditorDocument(current.nextDocument, {
        previous: current.previous,
        expectedRevision: current.expectedRevision,
        success: current.resizeEdge ? "Size saved" : "Position saved",
      }).catch(() => {});
    } else if (current.placementKind === "manual-unit" && current.transientPreview) {
      restoreEditorState(current.previous);
    } else if (current.moved || cancelled) renderPreview();
  };
  const onUp = () => finish(false);
  const onCancel = () => finish(true);
  document.addEventListener("pointermove", move);
  document.addEventListener("pointerup", onUp, { once: true });
  document.addEventListener("pointercancel", onCancel, { once: true });
}

function clearPreviewSelection() {
  if (inspectorEdit && guardInspectorEdit("clearing the preview selection")) return false;
  const documentValue = draftDocument ?? serverDocument;
  if (interactionDraft) closeInteractionEditor();
  cancelConnectionLink();
  resetConnectionSelection();
  selectedNodeId = null;
  selectedNodeIds = new Set();
  ui.explorerTree?.querySelectorAll("[data-explorer-node-id]").forEach((button) => {
    button.classList.remove("selected");
    button.setAttribute("aria-selected", "false");
  });
  if (ui.explorerSelection) ui.explorerSelection.textContent = "No selection";
  renderConnections(documentValue);
  return true;
}

function bindPreviewEvents() {
  ui.previewViewport.addEventListener("pointerdown", (event) => {
    if (CAPTURE_MODE || event.button !== 0 || !(event.target instanceof Element)) return;
    const target = event.target;
    if (target.closest(".renderer-popover, [data-node-id], [data-connection-id], [data-connection-handle], [data-connection-port], [data-interaction-port], [data-interaction-source-id], button, input, select, textarea, a")) return;
    const wasLinking = Boolean(connectionLink);
    if (!clearPreviewSelection()) return;
     if ((!CONNECTIONS_MODE && previewMode !== "try") || wasLinking) return;
    event.preventDefault();
    const startPan = { ...previewPan };
    const startX = event.clientX;
    const startY = event.clientY;
    let ended = false;
    ui.previewViewport.setPointerCapture?.(event.pointerId);
    const move = (next) => {
      previewPan = { x: startPan.x + next.clientX - startX, y: startPan.y + next.clientY - startY };
      applyPreviewPan();
    };
    const end = () => {
      if (ended) return;
      ended = true;
      ui.previewViewport.removeEventListener("pointermove", move);
      ui.previewViewport.removeEventListener("pointerup", end);
      ui.previewViewport.removeEventListener("pointercancel", end);
      ui.previewViewport.removeEventListener("lostpointercapture", end);
      try { ui.previewViewport.releasePointerCapture?.(event.pointerId); } catch {}
    };
    ui.previewViewport.addEventListener("pointermove", move);
    ui.previewViewport.addEventListener("pointerup", end, { once: true });
    ui.previewViewport.addEventListener("pointercancel", end, { once: true });
    ui.previewViewport.addEventListener("lostpointercapture", end, { once: true });
  });
  ui.previewRoot.addEventListener("pointerdown", startNodeDrag);
  ui.previewRoot.addEventListener("click", (event) => {
    const target = event.target instanceof Element ? event.target.closest("[data-node-id]") : null;
    if (!target) return;
    if (suppressNextPreviewClick) {
      suppressNextPreviewClick = false;
      event.preventDefault();
      return;
    }
    if (previewMode === "edit") {
      event.preventDefault();
      selectExplorerNode(target.dataset.nodeId, event);
      return;
    }
    const documentValue = serverDocument;
    const node = documentRelations(documentValue).nodes.get(target.dataset.nodeId);
    const panel = node?.type === "panel"
      ? node
      : node ? documentRelations(documentValue).nodes.get(panelAncestorId(documentValue, node.id)) : null;
    if (panel) centerTryPanel(panel.id);
    if (node?.type === "panel") {
      event.preventDefault();
      return;
    }
    void interact(target.dataset.nodeId, "click");
  });
  ui.previewRoot.addEventListener("dblclick", (event) => {
    if (previewMode !== "edit" || CAPTURE_MODE) return;
    const target = event.target instanceof Element ? event.target.closest("[data-node-id]") : null;
    if (!target) return;
    const node = documentRelations(draftDocument ?? serverDocument).nodes.get(target.dataset.nodeId);
    if (!inlineTextNode(node)) return;
    startCanvasTextEdit(node.id, event);
  });
  ui.previewRoot.addEventListener("input", (event) => {
    const target = event.target;
    if (!(target instanceof HTMLInputElement)) return;
    const node = target.closest("[data-node-id]");
    if (!node) return;
    if (previewMode !== "try" && !CAPTURE_MODE) {
      event.preventDefault();
      selectExplorerNode(node.dataset.nodeId, event);
      return;
    }
    void interact(node.dataset.nodeId, "input", target.value);
  });
}

function keyboardPanIsAllowed(event) {
  if (CAPTURE_MODE || (!CONNECTIONS_MODE && previewMode !== "try") || event.defaultPrevented || event.isComposing || event.ctrlKey || event.altKey || event.metaKey || event.shiftKey) return false;
  if (!(event.key.length === 1 && "wasd".includes(event.key.toLowerCase()))) return false;
  const target = event.target instanceof Element ? event.target : document.activeElement;
  if (target?.closest("input, textarea, select, [role='textbox'], [role='combobox']")) return false;
  for (let element = target; element instanceof Element; element = element.parentElement) {
    const editable = element.getAttribute("contenteditable");
    if (element.isContentEditable || editable === "" || (editable && editable !== "false")) return false;
    if (editable === "false") break;
  }
  return true;
}

function isTextEntryTarget(target) {
  if (!(target instanceof Element)) return false;
  if (target.closest("input, textarea, select, [role='textbox'], [role='combobox']")) return true;
  for (let element = target; element instanceof Element; element = element.parentElement) {
    const editable = element.getAttribute("contenteditable");
    if (element.isContentEditable || editable === "" || (editable && editable !== "false")) return true;
    if (editable === "false") break;
  }
  return false;
}

function handleKeyboardShortcut(event) {
  if (event.key === "Escape") {
    let handled = false;
    if (panelsMenu?.open) {
      panelsMenu.open = false;
      syncPanelsMenu();
      handled = true;
    }
    const hasPreviewSelection = Boolean(connectionLink || editingConnectionId || selectedNodeId || selectedNodeIds.size);
    if (hasPreviewSelection) {
      clearPreviewSelection();
      handled = true;
    }
    if (handled) {
      event.preventDefault();
      return;
    }
  }
  const shortcutTarget = event.target instanceof Element ? event.target : document.activeElement;
  if (!CAPTURE_MODE && !event.defaultPrevented && !event.isComposing && !event.altKey && (event.ctrlKey || event.metaKey) && !isTextEntryTarget(shortcutTarget)) {
    const key = event.key.toLowerCase();
    if (key === "z" || key === "y") {
      event.preventDefault();
      void requestHistoryAction(key === "y" || event.shiftKey ? "redo" : "undo");
      return;
    }
  }
  if (!CAPTURE_MODE && !CONNECTIONS_MODE && document.documentElement.dataset.hudDevice === "pc" && !event.defaultPrevented && !event.isComposing && !event.ctrlKey && !event.altKey && !event.metaKey && (event.key === "`" || event.key === "~") && !isTextEntryTarget(event.target instanceof Element ? event.target : document.activeElement)) {
    const control = ui.positioningOverlayBackpack;
    if (control) {
      event.preventDefault();
      control.checked = !control.checked;
      applyPositioningSurface(renderSourceDocument());
    }
  }
  handleKeyboardPan(event);
}

function handleKeyboardPan(event) {
  if (!keyboardPanIsAllowed(event)) return;
  const step = 24;
  const delta = { w: [0, step], a: [step, 0], s: [0, -step], d: [-step, 0] }[event.key.toLowerCase()];
  if (!delta) return;
  event.preventDefault();
  previewPan = { x: previewPan.x + delta[0], y: previewPan.y + delta[1] };
  applyPreviewPan();
}

function applyUiNavigation() {
  applyWorkbenchNavigation(document, { page: CONNECTIONS_MODE ? "connections" : "positioning" });
}

document.getElementById("input-qa-button")?.addEventListener("click", async (event) => {
  const button = event.currentTarget;
  const output = document.getElementById("input-qa-report");
  button.disabled = true;
  try {
    const target = VIEWPORT_PRESETS[viewportPreset] || VIEWPORT_PRESETS.pc;
    const { report } = await requestJson("./ui/input-qa", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ document: readDocumentDraft(), target }),
    });
    output.textContent = [`${report.ok ? "No blocking findings" : "Needs attention"} — ${report.controls} controls at ${target.width}×${target.height}`,
      ...report.issues.map(item => `${item.severity}: ${item.path}: ${item.message}`),
      ...report.skipped.map(item => `Not checked: ${item}`)].join("\n");
  } catch (error) { output.textContent = error instanceof Error ? error.message : String(error); }
  finally { button.disabled = false; }
});

function switchPreviewMode(nextMode) {
  if (previewMode === nextMode) return;
  if (inspectorEdit) {
    const request = { mode: nextMode };
    inspectorModeRequest = request;
    void flushInspectorAutosave().then((saved) => {
      if (inspectorModeRequest !== request) return;
      inspectorModeRequest = null;
      if (saved && !inspectorEdit) switchPreviewMode(request.mode);
    });
    return;
  }
  if (inlineEdit && !cancelInlineEdit()) return;
  if (nextMode === "try" && hasLocalEdits("Apply or discard local edits before switching to Try mode")) return;
  if (interactionDraft) closeInteractionEditor();
  tryRuntimeStarted = false;
  resetPreviewPan();
  previewMode = nextMode === "try" ? "try" : "edit";
  renderPreview();
  setStatus(previewMode === "try" ? "Try mode: native controls are interactive" : "Edit mode: select and drag nodes", "ok");
}

function bindControls() {
  syncInspectorFontOptions();
  ui.previewModeEdit?.addEventListener("click", () => switchPreviewMode("edit"));
  ui.previewModeTry?.addEventListener("click", () => switchPreviewMode("try"));
  ui.viewportPreset?.addEventListener("change", () => {
    viewportPreset = ui.viewportPreset.value in VIEWPORT_PRESETS ? ui.viewportPreset.value : "pc";
    applyPositioningSurface(renderSourceDocument());
    applyViewportPreset();
  });
  document.getElementById("positioning-layer").addEventListener("change", event => { if (!changePositioningLayer(event.target.value)) event.target.value=String(positioningLayer); });
  document.getElementById("positioning-layer-previous").addEventListener("click",()=>changePositioningLayer(positioningLayer-1));
  document.getElementById("positioning-layer-next").addEventListener("click",()=>changePositioningLayer(positioningLayer+1));
  document.getElementById("positioning-explorer-mode").addEventListener("change",()=>renderExplorer(renderSourceDocument()));
  document.getElementById("positioning-library-button").addEventListener("click",()=>{
    const panel=document.querySelector('.workbench-panel[data-panel="library"]');
    const toggle=panelMenu?.querySelector(`input[data-panel="${panel.id}"]`);
    if(toggle&&!toggle.checked)toggle.click();
    const tab=[...document.querySelectorAll('.dock-tab')].find(button=>button.textContent===panel.getAttribute('aria-label'));
    tab?.click();void refreshLibrary();
  });
  for (const control of [ui.positioningOverlayTopbar, ui.positioningOverlayChat, ui.positioningOverlayPlayerList, ui.positioningOverlayBackpack, ui.positioningOverlayHotbar, ui.positioningOverlayTouchpad]) {
    control?.addEventListener("change", () => applyPositioningSurface(renderSourceDocument()));
  }
  ui.explorerTree?.addEventListener("keydown", (event) => {
    if (!(event.target instanceof HTMLButtonElement)) return;
    const nodeId = event.target.dataset.explorerNodeId;
    if (event.key === "F2" && nodeId) {
      event.preventDefault();
      event.stopPropagation();
      startExplorerNameEdit(nodeId);
      return;
    }
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "x") {
      event.preventDefault();
      if (hasLocalEdits("Apply or discard local edits before moving nodes")) return;
      const documentValue = draftDocument ?? serverDocument;
      if (!documentValue || !nodeId || nodeId === documentValue.root.id) return;
      pendingExplorerMove = { nodeId, documentKey: jsonKey(documentValue), targetId: null };
      event.target.classList.add("dragging");
      setStatus("Move armed. Focus a container and press Ctrl/Cmd+V; Escape cancels.", "ok");
      return;
    }
    if (event.key.toLowerCase() === "v" && pendingExplorerMove) {
      event.preventDefault();
      const documentValue = draftDocument ?? serverDocument;
      if (nodeId && canExplorerMove(documentValue, pendingExplorerMove.nodeId, nodeId)) {
        pendingExplorerMove.targetId = nodeId;
        void moveExplorerNode(pendingExplorerMove.nodeId, nodeId);
      } else setStatus("Focus a different panel, list, or grid to move the node.", "error");
      return;
    }
    if (event.key === "Escape" && pendingExplorerMove) {
      event.preventDefault();
      clearPendingExplorerMove("Move cancelled");
      return;
    }
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      const nodes = [...ui.explorerTree.querySelectorAll("button[data-explorer-node-id]")];
      const index = nodes.indexOf(event.target);
      const next = nodes[index + (event.key === "ArrowDown" ? 1 : -1)];
      if (next) { event.preventDefault(); next.focus(); }
    }
  });
  ui.explorerTree?.addEventListener("dblclick", (event) => {
    const target = event.target instanceof Element ? event.target.closest("button[data-explorer-node-id]") : null;
    if (!target?.dataset.explorerNodeId) return;
    event.preventDefault();
    event.stopPropagation();
    startExplorerNameEdit(target.dataset.explorerNodeId);
  });
  ui.explorerTree?.addEventListener("dragstart", (event) => {
    const target = event.target instanceof Element ? event.target.closest("button[data-explorer-node-id]") : null;
    if (!target) return;
    if (hasLocalEdits("Apply or discard local edits before moving nodes")) {
      event.preventDefault();
      return;
    }
    const documentValue = draftDocument ?? serverDocument;
    const nodeId = target.dataset.explorerNodeId;
    if (!documentValue || !nodeId || nodeId === documentValue.root.id) {
      event.preventDefault();
      return;
    }
    pendingExplorerMove = { nodeId, documentKey: jsonKey(documentValue), targetId: null };
    event.dataTransfer?.setData("text/plain", nodeId);
    if (event.dataTransfer) event.dataTransfer.effectAllowed = "move";
    target.classList.add("dragging");
  });
  ui.explorerTree?.addEventListener("dragover", (event) => {
    const target = event.target instanceof Element ? event.target.closest("button[data-explorer-node-id]") : null;
    const documentValue = draftDocument ?? serverDocument;
    if (!target || !pendingExplorerMove || !canExplorerMove(documentValue, pendingExplorerMove.nodeId, target.dataset.explorerNodeId)) return;
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = "move";
    ui.explorerTree.querySelectorAll(".drop-target").forEach((button) => button.classList.remove("drop-target"));
    pendingExplorerMove.targetId = target.dataset.explorerNodeId;
    target.classList.add("drop-target");
  });
  ui.explorerTree?.addEventListener("drop", (event) => {
    event.preventDefault();
    const target = event.target instanceof Element ? event.target.closest("button[data-explorer-node-id]") : null;
    if (target && pendingExplorerMove?.targetId === target.dataset.explorerNodeId) void moveExplorerNode(pendingExplorerMove.nodeId, target.dataset.explorerNodeId);
    else clearPendingExplorerMove("Move cancelled");
  });
  ui.explorerTree?.addEventListener("dragend", () => {
    if (pendingExplorerMove) clearPendingExplorerMove();
  });
  ui.addPanelButton?.addEventListener("click", () => void addPanel());
  ui.deleteNodeButton?.addEventListener("click", () => void removeSelectedNode());
  ui.editorLayerUp?.addEventListener("click", () => void adjustSelectedLayer(1));
  ui.editorLayerDown?.addEventListener("click", () => void adjustSelectedLayer(-1));
  const undoInspector = async () => {
    if (inspectorEdit) {
      await flushInspectorAutosave();
      if (inspectorSaveInFlight) return;
      if (inspectorEdit) return discardInspectorEdit();
    }
    await requestHistoryAction("undo", {}, ui.inspectorUndo);
  };
  ui.inspectorUndo?.addEventListener("click", () => { void undoInspector(); });
  ui.toolbarUndo?.addEventListener("click", () => { void requestHistoryAction("undo", {}, ui.toolbarUndo); });
  ui.historyUndo?.addEventListener("click", () => { void requestHistoryAction("undo", {}, ui.historyUndo); });
  ui.toolbarRedo?.addEventListener("click", () => { void requestHistoryAction("redo", {}, ui.toolbarRedo); });
  ui.historyRedo?.addEventListener("click", () => { void requestHistoryAction("redo", {}, ui.historyRedo); });
  ui.connectionForm?.addEventListener("submit", (event) => void saveConnection(event));
  ui.connectionDeleteButton?.addEventListener("click", () => void deleteConnection());
  ui.connectionClearButton?.addEventListener("click", clearConnectionSelection);
  ui.interactionForm?.addEventListener("submit", (event) => void saveInteraction(event));
  ui.interactionDelete?.addEventListener("click", () => void deleteInteraction());
  ui.interactionCancel?.addEventListener("click", closeInteractionEditor);
  ui.interactionSource?.addEventListener("change", () => {
    if (!interactionDraft) return;
    const documentValue = draftDocument ?? serverDocument;
    const source = documentRelations(documentValue).nodes.get(ui.interactionSource.value);
    interactionDraft.sourceId = ui.interactionSource.value;
    interactionDraft.event = source?.type === "input" ? "input" : "click";
    populateInteractionEditor();
  });
  ui.interactionTarget?.addEventListener("change", () => {
    if (!interactionDraft) return;
    interactionDraft.targetId = ui.interactionTarget.value;
    populateInteractionEditor();
  });
  ui.interactionProperty?.addEventListener("change", () => {
    if (!interactionDraft) return;
    interactionDraft.property = ui.interactionProperty.value;
    populateInteractionEditor();
  });
  ui.interactionOperation?.addEventListener("change", () => {
    if (!interactionDraft) return;
    interactionDraft.operation = ui.interactionOperation.value;
    populateInteractionEditor();
  });
  ui.interactionValue?.addEventListener("input", () => {
    if (interactionDraft) interactionDraft.value = ui.interactionValue.value;
  });
  ui.connectionSource?.addEventListener("change", () => {
    if (connectionBaseRevision === null) connectionBaseRevision = documentBaseRevision ?? serverRevision;
    connectionDraft.fromPanelId = ui.connectionSource.value;
    connectionDraft.toPanelId = "";
    connectionDraft.triggerNodeId = "";
    editingConnectionId = null;
    renderConnections(draftDocument ?? serverDocument);
  });
  ui.connectionTarget?.addEventListener("change", () => {
    if (connectionBaseRevision === null) connectionBaseRevision = documentBaseRevision ?? serverRevision;
    connectionDraft.toPanelId = ui.connectionTarget.value;
    renderConnections(draftDocument ?? serverDocument);
  });
  ui.connectionTrigger?.addEventListener("change", () => {
    if (connectionBaseRevision === null) connectionBaseRevision = documentBaseRevision ?? serverRevision;
    connectionDraft.triggerNodeId = ui.connectionTrigger.value;
  });
  ui.connectionHideStarting?.addEventListener("change", () => {
    if (connectionBaseRevision === null) connectionBaseRevision = documentBaseRevision ?? serverRevision;
    connectionDraft.hideStartingPanel = ui.connectionHideStarting.checked;
  });
  ui.createCategoryButton?.addEventListener("click", async () => {
    const name = ui.newCategoryName.value.trim();
    if (!name) return setStatus("Category name is required", "error");
    try { await runAction("createCategory", { name }, { button: ui.createCategoryButton, success: "Category created" }); }
    catch { /* runAction already reports the failure */ }
  });
  ui.moveCategoryButton?.addEventListener("click", async () => {
    const selected = selectedLibraryItem();
    if (!selected) return setStatus("Select a library document to move", "error");
    try {
      await runAction("setCategory", {
        id: selected.id,
        bucket: selected.bucket,
        category: ui.saveCategory.value,
      }, { button: ui.moveCategoryButton, success: "Category updated" });
      await refreshLibrary();
    } catch { /* runAction already reports the failure */ }
  });
  for (const field of [ui.inspectorAlign, ui.inspectorPosition, ui.inspectorSize, ui.inspectorOffset, ui.inspectorAnchor, ui.inspectorVisible, ui.inspectorZindex, ui.inspectorPadding, ui.inspectorGap, ui.inspectorTextSize, ui.inspectorFont, ui.inspectorStrokeThickness, ui.inspectorCornerRadius, ui.inspectorTransparency]) {
    field?.addEventListener("input", () => touchInspectorEdit());
    field?.addEventListener("change", () => touchInspectorEdit({ immediate: true }));
    field?.addEventListener("blur", () => { if (inspectorEdit) void flushInspectorAutosave(); });
  }
  for (const [field, maximum] of [[ui.inspectorPadding, 1000], [ui.inspectorGap, 1000]]) {
    field?.addEventListener("input", () => {
      if (field.validity?.badInput) return;
      const text = String(field.value ?? "").trim();
      if (!text) return;
      const value = Number(text);
      if (Number.isFinite(value)) field.value = String(Math.max(0, Math.min(maximum, value)));
    });
  }
  const commitInspectorHex = (force = false) => {
    const documentValue = draftDocument ?? serverDocument;
    const node = selectedNode(documentValue);
    const target = inspectorColorTarget;
    if (!node || !ui.inspectorColorValue) return true;
    const key = inspectorColorEditorKey(documentValue, node);
    if (!force && !inspectorColorTouched.has(key) && !inspectorColorDrafts.has(target)) return true;
    try {
      const value = hexToRgb(ui.inspectorColorValue.value);
      if (key.startsWith("gradient:")) {
        if (!appearanceCapabilities(node).has("gradient")) return true;
        recordInspectorGradientColor(documentValue, node, inspectorGradientStop, value);
      } else {
        if (!appearanceCapabilities(node).has(target)) return true;
        recordInspectorColor(documentValue, node, target, value);
      }
      clearEditorError();
      renderInspectorColorControls(documentValue, node, { syncHex: true });
      return true;
    } catch (error) {
      editorError(error instanceof Error ? error.message : String(error));
      return false;
    }
  };
  ui.inspectorColorValue?.addEventListener("input", () => {
    const documentValue = draftDocument ?? serverDocument;
    const node = selectedNode(documentValue);
    if (!node) return;
    const key = inspectorColorEditorKey(documentValue, node);
    if (key.startsWith("gradient:") ? !appearanceCapabilities(node).has("gradient") : !appearanceCapabilities(node).has(inspectorColorTarget)) return;
    inspectorColorTouched.add(key);
    beginInspectorEdit();
    const value = String(ui.inspectorColorValue.value || "").trim();
    if (!value || /^#?[0-9a-f]{6}$/i.test(value)) commitInspectorHex(true);
  });
  ui.inspectorColorValue?.addEventListener("change", () => { commitInspectorHex(true); });
  ui.inspectorColorValue?.addEventListener("blur", () => { if (inspectorEdit) void flushInspectorAutosave(); });
  ui.inspectorColorTarget?.addEventListener("change", () => {
    const documentValue = draftDocument ?? serverDocument;
    const node = selectedNode(documentValue);
    if (!node) return;
    const nextTarget = ui.inspectorColorTarget.value;
    if (!commitInspectorHex()) {
      ui.inspectorColorTarget.value = inspectorColorTarget;
      return;
    }
    if (!appearanceCapabilities(node).has(nextTarget)) {
      ui.inspectorColorTarget.value = inspectorColorTarget;
      return;
    }
    inspectorColorTarget = nextTarget;
    clearEditorError();
    renderInspectorColorControls(documentValue, node, { syncHex: true });
  });
  ui.inspectorGradientMode?.addEventListener("change", () => {
    const documentValue = draftDocument ?? serverDocument;
    const node = selectedNode(documentValue);
    if (!node || !appearanceCapabilities(node).has("gradient")) return;
    const mode = ui.inspectorGradientMode.value;
    const previousMode = inspectorGradientMode(documentValue, node);
    if (!commitInspectorHex()) return;
    beginInspectorEdit();
    ui.inspectorGradientMode.value = mode;
    if (mode === "theme") recordInspectorGradient(documentValue, node, undefined);
    else if (mode === "solid") recordInspectorGradient(documentValue, node, false);
    else {
      const current = inspectorGradientValue(documentValue, node);
      if (previousMode !== "gradient") {
        const baseTarget = inspectorGradientBaseTarget(node);
        if (appearanceCapabilities(node).has(baseTarget)) recordInspectorColor(documentValue, node, baseTarget, [255, 255, 255]);
      }
      recordInspectorGradient(documentValue, node, current && current !== false ? current : themeGradientSpec(resolveTheme(documentValue.theme)));
    }
    if (mode === "gradient") inspectorColorTarget = "gradient";
    else if (inspectorColorTarget === "gradient") inspectorColorTarget = ["color", "bg", "strokeColor"].find((target) => appearanceCapabilities(node).has(target)) || "";
    renderInspectorColorControls(documentValue, node, { syncHex: true });
    scheduleInspectorAutosave({ immediate: true });
  });
  ui.inspectorGradientRemoveBase?.addEventListener("click", () => {
    const documentValue = draftDocument ?? serverDocument;
    const node = selectedNode(documentValue);
    const baseTarget = inspectorGradientBaseTarget(node);
    if (!node || inspectorGradientMode(documentValue, node) !== "gradient" || !appearanceCapabilities(node).has(baseTarget)) return;
    if (sameRgb(inspectorColorValue(documentValue, node, baseTarget), [255, 255, 255])) return;
    beginInspectorEdit();
    recordInspectorColor(documentValue, node, baseTarget, [255, 255, 255]);
    clearEditorError();
    renderInspectorColorControls(documentValue, node, { syncHex: true });
    scheduleInspectorAutosave({ immediate: true });
  });
  ui.inspectorGradientStop?.addEventListener("change", () => {
    const documentValue = draftDocument ?? serverDocument;
    const node = selectedNode(documentValue);
    if (!node || !appearanceCapabilities(node).has("gradient")) return;
    const nextStop = ui.inspectorGradientStop.value === "end" ? "end" : "start";
    if (!commitInspectorHex()) return;
    inspectorGradientStop = nextStop;
    ui.inspectorGradientStop.value = nextStop;
    renderInspectorColorControls(documentValue, node, { syncHex: true });
  });
  ui.inspectorGradientRotation?.addEventListener("input", () => {
    const documentValue = draftDocument ?? serverDocument;
    const node = selectedNode(documentValue);
    const rotationInput = ui.inspectorGradientRotation;
    const rotationText = rotationInput?.value ?? "";
    if (!node || !rotationInput || !appearanceCapabilities(node).has("gradient") || inspectorGradientMode(documentValue, node) !== "gradient") return;
    try {
      const rotation = parseOptionalInspectorNumber(rotationInput, "gradient rotation", 0, 360);
      if (rotation === null) return;
      beginInspectorEdit();
      if (document.activeElement === rotationInput) rotationInput.value = rotationText;
      const current = inspectorGradientValue(documentValue, node);
      recordInspectorGradient(documentValue, node, { colors: [ [...current.colors[0]], [...current.colors[1]] ], rotation });
      clearEditorError();
    } catch (error) { editorError(error instanceof Error ? error.message : String(error)); }
  });
  ui.inspectorGradientRotation?.addEventListener("change", () => { if (inspectorEdit) void flushInspectorAutosave(); });
  ui.inspectorGradientRotation?.addEventListener("blur", () => { if (inspectorEdit) void flushInspectorAutosave(); });
  ui.inspectorColorBrightness?.addEventListener("input", (event) => {
    const documentValue = draftDocument ?? serverDocument;
    const node = selectedNode(documentValue);
    const key = inspectorColorEditorKey(documentValue, node);
    if (!node || (key.startsWith("gradient:") ? !appearanceCapabilities(node).has("gradient") : !appearanceCapabilities(node).has(inspectorColorTarget))) return;
    const currentValue = key.startsWith("gradient:")
      ? inspectorGradientValue(documentValue, node).colors[inspectorGradientStop === "end" ? 1 : 0]
      : inspectorColorValue(documentValue, node, inspectorColorTarget);
    const current = inspectorColorHsl.get(key) || { ...rgbToHsl(currentValue), source: jsonKey(currentValue) };
    updateInspectorColorFromHsl(documentValue, node, { ...current, l: Number(event.target.value) / 100 });
  });
  ui.inspectorColorBrightness?.addEventListener("change", () => { if (inspectorEdit) void flushInspectorAutosave(); });
  ui.inspectorColorBrightness?.addEventListener("blur", () => { if (inspectorEdit) void flushInspectorAutosave(); });
  ui.inspectorColorBrightness?.addEventListener("pointerdown", () => { inspectorColorGestureActive = true; });
  ui.inspectorColorBrightness?.addEventListener("pointerup", () => { inspectorColorGestureActive = false; if (inspectorEdit) void flushInspectorAutosave(); });
  let inspectorWheelPointerId = null;
  ui.inspectorColorWheel?.addEventListener("pointerdown", (event) => {
    if (event.button !== 0) return;
    const documentValue = draftDocument ?? serverDocument;
    const node = selectedNode(documentValue);
    const key = node ? inspectorColorEditorKey(documentValue, node) : "";
    if (!node || (key.startsWith("gradient:") ? !appearanceCapabilities(node).has("gradient") : !appearanceCapabilities(node).has(inspectorColorTarget))) return;
    event.preventDefault();
    event.stopPropagation();
    inspectorColorGestureActive = true;
    inspectorWheelPointerId = event.pointerId;
    ui.inspectorColorWheel.setPointerCapture?.(event.pointerId);
    updateInspectorColorFromWheel(event);
  });
  ui.inspectorColorWheel?.addEventListener("pointermove", (event) => {
    if (inspectorWheelPointerId !== event.pointerId) return;
    event.preventDefault();
    updateInspectorColorFromWheel(event);
  });
  const stopInspectorWheel = (event) => {
    if (inspectorWheelPointerId !== event.pointerId) return;
    inspectorWheelPointerId = null;
    inspectorColorGestureActive = false;
    try { ui.inspectorColorWheel.releasePointerCapture?.(event.pointerId); } catch {}
    if (inspectorEdit) void flushInspectorAutosave();
  };
  ui.inspectorColorWheel?.addEventListener("pointerup", stopInspectorWheel);
  ui.inspectorColorWheel?.addEventListener("pointercancel", stopInspectorWheel);
  ui.documentEditor.addEventListener("input", () => {
    if (inspectorEdit) {
      ui.documentEditor.value = pretty(draftDocument);
      guardInspectorEdit("editing the document source");
      return;
    }
    markDocumentDirty();
    try {
      draftDocument = parseEditor(ui.documentEditor.value, "document", validateDocument);
      ui.documentErrors.textContent = "";
      renderPreview();
    } catch (error) {
      draftDocument = null;
      ui.documentErrors.textContent = error instanceof Error ? error.message : String(error);
      updateUi();
    }
  });
  ui.stateEditor.addEventListener("input", () => {
    markStateDirty();
    try {
      draftState = readStateDraft();
      ui.stateErrors.textContent = "";
      renderPreview();
    } catch (error) {
      draftState = null;
      ui.stateErrors.textContent = error instanceof Error ? error.message : String(error);
      updateUi();
    }
  });
  ui.documentEditor.addEventListener("blur", () => { if (!documentDirty) ui.documentEditor.value = pretty(serverDocument); });
  ui.stateEditor.addEventListener("blur", () => { if (!stateDirty) ui.stateEditor.value = pretty(serverState) || "{}"; });
  ui.applyDocumentButton.addEventListener("click", async () => {
    if (guardInspectorEdit("applying document source edits")) return;
    if (inlineEdit && !cancelInlineEdit()) return;
    try {
      const documentValue = readDocumentDraft();
      draftDocument = documentValue;
      await runAction("setDocument", { document: documentValue }, { button: ui.applyDocumentButton, expectedRevision: documentBaseRevision ?? serverRevision, forceDocument: true, forceState: documentValue.previewState !== undefined, success: "Document applied" });
    } catch { /* validation and runAction already report the failure */ }
  });
  ui.applyStateButton.addEventListener("click", async () => {
    try {
      const state = readStateDraft();
      draftState = state;
      await runAction("setState", { state }, { button: ui.applyStateButton, expectedRevision: stateBaseRevision ?? serverRevision, forceState: true, success: "State applied" });
    } catch { /* validation and runAction already report the failure */ }
  });
  ui.newUiButton.addEventListener("click", () => void loadStarterTemplate(ui.newUiButton));
  ui.starterTemplateButton.addEventListener("click", () => void loadStarterTemplate(ui.starterTemplateButton));
  ui.refreshButton.addEventListener("click", () => void refreshState());
  // Discard must not blur an inline editor into another save before the click.
  ui.discardButton.addEventListener("pointerdown", (event) => event.preventDefault());
  ui.discardButton.addEventListener("click", discardLocalEdits);
  ui.resetButton.addEventListener("click", () => {
    if (guardInspectorEdit("resetting the preview")) return;
    if (inlineEdit && !cancelInlineEdit()) return;
    resetPreviewPan();
    void runAction("reset", {}, { button: ui.resetButton, forceDocument: true, forceState: true });
  });
  ui.publishButton.addEventListener("click", async () => {
    if (!serverDocument) return setStatus("Apply a UiDocument before sending it to Studio", "error");
    if (hasLocalEdits("Apply local edits before sending to Studio")) return;
    try { await runAction("publish", {}, { button: ui.publishButton, success: "Published through the shared Studio path" }); }
    catch { /* runAction already reports the failure */ }
  });
  ui.saveButton.addEventListener("click", async () => {
    if (!serverDocument) return setStatus("Apply a UiDocument before saving", "error");
    if (hasLocalEdits("Apply local edits before saving")) return;
    const name = ui.saveName.value.trim();
    try {
      await runAction("save", {
        ...(name ? { name } : {}),
        bucket: ui.saveBucket.value === "ai" ? "ai" : "my",
        category: ui.saveCategory.value,
        includePreviewState: ui.includePreviewState.checked,
      }, { button: ui.saveButton, success: "Document saved to the library" });
      await refreshLibrary();
    } catch { /* runAction already reports the failure */ }
  });
  ui.listButton.addEventListener("click", () => void refreshLibrary());
  ui.librarySelect.addEventListener("change", () => { ui.loadButton.disabled = !ui.librarySelect.value; });
  ui.loadButton.addEventListener("click", async () => {
    if (!ui.librarySelect.value) return;
    const selected = selectedLibraryItem();
    if (!selected) return setStatus("Select a visible library document", "error");
    await loadLibraryItem(selected, ui.loadButton);
  });
  ui.exportButton.addEventListener("click", async () => {
    if (!serverDocument) return setStatus("Apply a UiDocument before exporting", "error");
    if (hasLocalEdits("Apply local edits before exporting")) return;
    if (ui.exportFormat?.value === "react") return void exportReact();
    ui.exportButton.disabled = true;
    setStatus("Exporting…");
    try {
      const data = await postAction("export", { includePreviewState: ui.includePreviewState.checked });
      const documentValue = data.document ?? serverDocument;
      validateDocument(documentValue);
      const base = String(documentValue.name || "ui-document").replace(/[^a-z0-9_-]+/gi, "-").replace(/^-|-$/g, "") || "ui-document";
      if (!data.saved) downloadJson(`${base}.json`, documentValue);
      setStatus(data.saved ? `Saved in BuildKit: ${data.saved.directory}` : "JSON bundle exported", "ok");
    } catch (error) {
      setStatus(`Export failed: ${error instanceof Error ? error.message : String(error)}`, "error");
    } finally { ui.exportButton.disabled = false; }
  });
  async function exportReact() {
    ui.exportButton.disabled = true;
    setStatus("Exporting React Lua source…");
    try {
      const data = await postAction("exportReact", { includePreviewState: ui.includePreviewState.checked });
      renderReactExportResults(data);
      const errorCount = (data.diagnostics || []).filter((d) => d.level === "error").length;
      if (errorCount > 0) {
        setStatus(`React export blocked: ${errorCount} issue${errorCount === 1 ? "" : "s"} to resolve (see below)`, "error");
      } else {
        if (!data.saved) for (const file of data.files || []) downloadText(file.name, file.source);
        setStatus(data.saved ? `Saved in BuildKit: ${data.saved.directory}` : `React Lua source exported (${(data.files || []).length} file${(data.files || []).length === 1 ? "" : "s"})`, "ok");
      }
    } catch (error) {
      setStatus(`React export failed: ${error instanceof Error ? error.message : String(error)}`, "error");
    } finally { ui.exportButton.disabled = false; }
  }
  function renderReactExportResults(data) {
    if (!ui.reactExportResults) return;
    ui.reactExportResults.hidden = false;
    ui.reactExportDiagnostics.replaceChildren();
    for (const diagnostic of data.diagnostics || []) {
      const item = document.createElement("li");
      item.className = `react-export-diagnostic react-export-diagnostic-${diagnostic.level}`;
      item.textContent = diagnostic.nodeId ? `${diagnostic.level}: ${diagnostic.message} (node ${diagnostic.nodeId})` : `${diagnostic.level}: ${diagnostic.message}`;
      ui.reactExportDiagnostics.append(item);
    }
    ui.reactExportFiles.replaceChildren();
    for (const file of data.files || []) {
      const row = document.createElement("div");
      row.className = "react-export-file";
      const name = document.createElement("code");
      name.textContent = file.name;
      const downloadBtn = document.createElement("button");
      downloadBtn.type = "button";
      downloadBtn.textContent = "Download";
      downloadBtn.addEventListener("click", () => downloadText(file.name, file.source));
      const copyBtn = document.createElement("button");
      copyBtn.type = "button";
      copyBtn.textContent = "Copy";
      copyBtn.addEventListener("click", async () => {
        try {
          await navigator.clipboard.writeText(file.source);
          setStatus(`Copied ${file.name}`, "ok");
        } catch {
          setStatus(`Could not copy ${file.name}; use Download instead`, "error");
        }
      });
      row.append(name, downloadBtn, copyBtn);
      ui.reactExportFiles.append(row);
    }
  }
  ui.exportFormat?.addEventListener("change", async () => {
    const defaultExportFormat = ui.exportFormat.value === "react" ? "react" : "json";
    try {
      await postAction("updateExportSettings", { defaultExportFormat });
    } catch (error) {
      setStatus(`Could not save export format preference: ${error instanceof Error ? error.message : String(error)}`, "error");
    }
  });
  void (async () => {
    if (!ui.exportFormat) return;
    try {
      const data = await requestJson("./ui/action", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "exportSettings" }),
      });
      if (data?.settings?.defaultExportFormat === "react") ui.exportFormat.value = "react";
    } catch { /* keep the json default if the preference can't be read */ }
  })();
  ui.importFile.addEventListener("change", async () => {
    const file = ui.importFile.files?.[0];
    ui.importFile.value = "";
    if (!file) return;
    try {
      const raw = JSON.parse(await file.text());
      const documentValue = raw;
      validateDocument(documentValue);
      draftDocument = documentValue;
      markDocumentDirty();
      ui.documentEditor.value = pretty(documentValue);
      ui.documentErrors.textContent = "";
      if (raw.previewState !== undefined) {
        draftState = validateState(raw.previewState, "document.previewState");
        markStateDirty();
        ui.stateEditor.value = pretty(draftState);
        ui.stateErrors.textContent = "";
      }
      renderPreview();
      setStatus(`Imported ${file.name}; apply it when ready`, "ok");
    } catch (error) {
      setStatus(`Import failed: ${error instanceof Error ? error.message : String(error)}`, "error");
    }
  });
  ui.imageFile.addEventListener("change", () => {
    const file = ui.imageFile.files?.[0];
    ui.imageFile.value = "";
    void importImage(file);
  });
  ui.imageList.addEventListener("click", (event) => {
    const target = event.target instanceof Element ? event.target.closest("button[data-image-id]") : null;
    if (target?.dataset.imageId) void uploadImage(target.dataset.imageId);
  });
  ui.saveSettingsButton.addEventListener("click", () => void saveSettings());
}

async function init() {
  const modeTitle = CONNECTIONS_MODE ? "HUD Connections" : "HUD Positioning";
  document.title = `buildkit ${modeTitle}`;
  const heading = document.querySelector("h1");
  if (heading) heading.textContent = modeTitle;
  applyUiNavigation();
  applyPreviewMode();
  bindPreviewEvents();
  bindControls();
  document.addEventListener("keydown", handleKeyboardShortcut);
  applyPreviewPan();
  ui.stateEditor.value = "{}";
  renderPreview();
  try { await getState("initial"); }
  catch (error) { setConnection(false, "Offline"); setStatus(`Simulation unavailable: ${error instanceof Error ? error.message : String(error)}`, "error"); }
  await Promise.allSettled([loadSettings(), refreshLibrary(), refreshReusableImages()]);
  window.addEventListener("focus", () => { void refreshLibrary(); void refreshReusableImages(); });
  updateUi();
  publishReady();
  pollTimer = window.setTimeout(poll, POLL_MS);
}

const PANEL_LAYOUT_KEY = CONNECTIONS_MODE ? "buildkit-ui-connections-layout" : "buildkit-ui-positioning-layout";
const workbenchPanels = [...document.querySelectorAll(".workbench-panel[data-panel]")];
const panelMenu = document.getElementById("panel-menu");
const panelMenuButton = document.getElementById("panel-menu-button");
const panelsMenu = document.getElementById("panels-menu");
const previewViewport = document.getElementById("preview-viewport");
if (ui.viewportPreset && [...ui.viewportPreset.options].some((option) => option.value === viewportPreset)) ui.viewportPreset.value = viewportPreset;

let viewportResizeQueued = false;
const queueViewportRefit = () => {
  if (CAPTURE_MODE || viewportResizeQueued) return;
  viewportResizeQueued = true;
  requestAnimationFrame(() => { viewportResizeQueued = false; applyViewportPreset(); });
};
const viewportResizeObserver = typeof ResizeObserver === "function" && previewViewport ? new ResizeObserver(() => {
  queueViewportRefit();
}) : null;
viewportResizeObserver?.observe(previewViewport);
window.addEventListener("resize", queueViewportRefit);

const previewHeader = document.querySelector(".section-heading");
let previewHeaderHeight = "";
const syncPreviewHeaderHeight = () => {
  if (!previewHeader || CAPTURE_MODE) return;
  const height = `${Math.ceil(previewHeader.getBoundingClientRect().height)}px`;
  if (height === previewHeaderHeight) return;
  previewHeaderHeight = height;
  document.documentElement.style.setProperty("--preview-header-height", height);
  queueViewportRefit();
};
const previewHeaderObserver = typeof ResizeObserver === "function" && previewHeader ? new ResizeObserver(syncPreviewHeaderHeight) : null;
previewHeaderObserver?.observe(previewHeader);
syncPreviewHeaderHeight();

ui.settingsCard?.querySelector("summary")?.addEventListener("pointerdown", (event) => {
  if (!(event.target instanceof Element) || !event.target.closest("button")) event.stopImmediatePropagation();
}, true);

panelLayoutController = setupPanelLayout({
  panels: workbenchPanels,
  toolbar: document.querySelector("#toolbar"),
  menu: document.getElementById("panel-menu-list"),
  storageKey: PANEL_LAYOUT_KEY,
  defaultDock: CONNECTIONS_MODE
    ? { explorer: "left", history: "right" }
    : { explorer: "left", history: "right", "positioning-view": "right" },
  dockSizes: { left: 238, right: 286 },
  onViewportChange: ({ left, top, right, bottom }) => {
    for (const [name, value] of Object.entries({ left, top, right, bottom })) {
      previewViewport?.style.setProperty(`--layout-${name}`, `${value}px`);
      document.documentElement.style.setProperty(`--layout-${name}`, `${value}px`);
    }
    renderConnectionWires(renderSourceDocument());
    queueViewportRefit();
  },
});

let savedPanelLayout = null;
try { savedPanelLayout = JSON.parse(localStorage.getItem(PANEL_LAYOUT_KEY) || "null"); } catch {}
for (const panel of workbenchPanels.filter((item) => ["library", "settings"].includes(item.dataset.panel))) {
  if (savedPanelLayout?.panels?.[panel.id]) continue;
  panel.dataset.open = "false";
  panel.hidden = true;
  const toggle = panelMenu?.querySelector(`input[data-panel="${CSS.escape(panel.id)}"]`);
  if (toggle) toggle.checked = false;
}
panelLayoutController.update();

function syncPanelsMenu() {
  const open = Boolean(panelsMenu?.open);
  if (panelMenu) panelMenu.hidden = !open;
  panelMenuButton?.setAttribute("aria-expanded", String(open));
}

panelsMenu?.addEventListener("toggle", syncPanelsMenu);
syncPanelsMenu();
document.addEventListener("pointerdown", (event) => {
  if (!(event.target instanceof Element) || event.target.closest("#panels-menu, #data-menu")) return;
  if (panelsMenu?.open) {
    panelsMenu.open = false;
    syncPanelsMenu();
  }
  if (ui.dataMenu?.open) ui.dataMenu.open = false;
});
document.querySelectorAll("a[data-mode-link], a[data-hud-mode-link]").forEach((link) => link.addEventListener("click", (event) => {
  if (inspectorEdit) {
    event.preventDefault();
    if (link.dataset.pendingNavigation === "true") return;
    link.dataset.pendingNavigation = "true";
    const href = link.href;
    void flushInspectorAutosave().then((saved) => {
      delete link.dataset.pendingNavigation;
      if (saved && !inspectorEdit && !documentDirty && !stateDirty) window.location.assign(href);
    });
    return;
  }
  if ((documentDirty || stateDirty) && !window.confirm("You have unapplied edits. Leave the UI Workbench?")) event.preventDefault();
}));

window.__buildkitUiReady = false;
window.__buildkitUi = { validateDocument, scrollAxis, renderPreview, get revision() { return serverRevision; } };
void init();
