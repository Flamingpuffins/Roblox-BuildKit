import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import puppeteer, { type Browser, type Page } from "puppeteer";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { compileUiRuntime, findPositioningPanelIds } from "../src/ui-workbench.js";
import { importLibraryHud } from "../src/ui-library-import.js";

const viewer = new URL("../viewer/", import.meta.url);
const html = readFileSync(new URL("ui.html", viewer), "utf8");
const css = readFileSync(new URL("ui.css", viewer), "utf8");
const panelLayoutCss = readFileSync(new URL("panel-layout.css", viewer), "utf8");
const toolbarCss = readFileSync(new URL("toolbar.css", viewer), "utf8");
const js = readFileSync(new URL("ui.js", viewer), "utf8");
const navigationJs = readFileSync(new URL("workbench-nav.js", viewer), "utf8");
const colorWheelJs = readFileSync(new URL("color-wheel.js", viewer), "utf8");
const colorWheelCss = readFileSync(new URL("color-wheel.css", viewer), "utf8");
const uiActionsJs = readFileSync(new URL("ui-actions.js", viewer), "utf8");
const panelLayoutJs = readFileSync(new URL("panel-layout.js", viewer), "utf8");

const hudDocument = {
  version: 1,
  id: "hud",
  name: "HUD",
  theme: "noir",
  root: {
    id: "screen-root",
    type: "panel",
    size: "fill",
    padding: 0,
    gap: 0,
    cornerRadius: 0,
    strokeThickness: 0,
    transparency: 1,
    shadow: false,
    children: [
      { id: "shop", type: "panel", name: "Shop", anchor: "topleft", offset: "24,24", size: "220,120", padding: 10, bg: [30, 40, 52], children: [
        { id: "more", type: "button", name: "More button", text: "MORE", position: "10,10", size: "160,36" },
        { id: "alternate", type: "button", name: "Alternate button", text: "ALT", position: "10,60", size: "160,36" },
      ] },
      { id: "inventory", type: "panel", name: "Inventory", position: "280,24", size: "220,120", padding: 10, children: [{ id: "back", type: "button", name: "Back button", text: "BACK", size: "160,36" }] },
      { id: "rewards", type: "panel", name: "Rewards", position: "536,24", size: "220,120", padding: 10, children: [{ id: "claim", type: "button", name: "Claim button", text: "CLAIM", size: "160,36" }] },
    ],
  },
  initialState: { shopVisible: true, inventoryVisible: false, rewardsVisible: false },
  interactions: [],
  bindings: [
    { nodeId: "shop", property: "visible", key: "shopVisible" },
    { nodeId: "inventory", property: "visible", key: "inventoryVisible" },
    { nodeId: "rewards", property: "visible", key: "rewardsVisible" },
  ],
  images: [],
  connections: [
    { id: "shop-to-inventory", fromPanelId: "shop", toPanelId: "inventory", triggerNodeId: "more", hideStartingPanel: true },
    { id: "shop-to-rewards", fromPanelId: "shop", toPanelId: "rewards", triggerNodeId: "more", hideStartingPanel: true },
  ],
};

const hudDocumentWithoutConnections = (() => {
  const document = structuredClone(hudDocument);
  document.connections = [];
  return document;
})();

const crossPanelInteractionDocument = (() => {
  const document: any = structuredClone(hudDocumentWithoutConnections);
  document.id = "cross-panel-interaction";
  document.name = "Cross-panel interaction";
  document.root.children.find((node: any) => node.id === "inventory").children.push({
    id: "inventory-status",
    type: "label",
    name: "Inventory status",
    text: "Closed",
    position: "10,60",
    size: "180,24",
  });
  return document;
})();

const legacyDivergedSlotDocument = {
  version: 1,
  id: "legacy-slot",
  name: "Legacy slot",
  theme: "noir",
  root: {
    id: "legacy-root",
    type: "panel",
    size: "300,200",
    fill: "vertical",
    padding: 16,
    gap: 10,
    children: [
      { id: "layout-slot-1", type: "panel", size: "266,37.5", padding: 0, gap: 0, cornerRadius: 0, strokeThickness: 0, transparency: 1, shadow: false, children: [{ id: "legacy-title", type: "label", position: "12,8", size: "206,45.5", text: "Legacy" }] },
      { id: "legacy-sibling", type: "button", size: "160,36", text: "Sibling" },
    ],
  },
  initialState: {},
  interactions: [],
  bindings: [],
  images: [],
  connections: [],
};

const fanoutDocument = (() => {
  const document: any = structuredClone(hudDocument);
  document.root.children.push(
    { id: "bonus", type: "panel", name: "Bonus", position: "792,24", size: "220,120", padding: 10, children: [{ id: "bonus-button", type: "button", name: "Bonus button", text: "BONUS", size: "160,36" }] },
    { id: "quests", type: "panel", name: "Quests", position: "1048,24", size: "220,120", padding: 10, children: [{ id: "quests-button", type: "button", name: "Quests button", text: "QUESTS", size: "160,36" }] },
  );
  document.initialState.bonusVisible = false;
  document.initialState.questsVisible = false;
  return document;
})();

const chainDocument = (() => {
  const document = structuredClone(hudDocument);
  document.initialState = { shopVisible: true, inventoryVisible: false, rewardsVisible: false };
  document.connections = [
    { id: "shop-to-inventory", fromPanelId: "shop", toPanelId: "inventory", triggerNodeId: "more", hideStartingPanel: true },
    { id: "inventory-to-rewards", fromPanelId: "inventory", toPanelId: "rewards", triggerNodeId: "back", hideStartingPanel: true },
  ];
  return document;
})();

const transformDocument = {
  version: 1,
  id: "transform",
  name: "Transform",
  theme: "noir",
  root: {
    id: "screen-root",
    type: "panel",
    size: "fill",
    padding: 0,
    gap: 0,
    cornerRadius: 0,
    strokeThickness: 0,
    transparency: 1,
    shadow: false,
    children: [
      {
        id: "transform-panel",
        type: "panel",
        name: "Transform panel",
        position: "200,140",
        size: "240,140",
        padding: 10,
        children: [
          { id: "transform-button", type: "button", name: "Transform button", text: "Drag me", position: "20,20", size: "120,36" },
          { id: "transform-child", type: "label", text: "Child", position: "20,70", size: "120,24" },
        ],
      },
      { id: "unrelated-panel", type: "panel", name: "Unrelated", position: "600,140", size: "160,100", children: [] },
    ],
  },
  initialState: {},
  interactions: [],
  bindings: [],
  images: [],
  connections: [],
  positioning: { panelIds: ["transform-panel", "unrelated-panel"] },
};

const resizeTryDocument = (() => {
  const document: any = structuredClone(transformDocument);
  document.initialState = { clicked: false };
  document.interactions = [{ nodeId: "transform-button", event: "click", actions: [{ type: "set", key: "clicked", value: true }] }];
  return document;
})();

const numericInlineDocument = {
  version: 1,
  id: "numeric-inline",
  name: "Numeric inline",
  theme: "noir",
  root: {
    id: "numeric-root",
    type: "panel",
    size: "fill",
    padding: 0,
    children: [
      { id: "ready-label", type: "label", name: "Ready label", text: "Ready", position: "24,24", size: "180,30" },
      { id: "count-label", type: "label", name: "Count label", text: "Ready", position: "24,64", size: "180,30" },
      { id: "increment-button", type: "button", name: "Increment", text: "Increment", position: "24,104", size: "180,36" },
    ],
  },
  initialState: { count: 0 },
  interactions: [{ nodeId: "increment-button", event: "click", actions: [{ type: "increment", key: "count", value: 1 }] }],
  bindings: [{ nodeId: "count-label", property: "text", key: "count" }],
  images: [],
  connections: [],
};

const appearanceDocument = (() => {
  const document: any = structuredClone(hudDocument);
  document.root.children[0].children[0].bg = [0, 0, 0];
  document.root.children[0].children.push({ id: "status-label", type: "label", name: "Status label", text: "Ready", position: "10,106", size: "160,24", bg: [1, 2, 3], strokeColor: [4, 5, 6], cornerRadius: 7, transparency: 0.2, shadow: true });
  return document;
})();

const inspectorContractDocument = (() => {
  const document: any = structuredClone(appearanceDocument);
  document.root.children.push(
    { id: "input-control", type: "input", name: "Input control", placeholder: "Type", position: "24,190", size: "180,36" },
    { id: "scroll-panel", type: "panel", name: "Scroll panel", scroll: true, position: "232,190", size: "180,100", children: [] },
  );
  return document;
})();

const paddingDocument = {
  version: 1,
  id: "padding-contract",
  name: "Padding contract",
  theme: "noir",
  root: {
    id: "screen-root",
    type: "panel",
    size: "fill",
    padding: 0,
    gap: 0,
    transparency: 1,
    children: [
      {
        id: "padding-panel",
        type: "panel",
        name: "Padding panel",
        position: "24,24",
        size: "260,180",
        fill: "vertical",
        manualLayout: true,
        padding: 8,
        gap: 4,
        children: [{ id: "padding-child", type: "button", name: "Padding child", text: "Child", position: "8,8", size: "120,32" }],
      },
    ],
  },
  initialState: {},
  interactions: [],
  bindings: [],
  images: [],
  connections: [],
};

const explorerDndDocument = {
  version: 1,
  id: "explorer-dnd",
  name: "Explorer DnD",
  theme: "noir",
  root: {
    id: "screen-root",
    type: "panel",
    size: "fill",
    padding: 0,
    gap: 0,
    transparency: 1,
    children: [
      {
        id: "outer-panel",
        type: "panel",
        name: "Outer",
        position: "24,24",
        size: "240,180",
        children: [
          { id: "child-button", type: "button", name: "Child button", text: "Child", position: "12,12", size: "120,36" },
          { id: "inner-panel", type: "panel", name: "Inner", position: "12,64", size: "180,96", children: [{ id: "inner-label", type: "label", name: "Inner label", text: "Inner", position: "8,8", size: "100,24" }] },
        ],
      },
      { id: "destination-panel", type: "panel", name: "Destination", position: "320,24", size: "240,180", children: [] },
    ],
  },
  initialState: { childClicked: false },
  interactions: [{ nodeId: "child-button", event: "click", actions: [{ type: "set", key: "childClicked", value: true }] }],
  bindings: [],
  images: [],
  connections: [],
};

const autoLayoutDocument = {
  version: 1,
  id: "starter-ui-layout",
  name: "Starter UI layout",
  theme: "noir",
  root: {
    id: "starter-root",
    type: "panel",
    position: "1515,194",
    size: "404,353",
    fill: "vertical",
    padding: 16,
    gap: 10,
    children: [
      { id: "starter-title", type: "label", text: "Welcome", variant: "title", size: "180,32" },
      { id: "starter-status", type: "label", text: "Ready", size: "180,28" },
      { id: "starter-button", type: "button", text: "Try it", size: "180,40" },
    ],
  },
  initialState: { status: "Ready" },
  interactions: [{ nodeId: "starter-button", event: "click", actions: [{ type: "set", key: "status", value: "It works!" }] }],
  bindings: [{ nodeId: "starter-status", property: "text", key: "status" }],
  images: [],
  connections: [],
};

const fullWidthAutoLayoutDocument = (() => {
  const document: any = structuredClone(autoLayoutDocument);
  document.id = "starter-ui-full-width";
  document.name = "Starter UI full width";
  document.root.children[0].size = "100%,32";
  return document;
})();

const imageA = { id: "image-a", name: "Image A", mimeType: "image/png", dataBase64: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=" };
const imageB = { id: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb", name: "Image B", mimeType: "image/png", dataBase64: imageA.dataBase64 };
const hudDocumentWithImage = (() => {
  const document = structuredClone(hudDocument);
  document.images = [imageA];
  return document;
})();
const imageMetadata = { id: imageB.id, name: imageB.name, mimeType: imageB.mimeType, bytes: 68 };

type RequestRecord = { action: string; expectedRevision?: number; payload?: any };
type Runtime = {
  revision: number;
  document: any;
  state: Record<string, string | number | boolean>;
  requests: RequestRecord[];
  items: any[];
  categories: string[];
  history: { entries: { index: number; label: string }[]; index: number; canUndo: boolean; canRedo: boolean };
  historyPoints: { index: number; label: string; document: any }[];
  historyCursor: number;
  nextHistoryIndex: number;
};

let browser: Browser;
const screenshotPath = (name: string) => join(tmpdir(), name);
const clone = <T>(value: T): T => structuredClone(value);

function runtimeFor(document: any) {
  return compileUiRuntime(document);
}

function refreshHistory(runtime: Runtime) {
  runtime.history = {
    entries: runtime.historyPoints.map(({ index, label }) => ({ index, label })),
    index: runtime.historyCursor < 0 ? -1 : runtime.historyPoints[runtime.historyCursor].index,
    canUndo: runtime.historyCursor > 0,
    canRedo: runtime.historyCursor >= 0 && runtime.historyCursor < runtime.historyPoints.length - 1,
  };
}

function trimHistory(runtime: Runtime) {
  if (runtime.historyPoints.length <= 50) return;
  const removed = runtime.historyPoints.length - 50;
  runtime.historyPoints = runtime.historyPoints.slice(removed);
  runtime.historyCursor -= removed;
}

function rememberDocument(runtime: Runtime, document: any, label = "UI edit") {
  if (runtime.document && runtime.historyPoints.length > 0 && JSON.stringify(runtime.document) === JSON.stringify(document)) return;
  if (!runtime.document || (runtime.document.id !== undefined && runtime.document.id !== document.id)) {
    runtime.historyPoints = [{ index: runtime.nextHistoryIndex++, label: "Initial document", document: clone(document) }];
    runtime.historyCursor = 0;
  } else {
    runtime.historyPoints = runtime.historyPoints.slice(0, runtime.historyCursor + 1);
    runtime.historyPoints.push({ index: runtime.nextHistoryIndex++, label, document: clone(document) });
    runtime.historyCursor += 1;
    trimHistory(runtime);
  }
  refreshHistory(runtime);
}

function restoreHistoryPoint(runtime: Runtime, position: number) {
  const point = runtime.historyPoints[position];
  if (!point) return false;
  runtime.historyCursor = position;
  runtime.document = clone(point.document);
  runtime.state = clone(runtimeFor(runtime.document).initialState);
  runtime.revision += 1;
  refreshHistory(runtime);
  return true;
}

function snapshot(runtime: Runtime) {
  return { revision: runtime.revision, document: clone(runtime.document), state: clone(runtime.state), history: clone(runtime.history), runtime: clone(runtimeFor(runtime.document)) };
}

type HudOptions = { mode?: "connections" | "positioning"; width?: number; height?: number; document?: any };

function applyRuntimeAction(state: Record<string, string | number | boolean>, action: any, input?: string) {
  const value = action.value === "$input" ? input : action.value;
  if (action.type === "set") state[action.key] = value;
  else if (action.type === "increment") state[action.key] = Number(state[action.key]) + (value === undefined ? 1 : Number(value));
  else state[action.key] = !state[action.key];
}

async function openHud(options: HudOptions = { mode: "connections" }) {
  const page = await browser.newPage();
  await page.setViewport({ width: options.width ?? 1200, height: options.height ?? 800 });
  const runtime: Runtime = {
    revision: 1,
    document: clone(options.document ?? hudDocument),
    state: clone(runtimeFor(options.document ?? hudDocument).initialState),
    requests: [],
    items: [
      { id: "shop", name: "My Shop", bucket: "my", category: "" },
      { id: "shop", name: "AI Shop", bucket: "ai", category: "Combat" },
    ],
    categories: ["", "Combat"],
    history: { entries: [], index: -1, canUndo: false, canRedo: false },
    historyPoints: [],
    historyCursor: -1,
    nextHistoryIndex: 0,
  };
  rememberDocument(runtime, runtime.document, "Initial document");
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(String(error)));
  await page.setRequestInterception(true);
  page.on("request", (request) => void (async () => {
    const url = new URL(request.url());
    if (url.hostname !== "ui.test") return request.abort();
    if (["/ui-library-thumbnail.js", "/react-dom.js", "/react-visuals.js", "/library-card.js", "/ui-effects.js", "/ui-effects-renderer.js", "/ui-effects-editor.js", "/ui-effects-editor.css", "/ui-motion.js", "/ui-library-panel.js", "/ui-library-panel.css", "/ui-positioning.js", "/ui-positioning.css"].includes(url.pathname)) return request.respond({ status: 200, contentType: url.pathname.endsWith('.js') ? 'text/javascript' : 'text/css', body: readFileSync(new URL(url.pathname.slice(1), viewer), 'utf8') });
    if (url.pathname === "/ui.html") return request.respond({ status: 200, contentType: "text/html", body: html });
    if (url.pathname === "/ui.css") return request.respond({ status: 200, contentType: "text/css", body: css });
    if (url.pathname === "/panel-layout.css") return request.respond({ status: 200, contentType: "text/css", body: panelLayoutCss });
    if (url.pathname === "/toolbar.css") return request.respond({ status: 200, contentType: "text/css", body: toolbarCss });
    if (url.pathname === "/ui.js") return request.respond({ status: 200, contentType: "text/javascript", body: js });
    if (url.pathname === "/workbench-nav.js") return request.respond({ status: 200, contentType: "text/javascript", body: navigationJs });
    if (url.pathname === "/color-wheel.js") return request.respond({ status: 200, contentType: "text/javascript", body: colorWheelJs });
    if (url.pathname === "/color-wheel.css") return request.respond({ status: 200, contentType: "text/css", body: colorWheelCss });
    if (url.pathname === "/ui-actions.js") return request.respond({ status: 200, contentType: "text/javascript", body: uiActionsJs });
    if (url.pathname === "/panel-layout.js") return request.respond({ status: 200, contentType: "text/javascript", body: panelLayoutJs });
    if (url.pathname === "/ui/state") {
      const requested = Number(url.searchParams.get("revision"));
      return request.respond({ status: 200, contentType: "application/json", body: JSON.stringify(requested === runtime.revision ? { ok: true, revision: runtime.revision, unchanged: true } : { ok: true, snapshot: snapshot(runtime) }) });
    }
    if (url.pathname === "/ui/settings") return request.respond({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true, settings: { creatorType: "user", creatorId: "1", autoUploadImages: false, openCloudKeySet: false } }) });
    if (url.pathname !== "/ui/action" || request.method() !== "POST") return request.respond({ status: 404, contentType: "application/json", body: JSON.stringify({ ok: false, error: "not found" }) });

    const payload = JSON.parse(request.postData() || "{}");
    const action = String(payload.action || "");
    runtime.requests.push({ action, expectedRevision: payload.expectedRevision, payload });
    if (!["list", "export", "exportReact", "exportSettings", "updateExportSettings"].includes(action) && Number(payload.expectedRevision) !== runtime.revision) {
      return request.respond({ status: 409, contentType: "application/json", body: JSON.stringify({ ok: false, error: "UI changed: refresh before applying" }) });
    }
    if (action === "list") return request.respond({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true, items: runtime.items, categories: runtime.categories }) });
    if (action === "listImages") return request.respond({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true, images: [imageMetadata] }) });
    if (action === "libraryImage") return request.respond({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true, image: clone(imageB) }) });
    if (action === "reuseImage") {
      if (Number(payload.expectedRevision) !== runtime.revision) return request.respond({ status: 409, contentType: "application/json", body: JSON.stringify({ ok: false, error: "UI changed: refresh before applying" }) });
      const nextDocument = { ...clone(runtime.document), images: [clone(imageB)] };
      rememberDocument(runtime, nextDocument, "Reuse image");
      runtime.document = nextDocument;
      runtime.revision += 1;
      return request.respond({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true, imageId: imageB.id, snapshot: snapshot(runtime) }) });
    }
    if (action === "createCategory") {
      if (!runtime.categories.includes(payload.name)) runtime.categories.push(payload.name);
      return request.respond({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true, categories: runtime.categories }) });
    }
    if (action === "setCategory") {
      const item = runtime.items.find((entry) => entry.id === payload.id && entry.bucket === payload.bucket);
      if (item) item.category = payload.category;
      return request.respond({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true, categories: runtime.categories }) });
    }
    if (action === 'deleteLibrary') {
      if (Number(payload.expectedRevision) !== runtime.revision) return request.respond({status:409, contentType:'application/json', body:JSON.stringify({ok:false,error:'UI changed'})});
      runtime.items = runtime.items.filter(entry => entry.id !== payload.id || entry.bucket !== payload.bucket);
      return request.respond({status:200, contentType:'application/json', body:JSON.stringify({ok:true})});
    }
    if (action === "load") {
      return request.respond({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true, snapshot: snapshot(runtime), result: { id: payload.id, bucket: payload.bucket } }) });
    }
    if (action === "setDocument") {
      const nextDocument = payload.document;
      rememberDocument(runtime, nextDocument, String(payload.historyLabel || "UI edit"));
      runtime.document = clone(nextDocument);
      runtime.state = clone(runtimeFor(runtime.document).initialState);
      runtime.revision += 1;
    } else if (action === "undo" || action === "redo") {
      const nextPosition = runtime.historyCursor + (action === "undo" ? -1 : 1);
      if (!restoreHistoryPoint(runtime, nextPosition)) return request.respond({ status: 400, contentType: "application/json", body: JSON.stringify({ ok: false, error: `cannot ${action}` }) });
    } else if (action === "restoreHistory") {
      const position = runtime.historyPoints.findIndex((point) => point.index === Number(payload.index));
      if (!restoreHistoryPoint(runtime, position)) return request.respond({ status: 400, contentType: "application/json", body: JSON.stringify({ ok: false, error: "history entry not found" }) });
    } else if (action === "interact") {
      const compiled = runtimeFor(runtime.document);
      const interaction = compiled.interactions.find((item: any) => item.nodeId === payload.nodeId && item.event === payload.event);
      for (const interactionAction of interaction?.actions || []) applyRuntimeAction(runtime.state, interactionAction, payload.value);
      runtime.revision += 1;
    } else if (action === "importPositioning") {
      const nextDocument = { ...clone(runtime.document), positioning: { panelIds: findPositioningPanelIds(runtime.document) } };
      rememberDocument(runtime, nextDocument, "Import starting panels");
      runtime.document = nextDocument;
      runtime.state = clone(runtimeFor(runtime.document).initialState);
      runtime.revision += 1;
    } else if (action === "reset") {
      runtime.state = clone(runtimeFor(runtime.document).initialState);
      runtime.revision += 1;
    } else if (action === "save") {
      const item = { id: "hud-save", name: payload.name || "HUD", bucket: payload.bucket, category: payload.category, updatedAt: "now" };
      runtime.items = runtime.items.filter((entry) => !(entry.id === item.id && entry.bucket === item.bucket));
      runtime.items.push(item);
    } else if (action === "export") {
      return request.respond({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true, document: clone(runtime.document) }) });
    }
    return request.respond({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true, snapshot: snapshot(runtime) }) });
  })().catch(async () => { try { await request.abort(); } catch {} }));

  const query = options.mode === "connections" ? "?mode=connections&reset-layout=1" : "?reset-layout=1";
  await page.evaluateOnNewDocument(() => {
    if (!new URLSearchParams(location.search).has("reset-layout") || window.name === "buildkit-ui-test-layout-reset") return;
    for (const key of ["buildkit-ui-workbench-layout", "buildkit-ui-connections-layout", "buildkit-ui-positioning-layout"]) localStorage.removeItem(key);
    window.name = "buildkit-ui-test-layout-reset";
  });
  await page.goto(`http://ui.test/ui.html${query}`, { waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => (window as typeof window & { __buildkitUiReady?: { rendered?: boolean } }).__buildkitUiReady?.rendered === true);
  // Ports and wires are drawn on the next frame after the document is accepted.
  await page.evaluate(() => new Promise(requestAnimationFrame));
  return { page, runtime, pageErrors };
}

