import { readFileSync } from "node:fs";
import puppeteer, { type Browser, type Page } from "puppeteer";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { detachRequestForNames, generatorNamesForSelection } from "../viewer/stage-bulk-detach.js";

const viewer = new URL("../viewer/", import.meta.url);
const stage = readFileSync(new URL("stage.html", viewer), "utf8");
const remoteModules = new Map<string, Promise<string>>();
const pageErrors: string[] = [];

const prop = (id: string, parts: unknown[]) => ({ action: "build", args: { kind: "prop", id, name: id, center: [0, 0, 0], parts } });
const keep = prop("keep-op", [{ id: "keep-part", name: "Keep", shape: "box", size: [1, 1, 1] }]);
const trees = prop("trees-op", [
  { id: "tree-a", name: "Tree A", shape: "box", size: [1, 1, 1] },
  { id: "tree-b", name: "Tree B", shape: "box", pos: [2, 0, 0], size: [1, 1, 1] },
]);
const house = prop("house-op", [{ id: "house-part", name: "House", shape: "box", size: [2, 2, 2] }]);
const manual = prop("manual-op", [{ id: "manual-part", name: "Manual", shape: "box", pos: [4, 0, 0], size: [1, 1, 1] }]);
const generations = [
  { name: "keep.js", enabled: true, ops: [keep] },
  { name: "trees.js", enabled: true, ops: [trees] },
  { name: "house.js", enabled: true, ops: [house] },
];
const initialSnapshot = { ops: [keep, trees, house, manual], generations, revision: 1, instance: "bulk-instance" };
const detachedSnapshot = {
  ops: [keep, manual, trees, house],
  generations: [
    { name: "keep.js", enabled: true, ops: [keep] },
    { name: "trees.js", enabled: false, ops: [trees] },
    { name: "house.js", enabled: false, ops: [house] },
  ],
  revision: 2,
  instance: "bulk-instance",
};
const deletedTreeSnapshot = {
  ...detachedSnapshot,
  ops: [keep, manual, prop("trees-op", [trees.args.parts[1]]) , house],
  revision: 3,
};
const hooks = `
window.__bulkTest = {
  sync(snapshot) { return applyStageSync(snapshot); },
  select(refs) {
    const objects = refs.flatMap(({ opIndex, partIndex }) => stageExplorerObjects(opIndex, partIndex));
    setSelection(objects, objects[0]);
  },
  clear() { setSelection([]); },
  clickDetach() { document.getElementById("detach").click(); },
  selected() { return selectedObjects.map(({ opIndex, partIndex }) => ({ opIndex, partIndex })); },
  mirror() { return mirrorMode; },
};
`;
let browser: Browser;

beforeAll(async () => { browser = await puppeteer.launch({ headless: true, args: ["--enable-unsafe-swiftshader"] }); }, 30_000);
afterAll(async () => { await browser?.close(); });

async function open(responseSnapshot = detachedSnapshot, mirror = false) {
  const page = await browser.newPage();
  const writes: { path: string; body: unknown }[] = [];
  const errors: string[] = [];
  page.on("pageerror", (error) => { errors.push(String(error)); pageErrors.push(String(error)); });
  await page.evaluateOnNewDocument(() => {
    (window as any).EventSource = class extends EventTarget { close() {} };
  });
  await page.setRequestInterception(true);
  page.on("request", (request) => { void (async () => {
    const url = new URL(request.url());
    if (url.hostname === "unpkg.com") {
      if (!remoteModules.has(url.href)) remoteModules.set(url.href, fetch(url.href).then(async response => {
        if (!response.ok) throw new Error(`Module fetch ${response.status}: ${url.href}`);
        return response.text();
      }));
      await request.respond({ status: 200, contentType: "text/javascript", headers: { "access-control-allow-origin": "*" }, body: await remoteModules.get(url.href) });
      return;
    }
    if (url.hostname !== "stage.test") { await request.abort(); return; }
    if (url.pathname === "/library-card.js") return request.respond({ status: 200, contentType: "text/javascript", body: readFileSync(new URL("library-card.js", viewer), "utf8") });
    const path = url.pathname;
    if (path === "/stage.html") {
      const body = stage.replace("</script>\n</body>", `${hooks}</script>\n</body>`).replace("</script>\r\n</body>", `${hooks}</script>\r\n</body>`);
      await request.respond({ status: 200, contentType: "text/html", body });
    } else if (["mirror-warnings.js", "viewport.js", "video-options.js", "terrain.js", "terrain-data.js", "terrain-stream.js", "terrain-stream-data.js", "material-assets.js", "material-textures.js", "roblox-environment.js", "avatar-model.js", "avatar-joint-edit.js", "transform-gizmo.js", "stage-avatar.js", "shared.js", "library-preview.js", "stage-delete.js", "stage-bulk-detach.js", "stage-lock.js", "stage-commit.js", "seam-qa.js", "panel-layout.js", "workbench-nav.js", "color-wheel.js", "npc-behavior.js", "mesh-import.js", "script-tools.js"].some(name => path === `/${name}`)) {
      await request.respond({ status: 200, contentType: "text/javascript", body: readFileSync(new URL(path.slice(1), viewer), "utf8") });
    } else if (["panel-layout.css", "toolbar.css", "color-wheel.css", "npc-behavior.css", "script-tools.css"].some(name => path === `/${name}`)) {
      await request.respond({ status: 200, contentType: "text/css", body: readFileSync(new URL(path.slice(1), viewer), "utf8") });
    } else if (path === "/generations") {
      await request.respond({ status: 200, contentType: "application/json", body: JSON.stringify({ generations, recent: [] }) });
    } else if (request.method() === "POST") {
      writes.push({ path, body: JSON.parse(request.postData() || "{}") });
      await request.respond({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true, ops: 3, snapshot: responseSnapshot, history: [] }) });
    } else {
      await request.respond({ status: 200, contentType: "application/json", body: JSON.stringify({ history: [], index: 0 }) });
    }
  })().catch(async error => { errors.push(String(error)); pageErrors.push(String(error)); try { await request.abort(); } catch {} }); });
  await page.goto(`http://stage.test/stage.html?session=bulk-test${mirror ? "&mirror=1" : ""}`);
  await page.waitForFunction(() => Boolean((window as any).__bulkTest), { timeout: 30_000 });
  return { page, writes, errors };
}

