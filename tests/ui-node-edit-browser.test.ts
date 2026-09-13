import { readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import puppeteer, { type Browser, type Page } from "puppeteer";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import type { Bridge } from "../src/bridge.js";
import { createUiService, type UiService } from "../src/ui-service.js";
import { createUiWorkbench, type UiDocument } from "../src/ui-workbench.js";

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

const starterDocument: UiDocument = {
  version: 1,
  id: "starter-ui",
  name: "Starter UI",
  theme: "noir",
  root: {
    id: "starter-panel",
    type: "panel",
    size: "300,200",
    fill: "vertical",
    padding: 16,
    gap: 10,
    children: [
      { id: "title", type: "label", name: "Title", text: "Title", size: "200,40" },
      { id: "status", type: "label", name: "Status", text: "Ready", size: "200,40" },
      { id: "try-button", type: "button", name: "Try it", text: "Try it", size: "200,40" },
    ],
  },
  initialState: { status: "Ready", titleVisible: true },
  interactions: [{
    nodeId: "try-button",
    event: "click",
    actions: [
      { type: "set", key: "status", value: "It works" },
      { type: "toggle", key: "titleVisible" },
    ],
  }],
  bindings: [
    { nodeId: "status", property: "text", key: "status" },
    { nodeId: "title", property: "visible", key: "titleVisible" },
  ],
  images: [],
  connections: [],
};

const forbiddenBridge = {
  getConfig: () => ({}),
  sendCommand: async () => { throw new Error("Studio forbidden"); },
} as unknown as Bridge;

type Resource = {
  directory: string;
  page: Page;
  service: UiService;
  workbench: ReturnType<typeof createUiWorkbench>;
  pageErrors: string[];
  actionPostCount: number;
};

const resources: Resource[] = [];
let browser: Browser;

function nodeById(documentValue: UiDocument | null, id: string): any {
  const visit = (node: any): any => {
    if (node?.id === id) return node;
    for (const child of node?.children || []) {
      const match = visit(child);
      if (match) return match;
    }
    return null;
  };
  return documentValue ? visit(documentValue.root) : null;
}

async function respond(request: any, status: number, value: unknown): Promise<void> {
  await request.respond({
    status,
    contentType: "application/json",
    body: JSON.stringify(value),
  });
}

async function openUi(): Promise<Resource> {
  const directory = await mkdtemp(path.join(tmpdir(), "buildkit-ui-node-edit-"));
  const workbench = createUiWorkbench(directory);
  const service = createUiService({
    bridge: forbiddenBridge,
    workbench,
    viewerUrl: "http://ui.test/ui.html",
    settleMs: 0,
  });
  await service.action({ action: "setDocument", document: structuredClone(starterDocument), expectedRevision: 0 });

  const page = await browser.newPage();
  await page.setViewport({ width: 1200, height: 800 });
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(String(error)));
  const resource = { directory, page, service, workbench, pageErrors, actionPostCount: 0 };
  resources.push(resource);

  await page.setRequestInterception(true);
  page.on("request", (request) => void (async () => {
    const url = new URL(request.url());
    if (url.hostname !== "ui.test") {
      await request.abort();
      return;
    }
    try {
      if (["/ui-library-thumbnail.js", "/react-dom.js", "/react-visuals.js", "/library-card.js", "/ui-effects.js", "/ui-effects-renderer.js", "/ui-effects-editor.js", "/ui-effects-editor.css", "/ui-motion.js", "/ui-library-panel.js", "/ui-library-panel.css", "/ui-positioning.js", "/ui-positioning.css"].includes(url.pathname)) return request.respond({ status: 200, contentType: url.pathname.endsWith('.js') ? 'text/javascript' : 'text/css', body: readFileSync(new URL(url.pathname.slice(1), viewer), 'utf8') });
      if (url.pathname === "/ui.html") return await request.respond({ status: 200, contentType: "text/html", body: html });
      if (url.pathname === "/ui.css") return await request.respond({ status: 200, contentType: "text/css", body: css });
      if (url.pathname === "/panel-layout.css") return await request.respond({ status: 200, contentType: "text/css", body: panelLayoutCss });
      if (url.pathname === "/toolbar.css") return await request.respond({ status: 200, contentType: "text/css", body: toolbarCss });
      if (url.pathname === "/ui.js") return await request.respond({ status: 200, contentType: "text/javascript", body: js });
      if (url.pathname === "/workbench-nav.js") return await request.respond({ status: 200, contentType: "text/javascript", body: navigationJs });
      if (url.pathname === "/color-wheel.js") return await request.respond({ status: 200, contentType: "text/javascript", body: colorWheelJs });
      if (url.pathname === "/color-wheel.css") return await request.respond({ status: 200, contentType: "text/css", body: colorWheelCss });
      if (url.pathname === "/ui-actions.js") return await request.respond({ status: 200, contentType: "text/javascript", body: uiActionsJs });
      if (url.pathname === "/panel-layout.js") return await request.respond({ status: 200, contentType: "text/javascript", body: panelLayoutJs });
      if (url.pathname === "/ui/state") {
        const requested = Number(url.searchParams.get("revision"));
        const current = workbench.get();
        if (requested === current.revision) return await respond(request, 200, { ok: true, revision: current.revision, unchanged: true });
        const state = await service.action({ action: "state" }, { includeImageData: true });
        return await respond(request, 200, { ok: true, snapshot: state.snapshot });
      }
      if (url.pathname === "/ui/settings") {
        return await respond(request, 200, { ok: true, settings: { creatorType: null, creatorId: null, autoUploadImages: false, openCloudKeySet: false } });
      }
      if (url.pathname === "/ui/action" && request.method() === "POST") {
        resource.actionPostCount += 1;
        const payload = JSON.parse(request.postData() || "{}");
        const result = payload.action === "list"
          ? { items: [], categories: [] }
          : await service.action(payload, { includeImageData: true });
        return await respond(request, 200, { ok: true, ...result });
      }
      return await respond(request, 404, { ok: false, error: "not found" });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      await respond(request, /UI changed|revision mismatch/.test(message) ? 409 : 400, { ok: false, error: message });
    }
  })());

  await page.evaluateOnNewDocument(() => localStorage.clear());
  await page.goto("http://ui.test/ui.html?mode=connections&reset-layout=1", { waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => {
    const ready = (globalThis as any).__buildkitUiReady;
    return ready?.rendered === true && ready?.connected === true;
  }, { timeout: 30_000 });
  await page.waitForSelector('[data-explorer-node-id="starter-panel"]');
  return resource;
}

async function readRects(page: Page, ids: string[]): Promise<Record<string, { left: number; top: number; width: number; height: number }>> {
  return page.evaluate((nodeIds) => Object.fromEntries(nodeIds.map((id) => {
    const element = document.querySelector<HTMLElement>(`[data-node-id="${CSS.escape(id)}"]`);
    if (!element) throw new Error(`missing rendered node ${id}`);
    const rect = element.getBoundingClientRect();
    return [id, { left: rect.left, top: rect.top, width: rect.width, height: rect.height }];
  })), ids);
}

async function visiblePopoverCount(page: Page): Promise<number> {
  return page.$$eval(".renderer-popover", (elements) => elements.filter((element) => {
    const html = element as HTMLElement;
    const rect = html.getBoundingClientRect();
    return !html.hidden && getComputedStyle(html).display !== "none" && rect.width > 0 && rect.height > 0;
  }).length);
}

async function clickWire(page: Page, selector: string): Promise<void> {
  const point = await page.$eval(selector, (element) => {
    const path = element as SVGPathElement;
    const length = path.getTotalLength();
    const sample = path.getPointAtLength(length * 0.65);
    const matrix = path.getScreenCTM();
    if (!matrix || length <= 0) throw new Error("interaction wire is not drawable");
    return { x: sample.x * matrix.a + sample.y * matrix.c + matrix.e, y: sample.x * matrix.b + sample.y * matrix.d + matrix.f };
  });
  await page.mouse.click(point.x, point.y);
}

beforeAll(async () => {
  browser = await puppeteer.launch({ headless: true, args: ["--no-sandbox"] });
});

afterEach(async () => {
  await Promise.all(resources.splice(0).map(async ({ directory, page, service }) => {
    await page.close().catch(() => {});
    await service.close().catch(() => {});
    await rm(directory, { recursive: true, force: true });
  }));
});

afterAll(async () => {
  await browser?.close();
});

describe("UI node editing real-browser regressions", () => {
  it("centers a panel after a large physical pan and preserves auto-layout child rectangles when adding a button", async () => {
    const { page, workbench, pageErrors } = await openUi();
    await page.click('[data-explorer-node-id="starter-panel"]');
    const beforePan = await page.$eval("#renderer-pan-layer", (element) => (element as HTMLElement).style.translate);
    const start = await page.$eval("#preview-viewport", (element) => {
      const rect = element.getBoundingClientRect();
      return { x: rect.right - 14, y: rect.bottom - 14 };
    });
    await page.mouse.move(start.x, start.y);
    await page.mouse.down();
    await page.mouse.move(start.x - 120, start.y - 80);
    await page.mouse.up();
    await page.waitForFunction((previous) => (document.getElementById("renderer-pan-layer") as HTMLElement)?.style.translate !== previous, {}, beforePan);

    await page.select("#add-node-type", "panel");
    await page.click("#add-panel-button");
    await page.waitForSelector('[data-explorer-node-id="panel"]');
    await page.waitForFunction(() => document.getElementById("status-message")?.textContent?.includes("Panel added"));
    const center = await page.$eval('[data-node-id="panel"]', (element) => {
      const node = element.getBoundingClientRect();
      const viewport = document.getElementById("preview-viewport")!.getBoundingClientRect();
      return { dx: node.left + node.width / 2 - (viewport.left + viewport.width / 2), dy: node.top + node.height / 2 - (viewport.top + viewport.height / 2) };
    });
    expect(Math.abs(center.dx)).toBeLessThanOrEqual(4);
    expect(Math.abs(center.dy)).toBeLessThanOrEqual(4);
    expect(nodeById(workbench.get().document, "panel")).toMatchObject({ type: "panel" });

    await page.mouse.move(start.x, start.y);
    await page.mouse.down();
    await page.mouse.move(start.x + 120, start.y + 80);
    await page.mouse.up();
    await page.waitForFunction(() => {
      const viewport = document.getElementById("preview-viewport")?.getBoundingClientRect();
      const panel = document.querySelector<HTMLElement>('[data-node-id="starter-panel"]')?.getBoundingClientRect();
      return Boolean(viewport && panel && panel.right > viewport.left && panel.left < viewport.right && panel.bottom > viewport.top && panel.top < viewport.bottom);
    });

    await page.click('[data-explorer-node-id="starter-panel"]');
    await page.waitForFunction(() => document.getElementById("inspector-type")?.textContent?.includes("starter-panel"));
    const before = await readRects(page, ["title", "status", "try-button"]);
    await page.select("#add-node-type", "button");
    await page.click("#add-panel-button");
    await page.waitForSelector('[data-explorer-node-id="button"]');
    await page.waitForFunction(() => document.getElementById("status-message")?.textContent?.includes("Button added"));
    const after = await readRects(page, ["title", "status", "try-button"]);
    for (const id of Object.keys(before)) {
      expect(Math.abs(after[id].left - before[id].left)).toBeLessThanOrEqual(2);
      expect(Math.abs(after[id].top - before[id].top)).toBeLessThanOrEqual(2);
      expect(Math.abs(after[id].width - before[id].width)).toBeLessThanOrEqual(2);
      expect(Math.abs(after[id].height - before[id].height)).toBeLessThanOrEqual(2);
    }
    expect(nodeById(workbench.get().document, "starter-panel")).toMatchObject({ manualLayout: true });
    expect(nodeById(workbench.get().document, "button")).toMatchObject({ type: "button" });
    expect(pageErrors).toEqual([]);
  }, 30_000);

  it("persists eye visibility, undoes it, keeps layer edits canonical, and lets Try reshow the title", async () => {
    const { page, workbench, pageErrors } = await openUi();
    await page.click('[data-explorer-node-id="title"]');
    await page.waitForFunction(() => document.getElementById("inspector-type")?.textContent?.includes("title"));
    await page.click('[data-explorer-visibility-node-id="title"]');
    await page.waitForFunction(() => document.getElementById("status-message")?.textContent?.includes("Node hidden"));
    expect(workbench.get().document?.initialState.titleVisible).toBe(false);
    expect(await page.$eval('[data-node-id="title"]', (element) => (element as HTMLElement).hidden)).toBe(true);

    await page.waitForFunction(() => !(document.getElementById("history-undo") as HTMLButtonElement)?.disabled);
    await page.click("#history-undo");
    await page.waitForFunction(() => document.getElementById("status-message")?.textContent?.includes("Undid UI edit"));
    await page.waitForFunction(() => !(document.querySelector('[data-node-id="title"]') as HTMLElement)?.hidden);
    expect(workbench.get().document?.initialState.titleVisible).toBe(true);

    await page.click("#inspector-zindex");
    await page.keyboard.down("Control");
    await page.keyboard.press("A");
    await page.keyboard.up("Control");
    await page.keyboard.type("7");
    await page.keyboard.press("Tab");
    await page.waitForFunction(() => document.getElementById("status-message")?.textContent?.includes("Inspector updated"));
    expect(nodeById(workbench.get().document, "title")?.zindex).toBe(7);
    await page.click("#editor-layer-up");
    await page.waitForFunction(() => document.getElementById("status-message")?.textContent?.includes("Layer 8"));
    expect(nodeById(workbench.get().document, "title")?.zindex).toBe(8);
    await page.click("#editor-layer-down");
    await page.waitForFunction(() => document.getElementById("status-message")?.textContent?.includes("Layer 7"));
    expect(nodeById(workbench.get().document, "title")?.zindex).toBe(7);

    await page.click('[data-explorer-visibility-node-id="title"]');
    await page.waitForFunction(() => document.getElementById("status-message")?.textContent?.includes("Node hidden"));
    expect(workbench.get().document?.initialState.titleVisible).toBe(false);
    expect(await page.$eval('[data-node-id="title"]', (element) => (element as HTMLElement).hidden)).toBe(true);
    await page.click("#preview-mode-try");
    await page.waitForFunction(() => document.documentElement.classList.contains("preview-mode-try"));
    await page.click('[data-node-id="try-button"]');
    await page.waitForFunction(() => document.getElementById("status-message")?.textContent?.includes("Interaction applied"));
    await page.waitForFunction(() => (document.querySelector('[data-node-id="title"]') as HTMLElement)?.hidden === false);
    expect(workbench.get().state).toMatchObject({ status: "It works", titleVisible: true });
    expect(pageErrors).toEqual([]);
  }, 30_000);

  it("opens the real interaction wire and keeps only one floating editor popover", async () => {
    const { page, pageErrors } = await openUi();
    const wireSelector = 'path.interaction-wire-hit[data-interaction-source-id="try-button"][data-interaction-target-id="status"][data-interaction-action-index="0"]';
    await page.waitForSelector(wireSelector);
    await clickWire(page, wireSelector);
    await page.waitForFunction(() => !(document.getElementById("interaction-editor") as HTMLElement)?.hidden);
    expect(await page.$eval("#interaction-source", (element) => (element as HTMLSelectElement).value)).toBe("try-button");
    expect(await page.$eval("#interaction-target", (element) => (element as HTMLSelectElement).value)).toBe("status");
    expect(await visiblePopoverCount(page)).toBeLessThanOrEqual(1);

    await page.click('[data-explorer-node-id="title"]');
    await page.waitForFunction(() => !(document.getElementById("inspector-panel") as HTMLElement)?.hidden);
    expect(await visiblePopoverCount(page)).toBeLessThanOrEqual(1);
    expect(pageErrors).toEqual([]);
  }, 30_000);

  it("lists authored wires in Explorer and hides them without changing the document", async () => {
    const resource = await openUi();
    const { page, workbench, pageErrors } = resource;
    const interactionRow = '.explorer-wire-row[data-wire-kind="interaction"][data-wire-source="try-button"][data-wire-target="status"]';
    const wireHit = 'path.interaction-wire-hit[data-interaction-source-id="try-button"][data-interaction-target-id="status"][data-interaction-action-index="0"]';
    await page.waitForSelector(interactionRow);
    const before = structuredClone(workbench.get());
    const beforeActionPosts = resource.actionPostCount;
    await page.click(`${interactionRow} .explorer-wire-select`);
    await page.waitForFunction(() => !(document.getElementById("interaction-editor") as HTMLElement)?.hidden);
    expect(await visiblePopoverCount(page)).toBeLessThanOrEqual(1);
    await page.click("#interaction-cancel");
    await page.waitForFunction(() => (document.getElementById("interaction-editor") as HTMLElement)?.hidden === true);

    await page.click(`${interactionRow} .explorer-wire-visibility`);
    await page.waitForFunction((selector) => document.querySelectorAll(selector).length === 0, {}, wireHit);
    expect(await page.$(interactionRow)).not.toBeNull();
    expect(await page.$eval(`${interactionRow} .explorer-wire-visibility`, (element) => (element as HTMLButtonElement).getAttribute("aria-pressed"))).toBe("false");
    expect(workbench.get()).toEqual(before);
    expect(resource.actionPostCount).toBe(beforeActionPosts);

    await page.click(`${interactionRow} .explorer-wire-select`);
    await page.waitForFunction(() => !(document.getElementById("interaction-editor") as HTMLElement)?.hidden);
    expect(await page.$eval("#interaction-target", (element) => (element as HTMLSelectElement).value)).toBe("status");
    await page.click("#interaction-cancel");

    await page.click(`${interactionRow} .explorer-wire-visibility`);
    await page.waitForFunction((selector) => document.querySelectorAll(selector).length === 1, {}, wireHit);
    expect(await page.$eval(`${interactionRow} .explorer-wire-visibility`, (element) => (element as HTMLButtonElement).getAttribute("aria-pressed"))).toBe("true");
    expect(workbench.get()).toEqual(before);
    expect(resource.actionPostCount).toBe(beforeActionPosts);
    expect(pageErrors).toEqual([]);
  }, 30_000);
});
