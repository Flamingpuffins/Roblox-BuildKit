import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import puppeteer, { type Browser, type Page } from "puppeteer";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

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
const screenshotPath = (name: string) => join(tmpdir(), name);

const documentFixture = {
  version: 1,
  id: "shop",
  name: "Shop",
  theme: "noir",
  root: {
    id: "root-panel",
    type: "panel",
    fill: "vertical",
    scroll: true,
    children: [
      { id: "title", type: "label", text: "Shop" },
      { id: "progress", type: "bar", label: "Loading", showValue: true, value: 0 },
      { id: "search", type: "input", placeholder: "Search" },
      { id: "buy", type: "button", text: "Buy" },
      ...Array.from({ length: 14 }, (_, index) => ({ id: `row-${index}`, type: "label", text: `Coin row ${index + 1}` })),
    ],
  },
  initialState: { progress: 0, query: "" },
  interactions: [
    { nodeId: "buy", event: "click", actions: [{ type: "increment", key: "progress", value: 0.1 }] },
    { nodeId: "search", event: "input", actions: [{ type: "set", key: "query", value: "$input" }] },
  ],
  bindings: [
    { nodeId: "progress", property: "value", key: "progress" },
    { nodeId: "search", property: "value", key: "query" },
  ],
  images: [{ id: "coin", name: "Coin", mimeType: "image/png", dataBase64: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", assetId: 123 }],
};
const browserLibraryImage = { id: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", name: "Browser image", mimeType: "image/png", dataBase64: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=" };

type Runtime = {
  revision: number;
  document: any;
  state: any;
  settings: { creatorType: "user" | "group"; creatorId: string; autoUploadImages: boolean; openCloudKeySet: boolean };
  requests: { action: string; expectedRevision?: number; value?: string; payload?: any }[];
  settingsWrites: Record<string, unknown>[];
  history: { entries: { index: number; label: string }[]; index: number; canUndo: boolean; canRedo: boolean };
  historyPoints: { index: number; label: string; document: any }[];
  historyCursor: number;
  nextHistoryIndex: number;
};

let browser: Browser;

const json = (value: unknown) => JSON.stringify(value);
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const refreshHistory = (runtime: Runtime) => {
  runtime.history = {
    entries: runtime.historyPoints.map(({ index, label }) => ({ index, label })),
    index: runtime.historyCursor < 0 ? -1 : runtime.historyPoints[runtime.historyCursor].index,
    canUndo: runtime.historyCursor > 0,
    canRedo: runtime.historyCursor >= 0 && runtime.historyCursor < runtime.historyPoints.length - 1,
  };
};
const trimHistory = (runtime: Runtime) => {
  if (runtime.historyPoints.length <= 50) return;
  const removed = runtime.historyPoints.length - 50;
  runtime.historyPoints = runtime.historyPoints.slice(removed);
  runtime.historyCursor -= removed;
};
const rememberDocument = (runtime: Runtime, document: any, label = "UI edit") => {
  if (runtime.document && JSON.stringify(runtime.document) === JSON.stringify(document)) return;
  if (!runtime.document || (runtime.document.id !== undefined && runtime.document.id !== document.id)) {
    runtime.historyPoints = [{ index: runtime.nextHistoryIndex++, label: "Initial document", document: structuredClone(document) }];
    runtime.historyCursor = 0;
  } else {
    runtime.historyPoints = runtime.historyPoints.slice(0, runtime.historyCursor + 1);
    runtime.historyPoints.push({ index: runtime.nextHistoryIndex++, label, document: structuredClone(document) });
    runtime.historyCursor += 1;
    trimHistory(runtime);
  }
  refreshHistory(runtime);
};
const restoreHistoryPoint = (runtime: Runtime, position: number) => {
  const point = runtime.historyPoints[position];
  if (!point) return false;
  runtime.historyCursor = position;
  runtime.document = structuredClone(point.document);
  runtime.state = structuredClone(runtime.document.initialState || {});
  runtime.revision += 1;
  refreshHistory(runtime);
  return true;
};
const snapshot = (runtime: Runtime) => ({ revision: runtime.revision, document: structuredClone(runtime.document), state: structuredClone(runtime.state), history: structuredClone(runtime.history) });

async function openUi(options: { capture?: boolean; width?: number; height?: number; clearLayout?: boolean; empty?: boolean; tryMode?: boolean } = {}) {
  const page = await browser.newPage();
  await page.setViewport({ width: options.width ?? 1200, height: options.height ?? 800 });
  const runtime: Runtime = {
    revision: 1,
    document: options.empty ? null : structuredClone(documentFixture),
    state: options.empty ? {} : { progress: 0, query: "" },
    settings: { creatorType: "user", creatorId: "1", autoUploadImages: false, openCloudKeySet: false },
    requests: [],
    settingsWrites: [],
    history: { entries: [], index: -1, canUndo: false, canRedo: false },
    historyPoints: [],
    historyCursor: -1,
    nextHistoryIndex: 0,
  };
  if (runtime.document) rememberDocument(runtime, runtime.document, "Initial document");
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(String(error)));
  await page.setRequestInterception(true);
  page.on("request", (request) => void (async () => {
    const url = new URL(request.url());
    if (url.hostname !== "ui.test") {
      await request.abort();
      return;
    }
    if (["/ui-library-thumbnail.js", "/react-dom.js", "/react-visuals.js", "/library-card.js", "/ui-effects.js", "/ui-effects-renderer.js", "/ui-effects-editor.js", "/ui-effects-editor.css", "/ui-motion.js", "/ui-library-panel.js", "/ui-library-panel.css", "/ui-positioning.js", "/ui-positioning.css"].includes(url.pathname)) {
      await request.respond({ status: 200, contentType: url.pathname.endsWith('.js') ? 'text/javascript' : 'text/css', body: readFileSync(new URL(url.pathname.slice(1), viewer), 'utf8') });
    } else if (url.pathname === "/ui.html") {
      await request.respond({ status: 200, contentType: "text/html", body: html });
    } else if (url.pathname === "/ui.css") {
      await request.respond({ status: 200, contentType: "text/css", body: css });
    } else if (url.pathname === "/panel-layout.css") {
      await request.respond({ status: 200, contentType: "text/css", body: panelLayoutCss });
    } else if (url.pathname === "/toolbar.css") {
      await request.respond({ status: 200, contentType: "text/css", body: toolbarCss });
    } else if (url.pathname === "/ui.js") {
      await request.respond({ status: 200, contentType: "text/javascript", body: js });
    } else if (url.pathname === "/workbench-nav.js") {
      await request.respond({ status: 200, contentType: "text/javascript", body: navigationJs });
    } else if (url.pathname === "/color-wheel.js") {
      await request.respond({ status: 200, contentType: "text/javascript", body: colorWheelJs });
    } else if (url.pathname === "/color-wheel.css") {
      await request.respond({ status: 200, contentType: "text/css", body: colorWheelCss });
    } else if (url.pathname === "/ui-actions.js") {
      await request.respond({ status: 200, contentType: "text/javascript", body: uiActionsJs });
    } else if (url.pathname === "/panel-layout.js") {
      await request.respond({ status: 200, contentType: "text/javascript", body: panelLayoutJs });
    } else if (url.pathname === "/ui/state") {
      const requested = Number(url.searchParams.get("revision"));
      if (requested === runtime.revision) await request.respond({ status: 200, contentType: "application/json", body: json({ ok: true, revision: runtime.revision, unchanged: true }) });
      else await request.respond({ status: 200, contentType: "application/json", body: json({ ok: true, snapshot: snapshot(runtime) }) });
    } else if (url.pathname === "/ui/settings" && request.method() === "GET") {
      await request.respond({ status: 200, contentType: "application/json", body: json({ ok: true, settings: runtime.settings }) });
    } else if (url.pathname === "/ui/settings" && request.method() === "POST") {
      const payload = JSON.parse(request.postData() || "{}");
      runtime.settingsWrites.push(payload);
      runtime.settings = { ...runtime.settings, creatorType: payload.creatorType, creatorId: String(payload.creatorId), autoUploadImages: payload.autoUploadImages === true };
      runtime.revision += 1;
      const nextDocument = { ...runtime.document, images: runtime.document.images.map(({ assetId: _assetId, ...image }) => image) };
      rememberDocument(runtime, nextDocument, "Settings changed");
      runtime.document = nextDocument;
      await request.respond({ status: 200, contentType: "application/json", body: json({ ok: true, settings: { ...runtime.settings, snapshot: snapshot(runtime) } }) });
    } else if (url.pathname === "/plugin/settings" && request.method() === "POST") {
      await request.respond({ status: 200, contentType: "application/json", body: json({ ok: true }) });
    } else if (url.pathname === "/ui/action" && request.method() === "POST") {
      const payload = JSON.parse(request.postData() || "{}");
      const action = String(payload.action || "");
      runtime.requests.push({ action, expectedRevision: payload.expectedRevision, value: payload.value, payload });
      if (action !== "list" && action !== "export" && Number(payload.expectedRevision) !== runtime.revision) {
        await request.respond({ status: 409, contentType: "application/json", body: json({ ok: false, error: "UI changed: refresh before applying" }) });
        return;
      }
      if (action === "interact") {
        if (payload.event === "input") runtime.state.query = String(payload.value ?? "");
        else if (payload.nodeId === "starter-button") runtime.state.status = "It works!";
        else runtime.state.progress += 0.1;
        runtime.revision += 1;
        await wait(payload.event === "input" ? 30 : 0);
        await request.respond({ status: 200, contentType: "application/json", body: json({ ok: true, result: {}, snapshot: snapshot(runtime) }) });
      } else if (action === "setDocument") {
        const nextDocument = payload.document;
        rememberDocument(runtime, nextDocument, String(payload.historyLabel || "UI edit"));
        runtime.document = structuredClone(nextDocument);
        runtime.state = structuredClone(nextDocument.initialState || {});
        runtime.revision += 1;
        await request.respond({ status: 200, contentType: "application/json", body: json({ ok: true, snapshot: snapshot(runtime) }) });
      } else if (action === "undo" || action === "redo") {
        const nextPosition = runtime.historyCursor + (action === "undo" ? -1 : 1);
        if (!restoreHistoryPoint(runtime, nextPosition)) {
          await request.respond({ status: 400, contentType: "application/json", body: json({ ok: false, error: `cannot ${action}` }) });
          return;
        }
        await request.respond({ status: 200, contentType: "application/json", body: json({ ok: true, snapshot: snapshot(runtime) }) });
      } else if (action === "restoreHistory") {
        const position = runtime.historyPoints.findIndex((point) => point.index === Number(payload.index));
        if (!restoreHistoryPoint(runtime, position)) {
          await request.respond({ status: 400, contentType: "application/json", body: json({ ok: false, error: "history entry not found" }) });
          return;
        }
        await request.respond({ status: 200, contentType: "application/json", body: json({ ok: true, snapshot: snapshot(runtime) }) });
      } else if (action === "setState") {
        runtime.state = payload.state;
        runtime.revision += 1;
        await request.respond({ status: 200, contentType: "application/json", body: json({ ok: true, snapshot: snapshot(runtime) }) });
      } else if (action === "reset") {
        runtime.state = { progress: 0, query: "" };
        runtime.revision += 1;
        await request.respond({ status: 200, contentType: "application/json", body: json({ ok: true, snapshot: snapshot(runtime) }) });
      } else if (action === "export") {
        const exported = structuredClone(runtime.document) as typeof documentFixture & { previewState?: Runtime["state"] };
        if (payload.includePreviewState === true) exported.previewState = structuredClone(runtime.state);
        await request.respond({ status: 200, contentType: "application/json", body: json({ ok: true, document: exported }) });
      } else if (action === "list") {
        await request.respond({ status: 200, contentType: "application/json", body: json({ ok: true, entries: [] }) });
      } else if (action === "listImages") {
        await request.respond({ status: 200, contentType: "application/json", body: json({ ok: true, images: [{ id: browserLibraryImage.id, name: browserLibraryImage.name, mimeType: browserLibraryImage.mimeType, bytes: 68 }] }) });
      } else if (action === "libraryImage") {
        await request.respond({ status: 200, contentType: "application/json", body: json({ ok: true, image: browserLibraryImage }) });
      } else if (action === "reuseImage") {
        if (Number(payload.expectedRevision) !== runtime.revision) {
          await request.respond({ status: 409, contentType: "application/json", body: json({ ok: false, error: "UI changed: refresh before applying" }) });
          return;
        }
        const nextDocument = { ...runtime.document, images: [browserLibraryImage] };
        rememberDocument(runtime, nextDocument, "Reuse image");
        runtime.document = nextDocument;
        runtime.revision += 1;
        await request.respond({ status: 200, contentType: "application/json", body: json({ ok: true, imageId: browserLibraryImage.id, snapshot: snapshot(runtime) }) });
      } else {
        await request.respond({ status: 200, contentType: "application/json", body: json({ ok: true }) });
      }
    } else {
      await request.respond({ status: 404, contentType: "application/json", body: json({ ok: false, error: "not found" }) });
    }
  })().catch(async () => { try { await request.abort(); } catch {} }));

  await page.evaluateOnNewDocument(() => {
    if (!new URLSearchParams(location.search).has("reset-layout") || window.name === "buildkit-ui-test-layout-reset") return;
    for (const key of ["buildkit-ui-workbench-layout", "buildkit-ui-connections-layout", "buildkit-ui-positioning-layout"]) localStorage.removeItem(key);
    window.name = "buildkit-ui-test-layout-reset";
  });
  const query = options.capture ? "?capture=1&reset-layout=1" : "?mode=connections&reset-layout=1";
  await page.goto(`http://ui.test/ui.html${query}`, { waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => {
    const ready = (window as typeof window & { __buildkitUiReady?: { revision?: number; rendered?: boolean; connected?: boolean } }).__buildkitUiReady;
    return ready?.rendered === true && ready.connected === true;
  }, { timeout: 30_000 });
  if (!options.capture && options.tryMode !== false) await page.click("#preview-mode-try");
  return { page, runtime, pageErrors };
}

async function showPanel(page: Page, panelId: string) {
  if (panelId === "document" || panelId === "state") {
    const editing = await page.$eval("#preview-mode-edit", (element) => (element as HTMLButtonElement).getAttribute("aria-pressed") === "true");
    if (!editing) {
      await page.click("#preview-mode-edit");
      await page.waitForFunction(() => document.getElementById("preview-mode-edit")?.getAttribute("aria-pressed") === "true");
    }
    const open = await page.$eval("#data-menu", (element) => (element as HTMLDetailsElement).open);
    if (!open) await page.click("#data-menu-button");
    await page.waitForFunction((id) => (document.getElementById("data-menu") as HTMLDetailsElement | null)?.open === true && Boolean(document.getElementById(id)), {}, panelId);
    return;
  }
  const dataOpen = await page.$eval("#data-menu", (element) => (element as HTMLDetailsElement).open);
  if (dataOpen) await page.click("#data-menu-button");
  const editing = await page.$eval("#preview-mode-edit", (element) => (element as HTMLButtonElement).getAttribute("aria-pressed") === "true");
  if (!editing) {
    await page.click("#preview-mode-edit");
    await page.waitForFunction(() => document.getElementById("preview-mode-edit")?.getAttribute("aria-pressed") === "true");
  }
  const menuPanelId = panelId === "settings" ? "settings-card" : panelId;
  const domPanelId = menuPanelId;
  const toggle = `#panel-menu input[data-panel="${menuPanelId}"]`;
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
  }, domPanelId);
  await page.waitForFunction((id) => {
    const panel = document.getElementById(id);
    return Boolean(panel && !(panel as HTMLElement).hidden && getComputedStyle(panel).display !== "none");
  }, {}, domPanelId);
}