async function showHudPanel(page: Page, panelId: string) {
  if (panelId === "document" || panelId === "state") {
    await showHudDataSurface(page, panelId);
    return;
  }
  const toggle = `#panel-menu input[data-panel="${panelId}"]`;
  await page.click("#panel-menu-button");
  await page.waitForFunction(() => {
    const panel = document.getElementById("panel-menu");
    return Boolean(panel && !(panel as HTMLElement).hidden && panel.getBoundingClientRect().width > 0);
  });
  await page.waitForSelector(toggle);
  const checked = await page.$eval(toggle, (element) => (element as HTMLInputElement).checked);
  if (!checked) await page.click(toggle);
  if (await page.$eval("#panels-menu", (element) => (element as HTMLDetailsElement).open)) await page.click("#panel-menu-button");
  await page.evaluate((id) => {
    const panel = document.getElementById(id);
    if (!panel || !panel.hidden) return;
    const slot = panel.dataset.dockSlot;
    const label = panel.getAttribute("aria-label") || id;
    const tab = [...document.querySelectorAll<HTMLElement>(`.dock-stack[data-slot="${CSS.escape(slot || "")}"] .dock-tab`)]
      .find((candidate) => candidate.textContent?.trim() === label);
    if (!tab) throw new Error(`No dock tab for ${id}`);
    tab.click();
  }, panelId);
  await page.waitForFunction((id) => {
    const panel = document.getElementById(id);
    return Boolean(panel && !(panel as HTMLElement).hidden && getComputedStyle(panel).display !== "none");
  }, {}, panelId);
}

async function showHudDataSurface(page: Page, surfaceId: string) {
  const open = await page.$eval("#data-menu", (element) => (element as HTMLDetailsElement).open);
  if (!open) await page.click("#data-menu-button");
  await page.waitForFunction(() => (document.getElementById("data-menu") as HTMLDetailsElement | null)?.open === true);
  await page.waitForFunction((id) => {
    const element = document.getElementById(id);
    const menu = document.getElementById("data-menu");
    return Boolean(element && menu && !menu.hidden && getComputedStyle(menu).display !== "none");
  }, {}, surfaceId);
}

type PhysicalPoint = { x: number; y: number };

async function wirePoint(page: Page, selector: string, fraction = 0.5) {
  return page.evaluate(async ({ selector, fraction }) => {
    await new Promise(requestAnimationFrame);
    const path = document.querySelector<SVGPathElement>(selector);
    if (!path || !path.getAttribute("d") || path.getTotalLength() <= 0) throw new Error("wire is not drawable");
    const point = path.getPointAtLength(path.getTotalLength() * fraction), matrix = path.getScreenCTM();
    if (!matrix) throw new Error("wire has no screen transform");
    return { x: point.x * matrix.a + point.y * matrix.c + matrix.e, y: point.x * matrix.b + point.y * matrix.d + matrix.f, d: path.getAttribute("d") };
  }, { selector, fraction });
}

async function connectionPortPoint(page: Page, panelId: string, side: "source" | "target") {
  // Query and measure in one browser task: a redraw can detach a $eval handle between calls.
  return page.evaluate(async ({ panelId, side }) => {
    // Commits queue a wire/port redraw on the next frame. Measure its replacement
    // nodes, not a port that can disappear between pointerdown and pointerup.
    await new Promise(requestAnimationFrame);
    const element = document.querySelector(`[data-connection-port="${side}"][data-panel-id="${CSS.escape(panelId)}"]`);
    if (!element) throw new Error(`Missing ${side} port for ${panelId}`);
    const box = element.getBoundingClientRect();
    if (box.width <= 0 || box.height <= 0) throw new Error(`Invisible ${side} port for ${panelId}`);
    const x = box.left + box.width / 2;
    const y = box.top + box.height / 2;
    const hit = document.elementFromPoint(x, y)?.closest<HTMLElement>("[data-connection-port]");
    if (hit !== element) throw new Error(`Obstructed ${side} port for ${panelId}`);
    return { x, y, hitPort: hit.dataset.connectionPort, hitPanel: hit.dataset.panelId };
  }, { panelId, side });
}

async function physicalHitDiagnostics(page: Page, point: PhysicalPoint) {
  return page.evaluate(({ x, y }) => {
    const describe = (element: Element | null) => {
      if (!element) return null;
      const box = element.getBoundingClientRect();
      return {
        tag: element.tagName.toLowerCase(),
        id: (element as HTMLElement).id || null,
        class: element.getAttribute("class") || "",
        rect: { left: box.left, top: box.top, right: box.right, bottom: box.bottom, width: box.width, height: box.height },
      };
    };
    const viewport = document.getElementById("preview-viewport")?.getBoundingClientRect();
    const actual = document.elementFromPoint(x, y);
    return {
      point: { x, y },
      actual: describe(actual),
      viewport: viewport ? { left: viewport.left, top: viewport.top, right: viewport.right, bottom: viewport.bottom, width: viewport.width, height: viewport.height } : null,
    };
  }, point);
}

async function expectPhysicalHit(page: Page, selector: string, point: PhysicalPoint) {
  const diagnostics = await physicalHitDiagnostics(page, point);
  const hit = await page.evaluate(({ x, y, selector: expectedSelector }) => Boolean(document.elementFromPoint(x, y)?.closest(expectedSelector)), { ...point, selector });
  expect(hit, `physical hit ${selector} failed: ${JSON.stringify(diagnostics)}`).toBe(true);
  return diagnostics;
}

async function nodePoint(page: Page, nodeId: string) {
  const selector = `[data-node-id="${nodeId}"]`;
  const point = await page.$eval(selector, (element) => {
    const box = element.getBoundingClientRect();
    if (box.width <= 0 || box.height <= 0) throw new Error(`node ${element.getAttribute("data-node-id")} is not visible`);
    const insetX = Math.min(14, Math.max(3, box.width / 4));
    const insetY = Math.min(14, Math.max(3, box.height / 4));
    const candidates = [];
    for (let row = 1; row <= 7; row += 1) {
      for (let column = 1; column <= 7; column += 1) {
        candidates.push({
          x: box.left + (box.width * column) / 8,
          y: box.top + (box.height * row) / 8,
        });
      }
    }
    const point = candidates.find(({ x, y }) => document.elementFromPoint(x, y)?.closest("[data-node-id]") === element);
    if (!point) {
      const samples = candidates.map(({ x, y }) => ({
        x,
        y,
        hit: document.elementFromPoint(x, y)?.closest("[data-node-id]")?.getAttribute("data-node-id") || null,
        top: document.elementFromPoint(x, y)?.tagName || null,
        className: document.elementFromPoint(x, y)?.getAttribute("class") || "",
      }));
      throw new Error(`no physical point for node ${element.getAttribute("data-node-id")}: ${JSON.stringify({ box: { left: box.left, top: box.top, right: box.right, bottom: box.bottom }, samples })}`);
    }
    return point;
  });
  await expectPhysicalHit(page, selector, point);
  return point;
}

async function selectAll(page: Page) {
  await page.keyboard.down("Control");
  await page.keyboard.press("A");
  await page.keyboard.up("Control");
}

async function startExplorerNameEdit(page: Page, nodeId: string, value: string) {
  const rowSelector = `[data-explorer-node-id="${nodeId}"]`;
  const inputSelector = `input.inline-node-name[data-inline-node-name="${nodeId}"]`;
  await page.click(rowSelector, { count: 2, delay: 40 });
  await page.waitForSelector(inputSelector);
  await page.focus(inputSelector);
  await selectAll(page);
  await page.keyboard.type(value);
  return inputSelector;
}

async function startCanvasTextEdit(page: Page, nodeId: string, value: string) {
  const nodeSelector = `[data-node-id="${nodeId}"]`;
  const inputSelector = `input.inline-node-text[data-inline-node-text="${nodeId}"]`;
  await page.click(nodeSelector, { count: 2, delay: 40 });
  await page.waitForSelector(inputSelector);
  await page.focus(inputSelector);
  await selectAll(page);
  await page.keyboard.type(value);
  return inputSelector;
}

async function commitInlineEdit(page: Page, inputSelector: string) {
  await page.keyboard.press("Enter");
  await page.waitForFunction((selector) => !document.querySelector(selector), {}, inputSelector);
}

async function openDetails(page: Page, selector: string) {
  const open = await page.$eval(selector, (element) => (element as HTMLDetailsElement).open);
  if (!open) await page.click(`${selector} > summary`);
  await page.waitForFunction((detailsSelector) => (document.querySelector(detailsSelector) as HTMLDetailsElement | null)?.open === true, {}, selector);
}