describe("Stage bulk detach", () => {
  const ownerForOp = (opIndex: number) => ({ 0: "trees.js", 1: "trees.js", 2: "house.js" }[opIndex]);

  it("deduplicates overlapping part, group, and generator selections into one batch", () => {
    const names = generatorNamesForSelection([
      { opIndex: 0, partIndex: 1 },
      { opIndex: 1, partIndex: -1 },
      { opIndex: 2, partIndex: 0 },
      { opIndex: 0, partIndex: -1 },
    ], ownerForOp);

    expect(names).toEqual(["trees.js", "house.js"]);
    expect(detachRequestForNames(names)).toEqual({ names: ["trees.js", "house.js"] });
  });

  it("keeps the existing single-generator request shape", () => {
    expect(detachRequestForNames(generatorNamesForSelection([{ opIndex: 0, partIndex: -1 }], ownerForOp)))
      .toEqual({ name: "trees.js" });
  });

  it("makes no request for no selection and wires one snapshot-backed detach action", () => {
    expect(generatorNamesForSelection([], ownerForOp)).toEqual([]);
    expect(detachRequestForNames([])).toBeNull();
    expect(stage).toMatch(/postStage\("\/stage\/detach", body/);
    expect(stage).toMatch(/applyStageResponseSnapshot\(data\)/);
    expect(stage).toMatch(/const opId = typeof args\.id/);
    expect(stage).toMatch(/if \(ref\?\.opId \|\| ref\?\.partId\)/);
    expect(stage).toMatch(/if \(mirrorMode\) return;/);
    expect(stage).not.toMatch(/for \([^)]*names[^)]*postStage\("\/stage\/detach"/);
  });

  it("keeps the browser mock able to serve every Stage module import", () => {
    const browserTest = readFileSync(new URL("./stage-issues-browser.test.ts", import.meta.url), "utf8");
    expect(browserTest).toContain('"stage-bulk-detach.js"');
  });

  it("detaches overlapping generator groups once and reselects by stable IDs after index shifts", async () => {
    const { page, writes, errors } = await open();
    try {
      await page.evaluate(snapshot => (window as any).__bulkTest.sync(snapshot), initialSnapshot);
      await page.evaluate(() => (window as any).__bulkTest.select([
        { opIndex: 1, partIndex: -1 },
        { opIndex: 1, partIndex: 0 },
        { opIndex: 2, partIndex: -1 },
      ]));
      expect(await page.evaluate(() => (window as any).__bulkTest.selected())).toEqual([
        { opIndex: 1, partIndex: 0 },
        { opIndex: 1, partIndex: 1 },
        { opIndex: 2, partIndex: 0 },
      ]);
      await page.evaluate(() => (window as any).__bulkTest.clickDetach());
      await page.waitForFunction(() => JSON.stringify((window as any).__bulkTest.selected()) === JSON.stringify([
        { opIndex: 2, partIndex: 0 },
        { opIndex: 2, partIndex: 1 },
        { opIndex: 3, partIndex: 0 },
      ]));
      expect(writes).toEqual([{ path: "/stage/detach", body: { names: ["trees.js", "house.js"] } }]);
      expect(errors).toEqual([]);
    } finally { await page.close(); }
  }, 30_000);

  it("does not reselect a sibling when a selected ID disappears, and guards empty/Mirror detach", async () => {
    const deleted = await open();
    try {
      await deleted.page.evaluate(snapshot => (window as any).__bulkTest.sync(snapshot), initialSnapshot);
      await deleted.page.evaluate(() => (window as any).__bulkTest.select([{ opIndex: 1, partIndex: 0 }]));
      await deleted.page.evaluate(snapshot => (window as any).__bulkTest.sync(snapshot), deletedTreeSnapshot);
      expect(await deleted.page.evaluate(() => (window as any).__bulkTest.selected())).toEqual([]);
      expect(deleted.writes).toEqual([]);
      expect(deleted.errors).toEqual([]);
    } finally { await deleted.page.close(); }

    const empty = await open();
    try {
      await empty.page.evaluate(() => (window as any).__bulkTest.clickDetach());
      expect(empty.writes).toEqual([]);
      expect(empty.errors).toEqual([]);
    } finally { await empty.page.close(); }

    const mirror = await open(undefined, true);
    try {
      expect(await mirror.page.evaluate(() => (window as any).__bulkTest.mirror())).toBe(true);
      await mirror.page.evaluate(() => (window as any).__bulkTest.clickDetach());
      expect(mirror.writes).toEqual([]);
      expect(mirror.errors).toEqual([]);
    } finally { await mirror.page.close(); }
  }, 30_000);
});