async function showDocument(page: Page) {
  await showPanel(page, "document");
  await page.waitForFunction(() => (document.getElementById("data-menu") as HTMLDetailsElement | null)?.open === true);
  await page.$eval("#export-button", (element) => element.scrollIntoView({ block: "center", inline: "nearest" }));
}

async function geometry(page: Page) {
  return page.evaluate(() => {
    const box = (selector: string) => {
      const element = document.querySelector(selector);
      if (!element) return null;
      const rect = element.getBoundingClientRect();
      return { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom, width: rect.width, height: rect.height, display: getComputedStyle(element).display };
    };
    return { viewport: box("#preview-viewport"), empty: box("#preview-empty"), canvas: box("#preview-root"), shop: box('[data-node-id="root-panel"]') };
  });
}

async function selectAll(page: Page) {
  await page.keyboard.down("Control");
  await page.keyboard.press("A");
  await page.keyboard.up("Control");
}

async function renameExplorerNode(page: Page, nodeId: string, value: string) {
  const rowSelector = `[data-explorer-node-id="${nodeId}"]`;
  const inputSelector = `input.inline-node-name[data-inline-node-name="${nodeId}"]`;
  await page.click(rowSelector, { count: 2, delay: 40 });
  await page.waitForSelector(inputSelector);
  await page.focus(inputSelector);
  await selectAll(page);
  await page.keyboard.type(value);
  await page.keyboard.press("Enter");
  await page.waitForFunction((selector) => !document.querySelector(selector), {}, inputSelector);
}