describe("HUD Workbench real-browser checks", () => {
  beforeAll(async () => { browser = await puppeteer.launch({ headless: true, args: ["--no-sandbox"] }); });
  afterAll(async () => { await browser?.close(); });

  it("authors reusable effects and scrubs animation without saving preview values", async () => {
    const { page, runtime, pageErrors } = await openHud();
    try {
      await page.click('[data-explorer-node-id="shop"]');
      await openDetails(page, "#effect-section-surface");
      await page.select("#effect-shape", "diamond");
      await page.select("#effect-texture", "checker");
      await page.waitForFunction(() => Boolean(document.querySelector('[data-node-id="shop"] .ui-visual-background pattern')));
      await expect.poll(() => (runtime.document.root.children[0] as any).texture?.kind).toBe("checker");
      expect((runtime.document.root.children[0] as any).shape.kind).toBe("diamond");
      await openDetails(page, "#effect-section-animation");
      await page.click("#effect-clip-add");
      await expect.poll(() => (runtime.document.root.children[0] as any).animations?.length).toBe(1);
      const saved = clone(runtime.document), requests = runtime.requests.length;
      await page.$eval("#effect-scrub", (element) => { (element as HTMLInputElement).value = "0.12"; element.dispatchEvent(new Event("input", { bubbles: true })); });
      const opacity = await page.$eval('[data-node-id="shop"]', element => Number((element as HTMLElement).style.opacity));
      expect(opacity).toBeGreaterThan(0); expect(opacity).toBeLessThan(1);
      expect(runtime.document).toEqual(saved); expect(runtime.requests.length).toBe(requests);
      await page.click("#effect-stop");
      expect(await page.$eval('[data-node-id="shop"]', element => (element as HTMLElement).style.opacity)).not.toBe(String(opacity));
      await page.screenshot({ path: join(tmpdir(), "buildkit-ui-effects-desktop.png") });
      await page.setViewport({ width: 390, height: 844 });
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth > innerWidth);
      expect(overflow).toBe(false);
      await page.screenshot({ path: join(tmpdir(), "buildkit-ui-effects-narrow.png") });
      expect(pageErrors).toEqual([]);
    } finally { await page.close(); }
  }, 30_000);

  it("keeps closing panels visible but inert until exit clips finish", async () => {
    const document: any = clone(hudDocument);
    document.root.children[0].animations = [{ id: "exit", trigger: "hide", delay: .15, keyframes: [{ time: 0, values: { opacity: 1 } }, { time: .6, values: { opacity: 0 } }] }];
    const { page, runtime, pageErrors } = await openHud({ document, mode: "connections" });
    try {
      await page.emulateMediaFeatures([{ name: "prefers-reduced-motion", value: "no-preference" }]);
      await page.click("#preview-mode-try");
      await page.click('[data-node-id="more"]');
      await expect.poll(() => runtime.state.shopVisible).toBe(false);
      await page.waitForFunction(() => (document.querySelector('[data-node-id="shop"]') as HTMLElement)?.inert === true);
      expect(await page.$eval('[data-node-id="shop"]', element => ({ hidden: (element as HTMLElement).hidden, inert: (element as HTMLElement).inert }))).toEqual({ hidden: false, inert: true });
      await page.waitForFunction(() => (document.querySelector('[data-node-id="shop"]') as HTMLElement)?.hidden === true);
      expect(runtime.document).toEqual(document); expect(pageErrors).toEqual([]);
    } finally { await page.close(); }
  }, 30_000);

  it("honors motion delays, reopening, and reduced motion without stale hiding", async () => {
    const { page, pageErrors } = await openHud();
    try {
      const report = await page.evaluate(async () => {
        const { createUiMotion } = await new Function('return import("/ui-motion.js")')();
        const element = document.createElement("div"); document.body.append(element);
        const exit = { id: "exit", trigger: "hide", delay: .5, keyframes: [{ time: 0, values: { opacity: .5 } }, { time: .5, values: { opacity: 0 } }] };
        const motion = createUiMotion({ resolveTheme: () => ({}), resolveImage: () => null });
        motion.mount({ root: { id: "x", type: "panel", animations: [exit] }, theme: "clean" }, new Map([["x", element]]), {}, true);
        motion.visible("x", false);
        const delayed = element.style.opacity;
        motion.visible("x", true);
        await Promise.resolve(); await Promise.resolve();
        const reopened = !element.hidden && !element.inert;
        motion.preview("x", exit, .25);
        const sampled = element.style.opacity;
        motion.reset("x");
        const restored = element.style.opacity;
        motion.setReducedMotion(true); motion.visible("x", false);
        await Promise.resolve(); await Promise.resolve();
        const reduced = element.hidden;
        motion.dispose(); element.remove();
        return { delayed, reopened, sampled, restored, reduced };
      });
      expect(report).toEqual({ delayed: "", reopened: true, sampled: "0.25", restored: "", reduced: true });
      expect(pageErrors).toEqual([]);
    } finally { await page.close(); }
  }, 30_000);

  it("opens on Explorer without a Connections dock and keeps renderer popovers in the viewport", async () => {
    const { page, pageErrors } = await openHud();
    try {
      const structure = await page.evaluate(() => ({
        panels: [...document.querySelectorAll<HTMLElement>(".workbench-panel[data-panel]")].map((panel) => panel.dataset.panel),
        leftTabs: [...document.querySelectorAll<HTMLElement>('.dock-stack[data-slot="left"] .dock-tab')].map((tab) => tab.textContent),
        activeLeft: [...document.querySelectorAll<HTMLElement>('.dock-stack[data-slot="left"] .workbench-panel')].find((panel) => !panel.hidden)?.id || null,
        idCounts: [...document.querySelectorAll("[id]")].reduce<Record<string, number>>((counts, element) => { counts[element.id] = (counts[element.id] || 0) + 1; return counts; }, {}),
      }));
       expect(structure.panels).toHaveLength(4);
       expect(structure.panels).not.toContain('settings');
       expect(structure.panels).toContain("explorer");
       expect(structure.panels).not.toContain("connections");
       expect(structure.panels).not.toContain("images");
       expect(structure.panels).not.toContain("document");
       expect(structure.panels).not.toContain("state");
       expect(structure.leftTabs).toEqual(["Explorer"]);
      expect(structure.activeLeft).toBe("explorer");
      expect(await page.$eval("#connections-view", (element) => ({ parent: element.parentElement?.id, classes: element.className, hidden: (element as HTMLElement).hidden }))).toMatchObject({ parent: "preview-viewport", classes: expect.stringContaining("renderer-popover"), hidden: true });
      expect(Object.values(structure.idCounts).every((count) => count === 1)).toBe(true);
      await page.click('[data-node-id="shop"]');
      await page.waitForFunction(() => !(document.getElementById("inspector-panel") as HTMLElement)?.hidden);
      expect(await page.evaluate(() => {
        const section = (id: string) => {
          const element = document.getElementById(id);
          return { tag: element?.tagName || null, open: element instanceof HTMLDetailsElement ? element.open : null, summary: element?.querySelector("summary")?.textContent?.trim() || null };
        };
        return {
          information: section("inspector-information"),
          customization: section("inspector-appearance"),
          layout: section("inspector-layout"),
          removed: ["group-selected-button", "reparent-target", "reparent-target-options", "reparent-node-button"].filter((id) => document.getElementById(id)),
        };
      })).toEqual({
        information: { tag: "DETAILS", open: true, summary: "Information" },
        customization: { tag: "DETAILS", open: false, summary: "Customization" },
        layout: { tag: "DETAILS", open: false, summary: "Layout" },
        removed: [],
      });
      await openDetails(page, "#inspector-appearance");
      await openDetails(page, "#inspector-layout");
      expect(await page.$$eval("#inspector-information, #inspector-appearance, #inspector-layout", (elements) => elements.every((element) => element instanceof HTMLDetailsElement))).toBe(true);
       await showHudDataSurface(page, "document");
       expect(await page.$eval("#data-menu", (element) => (element as HTMLDetailsElement).open)).toBe(true);
       expect(await page.$eval("#document", (element) => !(element as HTMLElement).hidden)).toBe(true);
      expect(pageErrors).toEqual([]);
    } finally { await page.close(); }
  }, 30_000);

  it("autosaves inspector edits with the captured revision and preserves them through a remote poll", async () => {
    const { page, runtime, pageErrors } = await openHud();
    try {
      await page.click('[data-explorer-node-id="more"]');
      await page.waitForFunction(() => !(document.getElementById("inspector-panel") as HTMLElement)?.hidden);
      expect(await page.$eval("#inspector-panel", (element) => ({ parent: element.parentElement?.id, classes: element.className }))).toMatchObject({ parent: "preview-viewport", classes: expect.stringContaining("inspector-popover") });
      expect(await page.$("#apply-inspector-button")).toBeNull();
      expect(await page.$("#inspector-undo")).not.toBeNull();
      const historyBefore = clone(runtime.history);
      await page.click('[data-explorer-node-id="shop"]');
      await page.waitForFunction(() => document.getElementById("inspector-type")?.textContent?.includes("shop"));
      expect(await page.$eval('[data-explorer-node-id="more"]', (element) => element.getAttribute("aria-selected"))).toBe("false");
      expect(await page.$eval('[data-explorer-node-id="shop"]', (element) => element.getAttribute("aria-selected"))).toBe("true");
      await page.click('[data-explorer-node-id="more"]', { count: 2, delay: 280 });
      await page.waitForSelector('input.inline-node-name[data-inline-node-name="more"]', { timeout: 5_000 });
      await page.focus('input.inline-node-name[data-inline-node-name="more"]');
      await selectAll(page);
      await page.keyboard.type("Local edit");
      expect(await page.$eval('input.inline-node-name[data-inline-node-name="more"]', (element) => (element as HTMLInputElement).value)).toBe("Local edit");
      runtime.revision = 2;
      runtime.document = clone(hudDocument);
      runtime.document.name = "Remote document";
      await page.waitForFunction(() => document.getElementById("revision-label")?.textContent === "rev 2");
      await page.keyboard.press("Enter");
      await page.waitForFunction(() => document.getElementById("status-message")?.textContent?.includes("conflict"), { timeout: 5_000 });
      expect(runtime.requests.filter((request) => request.action === "setDocument").at(-1)).toMatchObject({ action: "setDocument", expectedRevision: 1 });
      expect(runtime.history).toEqual(historyBefore);
      expect(await page.$eval('input.inline-node-name[data-inline-node-name="more"]', (element) => (element as HTMLInputElement).value)).toBe("Local edit");
      expect(pageErrors).toEqual([]);
    } finally { await page.close(); }
  }, 20_000);

  it("cancels canvas inline text editing without leaving a ghost input or write", async () => {
    const { page, runtime, pageErrors } = await openHud({ mode: "connections", width: 1400, height: 900 });
    try {
      await page.click('[data-explorer-node-id="more"]');
      await page.waitForFunction(() => document.getElementById("inspector-type")?.textContent?.includes("more"));
      const inputSelector = 'input.inline-node-text[data-inline-node-text="more"]';
      const requestsBefore = runtime.requests.length;
      const documentBefore = clone(runtime.document);
      const historyBefore = clone(runtime.history);

      await page.click('[data-node-id="more"]', { count: 2, delay: 40 });
      await page.waitForSelector(inputSelector);
      await page.focus(inputSelector);
      await selectAll(page);
      await page.keyboard.type("Cancelled");
      expect(await page.$eval(inputSelector, (element) => (element as HTMLInputElement).value)).toBe("Cancelled");

      await page.keyboard.press("Escape");
      await page.waitForFunction((selector) => !document.querySelector(selector), {}, inputSelector);
      await new Promise((resolve) => setTimeout(resolve, 100));

      expect(await page.$(inputSelector)).toBeNull();
      expect(await page.$eval('[data-node-id="more"]', (element) => element.textContent)).toContain("MORE");
      expect(runtime.requests.slice(requestsBefore)).toEqual([]);
      expect(runtime.document).toEqual(documentBefore);
      expect(runtime.history).toEqual(historyBefore);
      expect(pageErrors).toEqual([]);
    } finally { await page.close(); }
  }, 30_000);

  it("seeds bound inline text from numeric state and preserves its number through Try", async () => {
    const { page, runtime, pageErrors } = await openHud({ mode: "connections", width: 1400, height: 900, document: numericInlineDocument });
    try {
      const inputSelector = 'input.inline-node-text[data-inline-node-text="count-label"]';
      await page.click('[data-node-id="count-label"]', { count: 2, delay: 40 });
      await page.waitForSelector(inputSelector);
      expect(await page.$eval(inputSelector, (element) => (element as HTMLInputElement).value)).toBe("0");
      await page.focus(inputSelector);
      await selectAll(page);
      await page.keyboard.type("5");
      await page.keyboard.press("Enter");
      await page.waitForFunction((selector) => !document.querySelector(selector), {}, inputSelector);
      await page.waitForFunction(() => document.getElementById("status-message")?.textContent === "Text saved");

      const updatedCount = runtime.document.initialState.count;
      expect(updatedCount).toBe(5);
      expect(typeof updatedCount).toBe("number");

      await page.click("#preview-mode-try");
      await page.waitForFunction(() => document.getElementById("preview-mode-try")?.getAttribute("aria-pressed") === "true");
      await page.click('[data-node-id="increment-button"]');
      await page.waitForFunction(() => document.getElementById("status-message")?.textContent === "Interaction applied");
      expect(runtime.state.count).toBe(6);
      expect(await page.$eval('[data-node-id="count-label"]', (element) => element.textContent?.trim())).toBe("6");
      expect(runtime.requests.at(-1)).toMatchObject({ action: "interact", payload: { nodeId: "increment-button", event: "click" } });
      expect(pageErrors).toEqual([]);
    } finally { await page.close(); }
  }, 30_000);

  it("opens the existing interaction editor from a physical wire arrow path", async () => {
    const { page, runtime, pageErrors } = await openHud({ mode: "connections", width: 1400, height: 900, document: numericInlineDocument });
    try {
      const wireSelector = 'path.interaction-wire-hit[data-interaction-source-id="increment-button"][data-interaction-target-id="count-label"]';
      await page.waitForSelector(wireSelector);
      const point = await wirePoint(page, wireSelector, 0.65);
      expect(point.d).toBeTruthy();
      const requestsBefore = runtime.requests.length;
      await page.mouse.click(point.x, point.y);
      await page.waitForFunction(() => !(document.getElementById("interaction-editor") as HTMLElement)?.hidden);
      expect(await page.$eval("#interaction-source", (element) => (element as HTMLSelectElement).value)).toBe("increment-button");
      expect(await page.$eval("#interaction-target", (element) => (element as HTMLSelectElement).value)).toBe("count-label");
      expect(await page.$eval("#interaction-property", (element) => (element as HTMLSelectElement).value)).toBe("text");
      expect(await page.$eval("#interaction-operation", (element) => (element as HTMLSelectElement).value)).toBe("increment");
      expect(runtime.requests.slice(requestsBefore)).toEqual([]);
      expect(pageErrors).toEqual([]);
    } finally { await page.close(); }
  }, 30_000);

  it("closes interaction authoring on blank selection and links a source to content in another panel", async () => {
    const { page, runtime, pageErrors } = await openHud({ mode: "connections", width: 1400, height: 900, document: crossPanelInteractionDocument });
    try {
      const sourceSelector = '[data-interaction-port="source"][data-interaction-node-id="more"]';
      const targetSelector = '[data-interaction-port="target"][data-interaction-node-id="inventory-status"]';
      await page.waitForSelector(sourceSelector);
      await page.waitForSelector(targetSelector);
      expect(await page.$(`[data-interaction-port="target"][data-interaction-node-id="inventory"]`)).toBeNull();

      await page.evaluate((selector) => (document.querySelector(selector) as HTMLElement)?.click(), sourceSelector);
      await page.waitForFunction(() => (document.getElementById("interaction-editor") as HTMLElement)?.hidden === false);
      expect(await page.$$eval("#interaction-target option", (options) => options.map((option) => option.value))).toContain("inventory-status");

      const blank = await page.evaluate(() => {
        const viewport = document.getElementById("preview-viewport")!.getBoundingClientRect();
        const ignored = ".renderer-popover, [data-node-id], [data-connection-id], [data-connection-port], [data-interaction-port], button, input, select, textarea, a";
        for (let y = viewport.top + 8; y < viewport.bottom - 8; y += 12) {
          for (let x = viewport.left + 8; x < viewport.right - 8; x += 12) {
            const element = document.elementFromPoint(x, y);
            if (element && !element.closest(ignored)) return { x, y };
          }
        }
        throw new Error("preview has no blank point");
      });
      await page.mouse.click(blank.x, blank.y);
      await page.waitForFunction(() => (document.getElementById("interaction-editor") as HTMLElement)?.hidden === true);
      expect(await page.$(sourceSelector)).not.toBeNull();

      await page.evaluate((selector) => (document.querySelector(selector) as HTMLElement)?.click(), sourceSelector);
      await page.evaluate((selector) => (document.querySelector(selector) as HTMLElement)?.click(), targetSelector);
      await page.waitForFunction(() => (document.getElementById("interaction-target") as HTMLSelectElement)?.value === "inventory-status");
      await page.$eval("#interaction-value", (element) => {
        const input = element as HTMLInputElement;
        input.value = "Open";
        input.dispatchEvent(new Event("input", { bubbles: true }));
      });
      await page.click("#interaction-save");
      await page.waitForFunction(() => document.getElementById("status-message")?.textContent === "Interaction saved");

      expect(runtime.document.bindings).toContainEqual({ nodeId: "inventory-status", property: "text", key: "text" });
      expect(runtime.document.interactions).toContainEqual({ nodeId: "more", event: "click", actions: [{ type: "set", key: "text", value: "Open" }] });
      expect(await page.$eval("#interaction-editor", (element) => (element as HTMLElement).hidden)).toBe(true);
      expect(pageErrors).toEqual([]);
    } finally { await page.close(); }
  }, 30_000);

  it("selects wires through a physical SVG midpoint without moving same-row panels", async () => {
    const { page, runtime, pageErrors } = await openHud({ mode: "connections", width: 1400, height: 900 });
    const connectionShot = screenshotPath("buildkit-hud-connections-1400x900.png");
    try {
      await page.waitForFunction(() => Boolean(document.querySelector('path.connection-wire-hit[data-connection-id="shop-to-inventory"]')));
      await page.screenshot({ path: connectionShot });
      await page.waitForFunction(() => {
        const shop = document.querySelector('[data-node-id="shop"]') as HTMLElement | null;
        const inventory = document.querySelector('[data-node-id="inventory"]') as HTMLElement | null;
        return Boolean(shop && inventory && shop.getBoundingClientRect().width > 0 && inventory.getBoundingClientRect().width > 0 && !inventory.hidden);
      });
      const geometry = await page.evaluate(() => {
        const rect = (element: Element) => { const box = element.getBoundingClientRect(); return { left: box.left, top: box.top, right: box.right, bottom: box.bottom, width: box.width, height: box.height }; };
        const graph = rect(document.getElementById("preview-viewport")!);
        const stackElements = [...document.querySelectorAll<HTMLElement>(".dock-stack")].filter((stack) => !stack.hidden);
        const panels = ["shop", "inventory"].map((id) => rect(document.querySelector(`[data-node-id="${id}"]`)!));
        const wires = [...document.querySelectorAll<SVGPathElement>("path.connection-wire")].map((wire) => ({ id: wire.dataset.connectionId, d: wire.getAttribute("d") }));
        return { graph, panels, noCard: document.querySelectorAll(".connection-panel-card").length === 0, wires, devicePresetDisplay: getComputedStyle(document.querySelector(".viewport-preset-label")!).display, connectionsDock: document.querySelector('.workbench-panel[data-panel="connections"]') };
      });
      expect(geometry.graph.width).toBeGreaterThan(200);
      expect(geometry.graph.height).toBeGreaterThan(0);
      expect(geometry.panels.every((panel) => panel.width > 0 && panel.height > 0)).toBe(true);
      expect(geometry.noCard).toBe(true);
      expect(geometry.connectionsDock).toBeNull();
      expect(geometry.wires).toHaveLength(2);
      expect(new Set(geometry.wires.map((wire) => wire.d)).size).toBe(2);
      expect(geometry.devicePresetDisplay).toBe("none");
      expect(await page.$$eval("[data-explorer-node-id]", (elements) => elements.map((element) => (element as HTMLElement).dataset.explorerNodeId))).not.toContain(hudDocument.root.id);
      const beforePanels = await page.$$eval('.ui-node[data-node-id="shop"], .ui-node[data-node-id="inventory"], .ui-node[data-node-id="rewards"]', (elements) => elements.map((element) => {
        const box = element.getBoundingClientRect();
        return { id: (element as HTMLElement).dataset.nodeId, left: box.left, top: box.top, width: box.width, height: box.height };
      }));

      const midpoint = await wirePoint(page, 'path.connection-wire-hit[data-connection-id="shop-to-inventory"]');
      await page.mouse.click(midpoint.x, midpoint.y);
      await page.waitForFunction(() => document.querySelector('path.connection-wire.selected[data-connection-id="shop-to-inventory"]') !== null);
      expect(await page.$eval("#connections-view", (element) => ({ hidden: (element as HTMLElement).hidden, parent: element.parentElement?.id, classes: element.className }))).toMatchObject({ hidden: false, parent: "preview-viewport", classes: expect.stringContaining("connections-popover") });
      expect(await page.$eval('path.connection-wire.selected[data-connection-id="shop-to-inventory"]', (element) => getComputedStyle(element).stroke)).toMatch(/245/);
      expect(await page.$eval("#connection-source", (element) => (element as HTMLSelectElement).value)).toBe("shop");
      expect(await page.$eval("#connection-target", (element) => (element as HTMLSelectElement).value)).toBe("inventory");
      expect(await page.$eval("#connection-trigger", (element) => (element as HTMLSelectElement).value)).toBe("more");
      expect(await page.$eval("#connection-form label.check-row", (element) => element.textContent)).toContain("Hide previous panel");
      expect(await page.$("#connection-clear-button")).toBeNull();
      await page.click("#connection-source");
      expect(await page.$eval('path.connection-wire.selected[data-connection-id="shop-to-inventory"]', (element) => Boolean(element))).toBe(true);
      expect(await page.$eval("#connections-view", (element) => !(element as HTMLElement).hidden)).toBe(true);

      const blank = await page.evaluate(() => {
        const viewport = document.getElementById("preview-viewport")!.getBoundingClientRect();
        for (let y = viewport.top + 8; y < viewport.bottom - 8; y += 12) {
          for (let x = viewport.left + 8; x < viewport.right - 8; x += 12) {
            const element = document.elementFromPoint(x, y);
            if (element && !element.closest("[data-node-id], [data-connection-id], .renderer-popover, [data-connection-port]")) return { x, y };
          }
        }
        throw new Error("preview has no blank point");
      });
      await page.mouse.click(blank.x, blank.y);
      await page.waitForFunction(() => (document.getElementById("connections-view") as HTMLElement)?.hidden === true);
      await page.waitForFunction(() => document.querySelector('path.connection-wire.selected[data-connection-id="shop-to-inventory"]') === null);
      expect(await page.$("path.connection-wire.selected[data-connection-id=\"shop-to-inventory\"]")).toBeNull();

      await page.mouse.click(midpoint.x, midpoint.y);
      await page.waitForFunction(() => document.querySelector('path.connection-wire.selected[data-connection-id="shop-to-inventory"]') !== null);
      await page.keyboard.press("Escape");
      await page.waitForFunction(() => (document.getElementById("connections-view") as HTMLElement)?.hidden === true);
      await page.waitForFunction(() => document.querySelector('path.connection-wire.selected[data-connection-id="shop-to-inventory"]') === null);
      await page.click('[data-node-id="shop"]');
      expect(await page.$eval("#inspector-type", (element) => element.textContent)).toContain("shop");
      expect(await page.$eval("#connections-view", (element) => (element as HTMLElement).hidden)).toBe(true);
      expect(await page.$eval("html", (element) => getComputedStyle(element).cursor)).not.toBe("crosshair");

      const afterPanels = await page.$$eval('.ui-node[data-node-id="shop"], .ui-node[data-node-id="inventory"], .ui-node[data-node-id="rewards"]', (elements) => elements.map((element) => {
        const box = element.getBoundingClientRect();
        return { id: (element as HTMLElement).dataset.nodeId, left: box.left, top: box.top, width: box.width, height: box.height };
      }));
      expect(afterPanels).toEqual(beforePanels);

      await page.mouse.click(midpoint.x, midpoint.y);
      await page.waitForFunction(() => document.querySelector('path.connection-wire.selected[data-connection-id="shop-to-inventory"]') !== null && !(document.getElementById("connections-view") as HTMLElement)?.hidden);
      await page.select("#connection-trigger", "alternate");
      await page.click("#connection-hide-starting");
      await page.click("#connection-save-button");
      await page.waitForFunction(() => document.getElementById("status-message")?.textContent === "Connection updated");
      expect(runtime.requests.at(-1)).toMatchObject({ action: "setDocument", expectedRevision: 1 });
      expect(runtime.requests.at(-1)?.payload?.document).toMatchObject({
        root: { children: expect.arrayContaining([expect.objectContaining({ id: "shop" }), expect.objectContaining({ id: "inventory" })]) },
        connections: [
          { id: "shop-to-inventory", fromPanelId: "shop", toPanelId: "inventory", triggerNodeId: "alternate", hideStartingPanel: false },
          { id: "shop-to-rewards", fromPanelId: "shop", toPanelId: "rewards", triggerNodeId: "more", hideStartingPanel: true },
        ],
      });
      expect(runtime.document.positioning).toBeUndefined();
      expect(pageErrors).toEqual([]);
    } finally { await page.close(); }
  }, 30_000);

  it("clears only on a blank renderer click and keeps child, popover, and direct-node input usable", async () => {
    const { page, runtime, pageErrors } = await openHud({ mode: "connections", width: 1400, height: 900 });
    const findBlank = () => page.evaluate(() => {
      const viewport = document.getElementById("preview-viewport")!.getBoundingClientRect();
      const ignored = ".renderer-popover, [data-node-id], [data-connection-id], [data-connection-port], .editor-selection-outline, .editor-resize-handle, button, input, select, textarea, a";
      for (let y = viewport.top + 8; y < viewport.bottom - 8; y += 12) {
        for (let x = viewport.left + 8; x < viewport.right - 8; x += 12) {
          const element = document.elementFromPoint(x, y);
          if (element && !element.closest(ignored)) return { x, y };
        }
      }
      throw new Error("preview has no blank point");
    });
    try {
      const authoredBackground = await page.$eval('[data-node-id="shop"]', (element) => getComputedStyle(element).backgroundColor);
      await page.click('[data-node-id="shop"]');
      await page.waitForFunction(() => !(document.getElementById("inspector-panel") as HTMLElement)?.hidden);
      const selectedChrome = await page.evaluate(() => {
        const outline = getComputedStyle(document.querySelector<HTMLElement>(".editor-selection-outline")!);
        return { outline: { borderWidth: outline.borderWidth, backgroundColor: outline.backgroundColor } };
      });
      expect(selectedChrome.outline.borderWidth).not.toBe("0px");
      expect(["transparent", "rgba(0, 0, 0, 0)"].includes(selectedChrome.outline.backgroundColor)).toBe(true);
      expect(await page.$eval('[data-node-id="shop"]', (element) => getComputedStyle(element).backgroundColor)).toBe(authoredBackground);

      await page.click('[data-node-id="more"]');
      await page.waitForFunction(() => document.getElementById("inspector-type")?.textContent?.includes("more"));
      expect(await page.$eval('[data-explorer-node-id="more"]', (element) => element.classList.contains("selected"))).toBe(true);

      await page.click('[data-node-id="shop"]');
      await page.waitForFunction(() => document.getElementById("inspector-type")?.textContent?.includes("shop"));
      await page.click("#inspector-type");
      expect(await page.$eval("#inspector-panel", (element) => !(element as HTMLElement).hidden)).toBe(true);
      const inspectorRevision = runtime.revision;

      const dirtyNameInput = await startExplorerNameEdit(page, "shop", "Dirty shop");
      await commitInlineEdit(page, dirtyNameInput);
      await page.waitForFunction((revision) => document.getElementById("revision-label")?.textContent === `rev ${revision + 1}`, {}, inspectorRevision);
      expect(await page.$eval("#status-message", (element) => element.textContent)).toBe("Name saved");
      const dirtyBlank = await findBlank();
      await page.mouse.click(dirtyBlank.x, dirtyBlank.y);
      expect(await page.$eval("#inspector-panel", (element) => (element as HTMLElement).hidden)).toBe(true);
      await page.click("#discard-button");

      const midpoint = await wirePoint(page, 'path.connection-wire-hit[data-connection-id="shop-to-inventory"]');
      await page.mouse.click(midpoint.x, midpoint.y);
      await page.waitForFunction(() => document.querySelector('path.connection-wire.selected[data-connection-id="shop-to-inventory"]') !== null);
      const wireBlank = await findBlank();
      await page.mouse.click(wireBlank.x, wireBlank.y);
      await page.waitForFunction(() => (document.getElementById("connections-view") as HTMLElement)?.hidden === true);
      await page.waitForFunction(() => document.querySelector('path.connection-wire.selected[data-connection-id="shop-to-inventory"]') === null);
      expect(await page.$('path.connection-wire.selected[data-connection-id="shop-to-inventory"]')).toBeNull();

      await page.click('[data-node-id="shop"]');
      await page.waitForFunction(() => !(document.getElementById("inspector-panel") as HTMLElement)?.hidden);
      expect(await page.$$eval(".editor-resize-handle", (handles) => handles.every((handle) => !(handle as HTMLElement).hidden))).toBe(true);
      const beforeOffset = String(runtime.document.root.children.find((node: any) => node.id === "shop").offset);
      const directNodePoint = await page.$eval('[data-node-id="shop"]', (element) => {
        const box = element.getBoundingClientRect();
        const candidates = [
          { x: box.right - 12, y: box.bottom - 12 },
          { x: box.left + 12, y: box.bottom - 12 },
          { x: box.right - 12, y: box.top + 12 },
        ];
        const point = candidates.find(({ x, y }) => document.elementFromPoint(x, y)?.closest<HTMLElement>("[data-node-id]")?.dataset.nodeId === "shop");
        if (!point) throw new Error("no direct shop node point");
        return point;
      });
      await expectPhysicalHit(page, '[data-node-id="shop"]', directNodePoint);
      await page.mouse.move(directNodePoint.x, directNodePoint.y);
      await page.mouse.down();
      await page.mouse.move(directNodePoint.x + 20, directNodePoint.y + 10);
      await page.mouse.up();
      await page.waitForFunction(() => document.getElementById("status-message")?.textContent === "Position saved");
      const [beforeX, beforeY] = beforeOffset.split(",").map(Number);
      expect(runtime.document.root.children.find((node: any) => node.id === "shop").offset).toBe(`${beforeX + 20},${beforeY + 10}`);

      const blank = await findBlank();
      await page.mouse.click(blank.x, blank.y);
      await page.waitForFunction(() => (document.getElementById("inspector-panel") as HTMLElement)?.hidden === true);
      expect(await page.$eval("#explorer-selection", (element) => element.textContent)).toBe("No selection");
      expect(await page.$eval(".editor-selection-outline", (element) => (element as HTMLElement).hidden)).toBe(true);
      expect(await page.$$eval(".editor-resize-handle", (handles) => handles.every((handle) => (handle as HTMLElement).hidden))).toBe(true);
      expect(await page.$eval("#connections-view", (element) => (element as HTMLElement).hidden)).toBe(true);
      expect(pageErrors).toEqual([]);
    } finally { await page.close(); }
  }, 40_000);

  it("keeps renderer popovers fixed while selection and authored node positions change", async () => {
    const { page, runtime, pageErrors } = await openHud({ mode: "connections", width: 1400, height: 900 });
    try {
      const popupRect = () => page.$eval("#inspector-panel", (element) => {
        const box = element.getBoundingClientRect();
        return { top: box.top, right: box.right, left: box.left, bottom: box.bottom, width: box.width, height: box.height };
      });
      await page.click('[data-node-id="shop"]');
      await page.waitForFunction(() => !(document.getElementById("inspector-panel") as HTMLElement)?.hidden);
      const shopPopup = await popupRect();
      const unrelatedBefore = clone(runtime.document.root.children.find((node: any) => node.id === "inventory"));

      await page.click('[data-explorer-node-id="more"]');
      await page.waitForFunction(() => document.getElementById("inspector-type")?.textContent?.includes("more"));
      const childPopup = await popupRect();
      expect(childPopup.top).toBeCloseTo(shopPopup.top, 0);
      expect(childPopup.right).toBeCloseTo(shopPopup.right, 0);

      await page.click('[data-node-id="shop"]');
      await page.waitForFunction(() => document.getElementById("inspector-type")?.textContent?.includes("shop"));
      const beforeDrag = await popupRect();
      const panelPoint = await page.$eval('[data-node-id="shop"]', (element) => {
        const box = element.getBoundingClientRect();
        return { x: box.right - 10, y: box.bottom - 10 };
      });
      const beforeOffset = String(runtime.document.root.children.find((node: any) => node.id === "shop").offset);
      await page.mouse.move(panelPoint.x, panelPoint.y);
      await page.mouse.down();
      await page.mouse.move(panelPoint.x + 24, panelPoint.y + 16);
      await page.mouse.up();
      await page.waitForFunction(() => document.getElementById("status-message")?.textContent === "Position saved");
      const afterDrag = await popupRect();
      expect(afterDrag.top).toBeCloseTo(beforeDrag.top, 0);
      expect(afterDrag.right).toBeCloseTo(beforeDrag.right, 0);
      const [beforeX, beforeY] = beforeOffset.split(",").map(Number);
      expect(runtime.document.root.children.find((node: any) => node.id === "shop").offset).toBe(`${beforeX + 24},${beforeY + 16}`);
      expect(runtime.document.root.children.find((node: any) => node.id === "inventory")).toEqual(unrelatedBefore);
      expect(pageErrors).toEqual([]);
    } finally { await page.close(); }
  }, 30_000);

  it("autosaves inspector text, name, numeric, checkbox, color, and gradient edits", async () => {
    const { page, runtime, pageErrors } = await openHud({ mode: "connections", width: 1400, height: 900, document: appearanceDocument });
    try {
      await page.click('[data-node-id="shop"]');
      await page.waitForFunction(() => !(document.getElementById("inspector-panel") as HTMLElement)?.hidden);
      const controls = await page.evaluate(() => ({
        wheels: document.querySelectorAll("#inspector-color-wheel").length,
        markers: document.querySelectorAll("#inspector-color-marker").length,
        targetValues: [...document.querySelectorAll<HTMLSelectElement>("#inspector-color-target option")].map((option) => option.value),
        alignValues: [...document.querySelectorAll<HTMLSelectElement>("#inspector-align option")].map((option) => option.value),
        gradientModeValues: [...document.querySelectorAll<HTMLSelectElement>("#inspector-gradient-mode option")].map((option) => option.value),
        gradientModeLabels: [...document.querySelectorAll<HTMLSelectElement>("#inspector-gradient-mode option")].map((option) => option.textContent?.trim()),
        gradientStopValues: [...document.querySelectorAll<HTMLSelectElement>("#inspector-gradient-stop option")].map((option) => option.value),
        gradientStopVisible: (document.querySelector("#inspector-gradient-stop")?.closest("label") as HTMLElement | null)?.hidden === false,
        gradientRotation: (() => {
          const input = document.getElementById("inspector-gradient-rotation") as HTMLInputElement;
          return { min: input.min, max: input.max, step: input.step, type: input.type };
        })(),
        nativeColorInputs: document.querySelectorAll('input[type="color"]').length,
        brightness: (() => {
          const input = document.getElementById("inspector-color-brightness") as HTMLInputElement;
          return { min: input.min, max: input.max, type: input.type };
        })(),
        lightnessOutput: document.getElementById("inspector-color-lightness-value")?.textContent?.trim(),
        gradientWarningVisible: !(document.getElementById("inspector-gradient-warning") as HTMLElement)?.hidden,
        appearanceIds: ["inspector-text-size", "inspector-font", "inspector-stroke-thickness", "inspector-corner-radius", "inspector-transparency", "inspector-gradient-warning", "inspector-gradient-remove-base"].map((id) => Boolean(document.getElementById(id))),
      }));
      expect(controls).toEqual({
        wheels: 1,
        markers: 1,
        targetValues: ["color", "bg", "strokeColor", "gradient"],
        alignValues: ["", "left", "center", "right"],
        gradientModeValues: ["theme", "solid", "gradient"],
        gradientModeLabels: ["Theme default", "Solid", "Custom gradient"],
        gradientStopValues: ["start", "end"],
        gradientStopVisible: false,
        gradientRotation: { min: "0", max: "360", step: "1", type: "number" },
        nativeColorInputs: 0,
        brightness: { min: "0", max: "100", type: "range" },
        lightnessOutput: "16%",
        gradientWarningVisible: false,
        appearanceIds: [true, true, true, true, true, true, true],
      });

      const nodeById = (documentValue: any, id: string) => documentValue.root.children.flatMap((node: any) => node.children || []).find((child: any) => child.id === id) || documentValue.root.children.find((node: any) => node.id === id);
      const waitForCanonical = async (predicate: (documentValue: any) => boolean, message: string) => {
        const deadline = Date.now() + 5_000;
        while (Date.now() < deadline) {
          if (predicate(runtime.document)) {
            await page.waitForFunction(revision => document.getElementById("revision-label")?.textContent === `rev ${revision}`, {}, runtime.revision);
            return;
          }
          await new Promise((resolve) => setTimeout(resolve, 25));
        }
        throw new Error(message);
      };
      const inspectorRequestsSince = (requestCount: number) => {
        const requests = runtime.requests.filter((request) => request.action === "setDocument").slice(requestCount);
        expect(requests.length).toBeGreaterThan(0);
        expect(requests.every((request) => ["Inspector updated", "Rename node", "Edit node text", "Toggle visibility"].includes(String(request.payload?.historyLabel)))).toBe(true);
        const revisions = requests.map((request) => Number(request.expectedRevision));
        expect(revisions.every((revision) => Number.isFinite(revision))).toBe(true);
        expect(revisions).toEqual([...revisions].sort((a, b) => a - b));
        return requests;
      };
      const setHexAndBlur = async (hex: string) => {
        await page.$eval("#inspector-color-value", (element, nextHex) => {
          const input = element as HTMLInputElement;
          input.focus();
          input.value = nextHex;
          input.dispatchEvent(new Event("input", { bubbles: true }));
          input.blur();
        }, hex);
      };

      await page.select("#inspector-color-target", "bg");
      const canonicalBefore = clone(runtime.document);
      const inspectorRevision = runtime.revision;
      const setDocumentsBefore = runtime.requests.filter((request) => request.action === "setDocument").length;
      const renderedBefore = await page.$eval('[data-node-id="shop"]', (element) => getComputedStyle(element).backgroundColor);
      const wheelBefore = await page.$eval("#inspector-color-marker", (element) => ({ left: (element as HTMLElement).style.left, top: (element as HTMLElement).style.top }));
      await openDetails(page, "#inspector-appearance");
      await page.$eval("#inspector-color-wheel", (element) => element.scrollIntoView({ block: "center", inline: "nearest" }));
      const wheel = await page.$eval("#inspector-color-wheel", (element) => {
        const box = element.getBoundingClientRect();
        return { left: box.left, top: box.top, width: box.width, height: box.height };
      });
      await expectPhysicalHit(page, "#inspector-color-wheel", { x: wheel.left + wheel.width * 0.78, y: wheel.top + wheel.height * 0.26 });
      await page.mouse.click(wheel.left + wheel.width * 0.78, wheel.top + wheel.height * 0.26);
      await page.waitForFunction(() => /^#[0-9a-f]{6}$/i.test((document.getElementById("inspector-color-value") as HTMLInputElement)?.value || ""));
      const wheelHex = await page.$eval("#inspector-color-value", (element) => (element as HTMLInputElement).value);
      expect(wheelHex).toMatch(/^#[0-9a-f]{6}$/i);
      const wheelRgb = [Number.parseInt(wheelHex.slice(1, 3), 16), Number.parseInt(wheelHex.slice(3, 5), 16), Number.parseInt(wheelHex.slice(5, 7), 16)];
      expect(await page.$eval("#inspector-color-marker", (element) => ({ left: (element as HTMLElement).style.left, top: (element as HTMLElement).style.top }))).not.toEqual(wheelBefore);

      const shopRevision = inspectorRevision;
      await page.waitForFunction((revision) => document.getElementById("revision-label")?.textContent === `rev ${revision + 1}`, {}, shopRevision);
      expect(runtime.requests.filter((request) => request.action === "setDocument")).toHaveLength(setDocumentsBefore + 1);
      expect(runtime.requests.filter((request) => request.action === "setDocument").at(-1)).toMatchObject({ action: "setDocument", expectedRevision: shopRevision, payload: { historyLabel: "Inspector updated" } });
      expect(runtime.document).not.toEqual(canonicalBefore);
      expect(runtime.document.root.children[0].bg).toEqual(wheelRgb);
      await page.waitForFunction(() => {
        const element = document.querySelector<HTMLElement>('[data-node-id="shop"]');
        if (!element) return false;
        const style = getComputedStyle(element);
        return style.backgroundColor !== "" && style.borderTopWidth !== "";
      });
      expect(await page.$eval('[data-node-id="shop"]', (element) => getComputedStyle(element).backgroundColor)).not.toBe(renderedBefore);

      const shopSecondRevision = runtime.revision;
      const setDocumentsBeforeShopSecond = runtime.requests.filter((request) => request.action === "setDocument").length;

      await page.$eval("#inspector-color-value", (element) => {
        const input = element as HTMLInputElement;
        input.focus();
        input.value = "#123456";
        input.dispatchEvent(new Event("input", { bubbles: true }));
      });
      await page.select("#inspector-color-target", "strokeColor");
      await page.$eval("#inspector-color-value", (element) => {
        const input = element as HTMLInputElement;
        input.focus();
        input.value = "#654321";
        input.dispatchEvent(new Event("input", { bubbles: true }));
      });
      for (const [id, value] of [["inspector-stroke-thickness", "3"], ["inspector-corner-radius", "18"], ["inspector-transparency", "0.25"]] as const) {
        await page.$eval(`#${id}`, (element, nextValue) => {
          const input = element as HTMLInputElement;
          input.focus();
          input.value = nextValue;
          input.dispatchEvent(new Event("input", { bubbles: true }));
        }, value);
      }
      await page.$eval("#inspector-transparency", (element) => (element as HTMLInputElement).blur());
      await waitForCanonical((documentValue) => {
        const shop = nodeById(documentValue, "shop");
        return JSON.stringify(shop?.bg) === JSON.stringify([18, 52, 86])
          && JSON.stringify(shop?.strokeColor) === JSON.stringify([101, 67, 33])
          && shop?.strokeThickness === 3
          && shop?.cornerRadius === 18
          && shop?.transparency === 0.25;
      }, "Shop inspector edits did not reach canonical state");
      expect(runtime.revision).toBeGreaterThan(shopSecondRevision);
      inspectorRequestsSince(setDocumentsBeforeShopSecond);
      expect(nodeById(runtime.document, "shop")).toMatchObject({ bg: [18, 52, 86], strokeColor: [101, 67, 33], strokeThickness: 3, cornerRadius: 18, transparency: 0.25 });
      await page.waitForFunction(() => {
        const element = document.querySelector<HTMLElement>('[data-node-id="shop"]');
        if (!element) return false;
        const style = getComputedStyle(element);
        return style.backgroundColor === "rgba(18, 52, 86, 0.75)"
          && style.borderTopColor === "rgb(101, 67, 33)"
          && style.borderTopWidth === "3px"
          && style.borderTopLeftRadius === "18px";
      });
      expect(await page.$eval('[data-node-id="shop"]', (element) => {
        const style = getComputedStyle(element);
        return { backgroundColor: style.backgroundColor, borderTopColor: style.borderTopColor, borderTopWidth: style.borderTopWidth, borderTopLeftRadius: style.borderTopLeftRadius };
      })).toMatchObject({ backgroundColor: "rgba(18, 52, 86, 0.75)", borderTopColor: "rgb(101, 67, 33)", borderTopWidth: "3px", borderTopLeftRadius: "18px" });

      await page.click('[data-node-id="more"]');
      await page.waitForFunction(() => document.getElementById("inspector-type")?.textContent?.includes("more"));
      await openDetails(page, "#inspector-appearance");
      await page.$eval("#inspector-color-wheel", (element) => element.scrollIntoView({ block: "center", inline: "nearest" }));
      const beforeMore = clone(runtime.document);
      const moreRevision = runtime.revision;
      const setDocumentsBeforeMore = runtime.requests.filter((request) => request.action === "setDocument").length;
      const moreNameInput = await startExplorerNameEdit(page, "more", "More updated");
      await commitInlineEdit(page, moreNameInput);
      const moreTextInput = await startCanvasTextEdit(page, "more", "MORE!");
      await commitInlineEdit(page, moreTextInput);
      await page.select("#inspector-align", "center");
      await page.$eval("#inspector-text-size", (element) => {
        const input = element as HTMLInputElement;
        input.value = "24";
        input.dispatchEvent(new Event("input", { bubbles: true }));
      });
      const font = await page.$eval("#inspector-font", (element) => {
        const select = element as HTMLSelectElement;
        return [...select.options].find((option) => option.value === "Arial")?.value || "";
      });
      expect(font).toBe("Arial");
      await page.select("#inspector-font", font);
      await page.select("#inspector-color-target", "bg");
      await page.$eval("#inspector-color-value", (element) => {
        const input = element as HTMLInputElement;
        input.focus();
        input.value = "#2d3741";
        input.dispatchEvent(new Event("input", { bubbles: true }));
      });
      await page.select("#inspector-color-target", "color");
      await page.$eval("#inspector-color-value", (element) => {
        const input = element as HTMLInputElement;
        input.focus();
        input.value = "#ffc864";
        input.dispatchEvent(new Event("input", { bubbles: true }));
      });
      await page.select("#inspector-color-target", "strokeColor");
      await page.$eval("#inspector-color-value", (element) => {
        const input = element as HTMLInputElement;
        input.focus();
        input.value = "#c86432";
        input.dispatchEvent(new Event("input", { bubbles: true }));
      });
      const getMoreNode = () => nodeById(runtime.document, "more");
      await page.select("#inspector-gradient-mode", "gradient");
      await page.select("#inspector-color-target", "gradient");
      await page.waitForFunction(() => !(document.querySelector("#inspector-gradient-stop")?.closest("label") as HTMLElement)?.hidden);
      await page.select("#inspector-gradient-stop", "start");
      const gradientWheelPoint = async (x: number, y: number) => {
        await page.$eval("#inspector-color-wheel", (element) => element.scrollIntoView({ block: "center", inline: "nearest" }));
        const box = await page.$eval("#inspector-color-wheel", (element) => {
          const rect = element.getBoundingClientRect();
          return { left: rect.left, top: rect.top, width: rect.width, height: rect.height };
        });
        const point = { x: box.left + box.width * x, y: box.top + box.height * y };
        await expectPhysicalHit(page, "#inspector-color-wheel", point);
        await page.mouse.click(point.x, point.y);
        return page.$eval("#inspector-color-value", (element) => (element as HTMLInputElement).value);
      };
      await gradientWheelPoint(0.22, 0.3);
      await page.$eval("#inspector-color-value", (element) => {
        const input = element as HTMLInputElement;
        input.value = "#ff0000";
        input.dispatchEvent(new Event("input", { bubbles: true }));
      });
      await page.select("#inspector-gradient-stop", "end");
      await gradientWheelPoint(0.78, 0.7);
      await page.$eval("#inspector-color-value", (element) => {
        const input = element as HTMLInputElement;
        input.value = "#0080ff";
        input.dispatchEvent(new Event("input", { bubbles: true }));
      });
      await waitForCanonical((documentValue) => JSON.stringify(nodeById(documentValue, "more")?.gradient?.colors) === JSON.stringify([[255, 0, 0], [0, 128, 255]]), "Gradient stop edits did not reach canonical state");
       await page.waitForFunction(() => getComputedStyle(document.querySelector('[data-node-id="more"]')!).color === "rgb(255, 200, 100)");
       expect(await page.$eval('[data-node-id="more"]', (element) => getComputedStyle(element).color)).toBe("rgb(255, 200, 100)");
      const gradientBeforeTextColor = clone(getMoreNode().gradient);
      await page.select("#inspector-color-target", "color");
      expect(await page.$eval('#inspector-color-target option[value="color"]', (element) => element.textContent?.trim())).toBe("Text color");
      expect(await page.$eval("#inspector-gradient-stop", (element) => (element.closest("label") as HTMLElement)?.hidden)).toBe(true);
      const backgroundImageBeforeTextColor = await page.$eval('[data-node-id="more"]', (element) => getComputedStyle(element).backgroundImage);
      const setLightness = async (percent: number, expectedColor: number[]) => {
        await page.$eval("#inspector-color-brightness", (element, nextValue) => {
          const input = element as HTMLInputElement;
          input.focus();
          input.value = String(nextValue);
          input.dispatchEvent(new Event("input", { bubbles: true }));
          input.blur();
        }, percent);
        await waitForCanonical((documentValue) => {
          const current = nodeById(documentValue, "more");
          return JSON.stringify(current?.color) === JSON.stringify(expectedColor) && JSON.stringify(current?.gradient) === JSON.stringify(gradientBeforeTextColor);
        }, `Text lightness ${percent}% did not reach canonical state`);
        expect(await page.$eval("#inspector-color-lightness-value", (element) => element.textContent?.trim())).toBe(`${percent}%`);
      };
      await setHexAndBlur("#3366cc");
      await waitForCanonical((documentValue) => {
        const current = nodeById(documentValue, "more");
        return JSON.stringify(current?.color) === JSON.stringify([51, 102, 204]) && JSON.stringify(current?.gradient) === JSON.stringify(gradientBeforeTextColor);
      }, "HSL seed color did not reach canonical state");
      await setLightness(0, [0, 0, 0]);
      await setLightness(100, [255, 255, 255]);
      await setLightness(50, [51, 102, 204]);
      expect(getMoreNode().gradient).toEqual(gradientBeforeTextColor);
      await setHexAndBlur("#ffc864");
      await waitForCanonical((documentValue) => {
        const current = nodeById(documentValue, "more");
        return JSON.stringify(current?.color) === JSON.stringify([255, 200, 100]) && JSON.stringify(current?.gradient) === JSON.stringify(gradientBeforeTextColor);
      }, "Normal text color edit changed the loaded gradient");
      expect(await page.$eval('[data-node-id="more"]', (element) => {
        const style = getComputedStyle(element);
        return { color: style.color, backgroundImage: style.backgroundImage };
      })).toEqual({ color: "rgb(255, 200, 100)", backgroundImage: backgroundImageBeforeTextColor });
      await page.select("#inspector-color-target", "gradient");
      await page.waitForFunction(() => !(document.querySelector("#inspector-gradient-stop")?.closest("label") as HTMLElement)?.hidden);
      await page.select("#inspector-gradient-stop", "end");
      await page.$eval("#inspector-gradient-rotation", (element) => {
        const input = element as HTMLInputElement;
        input.focus();
        input.value = "135";
        input.dispatchEvent(new Event("input", { bubbles: true }));
        input.blur();
      });
      await waitForCanonical((documentValue) => nodeById(documentValue, "more")?.gradient?.rotation === 135, "Gradient rotation edit did not reach canonical state");
      for (const [id, value] of [["inspector-stroke-thickness", "2"], ["inspector-corner-radius", "12"], ["inspector-transparency", "0.1"]] as const) {
        await page.$eval(`#${id}`, (element, nextValue) => {
          const input = element as HTMLInputElement;
          input.focus();
          input.value = nextValue;
          input.dispatchEvent(new Event("input", { bubbles: true }));
        }, value);
      }
      await waitForCanonical((documentValue) => {
        const current = nodeById(documentValue, "more");
        return current?.name === "More updated"
          && current?.text === "MORE!"
          && current?.strokeThickness === 2
          && current?.cornerRadius === 12
          && current?.transparency === 0.1
          && current?.gradient?.rotation === 135;
      }, "More inspector edits did not settle before the visibility transaction");
      await page.waitForFunction(() => Boolean(document.querySelector('[data-explorer-visibility-node-id="more"]')));
      const moreVisibilityRevision = runtime.revision;
      await page.evaluate(() => {
        const eye = document.querySelector<HTMLElement>('[data-explorer-visibility-node-id="more"]');
        if (!eye) throw new Error("missing More visibility control");
        eye.click();
      });
      const waitForMoreCanonical = async () => {
        const deadline = Date.now() + 5_000;
        while (Date.now() < deadline) {
          const current = runtime.document.root.children[0].children.find((node: any) => node.id === "more");
          if (current?.name === "More updated" && current?.text === "MORE!" && current?.visible === false && current?.strokeThickness === 2 && current?.cornerRadius === 12 && current?.transparency === 0.1 && current?.gradient?.rotation === 135) return;
          await new Promise((resolve) => setTimeout(resolve, 25));
        }
        throw new Error(`More inspector edits did not reach canonical state: ${JSON.stringify(runtime.document.root.children[0].children.find((node: any) => node.id === "more"))}`);
      };
      await waitForMoreCanonical();
      await page.waitForFunction((revision) => document.getElementById("revision-label")?.textContent === `rev ${revision + 1}` && document.getElementById("status-message")?.textContent === "Node hidden", {}, moreVisibilityRevision);
      const moreRequests = inspectorRequestsSince(setDocumentsBeforeMore);
      expect(moreRequests.slice(0, 2).map((request) => request.payload?.historyLabel)).toEqual(["Rename node", "Edit node text"]);
      expect(moreRequests.map((request) => request.payload?.historyLabel)).toContain("Inspector updated");
      const shopAfterMore = runtime.document.root.children.find((node: any) => node.id === "shop");
      const shopBeforeMore = beforeMore.root.children.find((node: any) => node.id === "shop");
      expect(shopAfterMore.manualLayout).toBe(shopBeforeMore.manualLayout);
      expect(shopAfterMore.fill).toBe(shopBeforeMore.fill);
      expect(shopAfterMore.gap).toBe(shopBeforeMore.gap);
      const more = runtime.document.root.children[0].children.find((node: any) => node.id === "more");
      const rgbFromHex = (hex: string) => [Number.parseInt(hex.slice(1, 3), 16), Number.parseInt(hex.slice(3, 5), 16), Number.parseInt(hex.slice(5, 7), 16)];
      expect(more).toMatchObject({
        name: "More updated",
        text: "MORE!",
        align: "center",
        bg: [255, 255, 255],
        color: [255, 200, 100],
        strokeColor: [200, 100, 50],
        strokeThickness: 2,
        cornerRadius: 12,
        transparency: 0.1,
        textSize: 24,
        font: "Arial",
        visible: false,
        gradient: { colors: [rgbFromHex("#ff0000"), rgbFromHex("#0080ff")], rotation: 135 },
      });
      expect(await page.$eval('[data-node-id="more"]', (element) => ({ fontSize: getComputedStyle(element).fontSize, fontFamily: getComputedStyle(element).fontFamily, backgroundImage: getComputedStyle(element).backgroundImage }))).toMatchObject({ fontSize: "24px", backgroundImage: expect.stringContaining("255, 0, 0") });
      expect(await page.$eval('[data-node-id="more"]', (element) => getComputedStyle(element).backgroundImage)).toContain("0, 128, 255");
      expect(await page.$eval("#inspector-gradient-stop", (element) => (element as HTMLSelectElement).value)).toBe("end");
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(await page.$eval("#inspector-gradient-stop", (element) => (element as HTMLSelectElement).value)).toBe("end");

      const saveGradientMode = async (mode: "solid" | "theme") => {
        const beforeModeRevision = runtime.revision;
        await page.select("#inspector-gradient-mode", mode);
        await page.waitForFunction((revision) => Number((document.getElementById("revision-label")?.textContent || "rev 0").slice(4)) > revision, {}, beforeModeRevision);
      };
      const customGradient = clone(getMoreNode().gradient);
      await saveGradientMode("theme");
      expect(getMoreNode()).not.toHaveProperty("gradient");
      const customThemeRevision = runtime.revision;
      await page.click("#inspector-undo");
      await page.waitForFunction((revision) => Number((document.getElementById("revision-label")?.textContent || "rev 0").slice(4)) > revision, {}, customThemeRevision);
      expect(getMoreNode().gradient).toEqual(customGradient);

      await saveGradientMode("solid");
      expect(getMoreNode().gradient).toBe(false);
      await saveGradientMode("theme");
      expect(getMoreNode()).not.toHaveProperty("gradient");
      const solidThemeRevision = runtime.revision;
      await page.click("#inspector-undo");
      await page.waitForFunction((revision) => Number((document.getElementById("revision-label")?.textContent || "rev 0").slice(4)) > revision, {}, solidThemeRevision);
      expect(getMoreNode().gradient).toBe(false);

      await saveGradientMode("gradient");
      await page.select("#inspector-color-target", "bg");
      const pendingTintRevision = runtime.revision;
      await setHexAndBlur("#303030");
      await waitForCanonical((documentValue) => JSON.stringify(nodeById(documentValue, "more")?.bg) === JSON.stringify([48, 48, 48]), "Loaded gradient tint did not reach canonical state");
      await page.waitForFunction((revision) => document.getElementById("revision-label")?.textContent === `rev ${revision + 1}` && document.getElementById("status-message")?.textContent === "Inspector updated", {}, pendingTintRevision);
      await page.click('[data-node-id="status-label"]');
      await page.waitForFunction(() => document.getElementById("inspector-type")?.textContent?.includes("status-label"));
      await page.click('[data-explorer-node-id="more"]');
      await page.waitForFunction(() => document.getElementById("inspector-type")?.textContent?.includes("more"));
      await openDetails(page, "#inspector-appearance");
      await page.select("#inspector-color-target", "gradient");
      expect(await page.$eval("#inspector-gradient-warning", (element) => (element as HTMLElement).hidden)).toBe(false);
      expect(await page.$eval("#inspector-gradient-remove-base", (element) => (element as HTMLButtonElement).disabled)).toBe(false);
      const loadedTintGradient = clone(getMoreNode().gradient);
      const loadedTintRevision = runtime.revision;
      await page.click("#inspector-gradient-remove-base");
      await waitForCanonical((documentValue) => {
        const current = nodeById(documentValue, "more");
        return JSON.stringify(current?.bg) === JSON.stringify([255, 255, 255]) && JSON.stringify(current?.gradient) === JSON.stringify(loadedTintGradient);
      }, "Removing the loaded gradient base tint did not reach canonical state");
      expect(runtime.revision).toBeGreaterThan(loadedTintRevision);
      expect(await page.$eval("#inspector-gradient-warning", (element) => (element as HTMLElement).hidden)).toBe(true);
      const removeBaseRevision = runtime.revision;
      await page.click("#inspector-undo");
      await page.waitForFunction((revision) => Number((document.getElementById("revision-label")?.textContent || "rev 0").slice(4)) > revision, {}, removeBaseRevision);
      expect(getMoreNode().bg).toEqual([48, 48, 48]);
      expect(getMoreNode().gradient).toEqual(loadedTintGradient);
      expect(await page.$eval("#inspector-gradient-warning", (element) => (element as HTMLElement).hidden)).toBe(false);

      await page.click('[data-node-id="status-label"]');
      await page.waitForFunction(() => document.getElementById("inspector-type")?.textContent?.includes("status-label"));
      expect(await page.$eval("#inspector-stroke-thickness", (element) => (element.closest("label") as HTMLElement)?.hidden)).toBe(true);
      await page.select("#inspector-color-target", "color");
      const statusRevision = runtime.revision;
      await page.$eval("#inspector-color-value", (element) => {
        const input = element as HTMLInputElement;
        input.focus();
        input.value = "#090807";
        input.dispatchEvent(new Event("input", { bubbles: true }));
      });
      await page.$eval("#inspector-text-size", (element) => {
        const input = element as HTMLInputElement;
        input.focus();
        input.value = "20";
        input.dispatchEvent(new Event("input", { bubbles: true }));
      });
      await page.select("#inspector-font", "ArialBold");
      await waitForCanonical((documentValue) => {
        const node = nodeById(documentValue, "status-label");
        return JSON.stringify(node?.color) === JSON.stringify([9, 8, 7]) && node?.textSize === 20 && node?.font === "ArialBold";
      }, "Status label appearance did not reach canonical state");
      await page.waitForFunction((revision) => document.getElementById("revision-label")?.textContent === `rev ${revision}`, {}, runtime.revision);
      expect(runtime.revision).toBeGreaterThan(statusRevision);
      expect(runtime.document.root.children[0].children.find((node: any) => node.id === "status-label")).toMatchObject({ color: [9, 8, 7], textSize: 20, font: "ArialBold", bg: [1, 2, 3], strokeColor: [4, 5, 6], cornerRadius: 7, transparency: 0.2, shadow: true });
      expect(pageErrors).toEqual([]);
    } finally { await page.close(); }
  }, 45_000);

  it("restores inspector history, clears redo on a branch, and ignores failed history writes", async () => {
    const { page, runtime, pageErrors } = await openHud({ mode: "connections", width: 1400, height: 900, document: appearanceDocument });
    try {
      await showHudPanel(page, "history");
      await page.click('[data-node-id="more"]');
      await page.waitForFunction(() => document.getElementById("inspector-type")?.textContent?.includes("more"));
      const before = clone(runtime.document);
      const firstRevision = runtime.revision;
      await commitInlineEdit(page, await startExplorerNameEdit(page, "more", "Branch A"));
      await page.waitForFunction((revision) => document.getElementById("revision-label")?.textContent === `rev ${revision + 1}`, {}, firstRevision);
      const branchA = clone(runtime.document);
      const branchAIndex = runtime.history.index;
      expect(runtime.history.canUndo).toBe(true);
      expect(runtime.history.canRedo).toBe(false);
      expect(runtime.requests.filter((request) => request.action === "setDocument").at(-1)).toMatchObject({ action: "setDocument", expectedRevision: firstRevision, payload: { historyLabel: "Rename node" } });

      const undoRevision = runtime.revision;
      await page.click("#inspector-undo");
      await page.waitForFunction((revision) => document.getElementById("revision-label")?.textContent === `rev ${revision + 1}`, {}, undoRevision);
      expect(runtime.document).toEqual(before);
      expect(runtime.history.canRedo).toBe(true);
      expect(runtime.requests.filter((request) => request.action === "undo").at(-1)).toMatchObject({ action: "undo", expectedRevision: undoRevision });

      const redoRevision = runtime.revision;
      await page.click("#history-redo");
      await page.waitForFunction((revision) => document.getElementById("revision-label")?.textContent === `rev ${revision + 1}`, {}, redoRevision);
      expect(runtime.document).toEqual(branchA);
      expect(runtime.history.index).toBe(branchAIndex);
      expect(runtime.history.canRedo).toBe(false);
      expect(runtime.requests.filter((request) => request.action === "redo").at(-1)).toMatchObject({ action: "redo", expectedRevision: redoRevision });

      const branchUndoRevision = runtime.revision;
      await page.click("#history-undo");
      await page.waitForFunction((revision) => document.getElementById("revision-label")?.textContent === `rev ${revision + 1}`, {}, branchUndoRevision);
      const branchRevision = runtime.revision;
      await commitInlineEdit(page, await startExplorerNameEdit(page, "more", "Branch B"));
      await page.waitForFunction((revision) => document.getElementById("revision-label")?.textContent === `rev ${revision + 1}`, {}, branchRevision);
      expect(runtime.document.root.children[0].children.find((node: any) => node.id === "more").name).toBe("Branch B");
      expect(runtime.history.canRedo).toBe(false);
      expect(runtime.history.entries.map((entry) => entry.index)).not.toContain(branchAIndex);

      const historyBeforeConflict = clone(runtime.history);
      const conflictedRevision = runtime.revision;
      await startExplorerNameEdit(page, "more", "Conflict");
      runtime.revision += 1;
      await page.waitForFunction((revision) => document.getElementById("revision-label")?.textContent === `rev ${revision}`, {}, runtime.revision);
      await page.keyboard.press("Enter");
      await page.waitForFunction(() => document.getElementById("status-message")?.textContent?.includes("conflict"));
      expect(runtime.requests.filter((request) => request.action === "setDocument").at(-1)).toMatchObject({ action: "setDocument", expectedRevision: conflictedRevision });
      expect(runtime.history).toEqual(historyBeforeConflict);
      const externalRevision = runtime.revision;
      await page.waitForFunction((revision) => document.getElementById("revision-label")?.textContent === `rev ${revision}`, {}, externalRevision);
      await page.click("#discard-button");

      const restoreIndex = runtime.history.entries[0].index;
      const restoreRevision = runtime.revision;
      await page.waitForFunction(() => document.getElementById("status-message")?.textContent === "Local edits discarded; showing canonical state");
      await page.waitForFunction(() => (document.querySelector("#history-list .history-entry:not(.current)") as HTMLButtonElement | null)?.disabled === false);
      await page.evaluate(() => (document.querySelector("#history-list .history-entry:not(.current)") as HTMLButtonElement).click());
      await page.waitForFunction((revision) => document.getElementById("revision-label")?.textContent === `rev ${revision + 1}`, {}, restoreRevision);
      expect(runtime.history.index).toBe(restoreIndex);
      expect(runtime.document).toEqual(before);
      expect(runtime.requests.filter((request) => request.action === "restoreHistory").at(-1)).toMatchObject({ action: "restoreHistory", expectedRevision: restoreRevision, payload: { index: restoreIndex } });
      expect(pageErrors).toEqual([]);
    } finally { await page.close(); }
  }, 45_000);

  it("gates gradient controls for input and scrolling nodes", async () => {
    const { page, pageErrors } = await openHud({ mode: "connections", width: 1400, height: 900, document: inspectorContractDocument });
    try {
      await page.click('[data-node-id="input-control"]');
      await page.waitForFunction(() => document.getElementById("inspector-type")?.textContent?.includes("input-control"));
      await openDetails(page, "#inspector-appearance");
      expect(await page.$eval("#inspector-gradient-mode", (element) => ({ disabled: (element as HTMLSelectElement).disabled, hidden: (element.closest(".inspector-gradient-controls") as HTMLElement)?.hidden }))).toEqual({ disabled: true, hidden: true });
      expect(await page.$eval("#inspector-color-target", (element) => {
        const option = element.querySelector('option[value="gradient"]') as HTMLOptionElement;
        return { disabled: option.disabled, hidden: option.hidden };
      })).toEqual({ disabled: true, hidden: true });
      expect(await page.$eval("#inspector-gradient-stop", (element) => (element.closest("label") as HTMLElement)?.hidden)).toBe(true);

      await page.click('[data-node-id="scroll-panel"]');
      await page.waitForFunction(() => document.getElementById("inspector-type")?.textContent?.includes("scroll-panel"));
      expect(await page.$eval("#inspector-gradient-mode", (element) => ({ disabled: (element as HTMLSelectElement).disabled, hidden: (element.closest(".inspector-gradient-controls") as HTMLElement)?.hidden }))).toEqual({ disabled: true, hidden: true });
      expect(await page.$eval("#inspector-color-target", (element) => {
        const option = element.querySelector('option[value="gradient"]') as HTMLOptionElement;
        return { disabled: option.disabled, hidden: option.hidden };
      })).toEqual({ disabled: true, hidden: true });
      expect(await page.$eval("#inspector-gradient-stop", (element) => (element.closest("label") as HTMLElement)?.hidden)).toBe(true);
      expect(pageErrors).toEqual([]);
    } finally { await page.close(); }
  }, 20_000);

  it("applies bounded padding through the numeric field and physical wheel while keeping contents inside", async () => {
    const { page, runtime, pageErrors } = await openHud({ mode: "connections", width: 1400, height: 900, document: paddingDocument });
    try {
      await page.click('[data-node-id="padding-panel"]');
      await page.waitForFunction(() => document.getElementById("inspector-type")?.textContent?.includes("padding-panel"));
      await openDetails(page, "#inspector-layout");
      const canonicalBefore = clone(runtime.document);
      const childBeforeApply = await page.$eval('[data-node-id="padding-child"]', (element) => {
        const box = element.getBoundingClientRect();
        return { left: box.left, top: box.top, right: box.right, bottom: box.bottom };
      });
      const paddingRevision = runtime.revision;
      const setPadding = async (value: string) => page.$eval("#inspector-padding", (element, nextValue) => {
        const input = element as HTMLInputElement;
        input.focus();
        input.value = nextValue;
        input.dispatchEvent(new Event("input", { bubbles: true }));
      }, value);

      await setPadding("5000");
      expect(Number(await page.$eval("#inspector-padding", (element) => (element as HTMLInputElement).value))).toBe(1000);
      await setPadding("24");
      await page.$eval("#inspector-padding", (element) => element.scrollIntoView({ block: "center", inline: "nearest" }));
      const paddingPoint = await page.$eval("#inspector-padding", (element) => {
        const box = element.getBoundingClientRect();
        return { x: box.left + box.width / 2, y: box.top + box.height / 2 };
      });
      await expectPhysicalHit(page, "#inspector-padding", paddingPoint);
      await page.mouse.move(paddingPoint.x, paddingPoint.y);
      await page.mouse.wheel({ deltaY: -20_000 });
      const wheelPadding = Number(await page.$eval("#inspector-padding", (element) => (element as HTMLInputElement).value));
      expect(wheelPadding).toBeGreaterThan(24);
      expect(wheelPadding).toBeLessThanOrEqual(1000);
      await setPadding("999");
      await page.mouse.wheel({ deltaY: -20_000 });
      await page.waitForFunction(() => Number((document.getElementById("inspector-padding") as HTMLInputElement)?.value) === 1000);
      const maxPadding = Number(await page.$eval("#inspector-padding", (element) => (element as HTMLInputElement).value));
      expect(maxPadding).toBe(1000);
      await page.mouse.wheel({ deltaY: -20_000 });
      await page.waitForFunction(() => Number((document.getElementById("inspector-padding") as HTMLInputElement)?.value) === 1000);
      expect(Number(await page.$eval("#inspector-padding", (element) => (element as HTMLInputElement).value))).toBe(1000);
      await setPadding("24");
      expect(Number(await page.$eval("#inspector-padding", (element) => (element as HTMLInputElement).value))).toBe(24);
      await page.waitForFunction((revision) => Number((document.getElementById("revision-label")?.textContent || "rev 0").slice(4)) > revision, {}, paddingRevision);
      const paddingPanel = runtime.document.root.children.find((node: any) => node.id === "padding-panel");
      expect(paddingPanel).toMatchObject({ manualLayout: true, padding: 24 });
      expect(paddingPanel.children.find((node: any) => node.id === "padding-child")).toMatchObject({ position: "24,24", size: "120,32" });
      const bounds = await page.evaluate(() => {
        const parent = document.querySelector('[data-node-id="padding-panel"]') as HTMLElement;
        const child = document.querySelector('[data-node-id="padding-child"]') as HTMLElement;
        const parentBox = parent.getBoundingClientRect();
        const childBox = child.getBoundingClientRect();
        const style = getComputedStyle(parent);
        const screen = document.getElementById("roblox-screen-mock")!.getBoundingClientRect();
        const logicalWidth = Number.parseFloat((document.getElementById("renderer-pan-layer") as HTMLElement).style.width);
        return {
          parent: { left: parentBox.left, top: parentBox.top, right: parentBox.right, bottom: parentBox.bottom },
          child: { left: childBox.left, top: childBox.top, right: childBox.right, bottom: childBox.bottom },
          fitScale: screen.width / logicalWidth,
          border: { left: Number.parseFloat(style.borderLeftWidth) || 0, top: Number.parseFloat(style.borderTopWidth) || 0, right: Number.parseFloat(style.borderRightWidth) || 0, bottom: Number.parseFloat(style.borderBottomWidth) || 0 },
          cssPadding: { left: Number.parseFloat(style.paddingLeft) || 0, top: Number.parseFloat(style.paddingTop) || 0, right: Number.parseFloat(style.paddingRight) || 0, bottom: Number.parseFloat(style.paddingBottom) || 0 },
        };
      });
      expect(bounds.cssPadding).toEqual({ left: 0, top: 0, right: 0, bottom: 0 });
      const borderTolerance = Math.max(2, Math.ceil(Math.max(bounds.border.left, bounds.border.top, bounds.border.right, bounds.border.bottom) * bounds.fitScale) + 1);
      const canonicalInset = 24 * bounds.fitScale;
      expect(bounds.child.left).toBeGreaterThan(childBeforeApply.left + borderTolerance);
      expect(bounds.child.top).toBeGreaterThan(childBeforeApply.top + borderTolerance);
      expect(bounds.child.left).toBeGreaterThanOrEqual(bounds.parent.left + canonicalInset - borderTolerance);
      expect(bounds.child.top).toBeGreaterThanOrEqual(bounds.parent.top + canonicalInset - borderTolerance);
      expect(bounds.child.right).toBeLessThanOrEqual(bounds.parent.right - canonicalInset + borderTolerance);
      expect(bounds.child.bottom).toBeLessThanOrEqual(bounds.parent.bottom - canonicalInset + borderTolerance);
      expect(pageErrors).toEqual([]);
    } finally { await page.close(); }
  }, 30_000);

  it("uses compiled connection interactions in Try mode and hides the source until the trigger fires", async () => {
    const { page, runtime, pageErrors } = await openHud({ mode: "connections" });
    try {
      const authoredBeforeTry = clone(runtime.document);
       await page.click("#preview-mode-try");
       await page.waitForFunction(() => {
         const shop = document.querySelector('[data-node-id="shop"]') as HTMLElement | null;
         const inventory = document.querySelector('[data-node-id="inventory"]') as HTMLElement | null;
         const rewards = document.querySelector('[data-node-id="rewards"]') as HTMLElement | null;
         return Boolean(shop && !shop.hidden && inventory && rewards && inventory.hidden && rewards.hidden);
       });
      expect(await page.evaluate(() => {
        const hidden = (selector: string) => {
          const element = document.querySelector(selector) as HTMLElement | null;
          if (!element) return true;
          const style = getComputedStyle(element);
          return element.hidden || style.display === "none" || style.visibility === "hidden";
        };
        return { wires: hidden("#connection-wires"), ports: [...document.querySelectorAll("[data-connection-port]")].every((element) => hidden(`[data-connection-port=\"${(element as HTMLElement).dataset.connectionPort}\"]`)), inspector: hidden("#inspector-panel"), explorerActions: hidden(".explorer-actions") };
      })).toEqual({ wires: true, ports: true, inspector: true, explorerActions: true });
      await page.click('[data-node-id="more"]');
      await page.waitForFunction(() => document.getElementById("status-message")?.textContent === "Interaction applied");
      expect(runtime.requests.at(-1)).toMatchObject({ action: "interact", expectedRevision: 1 });
      expect(runtime.state).toMatchObject({ shopVisible: false, inventoryVisible: true, rewardsVisible: true });
      expect(await page.$eval('[data-node-id="shop"]', (element) => (element as HTMLElement).hidden)).toBe(true);
      expect(await page.$eval('[data-node-id="inventory"]', (element) => !(element as HTMLElement).hidden)).toBe(true);
      expect(await page.$eval('[data-node-id="rewards"]', (element) => !(element as HTMLElement).hidden)).toBe(true);
      expect(runtime.document).toEqual(authoredBeforeTry);
      await page.click("#preview-mode-edit");
      await page.waitForFunction(() => document.documentElement.classList.contains("preview-mode-edit"));
      expect(await page.$eval("#connections-view", (element) => (element as HTMLElement).hidden)).toBe(true);
      expect(runtime.document).toEqual(authoredBeforeTry);
      expect(pageErrors).toEqual([]);
    } finally { await page.close(); }
  }, 30_000);

  it("starts Try on connection roots, centers a clicked panel, and restores the authored surface in Edit", async () => {
    const { page, pageErrors } = await openHud({ mode: "connections", width: 1400, height: 900 });
    try {
      await page.click("#preview-mode-try");
      await page.waitForFunction(() => Boolean(document.querySelector('[data-node-id="shop"]'))
        && (document.querySelector('[data-node-id="inventory"]') as HTMLElement | null)?.hidden === true
        && (document.querySelector('[data-node-id="rewards"]') as HTMLElement | null)?.hidden === true);

      const panelPoint = await page.$eval('[data-node-id="shop"]', (element) => {
        const box = element.getBoundingClientRect();
        return { x: box.right - 5, y: box.bottom - 5 };
      });
      const before = await page.$eval('[data-node-id="shop"]', (element) => {
        const box = element.getBoundingClientRect();
        const viewport = document.getElementById("preview-viewport")!.getBoundingClientRect();
        return { translate: (document.getElementById("renderer-pan-layer") as HTMLElement).style.translate, dx: box.left + box.width / 2 - (viewport.left + viewport.width / 2), dy: box.top + box.height / 2 - (viewport.top + viewport.height / 2) };
      });
      await page.mouse.click(panelPoint.x, panelPoint.y);
      await page.waitForFunction(() => {
        const element = document.querySelector<HTMLElement>('[data-node-id="shop"]');
        const viewport = document.getElementById("preview-viewport")?.getBoundingClientRect();
        if (!element || !viewport) return false;
        const box = element.getBoundingClientRect();
        return Math.abs(box.left + box.width / 2 - (viewport.left + viewport.width / 2)) <= 1
          && Math.abs(box.top + box.height / 2 - (viewport.top + viewport.height / 2)) <= 1;
      });
      const afterTranslate = await page.$eval("#renderer-pan-layer", (element) => (element as HTMLElement).style.translate);
      expect(afterTranslate).not.toBe(before.translate);
      expect(Math.abs(before.dx) + Math.abs(before.dy)).toBeGreaterThan(0);

      await page.click('[data-node-id="more"]');
      await page.waitForFunction(() => document.getElementById("status-message")?.textContent === "Interaction applied");
      await page.waitForFunction(() => Boolean(document.querySelector('[data-node-id="inventory"]')) && Boolean(document.querySelector('[data-node-id="rewards"]')));

      await page.click("#preview-mode-edit");
      await page.waitForFunction(() => document.documentElement.classList.contains("preview-mode-edit")
        && Boolean(document.querySelector('[data-node-id="inventory"]'))
        && Boolean(document.querySelector('[data-node-id="rewards"]')));
      expect(await page.$eval('[data-node-id="inventory"]', (element) => (element as HTMLElement).hidden)).toBe(false);
      expect(await page.$eval('[data-node-id="rewards"]', (element) => (element as HTMLElement).hidden)).toBe(false);
      expect(pageErrors).toEqual([]);
    } finally { await page.close(); }
  }, 30_000);

  it("centers a Try root on the fitted Positioning surface", async () => {
    const { page, pageErrors } = await openHud({ mode: "positioning", width: 1400, height: 900 });
    try {
      await page.waitForSelector('[data-node-id="shop"]');
      await page.click("#preview-mode-try");
      await page.waitForFunction(() => Boolean(document.querySelector('[data-node-id="shop"]'))
        && (document.querySelector('[data-node-id="inventory"]') as HTMLElement | null)?.hidden === true);
      const point = await page.$eval('[data-node-id="shop"]', (element) => {
        const box = element.getBoundingClientRect();
        return { x: box.right - 4, y: box.bottom - 4 };
      });
      await page.mouse.click(point.x, point.y);
      await page.waitForFunction(() => {
        const element = document.querySelector<HTMLElement>('[data-node-id="shop"]');
        const viewport = document.getElementById("preview-viewport")?.getBoundingClientRect();
        if (!element || !viewport) return false;
        const box = element.getBoundingClientRect();
        return Math.abs(box.left + box.width / 2 - (viewport.left + viewport.width / 2)) <= 1
          && Math.abs(box.top + box.height / 2 - (viewport.top + viewport.height / 2)) <= 1;
      });
      expect(await page.$eval("#renderer-pan-layer", (element) => (element as HTMLElement).style.translate)).not.toBe("0px");
      expect(pageErrors).toEqual([]);
    } finally { await page.close(); }
  }, 30_000);

  it("measures the live connection port after a redraw detaches the previous SVG handle", async () => {
    const { page, runtime, pageErrors } = await openHud({ mode: "connections", width: 1800, height: 1000, document: fanoutDocument });
    try {
      const selector = '[data-connection-port="target"][data-panel-id="quests"]';
      const stale = await page.$(selector);
      expect(stale).not.toBeNull();
      const source = await connectionPortPoint(page, "shop", "source");
      await page.mouse.click(source.x, source.y);
      await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())));
      expect(await stale!.evaluate((element) => ({ connected: element.isConnected, width: element.getBoundingClientRect().width })))
        .toEqual({ connected: false, width: 0 });
      await stale!.dispose();
      const target = await connectionPortPoint(page, "quests", "target");
      await expectPhysicalHit(page, selector, target);
      await page.mouse.click(target.x, target.y);
      await page.waitForFunction(() => document.getElementById("status-message")?.textContent === "Connection created");
      expect(runtime.document.connections.at(-1)).toMatchObject({ fromPanelId: "shop", toPanelId: "quests" });
      await expect(connectionPortPoint(page, "missing", "target")).rejects.toThrow("Missing target port");
      await page.evaluate((selector) => document.querySelector(selector)!.setAttribute("style", "display:none"), selector);
      await expect(connectionPortPoint(page, "quests", "target")).rejects.toThrow("Invisible target port");
      expect(pageErrors).toEqual([]);
    } finally { await page.close(); }
  }, 30_000);

  it("creates fanout links from real ports, guards pending inspector edits, and needs no Save click", async () => {
    const { page, runtime, pageErrors } = await openHud({ mode: "connections", width: 1800, height: 1000, document: fanoutDocument });
    try {
      await page.click('[data-explorer-node-id="more"]');
      await page.waitForFunction(() => !(document.getElementById("inspector-panel") as HTMLElement)?.hidden);
      const inspectorRevision = runtime.revision;
      await page.$eval("#inspector-text-size", (element) => {
        const input = element as HTMLInputElement;
        input.focus();
        input.value = "20";
        input.dispatchEvent(new Event("input", { bubbles: true }));
      });
      const requestsBeforeGuard = runtime.requests.length;
      const sourcePoint = await connectionPortPoint(page, "shop", "source");
      expect(sourcePoint.hitPort).toBe("source");
      expect(sourcePoint.hitPanel).toBe("shop");
      await page.mouse.click(sourcePoint.x, sourcePoint.y);
      await page.waitForFunction((revision) => document.getElementById("revision-label")?.textContent === `rev ${revision + 1}`, {}, inspectorRevision);
      expect(await page.$eval("#status-message", (element) => element.textContent)).toBe("Inspector updated");
      expect(runtime.requests.length).toBeGreaterThan(requestsBeforeGuard);
      expect(runtime.document.root.children[0].children.find((node: any) => node.id === "more")).toMatchObject({ textSize: 20 });
      const setDocumentCount = () => runtime.requests.filter((request) => request.action === "setDocument").length;
      const setDocumentsBeforeLink = setDocumentCount();
      const existingConnections = clone(runtime.document.connections);
      const sourcePortBefore = await page.$eval('[data-connection-port="source"][data-panel-id="shop"]', (element) => {
        const style = getComputedStyle(element);
        return { fill: style.fill, stroke: style.stroke, strokeWidth: style.strokeWidth };
      });
      const actualSourcePoint = await connectionPortPoint(page, "shop", "source");
      expect(actualSourcePoint.hitPort).toBe("source");
      expect(actualSourcePoint.hitPanel).toBe("shop");
      await page.mouse.click(actualSourcePoint.x, actualSourcePoint.y);
      await page.waitForFunction(() => document.documentElement.classList.contains("connection-linking"));
      expect(await page.$eval("html", (element) => getComputedStyle(element).cursor)).toBe("crosshair");
      expect(await page.$eval("html", (element) => element.classList.contains("connection-linking"))).toBe(true);
      await page.waitForFunction(() => document.querySelector('[data-connection-port="source"][data-panel-id="shop"]')?.classList.contains("selected") === true);
      const sourcePortSelected = await page.$eval('[data-connection-port="source"][data-panel-id="shop"]', (element) => {
        const style = getComputedStyle(element);
        return { fill: style.fill, stroke: style.stroke, strokeWidth: style.strokeWidth };
      });
      expect(await page.$eval('[data-connection-port="source"][data-panel-id="shop"]', (element) => element.classList.contains("selected"))).toBe(true);
      const firstTargetPoint = await connectionPortPoint(page, "bonus", "target");
      await expectPhysicalHit(page, '[data-connection-port="target"][data-panel-id="bonus"]', firstTargetPoint);
      await page.mouse.click(firstTargetPoint.x, firstTargetPoint.y);
      await page.waitForFunction(() => document.getElementById("status-message")?.textContent === "Connection created");
      expect(setDocumentCount()).toBe(setDocumentsBeforeLink + 1);
      expect(runtime.document.connections).toEqual([...existingConnections, { id: "connection-1", fromPanelId: "shop", toPanelId: "bonus", triggerNodeId: "more", hideStartingPanel: false }]);
      expect(await page.$eval("html", (element) => getComputedStyle(element).cursor)).not.toBe("crosshair");

      const beforeSecondLink = setDocumentCount();
      const secondSourcePoint = await connectionPortPoint(page, "shop", "source");
      expect(secondSourcePoint.hitPort).toBe("source");
      expect(secondSourcePoint.hitPanel).toBe("shop");
      await page.mouse.click(secondSourcePoint.x, secondSourcePoint.y);
      await page.waitForFunction(() => document.documentElement.classList.contains("connection-linking"));
      expect(await page.$eval("html", (element) => getComputedStyle(element).cursor)).toBe("crosshair");
      const secondTargetPoint = await connectionPortPoint(page, "quests", "target");
      await expectPhysicalHit(page, '[data-connection-port="target"][data-panel-id="quests"]', secondTargetPoint);
      await page.mouse.click(secondTargetPoint.x, secondTargetPoint.y);
      await page.waitForFunction(() => document.getElementById("status-message")?.textContent === "Connection created");
      expect(setDocumentCount()).toBe(beforeSecondLink + 1);
      expect(runtime.document.connections).toEqual([
        { id: "shop-to-inventory", fromPanelId: "shop", toPanelId: "inventory", triggerNodeId: "more", hideStartingPanel: true },
        { id: "shop-to-rewards", fromPanelId: "shop", toPanelId: "rewards", triggerNodeId: "more", hideStartingPanel: true },
        { id: "connection-1", fromPanelId: "shop", toPanelId: "bonus", triggerNodeId: "more", hideStartingPanel: false },
        { id: "connection-2", fromPanelId: "shop", toPanelId: "quests", triggerNodeId: "more", hideStartingPanel: false },
      ]);
      await page.click("#preview-mode-try");
      await page.click('[data-node-id="more"]');
      await page.waitForFunction(() => document.getElementById("status-message")?.textContent === "Interaction applied");
      expect(runtime.state).toMatchObject({ shopVisible: false, inventoryVisible: true, rewardsVisible: true, bonusVisible: false, questsVisible: false });
      expect(pageErrors).toEqual([]);
    } finally { await page.close(); }
  }, 45_000);

  it("groups imported UIs by depth, fades only the prior layer and hides panels without document writes", async () => {
    const deep:any=clone(hudDocument);deep.id="deep-ui";deep.name="Deep UI";
    deep.root.children.push({id:"details",type:"panel",name:"Details",position:"300,240",size:"220,120",visible:false,children:[{id:"done",type:"button",text:"Done"}]});
    deep.connections.push({id:"inventory-details",fromPanelId:"inventory",toPanelId:"details",triggerNodeId:"back",hideStartingPanel:false});
    const combined=importLibraryHud(hudDocument as any,deep).document;
    const {page,runtime,pageErrors}=await openHud({mode:"positioning",width:1400,height:900,document:combined});
    try {
      await page.select('#positioning-explorer-mode', 'layers');
      const before=clone(runtime.document), revision=runtime.revision;
      expect(await page.$$eval('#positioning-layer option',rows=>rows.map(row=>row.value))).toEqual(['1','2','3']);
      expect(await page.$$eval('.positioning-ui-group > summary',rows=>rows.map(row=>row.textContent))).toEqual(['HUD','Deep UI']);
      await page.select('#positioning-layer','3');
      expect(await page.$eval('.positioning-ghost',el=>({layer:el.getAttribute('data-layer'),opacity:getComputedStyle(el).opacity,pointer:getComputedStyle(el).pointerEvents}))).toEqual({layer:'2',opacity:'0.22',pointer:'none'});
      expect(await page.$('[data-node-id="shop"]')).toBeNull();
      expect(await page.$('[data-ghost-node-id="shop"]')).toBeNull();
      expect(await page.$eval('[data-node-id="details"]',el=>(el as HTMLElement).hidden)).toBe(false);
      await page.screenshot({path:screenshotPath('buildkit-positioning-layer-explorer.png')});
      await page.click('[data-positioning-hide="details"]');
      expect(await page.$eval('[data-node-id="details"]',el=>(el as HTMLElement).hidden)).toBe(true);
      await page.click('[data-positioning-hide="details"]');
      expect(await page.$eval('[data-node-id="details"]',el=>(el as HTMLElement).hidden)).toBe(false);
      await page.select('#positioning-layer','2');
      expect(await page.$eval('.positioning-ghost',el=>el.getAttribute('data-layer'))).toBe('1');
      expect(await page.$('[data-node-id="details"]')).toBeNull();
      expect(await page.$('[data-ghost-node-id="details"]')).toBeNull();
      expect(await page.$('[data-ghost-node-id="shop"]')).not.toBeNull();
      expect(runtime.document).toEqual(before);expect(runtime.revision).toBe(revision);
      expect(runtime.requests.filter(request=>['setDocument','setState','interact'].includes(request.action))).toHaveLength(0);
      await page.click('#preview-mode-try');
      expect(await page.$eval('[data-node-id="shop"]',el=>({hidden:Boolean(el.closest('[hidden]')),width:el.getBoundingClientRect().width}))).toMatchObject({hidden:false,width:expect.any(Number)});
      expect(await page.$eval('[data-node-id="inventory"]',el=>(el as HTMLElement).hidden)).toBe(true);
      // The imported HUD intentionally overlaps the original, so click its topmost button.
      await page.click('[data-node-id="more-2"]');
      await page.waitForFunction(()=>document.getElementById('status-message')?.textContent==='Interaction applied');
      expect(runtime.state['inventoryVisible-2']).toBe(true);
      expect(await page.$eval('[data-node-id="inventory-2"]',el=>Boolean(el.closest('[hidden]')))).toBe(false);
      await page.click('#preview-mode-edit');
      await page.click('#positioning-library-button');
      expect(await page.$eval('#shared-ui-library',el=>el.getBoundingClientRect().width)).toBeGreaterThan(0);
      await page.setViewport({width:390,height:844});
      expect(await page.$eval('#shared-ui-library',el=>{const r=el.getBoundingClientRect();return r.left>=0&&r.right<=innerWidth;})).toBe(true);
      expect(pageErrors).toEqual([]);
    } finally { await page.close(); }
  },30000);

  it("starts Positioning at layer one automatically and moves the same canonical panel", async () => {
    const { page, runtime, pageErrors } = await openHud({ mode: "positioning", width: 1400, height: 900 });
    const emptyShot = screenshotPath("buildkit-hud-positioning-empty-1400x900.png");
    const importedShot = screenshotPath("buildkit-hud-positioning-1400x900.png");
    try {
      expect(await page.$("#positioning-empty")).toBeNull();
      expect(await page.$("#import-positioning-button")).toBeNull();
      expect(await page.$eval("#preview-root", (element) => (element as HTMLElement).hidden)).toBe(false);
      expect(runtime.document.positioning).toBeUndefined();
      expect(await page.$eval("#new-ui-button", (element) => getComputedStyle(element).display)).toBe("none");
      expect(await page.$eval(".explorer-actions", (element) => getComputedStyle(element).display)).toBe("none");
      await page.screenshot({ path: emptyShot });

      await page.waitForSelector('[data-node-id="shop"]');
      expect(runtime.requests.some(request => request.action === "importPositioning")).toBe(false);
      expect(runtime.document.positioning).toBeUndefined();
      expect(runtime.document.root.children).toEqual(expect.arrayContaining([expect.objectContaining({ id: "shop" }), expect.objectContaining({ id: "inventory" })]));
      expect(runtime.document.connections).toEqual(hudDocument.connections);
      await page.waitForFunction(() => Boolean(document.querySelector('[data-node-id="shop"]')) && !document.querySelector('[data-node-id="inventory"]'));
      expect(await page.$eval('[data-node-id="shop"]', (element) => ({ hidden: (element as HTMLElement).hidden, text: element.textContent }))).toMatchObject({ hidden: false, text: expect.stringContaining("MORE") });
      await page.screenshot({ path: importedShot });

       const importedDocument = clone(runtime.document);
       await page.click("#preview-mode-try");
       await page.waitForFunction(() => document.querySelector('[data-node-id="shop"]') !== null
         && (document.querySelector('[data-node-id="inventory"]') as HTMLElement | null)?.hidden === true
         && (document.querySelector('[data-node-id="rewards"]') as HTMLElement | null)?.hidden === true);
       await page.click('[data-node-id="more"]');
      await page.waitForFunction(() => document.getElementById("status-message")?.textContent === "Interaction applied");
      expect(runtime.state).toMatchObject({ shopVisible: false, inventoryVisible: true, rewardsVisible: true });
      expect(await page.$eval('[data-node-id="shop"]', (element) => (element as HTMLElement).hidden)).toBe(true);
      expect(await page.$eval('[data-node-id="inventory"]', (element) => !(element as HTMLElement).hidden)).toBe(true);
      expect(await page.$eval('[data-node-id="rewards"]', (element) => !(element as HTMLElement).hidden)).toBe(true);
      expect(runtime.document).toEqual(importedDocument);

      await page.click("#preview-mode-edit");
      await page.waitForFunction(() => document.documentElement.classList.contains("preview-mode-edit") && document.querySelector('[data-node-id="shop"]') !== null && document.querySelector('[data-node-id="inventory"]') === null);
      await page.click("#reset-button");
      await page.waitForFunction(() => document.getElementById("status-message")?.textContent === "Reset preview complete");
      await page.waitForFunction(() => document.querySelector('[data-node-id="shop"]')?.hidden === false);
      expect(runtime.document.positioning).toEqual(importedDocument.positioning);
      expect(runtime.document.root.children.find((node: any) => node.id === "inventory")?.position).toBe(importedDocument.root.children.find((node: any) => node.id === "inventory")?.position);
      expect(runtime.document.root.children.find((node: any) => node.id === "shop")?.position).toBe(importedDocument.root.children.find((node: any) => node.id === "shop")?.position);

      await page.click('[data-explorer-node-id="shop"]');
      await page.waitForFunction(() => document.getElementById("inspector-type")?.textContent?.includes("shop"));
      const before = { ...(await nodePoint(page, "shop")), hitNodeId: "shop" };
      expect(before.hitNodeId).toBe("shop");
      const fitScale = await page.$eval("#roblox-screen-mock", (element) => {
        const screen = element.getBoundingClientRect();
        const logicalWidth = Number.parseFloat((document.getElementById("renderer-pan-layer") as HTMLElement).style.width);
        return screen.width / logicalWidth;
      });
      const beforeDocument = clone(runtime.document);
      const expectedRevision = runtime.revision;
      await page.click("#preview-mode-edit");
      await page.mouse.move(before.x, before.y);
      await page.mouse.down();
      await page.mouse.move(before.x + 40, before.y + 20);
      await page.mouse.up();
      await page.waitForFunction(() => document.getElementById("status-message")?.textContent === "Position saved");
      expect(runtime.requests.at(-1)).toMatchObject({ action: "setDocument", expectedRevision });
      const movedShop = runtime.document.root.children.find((node: any) => node.id === "shop");
      expect(movedShop?.offset).toBe(`${Math.round(24 + 40 / fitScale)},${Math.round(24 + 20 / fitScale)}`);
      expect(movedShop?.position).toBeUndefined();
      expect(movedShop?.anchor).toBe("topleft");
      expect(runtime.document.positioning).toBeUndefined();
      expect(runtime.document.root.children.find((node: any) => node.id === "inventory")).toEqual(beforeDocument.root.children.find((node: any) => node.id === "inventory"));
      expect(runtime.document.connections).toEqual(beforeDocument.connections);

      const requestsBeforeOverlay = runtime.requests.length;
      const ignoreInsetBefore = runtime.document.root.ignoreInset;
      await page.click('#positioning-view details.panel-section > summary');
      await page.click("#positioning-overlay-chat");
      expect(runtime.requests).toHaveLength(requestsBeforeOverlay);
      expect(runtime.document.root.ignoreInset).toBe(ignoreInsetBefore);
      expect(await page.$eval('[data-mock-overlay="chat"]', (element) => (element as HTMLElement).hidden)).toBe(true);
      expect(pageErrors).toEqual([]);
    } finally { await page.close(); }
  }, 30_000);

  it("moves and resizes through the actual corner handles at fitted scales", async () => {
    const runAtScale = async ({ width, height, preset, greaterThanOne }: { width: number; height: number; preset: string; greaterThanOne: boolean }) => {
      const { page, runtime, pageErrors } = await openHud({ mode: "positioning", width, height, document: transformDocument });
      try {
        await page.waitForSelector('[data-node-id="transform-panel"]');
        await page.select("#viewport-preset", preset);
        await page.waitForFunction((value) => document.documentElement.dataset.hudDevice === value, {}, preset);
        const scale = await page.$eval("#roblox-screen-mock", (element) => {
          const screen = element.getBoundingClientRect();
          const logicalWidth = Number.parseFloat((document.getElementById("renderer-pan-layer") as HTMLElement).style.width);
          return screen.width / logicalWidth;
        });
        if (greaterThanOne) expect(scale).toBeGreaterThan(1);
        else expect(scale).toBeLessThan(1);

        const logicalMove = { x: 16, y: 10 };
        const beforeParentPosition = String(runtime.document.root.children.find((node: any) => node.id === "transform-panel").position);
        const beforeButtonPosition = String(runtime.document.root.children[0].children.find((node: any) => node.id === "transform-button").position);
        const unrelatedBefore = clone(runtime.document.root.children.find((node: any) => node.id === "unrelated-panel"));
        const buttonPoint = await page.$eval('[data-node-id="transform-button"]', (element) => {
          const box = element.getBoundingClientRect();
          return { x: box.left + box.width / 2, y: box.top + box.height / 2 };
        });
        await expectPhysicalHit(page, '[data-node-id="transform-button"]', buttonPoint);
        await page.mouse.move(buttonPoint.x, buttonPoint.y);
        await page.mouse.down();
        await page.mouse.move(buttonPoint.x + logicalMove.x * scale, buttonPoint.y + logicalMove.y * scale);
        await page.mouse.up();
        await page.waitForFunction(() => document.getElementById("status-message")?.textContent === "Position saved");
        await page.waitForFunction(() => document.getElementById("inspector-type")?.textContent?.includes("transform-button"));
        const afterButtonPosition = String(runtime.document.root.children[0].children.find((node: any) => node.id === "transform-button").position);
        expect(afterButtonPosition).toBe(`${Number(beforeButtonPosition.split(",")[0]) + logicalMove.x},${Number(beforeButtonPosition.split(",")[1]) + logicalMove.y}`);
        expect(runtime.document.root.children.find((node: any) => node.id === "transform-panel").position).toBe(beforeParentPosition);
        expect(runtime.document.root.children.find((node: any) => node.id === "unrelated-panel")).toEqual(unrelatedBefore);

        await page.click('[data-explorer-node-id="transform-panel"]');
        await page.waitForFunction(() => document.getElementById("inspector-type")?.textContent?.includes("transform-panel"));
        const logicalDelta = { width: 20, height: 12 };
        for (const edge of ["nw", "ne", "sw", "se"] as const) {
          const beforeNode = clone(runtime.document.root.children.find((node: any) => node.id === "transform-panel"));
          const beforePosition = String(beforeNode.position).split(",").map(Number);
          const beforeSize = String(beforeNode.size).split(",").map(Number);
          const handle = await page.$eval(`.editor-resize-handle[data-resize-edge="${edge}"]`, (element) => {
            const box = element.getBoundingClientRect();
            const x = box.left + box.width / 2;
            const y = box.top + box.height / 2;
            const hit = document.elementFromPoint(x, y)?.closest<HTMLElement>(".editor-resize-handle");
            return { x, y, width: box.width, height: box.height, hitEdge: hit?.dataset.resizeEdge || null };
          });
          await expectPhysicalHit(page, `.editor-resize-handle[data-resize-edge="${edge}"]`, handle);
          expect(handle.hitEdge, `resize handle diagnostics for ${edge}`).toBe(edge);
          expect(handle.width).toBeGreaterThan(0);
          expect(handle.height).toBeGreaterThan(0);

          const direction = { x: edge.includes("w") ? -1 : 1, y: edge.includes("n") ? -1 : 1 };
          const expectedRevision = runtime.revision + 1;
          await page.mouse.move(handle.x, handle.y);
          await page.mouse.down();
          await page.mouse.move(handle.x + direction.x * logicalDelta.width * scale, handle.y + direction.y * logicalDelta.height * scale);
          await page.mouse.up();
          await page.waitForFunction((revision) => document.getElementById("revision-label")?.textContent === `rev ${revision}`, {}, expectedRevision);

          const afterNode = runtime.document.root.children.find((node: any) => node.id === "transform-panel");
          const afterPosition = String(afterNode.position).split(",").map(Number);
          const afterSize = String(afterNode.size).split(",").map(Number);
          expect(afterSize).toEqual([beforeSize[0] + logicalDelta.width, beforeSize[1] + logicalDelta.height]);
          expect(afterPosition).toEqual([
            beforePosition[0] + (edge.includes("w") ? -logicalDelta.width : 0),
            beforePosition[1] + (edge.includes("n") ? -logicalDelta.height : 0),
          ]);
          expect(runtime.document.root.children.find((node: any) => node.id === "unrelated-panel")).toEqual(unrelatedBefore);
        }
        expect(pageErrors).toEqual([]);
      } finally { await page.close(); }
    };

    await runAtScale({ width: 1400, height: 900, preset: "pc", greaterThanOne: false });
    await runAtScale({ width: 1800, height: 1100, preset: "mobile", greaterThanOne: true });
  }, 60_000);

  it("physically reparents Explorer nodes without changing IDs or interactions and autosaves inspector edits before drops", async () => {
    const { page, runtime, pageErrors } = await openHud({ mode: "connections", width: 1400, height: 900, document: explorerDndDocument });
    try {
      const pointFor = async (nodeId: string) => {
        const selector = `[data-explorer-node-id="${nodeId}"]`;
        await page.waitForFunction((rowSelector) => {
          const element = document.querySelector<HTMLElement>(rowSelector);
          const box = element?.getBoundingClientRect();
          return Boolean(element && !element.hidden && box && box.width > 0 && box.height > 0);
        }, {}, selector);
        return page.$eval(selector, (element) => {
          const box = element.getBoundingClientRect();
          return { x: box.left + box.width / 2, y: box.top + box.height / 2 };
        });
      };
      const dragExplorerNode = async (sourceId: string, targetId: string) => {
        const source = await pointFor(sourceId);
        const target = await pointFor(targetId);
        await expectPhysicalHit(page, `[data-explorer-node-id="${sourceId}"]`, source);
        await expectPhysicalHit(page, `[data-explorer-node-id="${targetId}"]`, target);
        await page.mouse.move(source.x, source.y);
        await page.mouse.down();
        await new Promise((resolve) => setTimeout(resolve, 50));
        await page.mouse.move(target.x, target.y, { steps: 8 });
        await page.mouse.up();
      };

      const initialInteractions = clone(runtime.document.interactions);
      await dragExplorerNode("child-button", "destination-panel");
      await page.waitForFunction(() => /reparent|moved/i.test(document.getElementById("status-message")?.textContent || ""));
      expect(runtime.requests.filter((request) => request.action === "setDocument")).toHaveLength(1);
      const movedDocument = runtime.document;
      const outer = movedDocument.root.children.find((node: any) => node.id === "outer-panel");
      const destination = movedDocument.root.children.find((node: any) => node.id === "destination-panel");
      expect(outer.children.map((node: any) => node.id)).toEqual(["inner-panel"]);
      expect(destination.children.map((node: any) => node.id)).toEqual(["child-button"]);
      expect(movedDocument.interactions).toEqual(initialInteractions);
      expect(await page.$eval("#inspector-type", (element) => element.textContent)).toContain("child-button");

      const beforeCycle = clone(runtime.document);
      const requestsBeforeCycle = runtime.requests.length;
      await dragExplorerNode("outer-panel", "inner-panel");
      await page.waitForFunction(() => !(document.querySelector('[data-explorer-node-id="outer-panel"]') as HTMLElement)?.classList.contains("dragging"));
      expect(runtime.requests).toHaveLength(requestsBeforeCycle);
      expect(runtime.document).toEqual(beforeCycle);

      await page.click('[data-explorer-node-id="inner-label"]');
      await page.waitForFunction(() => document.getElementById("inspector-type")?.textContent?.includes("inner-label"));
      const beforeDirtyDrop = clone(runtime.document);
      const requestsBeforeDirtyDrop = runtime.requests.length;
      const setDocumentsBeforeDirtyDrop = runtime.requests.filter((request) => request.action === "setDocument").length;
      const inspectorRevision = runtime.revision;
      await page.$eval("#inspector-text-size", (element) => {
        const input = element as HTMLInputElement;
        input.focus();
        input.value = "20";
        input.dispatchEvent(new Event("input", { bubbles: true }));
      });
      await page.click("#inspector-type");
      await page.waitForFunction((revision) => document.getElementById("revision-label")?.textContent === `rev ${revision + 1}`, {}, inspectorRevision);
      expect(runtime.document.root.children.find((node: any) => node.id === "outer-panel")?.children.find((node: any) => node.id === "inner-panel")?.children.find((node: any) => node.id === "inner-label")).toMatchObject({ textSize: 20 });
      expect(runtime.requests.filter((request) => request.action === "setDocument")).toHaveLength(setDocumentsBeforeDirtyDrop + 1);
      await dragExplorerNode("inner-label", "destination-panel");
      await page.waitForFunction(() => /reparent|moved/i.test(document.getElementById("status-message")?.textContent || ""));
      expect(runtime.requests.length).toBeGreaterThan(requestsBeforeDirtyDrop);
      expect(runtime.requests.filter((request) => request.action === "setDocument")).toHaveLength(setDocumentsBeforeDirtyDrop + 2);
      expect(runtime.document).not.toEqual(beforeDirtyDrop);
      const movedLabel = runtime.document.root.children.find((node: any) => node.id === "destination-panel")?.children.find((node: any) => node.id === "inner-label");
      expect(movedLabel).toMatchObject({ id: "inner-label", textSize: 20 });
      expect(await page.$eval("#inspector-type", (element) => element.textContent)).toContain("inner-label");
      expect(pageErrors).toEqual([]);
    } finally { await page.close(); }
  }, 45_000);

  it("keeps a diverged legacy layout slot together across repeated child moves", async () => {
    const { page, runtime, pageErrors } = await openHud({ mode: "connections", width: 1400, height: 900, document: legacyDivergedSlotDocument });
    try {
      const dragChild = async (dx: number, dy: number) => {
        await page.click('[data-node-id="legacy-title"]');
        await page.waitForFunction(() => document.getElementById("inspector-type")?.textContent?.includes("legacy-title"));
        const grip = await nodePoint(page, "legacy-title");
        await page.mouse.move(grip.x, grip.y);
        await page.mouse.down();
        await page.mouse.move(grip.x + dx, grip.y + dy);
        await page.mouse.up();
        await page.waitForFunction(() => document.getElementById("status-message")?.textContent === "Position saved");
      };
      await dragChild(10, 5);
      expect(runtime.document.root.children.find((node: any) => node.id === "layout-slot-1")).toMatchObject({ position: "38,29", size: "206,45.5" });
      expect(runtime.document.root.children.find((node: any) => node.id === "layout-slot-1")?.children[0]).toMatchObject({ id: "legacy-title", position: "0,0", size: "206,45.5" });
      await dragChild(5, 3);
      expect(runtime.document.root.children.find((node: any) => node.id === "layout-slot-1")).toMatchObject({ position: "43,32", size: "206,45.5" });
      expect(runtime.document.root.children.map((node: any) => node.id)).toEqual(["layout-slot-1", "legacy-sibling"]);
      expect(pageErrors).toEqual([]);
    } finally { await page.close(); }
  }, 30_000);

  it("moves and resizes each real child into manual coordinates without wrappers", async () => {
    const exercise = async (nodeId: string, operation: "move" | "resize") => {
      const { page, runtime, pageErrors } = await openHud({ mode: "connections", width: 2560, height: 1440, document: autoLayoutDocument });
      try {
        await page.click(`[data-explorer-node-id="${nodeId}"]`);
        await page.waitForFunction((id) => document.getElementById("inspector-type")?.textContent?.includes(id), {}, nodeId);
        const beforeDocument = clone(runtime.document);
        const scale = await page.$eval("#renderer-pan-layer", (element) => {
          const transform = getComputedStyle(element).transform;
          const match = transform.match(/^matrix\(([^,]+)/);
          return match ? Number(match[1]) : 1;
        });
        const readGeometry = (id: string, fitScale: number) => page.evaluate(({ id: selectedId, fitScale }) => {
          const read = (selector: string) => {
            const element = document.querySelector<HTMLElement>(selector);
            if (!element) throw new Error(`missing ${selector}`);
            const box = element.getBoundingClientRect();
            return { left: box.left, top: box.top, right: box.right, bottom: box.bottom, width: box.width, height: box.height };
          };
          const parent = read('[data-node-id="starter-root"]');
          const child = read(`[data-node-id="${selectedId}"]`);
          const style = getComputedStyle(document.querySelector<HTMLElement>('[data-node-id="starter-root"]')!);
          const borderLeft = (Number.parseFloat(style.borderLeftWidth) || 0) * fitScale;
          const borderTop = (Number.parseFloat(style.borderTopWidth) || 0) * fitScale;
          return {
            parent,
            child,
            logicalChild: {
              x: Math.round((child.left - parent.left - borderLeft) / fitScale),
              y: Math.round((child.top - parent.top - borderTop) / fitScale),
              width: Math.round(child.width / fitScale),
              height: Math.round(child.height / fitScale),
            },
            siblings: ["starter-title", "starter-status", "starter-button"].filter((candidate) => candidate !== selectedId).map((candidate) => read(`[data-node-id="${candidate}"]`)),
          };
        }, { id: nodeId, fitScale });
        const before = await readGeometry(nodeId, scale);
        expect(runtime.document).toEqual(beforeDocument);
        expect(runtime.document.root.manualLayout).toBeUndefined();
        expect(runtime.document.root.children.some((node: any) => String(node.id).startsWith("layout-slot"))).toBe(false);
        const delta = { x: 12, y: 8 };
        if (operation === "move") {
          const grip = await nodePoint(page, nodeId);
          await page.mouse.move(grip.x, grip.y);
          await page.mouse.down();
          await page.mouse.move(grip.x + delta.x * scale, grip.y + delta.y * scale);
          await page.mouse.up();
          await page.waitForFunction(() => document.getElementById("status-message")?.textContent === "Position saved");
        } else {
          const handle = await page.$eval<HTMLElement, { x: number; y: number; hit: string | null }>(
            '.editor-resize-handle[data-resize-edge="se"]',
            (element) => {
              const box = element.getBoundingClientRect();
              const x = box.left + box.width / 2;
              const y = box.top + box.height / 2;
              return { x, y, hit: document.elementFromPoint(x, y)?.closest<HTMLElement>(".editor-resize-handle")?.dataset.resizeEdge || null };
            },
          );
          await expectPhysicalHit(page, '.editor-resize-handle[data-resize-edge="se"]', handle);
          expect(handle.hit).toBe("se");
          await page.mouse.move(handle.x, handle.y);
          await page.mouse.down();
          await page.mouse.move(handle.x + delta.x * scale, handle.y + delta.y * scale);
          await page.mouse.up();
          await page.waitForFunction(() => document.getElementById("status-message")?.textContent === "Size saved");
        }

        const after = await readGeometry(nodeId, scale);
        expect(after.parent).toEqual(before.parent);
        expect(after.siblings).toEqual(before.siblings);

        expect(runtime.document.root.manualLayout).toBe(true);
        expect(runtime.document.root.children.map((node: any) => node.id)).toEqual(["starter-title", "starter-status", "starter-button"]);
        expect(runtime.document.interactions).toEqual(autoLayoutDocument.interactions);
        expect(runtime.document.bindings).toEqual(autoLayoutDocument.bindings);
        const visit = (node: any): number => (String(node.id).startsWith("layout-slot") ? 1 : 0) + (node.children || []).reduce((count: number, child: any) => count + visit(child), 0);
        expect(visit(runtime.document.root)).toBe(0);
        const child = runtime.document.root.children.find((node: any) => node.id === nodeId);
        const position = String(child.position).split(",").map(Number);
        const childSize = String(child.size).split(",").map(Number);
        if (operation === "move") {
          expect(position).toEqual([before.logicalChild.x + delta.x, before.logicalChild.y + delta.y]);
          expect(childSize).toEqual([before.logicalChild.width, before.logicalChild.height]);
        } else {
          expect(position).toEqual([before.logicalChild.x, before.logicalChild.y]);
          expect(childSize).toEqual([before.logicalChild.width + delta.x, before.logicalChild.height + delta.y]);
        }
        expect(position[0]).toBeGreaterThanOrEqual(16);
        expect(position[1]).toBeGreaterThanOrEqual(16);
        expect(position[0] + childSize[0]).toBeLessThanOrEqual(404 - 16);
        expect(position[1] + childSize[1]).toBeLessThanOrEqual(353 - 16);
        expect(pageErrors).toEqual([]);
      } finally { await page.close(); }
    };

    for (const nodeId of ["starter-title", "starter-status", "starter-button"]) {
      await exercise(nodeId, "move");
      await exercise(nodeId, "resize");
    }
  }, 90_000);

  it("confines a full-width auto-layout child instead of inventing a movable slot", async () => {
    const { page, runtime, pageErrors } = await openHud({ mode: "connections", width: 2560, height: 1440, document: fullWidthAutoLayoutDocument });
    try {
      await page.click('[data-explorer-node-id="starter-title"]');
      await page.waitForFunction(() => document.getElementById("inspector-type")?.textContent?.includes("starter-title"));
      const scale = await page.$eval("#renderer-pan-layer", (element) => {
        const transform = getComputedStyle(element).transform;
        const match = transform.match(/^matrix\(([^,]+)/);
        return match ? Number(match[1]) : 1;
      });
      const beforeParent = await page.$eval('[data-node-id="starter-root"]', (element) => {
        const box = element.getBoundingClientRect();
        return { left: box.left, top: box.top, right: box.right, bottom: box.bottom };
      });
      const grip = await nodePoint(page, "starter-title");
      await page.mouse.move(grip.x, grip.y);
      await page.mouse.down();
      await page.mouse.move(grip.x + 12 * scale, grip.y + 8 * scale);
      await page.mouse.up();
      await page.waitForFunction(() => document.getElementById("status-message")?.textContent === "Position saved");

      const afterParent = await page.$eval('[data-node-id="starter-root"]', (element) => {
        const box = element.getBoundingClientRect();
        return { left: box.left, top: box.top, right: box.right, bottom: box.bottom };
      });
      expect(afterParent).toEqual(beforeParent);
      expect(runtime.document.root.manualLayout).toBe(true);
      const child = runtime.document.root.children.find((node: any) => node.id === "starter-title");
      const position = String(child.position).split(",").map(Number);
      const size = String(child.size).split(",").map(Number);
      expect(position[0]).toBe(16);
      expect(position[1]).toBeGreaterThanOrEqual(16);
      expect(position[0] + size[0]).toBeLessThanOrEqual(404 - 16);
      expect(position[1] + size[1]).toBeLessThanOrEqual(353 - 16);
      expect(runtime.document.root.children.some((node: any) => String(node.id).startsWith("layout-slot"))).toBe(false);
      expect(runtime.document.interactions).toEqual(fullWidthAutoLayoutDocument.interactions);
      expect(runtime.document.bindings).toEqual(fullWidthAutoLayoutDocument.bindings);
      expect(pageErrors).toEqual([]);
    } finally { await page.close(); }
  }, 30_000);

  it("delivers one real Try click after a resize", async () => {
    const { page, runtime, pageErrors } = await openHud({ mode: "positioning", width: 1400, height: 900, document: resizeTryDocument });
    try {
      await page.click('[data-node-id="transform-panel"]');
      await page.waitForFunction(() => !(document.getElementById("inspector-panel") as HTMLElement)?.hidden);
      const scale = await page.$eval("#roblox-screen-mock", (element) => {
        const screen = element.getBoundingClientRect();
        const logicalWidth = Number.parseFloat((document.getElementById("renderer-pan-layer") as HTMLElement).style.width);
        return screen.width / logicalWidth;
      });
      const handle = await page.$eval('.editor-resize-handle[data-resize-edge="se"]', (element) => {
        const box = element.getBoundingClientRect();
        const x = box.left + box.width / 2;
        const y = box.top + box.height / 2;
        const hit = document.elementFromPoint(x, y)?.closest<HTMLElement>(".editor-resize-handle");
        return { x, y, hitEdge: hit?.dataset.resizeEdge || null };
      });
      expect(handle.hitEdge).toBe("se");
      await page.mouse.move(handle.x, handle.y);
      await page.mouse.down();
      await page.mouse.move(handle.x + 12 * scale, handle.y + 8 * scale);
      await page.mouse.up();
      await page.waitForFunction(() => document.getElementById("status-message")?.textContent === "Size saved");

      await page.click("#preview-mode-try");
      await page.waitForFunction(() => document.documentElement.classList.contains("preview-mode-try"));
      await page.click('[data-node-id="transform-button"]');
      await page.waitForFunction(() => document.getElementById("status-message")?.textContent === "Interaction applied");
      expect(runtime.requests.filter((request) => request.action === "interact")).toHaveLength(1);
      expect(runtime.state).toMatchObject({ clicked: true });
      expect(pageErrors).toEqual([]);
    } finally { await page.close(); }
  }, 30_000);

  it("keeps Connections as a responsive builder with pan and no device preset selector", async () => {
    const { page, runtime, pageErrors } = await openHud({ mode: "connections" });
    try {
      expect(await page.$eval(".viewport-preset-label", (element) => getComputedStyle(element).display)).toBe("none");
      const documentBeforePan = clone(runtime.document);
      const beforeTranslate = await page.$eval("#renderer-pan-layer", (element) => (element as HTMLElement).style.translate);
      const viewport = await page.$eval("#preview-viewport", (element) => { const box = element.getBoundingClientRect(); return { x: box.right - 8, y: box.bottom - 8 }; });
      await page.mouse.move(viewport.x, viewport.y);
      await page.mouse.down();
      await page.mouse.move(viewport.x - 32, viewport.y - 18);
      await page.mouse.up();
      const afterDrag = await page.$eval("#renderer-pan-layer", (element) => (element as HTMLElement).style.translate);
      expect(afterDrag).not.toBe(beforeTranslate);
      await page.evaluate(() => document.body.focus());
      await page.keyboard.press("d");
      const afterKeyboard = await page.$eval("#renderer-pan-layer", (element) => (element as HTMLElement).style.translate);
      expect(afterKeyboard).not.toBe(afterDrag);
      expect(runtime.document).toEqual(documentBeforePan);
      expect(runtime.requests.filter((request) => request.action === "setDocument" || request.action === "interact")).toHaveLength(0);
      expect(pageErrors).toEqual([]);
    } finally { await page.close(); }
  });

  it("uses fixed Positioning presets, fits the screen without panning, and writes scaled raw panel positions", async () => {
    const { page, runtime, pageErrors } = await openHud({ mode: "positioning", width: 390, height: 844 });
    try {
      expect(await page.$eval(".viewport-preset-label", (element) => getComputedStyle(element).display)).not.toBe("none");
      await page.waitForSelector('[data-node-id="shop"]');
      const options = await page.$$eval("#viewport-preset option", (elements) => elements.map((element) => ({ value: (element as HTMLOptionElement).value, text: element.textContent || "" })));
      expect(options.map((option) => option.value)).toEqual(["pc", "mobile", "console"]);
      expect(options.some((option) => /pc/i.test(option.text))).toBe(true);
      expect(options.some((option) => /mobile/i.test(option.text))).toBe(true);
      expect(options.some((option) => /console/i.test(option.text))).toBe(true);

      const selectPreset = async (label: string) => {
        await page.evaluate((pattern) => {
          const select = document.getElementById("viewport-preset") as HTMLSelectElement;
          const option = [...select.options].find((candidate) => new RegExp(pattern, "i").test(candidate.textContent || ""));
          if (!option) throw new Error(`missing preset ${pattern}`);
          select.value = option.value;
          select.dispatchEvent(new Event("change", { bubbles: true }));
        }, label);
        await page.waitForFunction((pattern) => new RegExp(pattern, "i").test((document.querySelector("#viewport-preset option:checked") as HTMLOptionElement)?.textContent || ""), {}, label);
        await page.waitForFunction((device) => document.documentElement.dataset.hudDevice === device, {}, label.toLowerCase());
        const movement = await page.$eval("#positioning-overlay-touchpad", element => {
          const input = element as HTMLInputElement;
          return { disabled: input.disabled, labelHidden: input.closest("label")!.hidden, checked: input.checked, overlayHidden: (document.querySelector('[data-mock-overlay="touchpad"]') as HTMLElement).hidden };
        });
        expect(movement).toEqual(label.toLowerCase() === "mobile"
          ? { disabled: false, labelHidden: false, checked: true, overlayHidden: false }
          : { disabled: true, labelHidden: true, checked: false, overlayHidden: true });
      };
      const measureScreen = async (expected: { width: number; height: number } | Array<{ width: number; height: number }>) => {
        const expectedSizes = Array.isArray(expected) ? expected : [expected];
        const measured = await page.evaluate(() => {
          const layout = document.getElementById("renderer-pan-layer") as HTMLElement;
          const viewport = document.getElementById("preview-viewport")!.getBoundingClientRect();
          const screen = document.getElementById("roblox-screen-mock")!.getBoundingClientRect();
          const root = document.getElementById("preview-root")!.getBoundingClientRect();
          const logicalWidth = Number.parseFloat(layout.style.width) || layout.offsetWidth;
          const logicalHeight = Number.parseFloat(layout.style.height) || layout.offsetHeight;
          return { logicalWidth, logicalHeight, viewport: { left: viewport.left, top: viewport.top, right: viewport.right, bottom: viewport.bottom }, screen: { left: screen.left, top: screen.top, right: screen.right, bottom: screen.bottom, width: screen.width, height: screen.height }, root: { width: root.width, height: root.height }, scale: screen.width / logicalWidth };
        });
        expect(expectedSizes).toContainEqual({ width: measured.logicalWidth, height: measured.logicalHeight });
        expect(measured.screen.width).toBeGreaterThan(0);
        expect(measured.screen.height).toBeGreaterThan(0);
        expect(expectedSizes.some((size) => Math.abs(measured.screen.width / measured.screen.height - size.width / size.height) < 0.02)).toBe(true);
        expect(measured.screen.left).toBeGreaterThanOrEqual(measured.viewport.left - 1);
        expect(measured.screen.top).toBeGreaterThanOrEqual(measured.viewport.top - 1);
        expect(measured.screen.right).toBeLessThanOrEqual(measured.viewport.right + 1);
        expect(measured.screen.bottom).toBeLessThanOrEqual(measured.viewport.bottom + 1);
        return measured;
      };

      await selectPreset("PC");
      const pcBeforeResize = await measureScreen({ width: 1920, height: 1080 });
      const measureHudAnchors = async () => page.evaluate(() => {
        const screen = document.getElementById("roblox-screen-mock")!.getBoundingClientRect();
        const anchor = (selector: string) => {
          const box = document.querySelector(selector)!.getBoundingClientRect();
          return {
            left: (box.left - screen.left) / screen.width,
            top: (box.top - screen.top) / screen.height,
            right: (screen.right - box.right) / screen.width,
            bottom: (screen.bottom - box.bottom) / screen.height,
          };
        };
        return {
          screen: { width: screen.width, height: screen.height },
          topbar: anchor('[data-mock-overlay="topbar"]'),
          chat: anchor('[data-mock-overlay="chat"]'),
          playerList: anchor('[data-mock-overlay="player-list"]'),
        };
      });
      const anchorsBeforeResize = await measureHudAnchors();
      await page.setViewport({ width: 1500, height: 844 });
      await page.waitForFunction((minimum) => {
        const screen = document.getElementById("roblox-screen-mock")?.getBoundingClientRect();
        return Boolean(screen && screen.width > minimum);
      }, {}, pcBeforeResize.screen.width + 20);
      const pcAfterResize = await measureScreen({ width: 1920, height: 1080 });
      const anchorsAfterResize = await measureHudAnchors();
      expect(pcAfterResize.screen.width).toBeGreaterThan(pcBeforeResize.screen.width + 20);
      for (const key of ["topbar", "chat", "playerList"] as const) {
        expect(anchorsAfterResize[key].left).toBeCloseTo(anchorsBeforeResize[key].left, 2);
        expect(anchorsAfterResize[key].top).toBeCloseTo(anchorsBeforeResize[key].top, 2);
        expect(anchorsAfterResize[key].right).toBeCloseTo(anchorsBeforeResize[key].right, 2);
        expect(anchorsAfterResize[key].bottom).toBeCloseTo(anchorsBeforeResize[key].bottom, 2);
      }
      await page.setViewport({ width: 390, height: 844 });
      await page.waitForFunction((maximum) => {
        const screen = document.getElementById("roblox-screen-mock")?.getBoundingClientRect();
        return Boolean(screen && screen.width < maximum);
      }, {}, pcAfterResize.screen.width - 20);
      await selectPreset("Console");
      await measureScreen({ width: 1920, height: 1080 });
      await selectPreset("Mobile");
      const mobile = await measureScreen({ width: 736, height: 414 });
      const overlays = await page.evaluate(() => {
        const find = (names: string[]) => {
          const element = names.map((name) => document.querySelector(`[data-mock-overlay="${name}"]`)).find(Boolean) as HTMLElement | undefined;
          if (!element) return null;
          const box = element.getBoundingClientRect();
          return { hidden: element.hidden, left: box.left, top: box.top, right: box.right, bottom: box.bottom, width: box.width, height: box.height };
        };
        return {
          topbar: find(["topbar", "menu"]),
          chat: find(["chat"]),
          playerList: find(["player-list"]),
          inventory: find(["inventory", "backpack"]),
          quickbar: find(["quickbar", "hotbar"]),
          touchpad: find(["touchpad"]),
          jump: find(["jump"]),
        };
      });
      expect(overlays.topbar).toMatchObject({ hidden: false });
      expect(overlays.chat).toMatchObject({ hidden: false });
      expect(overlays.playerList).toMatchObject({ hidden: true });
      expect(overlays.inventory).toMatchObject({ hidden: true });
      expect(overlays.quickbar).toMatchObject({ hidden: false });
      expect(overlays.touchpad).toMatchObject({ hidden: false });
      expect(overlays.jump).toMatchObject({ hidden: false });
      expect(await page.$eval("#positioning-overlay-touchpad", (element) => (element as HTMLInputElement).checked)).toBe(true);
      expect(overlays.jump!.right).toBeGreaterThan(mobile.screen.left + mobile.screen.width / 2);
      expect(overlays.jump!.right).toBeLessThanOrEqual(mobile.screen.right + 1);

      expect(await page.$$eval("[data-explorer-node-id]", (elements) => elements.map((element) => (element as HTMLElement).dataset.explorerNodeId))).not.toContain(hudDocument.root.id);
      const positioningSelectionBeforeBlank = await page.$eval("#inspector-type", (element) => element.textContent);
      const documentBeforePan = clone(runtime.document);
      const beforeTranslate = await page.$eval("#renderer-pan-layer", (element) => (element as HTMLElement).style.translate);
      const background = { x: mobile.screen.right - 8, y: mobile.screen.bottom - 8 };
      await page.mouse.click(background.x, background.y);
      expect(await page.$eval("#inspector-type", (element) => element.textContent)).toBe(positioningSelectionBeforeBlank);
      expect(await page.$eval("#inspector-type", (element) => element.textContent)).not.toContain(hudDocument.root.id);
      await page.mouse.move(background.x, background.y);
      await page.mouse.down();
      await page.mouse.move(background.x - 32, background.y - 18);
      await page.mouse.up();
      expect(await page.$eval("#renderer-pan-layer", (element) => (element as HTMLElement).style.translate)).toBe(beforeTranslate);
      await page.evaluate(() => document.body.focus());
      await page.keyboard.press("d");
      expect(await page.$eval("#renderer-pan-layer", (element) => (element as HTMLElement).style.translate)).toBe(beforeTranslate);
      expect(runtime.document).toEqual(documentBeforePan);

      await page.click("#preview-mode-edit");
      await page.click('[data-explorer-node-id="shop"]');
      await page.waitForFunction(() => document.getElementById("inspector-type")?.textContent?.includes("shop"));
      await page.keyboard.press("Escape");
      await page.waitForFunction(() => (document.getElementById("inspector-panel") as HTMLElement)?.hidden === true);
      await page.evaluate(() => window.scrollTo(0, 0));
      await new Promise((resolve) => setTimeout(resolve, 0));
      await page.evaluate(() => document.getElementById("preview-viewport")?.scrollIntoView({ block: "center", inline: "nearest" }));
      await page.keyboard.press("Escape");
      await page.waitForFunction(() => (document.getElementById("inspector-panel") as HTMLElement)?.hidden === true);
      const beforeShop = { ...(await nodePoint(page, "shop")), hitNodeId: "shop" };
      const delta = { x: 36, y: 18 };
      const expectedRevision = runtime.revision;
      await page.mouse.move(beforeShop.x, beforeShop.y);
      await page.mouse.down();
      await page.mouse.move(beforeShop.x + delta.x, beforeShop.y + delta.y);
      await page.mouse.up();
      await page.waitForFunction((revision) => document.getElementById("revision-label")?.textContent === `rev ${revision + 1}`, {}, expectedRevision);
      const expectedX = Math.round(24 + delta.x / mobile.scale);
      const expectedY = Math.round(24 + delta.y / mobile.scale);
      const movedNode = runtime.document.root.children.find((node: any) => node.id === beforeShop.hitNodeId);
      expect(movedNode?.offset).toBe(`${expectedX},${expectedY}`);
      expect(movedNode?.position).toBeUndefined();
      expect(movedNode?.anchor).toBe("topleft");
      expect(runtime.document.positioning).toBeUndefined();
      expect(runtime.document.connections).toEqual(hudDocument.connections);
      expect(pageErrors).toEqual([]);
    } finally { await page.close(); }
  }, 40_000);

  it("keeps the PC inventory closed by default, toggles it independently, and guards text fields", async () => {
    const { page, runtime, pageErrors } = await openHud({ mode: "positioning", width: 1400, height: 900 });
    try {
      await page.waitForSelector('[data-node-id="shop"]');
      await page.evaluate(() => {
        const select = document.getElementById("viewport-preset") as HTMLSelectElement;
        const option = [...select.options].find((candidate) => /pc/i.test(candidate.textContent || ""));
        if (!option) throw new Error("missing PC preset");
        select.value = option.value;
        select.dispatchEvent(new Event("change", { bubbles: true }));
      });
      await page.waitForFunction(() => /pc/i.test((document.querySelector("#viewport-preset option:checked") as HTMLOptionElement)?.textContent || ""));

      const overlays = () => page.evaluate(() => {
        const find = (names: string[]) => names.map((name) => document.querySelector(`[data-mock-overlay="${name}"]`)).find(Boolean) as HTMLElement | undefined;
        const inventory = find(["inventory", "backpack"]);
        const quickbar = find(["quickbar", "hotbar"]);
        if (!inventory || !quickbar) throw new Error("PC inventory/quickbar mock overlay is missing");
        return { inventoryHidden: inventory.hidden, quickbarHidden: quickbar.hidden };
      });

      expect(await overlays()).toEqual({ inventoryHidden: true, quickbarHidden: false });
      const requestsBeforeKeys = runtime.requests.length;
      await page.evaluate(() => {
        const body = document.body as HTMLElement;
        body.tabIndex = 0;
        body.focus();
      });
      await page.keyboard.press("`");
      await page.waitForFunction(() => {
        const overlay = document.querySelector('[data-mock-overlay="inventory"], [data-mock-overlay="backpack"]') as HTMLElement | null;
        return Boolean(overlay && !overlay.hidden);
      });
      expect(await overlays()).toEqual({ inventoryHidden: false, quickbarHidden: false });
      await page.keyboard.press("`");
      await page.waitForFunction(() => {
        const overlay = document.querySelector('[data-mock-overlay="inventory"], [data-mock-overlay="backpack"]') as HTMLElement | null;
        return Boolean(overlay?.hidden);
      });
      expect(await overlays()).toEqual({ inventoryHidden: true, quickbarHidden: false });

      await page.select('#positioning-explorer-mode','nodes');
      await page.click('[data-explorer-node-id="shop"]');
      const nameInput = await startExplorerNameEdit(page, "shop", "Shop input");
      await page.focus(nameInput);
      await page.keyboard.press("`");
      expect(await page.$eval(nameInput, (element) => (element as HTMLInputElement).value)).toContain("`");
      expect(await overlays()).toEqual({ inventoryHidden: true, quickbarHidden: false });
      expect(runtime.requests.slice(requestsBeforeKeys)).toEqual([]);
      expect(pageErrors).toEqual([]);
    } finally { await page.close(); }
  });

  it("shows All categories by default, filters results, and preserves save category", async () => {
    const { page, runtime, pageErrors } = await openHud();
    page.setDefaultTimeout(5000);
    try {
      await showHudPanel(page, "library");
      expect(await page.$eval("#library-category-filter", (element) => ({
        value: (element as HTMLSelectElement).value,
        label: (element as HTMLSelectElement).selectedOptions[0]?.textContent,
      }))).toEqual({ value: "\u0000all", label: "All categories" });
      expect(await page.$$eval("#library-select option", (options) => options.map((option) => ({ value: (option as HTMLOptionElement).value, text: option.textContent })))).toEqual([{ value: "my:shop", text: "My Shop" }]);
      await page.select("#save-category", "Combat");
      await page.click('.library-category[data-category="Combat"]');
      expect(await page.$eval('.library-category[data-category="Combat"]', (element) => ({ active: element.classList.contains("active"), pressed: element.getAttribute("aria-pressed") }))).toEqual({ active: true, pressed: "true" });
      expect(await page.$eval("#save-category", (element) => (element as HTMLSelectElement).value)).toBe("Combat");
      expect(await page.$$eval("#library-select option", (options) => options.map((option) => ({ value: (option as HTMLOptionElement).value, text: option.textContent })))).toEqual([{ value: "", text: "No documents in this view" }]);
      await page.click('[data-library-bucket="ai"]');
      expect(await page.$eval("#library-category-filter", element => (element as HTMLSelectElement).value)).toBe("\u0000all");
      await page.waitForFunction(() => document.querySelectorAll("#library-select option").length === 1);
      expect(await page.$$eval("#library-select option", (options) => options.map((option) => ({ value: (option as HTMLOptionElement).value, text: option.textContent })))).toEqual([{ value: "ai:shop", text: "AI Shop" }]);
      expect(await page.$$eval("#save-category option", (options) => options.map((option) => ({ value: (option as HTMLOptionElement).value, text: option.textContent }))).then((options) => options)).toContainEqual({ value: "", text: "Uncategorized" });
      await page.select("#library-select", "ai:shop");
      const actionRects=await page.$$eval('.library-item[data-library-id="shop"] button',buttons=>buttons.map(button=>{const r=button.getBoundingClientRect();return {top:r.top,bottom:r.bottom,left:r.left,right:r.right};}));
      expect(actionRects).toHaveLength(4);
      actionRects.forEach((rect,index)=>actionRects.slice(index+1).forEach(other=>expect(rect.right<=other.left || other.right<=rect.left || rect.bottom<=other.top || other.bottom<=rect.top).toBe(true)));
      await page.click('.library-item[data-library-id="shop"] button');
      try { await page.waitForFunction(() => document.getElementById("status-message")?.textContent === "Document loaded"); }
      catch(error) { console.log('Library load diagnostic',runtime.requests.slice(-5),await page.evaluate(()=>({status:document.getElementById('status-message')?.textContent,buttons:[...document.querySelectorAll('.library-item button')].map(el=>({text:el.textContent,rect:JSON.stringify(el.getBoundingClientRect())}))})));throw error; }
      expect(runtime.requests.at(-1)).toMatchObject({ action: "load", payload: { id: "shop", bucket: "ai" } });
      await page.select("#save-category", "");
      await page.click("#save-button");
      await page.waitForFunction(() => document.getElementById("status-message")?.textContent === "Library refreshed");
      expect(runtime.requests.findLast((request) => request.action === "save")?.payload.category).toBe("");
      await page.select("#save-category", "Combat");
      await page.click('[data-library-bucket="ai"]');
      await page.waitForFunction(() => [...document.querySelectorAll<HTMLOptionElement>("#library-select option")].some((option) => option.value === "ai:shop"));
      await page.select("#library-select", "ai:shop");
      await page.click(".library-more-options summary");
      await page.click("#move-category-button");
      await page.waitForFunction(() => document.getElementById("status-message")?.textContent === "Library refreshed");
      expect(runtime.requests.findLast((request) => request.action === "setCategory")?.payload).toMatchObject({ id: "shop", bucket: "ai", category: "Combat" });
      const openDocument = clone(runtime.document), beforeDelete = runtime.revision;
      page.once('dialog', dialog => void dialog.dismiss());
      await page.click('[data-library-delete="shop"]');
      expect(runtime.requests.some(request => request.action === 'deleteLibrary')).toBe(false);
      page.once('dialog', dialog => void dialog.accept());
      await page.click('[data-library-delete="shop"]');
      await page.waitForFunction(() => !document.querySelector('[data-library-delete="shop"]'));
      expect(runtime.requests.findLast(request => request.action === 'deleteLibrary')?.payload).toMatchObject({id:'shop', bucket:'ai', expectedRevision:beforeDelete});
      expect(runtime.document).toEqual(openDocument);
      expect(pageErrors).toEqual([]);
    } finally { await page.close(); }
  });
});