describe("UI Workbench real-browser smoke", () => {
  beforeAll(async () => { browser = await puppeteer.launch({ headless: true, args: ["--enable-unsafe-swiftshader"] }); }, 30_000);
  afterAll(async () => { await browser?.close(); });

  it("loads without page errors and keeps the document root inside wide and narrow preview bounds", async () => {
    for (const size of [{ width: 1200, height: 800 }, { width: 420, height: 620 }]) {
      const { page, pageErrors } = await openUi(size);
      try {
        const ready = await page.evaluate(() => (window as typeof window & { __buildkitUiReady?: unknown }).__buildkitUiReady);
        expect(ready).toMatchObject({ revision: 1, rendered: true, connected: true });
        const result = await geometry(page);
        expect(pageErrors).toEqual([]);
        expect(result.empty?.display).toBe("none");
        expect(result.canvas?.width).toBeGreaterThan(0);
        expect(result.canvas?.height).toBeGreaterThan(0);
        expect(result.shop?.width).toBe(300);
        expect(result.shop?.height).toBe(200);
        expect(result.shop!.left).toBeGreaterThanOrEqual(result.viewport!.left - 1);
        expect(result.shop!.top).toBeGreaterThanOrEqual(result.viewport!.top - 1);
        expect(result.shop!.right).toBeLessThanOrEqual(result.viewport!.right + 1);
        expect(result.shop!.bottom).toBeLessThanOrEqual(result.viewport!.bottom + 1);
      } finally { await page.close(); }
    }
  }, 60_000);

  it("patches state without replacing the preview tree and serializes/coalesces input mutations", async () => {
    const { page, runtime, pageErrors } = await openUi();
    try {
      await page.evaluate(() => {
        const root = document.querySelector('[data-node-id="root-panel"]');
        const bar = document.querySelector('[data-node-id="progress"]');
        (window as typeof window & { __beforeRoot?: Element; __beforeBar?: Element }).__beforeRoot = root || undefined;
        (window as typeof window & { __beforeRoot?: Element; __beforeBar?: Element }).__beforeBar = bar || undefined;
      });
      await page.evaluate(() => (document.querySelector('[data-node-id="buy"]') as HTMLButtonElement).click());
      await page.waitForFunction(() => document.querySelector(".ui-bar-label")?.textContent?.includes("10%"));
      expect(await page.evaluate(() => {
        const scope = window as typeof window & { __beforeRoot?: Element; __beforeBar?: Element };
        return scope.__beforeRoot === document.querySelector('[data-node-id="root-panel"]') && scope.__beforeBar === document.querySelector('[data-node-id="progress"]');
      })).toBe(true);

      await page.focus('[data-node-id="search"]');
      await page.evaluate(() => {
        const input = document.querySelector('[data-node-id="search"]') as HTMLInputElement;
        for (const value of ["s", "sw", "sword"]) {
          input.value = value;
          input.dispatchEvent(new Event("input", { bubbles: true }));
        }
      });
      await page.waitForFunction(() => (document.querySelector('[data-node-id="search"]') as HTMLInputElement)?.value === "sword");
      await wait(100);
      expect(runtime.state.query).toBe("sword");
      expect(runtime.requests.filter((request) => request.action === "interact" && request.value !== undefined)).toHaveLength(1);
      expect(pageErrors).toEqual([]);
    } finally { await page.close(); }
  }, 60_000);

  it("keeps panel scrolling reachable and preserves its offset across a state patch", async () => {
    const { page, pageErrors } = await openUi();
    try {
      const before = await page.$eval('[data-node-id="root-panel"]', (element) => {
        const root = element as HTMLElement;
        root.scrollTop = 50;
        return { overflowX: getComputedStyle(root).overflowX, overflowY: getComputedStyle(root).overflowY, scrollHeight: root.scrollHeight, clientHeight: root.clientHeight, scrollTop: root.scrollTop };
      });
      expect(before.overflowX).toBe("hidden");
      expect(before.overflowY).toBe("auto");
      expect(before.scrollHeight).toBeGreaterThan(before.clientHeight);
      expect(before.scrollTop).toBeGreaterThan(0);
      await page.evaluate(() => (document.querySelector('[data-node-id="buy"]') as HTMLButtonElement).click());
      await page.waitForFunction(() => document.querySelector(".ui-bar-label")?.textContent?.includes("10%"));
      const after = await page.$eval('[data-node-id="root-panel"]', (element) => ({ scrollTop: (element as HTMLElement).scrollTop }));
      expect(after.scrollTop).toBe(before.scrollTop);
      expect(pageErrors).toEqual([]);
    } finally { await page.close(); }
  });

  it("exports the exact top-level document and imports previewState into the state draft", async () => {
    const { page } = await openUi();
    try {
      await showPanel(page, "library");
      await page.click('#library > details.panel-section > summary');
      await page.evaluate(() => {
        const scope = window as typeof window & { __downloadBlob?: Blob; __downloadName?: string };
        URL.createObjectURL = (blob: Blob) => { scope.__downloadBlob = blob; return "blob:ui-test"; };
        URL.revokeObjectURL = () => {};
        HTMLAnchorElement.prototype.click = function () { scope.__downloadName = this.download; };
        (document.getElementById("include-preview-state") as HTMLInputElement).checked = true;
      });
      await page.click("#export-button");
      await page.waitForFunction(() => Boolean((window as typeof window & { __downloadBlob?: Blob }).__downloadBlob));
      const exported = await page.evaluate(async () => {
        const blob = (window as typeof window & { __downloadBlob?: Blob }).__downloadBlob;
        return blob ? JSON.parse(await blob.text()) : null;
      });
      expect(exported).toMatchObject({ version: 1, id: "shop", previewState: { progress: 0, query: "" } });
      expect(exported).not.toHaveProperty("document");
      expect(exported).not.toHaveProperty("format");
      expect(exported).not.toHaveProperty("state");

      const imported = { ...exported, previewState: { progress: 0.7, query: "sword" } };
      await page.evaluate(value => {
        const input = document.getElementById("import-file") as HTMLInputElement;
        const transfer = new DataTransfer();
        transfer.items.add(new File([JSON.stringify(value)], "shop.json", { type: "application/json" }));
        input.files = transfer.files;
        input.dispatchEvent(new Event("change", { bubbles: true }));
      }, imported);
      await page.waitForFunction(() => document.getElementById("state-dirty")?.hidden === false);
      expect(JSON.parse(await page.$eval("#state-editor", (element) => (element as HTMLTextAreaElement).value))).toEqual({ progress: 0.7, query: "sword" });
    } finally { await page.close(); }
  });

  it("uses the first edit revision for Apply and preserves drafts through a conflict and refresh", async () => {
    const { page, runtime } = await openUi();
    try {
      await showDocument(page);
      await page.evaluate(() => {
        const editor = document.getElementById("document-editor") as HTMLTextAreaElement;
        editor.value += " ";
        editor.dispatchEvent(new Event("input", { bubbles: true }));
      });
      await page.waitForFunction(() => document.getElementById("document-dirty")?.hidden === false);
      runtime.revision = 2;
      await page.click("#apply-document-button");
      await page.waitForFunction(() => document.getElementById("status-message")?.textContent?.includes("conflict"));
      expect(runtime.requests.at(-1)).toMatchObject({ action: "setDocument", expectedRevision: 1 });
      expect(await page.$eval("#document-editor", (element) => (element as HTMLTextAreaElement).value.endsWith(" "))).toBe(true);
      await page.click("#refresh-button");
      await page.waitForFunction(() => document.getElementById("revision-label")?.textContent === "rev 2");
      expect(await page.$eval("#document-editor", (element) => (element as HTMLTextAreaElement).value.endsWith(" "))).toBe(true);
    } finally { await page.close(); }
  });

  it("reads and saves the nested settings contract, refreshing canonical assets without losing a draft", async () => {
    const { page, runtime, pageErrors } = await openUi();
    try {
      await showDocument(page);
      await page.evaluate(() => {
        const editor = document.getElementById("document-editor") as HTMLTextAreaElement;
        editor.value += " ";
        editor.dispatchEvent(new Event("input", { bubbles: true }));
      });
      await page.waitForFunction(() => document.getElementById("document-dirty")?.hidden === false);
      await page.click('#buildkit-menu summary');await page.click('#buildkit-menu button');
      await page.waitForFunction(()=>!(document.querySelector('#universal-settings [type=submit]') as HTMLButtonElement).disabled);
      expect(await page.$eval('#universal-settings [name=creatorId]',el=>(el as HTMLInputElement).value)).toBe('1');
      expect(await page.$('#settings-card')).toBeNull();
      await page.$eval('#universal-settings [name=creatorId]',el=>{(el as HTMLInputElement).value='2';});
      await page.click('#universal-settings [type=submit]');
      await page.waitForFunction(()=>document.querySelector('#universal-settings [role=status]')?.textContent==='Settings saved');
      expect(runtime.settingsWrites).toEqual([{creatorId:'2'}]);
      expect(runtime.revision).toBe(2);
      expect(await page.$eval("#document-editor", (element) => (element as HTMLTextAreaElement).value.endsWith(" "))).toBe(true);
      expect(pageErrors).toEqual([]);
      await page.click('#universal-settings [data-close]');
      await page.click("#discard-button");
      expect(await page.$eval('[data-image-id="coin"]', (element) => (element as HTMLButtonElement).textContent)).toBe("Upload");
    } finally { await page.close(); }
  });

  it("uses a chrome-free capture viewport and publishes the object readiness contract", async () => {
    for (const size of [{ width: 640, height: 480 }, { width: 256, height: 256 }, { width: 800, height: 600 }]) {
      const { page, pageErrors } = await openUi({ capture: true, ...size });
      try {
        const result = await geometry(page);
        expect(pageErrors).toEqual([]);
        expect(result.viewport).toMatchObject({ left: 0, top: 0, width: size.width, height: size.height });
        expect(result.canvas).toMatchObject({ left: 0, top: 0, width: size.width, height: size.height });
        expect(await page.$eval("#renderer-pan-layer", (element) => (element as HTMLElement).style.translate)).toBe("0px");
        expect(result.empty?.display).toBe("none");
        expect(await page.$eval("#toolbar", (element) => getComputedStyle(element).display)).toBe("none");
        expect(await page.$eval(".workbench-panel", (element) => { const box = element.getBoundingClientRect(); return box.width === 0 && box.height === 0; })).toBe(true);
        expect(await page.evaluate(() => (window as typeof window & { __buildkitUiReady?: unknown }).__buildkitUiReady)).toMatchObject({ revision: 1, rendered: true, connected: true });
        if (size.width === 640) {
          expect(result.shop!.left).toBeGreaterThanOrEqual(169);
          expect(result.shop!.left).toBeLessThanOrEqual(171);
          expect(result.shop!.top).toBeGreaterThanOrEqual(139);
          expect(result.shop!.top).toBeLessThanOrEqual(141);
        }
      } finally { await page.close(); }
    }
  });

  it("pans the rendered UI only from the outer preview surface and preserves interactions", async () => {
    const { page, runtime, pageErrors } = await openUi({ clearLayout: true });
    try {
      // Try mode changes the header/dock geometry; let ResizeObserver refits settle
      // before measuring the drag, rather than counting layout movement as panning.
      await page.evaluate(async () => {
        await document.fonts.ready;
        let previous = '', stable = 0;
        for (let frame = 0; frame < 120 && stable < 3; frame++) {
          await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
          const rect = document.querySelector('#preview-root')!.getBoundingClientRect();
          const current = JSON.stringify([rect.x, rect.y, rect.width, rect.height]);
          stable = current === previous ? stable + 1 : 0; previous = current;
        }
        if (stable < 3) throw new Error('Preview layout did not settle before panning');
      });
       const before = await page.$eval("#preview-root", (element) => { const box = element.getBoundingClientRect(); return { left: box.left, top: box.top }; });
      const surface = await page.$eval("#preview-viewport", (element) => { const box = element.getBoundingClientRect(); return { x: box.left + 3, y: box.top + 3 }; });
      await page.mouse.move(surface.x, surface.y);
      await page.mouse.down();
      await page.mouse.move(surface.x + 42, surface.y + 27);
      await page.mouse.up();
       const after = await page.$eval("#preview-root", (element) => { const box = element.getBoundingClientRect(); return { left: box.left, top: box.top }; });
       expect(after.left - before.left).toBe(42);
       expect(after.top - before.top).toBe(27);
      await page.mouse.move(surface.x, surface.y);
      await page.mouse.down();
      await page.mouse.move(surface.x + 10, surface.y + 8);
      await page.mouse.up();
      const accumulated = await page.$eval("#preview-root", (element) => { const box = element.getBoundingClientRect(); return { left: box.left, top: box.top }; });
      expect(accumulated.left - before.left).toBe(52);
      expect(accumulated.top - before.top).toBe(35);
      await page.click('[data-node-id="buy"]');
      await page.waitForFunction(() => document.querySelector(".ui-bar-label")?.textContent?.includes("10%"));
      expect(runtime.requests.at(-1)).toMatchObject({ action: "interact" });
      await page.click("#reset-button");
      expect(await page.$eval("#preview-root", (element) => { const box = element.getBoundingClientRect(); return { left: box.left, top: box.top }; })).toEqual(before);
      expect(pageErrors).toEqual([]);
    } finally { await page.close(); }
  });

  it("keeps the renderer usable with native menus and no Connections dock", async () => {
    const { page } = await openUi({ width: 900, height: 700, clearLayout: true, tryMode: false });
    try {
      const result = await page.evaluate(() => {
        const rect = (element: Element) => { const box = element.getBoundingClientRect(); return { left: box.left, top: box.top, right: box.right, bottom: box.bottom, width: box.width, height: box.height }; };
        const panels = [...document.querySelectorAll<HTMLElement>(".workbench-panel")].map(rect);
        const visiblePanels = panels.filter((panel) => panel.width > 0 && panel.height > 0);
        const overlaps = visiblePanels.some((left, index) => visiblePanels.slice(index + 1).some((right) => left.left < right.right && left.right > right.left && left.top < right.bottom && left.bottom > right.top));
        const toolbar = [...document.querySelectorAll("#toolbar a, #toolbar button")].map(rect);
        const viewport = rect(document.querySelector("#preview-viewport")!);
        const panelViewportOverlap = visiblePanels.some((panel) => panel.left < viewport.right && panel.right > viewport.left && panel.top < viewport.bottom && panel.bottom > viewport.top);
        const connections = document.getElementById("connections-view");
        const panelsMenu = document.getElementById("panels-menu");
        return {
          viewport,
          panels,
          toolbar,
          overlaps,
          panelViewportOverlap,
          overflow: document.documentElement.scrollWidth > innerWidth,
          panelCount: document.querySelectorAll('.workbench-panel[data-panel]').length,
          imagesDock: document.querySelector('.workbench-panel[data-panel="images"]'),
          connectionsDock: document.querySelector('.workbench-panel[data-panel="connections"]'),
          connectionsParent: connections?.parentElement?.id,
          connectionsClasses: connections?.className,
          panelsMenuTag: panelsMenu?.tagName,
          panelMenuParent: document.getElementById("panel-menu")?.parentElement?.id,
        };
      });
      expect(result.overlaps).toBe(false);
      expect(result.panelViewportOverlap).toBe(false);
      expect(result.overflow).toBe(false);
      expect(result.viewport.width).toBeGreaterThan(0);
      expect(result.viewport.height).toBeGreaterThan(0);
       expect(result.panels).toHaveLength(4);
       expect(result.panelCount).toBe(4);
       expect(await page.$('.settings-card')).toBeNull();
       expect(await page.$('#universal-settings')).not.toBeNull();
      expect(result.imagesDock).toBeNull();
      expect(result.connectionsDock).toBeNull();
      expect(result.connectionsParent).toBe("preview-viewport");
      expect(result.connectionsClasses).toContain("renderer-popover");
      expect(result.connectionsClasses).toContain("connections-popover");
      expect(result.panelsMenuTag).toBe("DETAILS");
      expect(result.panelMenuParent).toBe("panels-menu");
       expect(result.toolbar.every((control) => control.left >= 0 && control.top >= 0 && control.right <= 900 && control.bottom <= 700), JSON.stringify(result.toolbar)).toBe(true);
      expect(await page.$$eval(".workbench-panel", (panels) => panels.every((panel) => getComputedStyle(panel).resize === "none"))).toBe(true);
       expect((await page.$$eval(".panel-resize", (handles) => handles)).length).toBe(20);
      await page.click("#hud-menu > summary");
      const hudMenu = await page.$eval("#hud-menu", (element) => {
        const summary = element.querySelector("summary")!.getBoundingClientRect();
        const popover = element.querySelector(".toolbar-menu-popover")!.getBoundingClientRect();
        return { open: (element as HTMLDetailsElement).open, summaryRight: summary.right, popoverLeft: popover.left, popoverRight: popover.right };
      });
      expect(hudMenu.open).toBe(true);
      // Toolbar menus hang below their button and lean right, so they stay inside the window.
      expect(Math.abs(hudMenu.popoverRight - hudMenu.summaryRight)).toBeLessThanOrEqual(1);
      expect(hudMenu.popoverLeft).toBeGreaterThanOrEqual(0);
      expect(hudMenu.popoverRight).toBeLessThanOrEqual(900);
      await page.click("#panel-menu-button");
      await page.waitForFunction(() => {
        const menu = document.getElementById("panel-menu");
        return Boolean(menu && !(menu as HTMLElement).hidden && menu.getBoundingClientRect().width > 0);
      });
      const panelMenu = await page.$eval("#panels-menu", (element) => {
        const summary = element.querySelector("summary")!.getBoundingClientRect();
        const menu = element.querySelector("#panel-menu")!.getBoundingClientRect();
        return { open: (element as HTMLDetailsElement).open, summaryRight: summary.right, menuLeft: menu.left, menuRight: menu.right };
      });
      expect(panelMenu.open).toBe(true);
      expect(panelMenu.menuLeft).toBeGreaterThanOrEqual(0);
      expect(panelMenu.menuRight).toBeLessThanOrEqual(900);
      await page.click("#panel-menu-button");
      const headerGeometry = async () => page.evaluate(() => {
        const header = document.querySelector<HTMLElement>(".preview-column > .section-heading")!;
        const viewport = document.getElementById("preview-viewport")!.getBoundingClientRect();
        const headerBox = header.getBoundingClientRect();
        const controls = [...header.querySelectorAll<HTMLElement>("button, select, a")].filter((element) => {
          const box = element.getBoundingClientRect();
          return getComputedStyle(element).display !== "none" && box.width > 0 && box.height > 0;
        }).map((element) => {
          const box = element.getBoundingClientRect();
          return { left: box.left, top: box.top, right: box.right, bottom: box.bottom };
        });
        return { headerBottom: headerBox.bottom, viewportTop: viewport.top, contained: controls.every((box) => box.left >= headerBox.left - 1 && box.top >= headerBox.top - 1 && box.right <= headerBox.right + 1 && box.bottom <= headerBox.bottom + 1), controls };
      });
      await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
      const initialHeader = await headerGeometry();
      expect(initialHeader.contained).toBe(true);
      expect(initialHeader.headerBottom).toBeLessThanOrEqual(initialHeader.viewportTop + 1);
      await page.setViewport({ width: 1200, height: 800 });
      await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
      expect(await page.evaluate(() => [...document.querySelectorAll("#toolbar a, #toolbar button")].every((control) => { const box = control.getBoundingClientRect(); return box.left >= 0 && box.top >= 0 && box.right <= innerWidth && box.bottom <= innerHeight; }))).toBe(true);
      await page.setViewport({ width: 1400, height: 900 });
      await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
      const desktopHeader = await headerGeometry();
      expect(desktopHeader.contained).toBe(true);
      expect(desktopHeader.headerBottom).toBeLessThanOrEqual(desktopHeader.viewportTop + 1);
    } finally { await page.close(); }
    const { page: narrow } = await openUi({ width: 390, height: 600, clearLayout: true });
    try {
      await narrow.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
      expect(await narrow.evaluate(() => document.documentElement.scrollWidth <= innerWidth && getComputedStyle(document.querySelector(".workbench-panel")!).position === "relative")).toBe(true);
      const narrowHeader = await narrow.evaluate(() => {
        const header = document.querySelector<HTMLElement>(".preview-column > .section-heading")!;
        const viewport = document.getElementById("preview-viewport")!.getBoundingClientRect();
        const headerBox = header.getBoundingClientRect();
        const controls = [...header.querySelectorAll<HTMLElement>("button, select, a")].filter((element) => getComputedStyle(element).display !== "none" && element.getBoundingClientRect().width > 0);
        return { headerBottom: headerBox.bottom, viewportTop: viewport.top, contained: controls.every((element) => { const box = element.getBoundingClientRect(); return box.left >= headerBox.left - 1 && box.top >= headerBox.top - 1 && box.right <= headerBox.right + 1 && box.bottom <= headerBox.bottom + 1; }) };
      });
      expect(narrowHeader.contained).toBe(true);
      expect(narrowHeader.headerBottom).toBeLessThanOrEqual(narrowHeader.viewportTop + 1);
      expect(await narrow.evaluate(() => [...document.querySelectorAll<HTMLElement>(".dock-stack")].every((stack) => getComputedStyle(stack).position === "relative" && stack.getBoundingClientRect().right <= innerWidth))).toBe(true);
      expect(await narrow.evaluate(() => { const box = document.querySelector("#preview-viewport")!.getBoundingClientRect(); return box.left >= 0 && box.right <= innerWidth && box.width > innerWidth * .9; })).toBe(true);
      expect(await narrow.evaluate(() => [...document.querySelectorAll("#toolbar a, #toolbar button")].every((control) => { const box = control.getBoundingClientRect(); return box.left >= 0 && box.top >= 0 && box.right <= innerWidth && box.bottom <= innerHeight; }))).toBe(true);
      await narrow.screenshot({ path: screenshotPath("buildkit-ui-workbench-390x600.png") });
    } finally { await narrow.close(); }
  }, 60_000);

  it("keeps document and state out of the docked panel layout", async () => {
    const { page } = await openUi({ clearLayout: true });
    try {
       await showDocument(page);
       expect(await page.$('.workbench-panel[data-panel="document"]')).toBeNull();
       expect(await page.$('.workbench-panel[data-panel="state"]')).toBeNull();
       expect(await page.$('#panel-menu input[data-panel="document"]')).toBeNull();
       expect(await page.$('#panel-menu input[data-panel="state"]')).toBeNull();
       expect(await page.$eval("#data-menu", (element) => (element as HTMLDetailsElement).open)).toBe(true);
       await page.click("#data-menu-button");
       expect(await page.$eval("#data-menu", (element) => (element as HTMLDetailsElement).open)).toBe(false);
       await showPanel(page, "state");
       expect(await page.$eval("#data-menu", (element) => (element as HTMLDetailsElement).open)).toBe(true);
       expect(await page.$eval("#state-editor", (element) => !(element as HTMLElement).hidden)).toBe(true);
       await page.click("#panel-menu-button");
       expect(await page.$('#panel-menu input[data-panel="document"]')).toBeNull();
       expect(await page.$('#panel-menu input[data-panel="state"]')).toBeNull();
       await page.reload({ waitUntil: "domcontentloaded" });
       await page.waitForFunction(() => (window as typeof window & { __buildkitUiReady?: { rendered?: boolean } }).__buildkitUiReady?.rendered === true);
       expect(await page.$('.workbench-panel[data-panel="document"]')).toBeNull();
       expect(await page.$('.workbench-panel[data-panel="state"]')).toBeNull();
       expect(await page.evaluate(() => localStorage.getItem("buildkit-stage-layout"))).toBe(null);
    } finally { await page.close(); }
  });

  it("guards dirty navigation and exposes Stage and Mirror mode links", async () => {
    const { page } = await openUi({ clearLayout: true });
    try {
      expect(await page.$$eval("a[data-mode-link]", (links) => links.map((link) => link.getAttribute("href")))).toEqual(["./stage.html", "./stage.html?mirror=1", "./avatar.html", "./director.html", "./vfx.html", "./animation.html", "./mesh-studio.html", "./analytics.html"]);
      expect(await page.$eval("#hud-menu #mode-forge", el => el.getAttribute("href"))).toBe("./forge.html");
      const navigationColors = await page.evaluate(() => {
        const color = (selector: string) => getComputedStyle(document.querySelector(selector)!).color;
        const state = (selector: string) => ({ active: document.querySelector(selector)!.classList.contains("active"), current: document.querySelector(selector)!.getAttribute("aria-current"), color: color(selector) });
        return {
          builderSummary: color("#builder-menu > summary"),
          hudSummary: color("#hud-menu > summary"),
          stage: state("#mode-stage"),
          mirror: state("#mode-mirror"),
          positioning: state("#mode-ui"),
          connections: state("#mode-connections"),
        };
      });
      expect(navigationColors.builderSummary).toBe(navigationColors.connections.color);
      expect(navigationColors.hudSummary).toBe(navigationColors.connections.color);
      expect(navigationColors.stage).toMatchObject({ active: false, current: null, color: navigationColors.positioning.color });
      expect(navigationColors.mirror).toMatchObject({ active: false, current: null, color: navigationColors.positioning.color });
      expect(navigationColors.connections).toMatchObject({ active: true, current: "page" });
      for (const selector of ["#builder-menu > summary", "#hud-menu > summary"]) {
        const accent = (value: string) => /66\s*,\s*170\s*,\s*255/.test(value);
        const style = () => page.$eval(selector, (element) => {
          const computed = getComputedStyle(element);
          return { color: computed.color, backgroundColor: computed.backgroundColor, borderColor: computed.borderColor };
        });
        const closed = await style();
        expect([closed.color, closed.backgroundColor, closed.borderColor].some(accent)).toBe(true);
        await page.hover(selector);
        const hovered = await style();
        expect([hovered.backgroundColor, hovered.borderColor].some(accent)).toBe(true);
        await page.click(selector);
        const open = await style();
        expect([open.backgroundColor, open.borderColor].some(accent)).toBe(true);
        await page.click(selector);
      }
      const before = page.url();
      await page.evaluate(() => {
        const editor = document.getElementById("document-editor") as HTMLTextAreaElement;
        editor.value += " ";
        editor.dispatchEvent(new Event("input", { bubbles: true }));
        window.confirm = () => false;
      });
      await page.click("#mode-stage");
      expect(page.url()).toBe(before);
    } finally { await page.close(); }
  });

  it("autosaves inspector edits while keeping Edit mode for document and state drafts", async () => {
    const { page, pageErrors } = await openUi({ clearLayout: true, tryMode: false });
    try {
      const expectTryBlocked = async () => {
        const dataOpen = await page.$eval("#data-menu", (element) => (element as HTMLDetailsElement).open);
        if (dataOpen) await page.click("#data-menu-button");
        await page.click("#preview-mode-try");
        expect(await page.$eval("#preview-mode-edit", (element) => (element as HTMLButtonElement).getAttribute("aria-pressed"))).toBe("true");
        expect(await page.$eval("#preview-mode-try", (element) => (element as HTMLButtonElement).getAttribute("aria-pressed"))).toBe("false");
         expect(await page.$eval("#status-message", (element) => element.textContent)).toMatch(/apply|discard/i);
      };

      await page.click('[data-node-id="buy"]');
      await page.waitForFunction(() => !(document.getElementById("inspector-panel") as HTMLElement)?.hidden);
      await renameExplorerNode(page, "buy", "Buy local");
      await page.click("#preview-mode-try");
      await page.waitForFunction(() => document.getElementById("preview-mode-try")?.getAttribute("aria-pressed") === "true");
      expect(await page.$eval("#preview-mode-edit", (element) => (element as HTMLButtonElement).getAttribute("aria-pressed"))).toBe("false");
      await page.click("#preview-mode-edit");

      await page.click("#preview-mode-edit");
      await showDocument(page);
      await page.$eval("#document-editor", (element) => {
        const editor = element as HTMLTextAreaElement;
        editor.value += " ";
        editor.dispatchEvent(new Event("input", { bubbles: true }));
      });
      await expectTryBlocked();
      await page.click("#discard-button");
      await page.click("#preview-mode-try");

      await page.click("#preview-mode-edit");
      await showPanel(page, "state");
       await page.$eval("#state-editor", (element) => {
         const editor = element as HTMLTextAreaElement;
         editor.value = JSON.stringify({ progress: 0.4, query: "draft" });
         editor.dispatchEvent(new Event("input", { bubbles: true }));
       });
       await page.click("#data-menu-button");
       await page.waitForFunction(() => (document.getElementById("data-menu") as HTMLDetailsElement)?.open === false);
      await page.evaluate(() => {
        const button = document.getElementById("preview-mode-try")!;
        const box = button.getBoundingClientRect();
        if (document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2) !== button) throw new Error("Try button is covered after closing State");
      });
      await expectTryBlocked();
      await page.click("#discard-button");
      await page.click("#preview-mode-try");
      expect(await page.$eval("#preview-mode-try", (element) => (element as HTMLButtonElement).getAttribute("aria-pressed"))).toBe("true");
      expect(pageErrors).toEqual([]);
    } finally { await page.close(); }
  }, 30_000);

  it("loads and interacts with the starter template through canonical setDocument", async () => {
    const { page, runtime } = await openUi({ empty: true, clearLayout: true });
    try {
      expect(await page.$eval("#preview-empty", (element) => !(element as HTMLElement).hidden)).toBe(true);
      await page.click("#starter-template-button");
      await page.waitForFunction(() => document.querySelector('[data-node-id="starter-status"]')?.textContent === "Ready");
      expect(runtime.requests.at(-1)).toMatchObject({ action: "setDocument", expectedRevision: 1 });
      expect(await page.$eval("#document-editor", (element) => (element as HTMLTextAreaElement).value)).toContain("Welcome");
      await page.click('[data-node-id="starter-button"]');
      await page.waitForFunction(() => document.querySelector('[data-node-id="starter-status"]')?.textContent === "It works!");
      await page.evaluate(() => { window.confirm = () => false; });
      const requestsBeforeCancel = runtime.requests.length;
      await page.click("#new-ui-button");
      expect(runtime.requests).toHaveLength(requestsBeforeCancel);
    } finally { await page.close(); }
  });
});
