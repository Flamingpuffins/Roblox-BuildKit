import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import puppeteer, { type Browser } from "puppeteer";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const viewer = new URL("../viewer/", import.meta.url);
const source = readFileSync(new URL("stage.html", viewer), "utf8");
const remoteModules = new Map<string, Promise<string>>();
const scene = { coverage: "complete", dumped: 1, totalParts: 1, parts: [{ name: "First", class: "Part", shape: "Block", pos: [0, 0, 0], size: [1, 1, 1] }] };
const nextScene = { ...scene, dumped: 2, totalParts: 2, parts: [...scene.parts, { name: "Second", class: "Part", shape: "Block", pos: [2, 0, 0], size: [1, 1, 1] }] };
const hooks = `
window.__mirrorOptionsTest = {
  input(value) { mirrorMaxPartsInput.value = String(value); mirrorMaxPartsInput.dispatchEvent(new Event("input", { bubbles: true })); },
  change() { mirrorMaxPartsInput.dispatchEvent(new Event("change", { bubbles: true })); },
  state() { return { value: mirrorMaxPartsInput.value, output: mirrorMaxPartsValue.textContent, disabled: mirrorMaxPartsInput.disabled, status: document.getElementById("status").textContent, options: mirrorOptionsState.textContent }; },
  sync(dump) { const before = group; es.dispatchEvent(new MessageEvent("mirror-sync", { data: JSON.stringify(dump) })); return { replaced: group !== before, parts: stageDump.parts.length, hud: hudtext.textContent }; },
  warning(message) { es.dispatchEvent(new MessageEvent('mirror-warning', {data:JSON.stringify({message})})); },
};
`;

let browser: Browser;
beforeAll(async () => { browser = await puppeteer.launch({ headless: true, args: ["--enable-unsafe-swiftshader"] }); }, 30_000);
afterAll(async () => { await browser?.close(); });

describe("Mirror options (real browser, mocked private transport)", () => {
  it("loads authoritative options, writes only on change, handles ack/failure, and reloads on mirror-sync", async () => {
    const page = await browser.newPage();
    const posts: unknown[] = [];
    const errors: string[] = [];
    let getCount = 0;
    let oldEndpoint = true;
    let authoritativeMaxParts = 1200;
    let authoritativeEnabled = false;
    let failNextPost = false;
    let releasePost: (() => void) | undefined;
    page.on("pageerror", error => errors.push(String(error)));
    await page.evaluateOnNewDocument(() => {
      localStorage.setItem("buildkit-mirror-max-parts", "999");
      (window as any).EventSource = class extends EventTarget { close() {} };
    });
    await page.setRequestInterception(true);
    page.on("request", request => { void (async () => {
      const url = new URL(request.url());
      if (url.hostname === "unpkg.com") {
        if (!remoteModules.has(url.href)) remoteModules.set(url.href, fetch(url.href).then(async response => response.text()));
        await request.respond({ status: 200, contentType: "text/javascript", headers: { "access-control-allow-origin": "*" }, body: await remoteModules.get(url.href) });
        return;
      }
      if (url.hostname !== "stage.test") return request.abort();
      if (url.pathname === "/mirror-warnings.js") return request.respond({status:200,contentType:"text/javascript",body:readFileSync(new URL("mirror-warnings.js",viewer),"utf8")});
      if (url.pathname === "/library-card.js") return request.respond({ status: 200, contentType: "text/javascript", body: readFileSync(new URL("library-card.js", viewer), "utf8") });
      if (url.pathname === "/stage.html") return request.respond({ status: 200, contentType: "text/html", body: source.replace("</script>\n</body>", `${hooks}</script>\n</body>`).replace("</script>\r\n</body>", `${hooks}</script>\r\n</body>`) });
      if (["viewport.js", "video-options.js", "terrain.js", "terrain-data.js", "terrain-stream.js", "terrain-stream-data.js", "material-assets.js", "material-textures.js", "roblox-environment.js", "avatar-model.js", "avatar-joint-edit.js", "transform-gizmo.js", "stage-avatar.js", "shared.js", "library-preview.js", "stage-delete.js", "stage-bulk-detach.js", "stage-lock.js", "stage-commit.js", "seam-qa.js", "panel-layout.js", "workbench-nav.js", "color-wheel.js", "npc-behavior.js", "mesh-import.js", "script-tools.js"].some(name => url.pathname === `/${name}`)) {
        return request.respond({ status: 200, contentType: "text/javascript", body: readFileSync(new URL(url.pathname.slice(1), viewer), "utf8") });
      }
      if (["panel-layout.css", "toolbar.css", "color-wheel.css", "npc-behavior.css", "script-tools.css"].some(name => url.pathname === `/${name}`)) {
        return request.respond({ status: 200, contentType: "text/css", body: readFileSync(new URL(url.pathname.slice(1), viewer), "utf8") });
      }
      if (url.pathname === "/scene.json") return request.respond({ status: 200, contentType: "application/json", body: JSON.stringify(scene) });
      // This UI fixture has no image assets; never serve its JSON fallback as DDS.
      if (/^\/(?:asset\/|react\/content\/|mirror\/texture\/)/.test(url.pathname)) return request.respond({status:404,body:'Texture unavailable in fixture'});
      if (url.pathname === "/mirror/options") {
        if (request.method() === "POST") {
          posts.push(JSON.parse(request.postData() || "{}"));
          await new Promise<void>(resolve => { releasePost = resolve; });
          if (failNextPost) {
            authoritativeMaxParts = 6000;
            authoritativeEnabled = false;
            failNextPost = false;
            return request.respond({ status: 409, contentType: "application/json", body: JSON.stringify({ ok: false, error: "stale plugin; restart Studio" }) });
          }
          const body = JSON.parse(request.postData() || "{}");
          authoritativeMaxParts = body.maxParts;
          authoritativeEnabled = true;
          return request.respond({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true, maxParts: authoritativeMaxParts, minParts: 1, maxPartsLimit: 20000, enabled: true, intervalMs: 1500, scope: { target: "workspace", lod: "parts" } }) });
        }
        getCount += 1;
        if (oldEndpoint) return request.respond({ status: 404, contentType: "text/html", body: "<!DOCTYPE html><h1>Not found</h1>" });
        return request.respond({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true, maxParts: authoritativeMaxParts, minParts: 1, maxPartsLimit: 20000, enabled: authoritativeEnabled, intervalMs: 1500, scope: { target: "workspace", lod: "parts" } }) });
      }
      return request.respond({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true, generations: [], history: [], presets: [], categories: [] }) });
    })().catch(async error => { errors.push(String(error)); try { await request.abort(); } catch {} }); });
    try {
      await page.goto("http://stage.test/stage.html?mirror=1&session=mirror-options-test");
      await page.waitForFunction(() => Boolean((window as any).__mirrorOptionsTest));
      await page.waitForFunction(() => (window as any).__mirrorOptionsTest.state().output === "Unavailable");
      expect(await page.evaluate(() => (window as any).__mirrorOptionsTest.state())).toMatchObject({ disabled: true, output: "Unavailable" });
      expect(await page.$eval("#mirror-options-state", el => el.textContent)).toContain("Restart BuildKit server to load Mirror options");
      expect(await page.$eval("#mirror-options-state", el => el.textContent)).not.toContain("Unexpected token");
      oldEndpoint = false;
      await page.click("#options-button");
      await page.waitForFunction(() => (document.getElementById("mirror-max-parts") as HTMLInputElement)?.value === "1200");
      expect(getCount).toBeGreaterThan(0);
      const initialGets = getCount;
      await page.click("#options-button");
      await page.click("#options-button");
      await page.waitForFunction(count => (window as any).__mirrorOptionsTest && document.getElementById("options-popout")?.hidden === false, initialGets);
      expect(getCount).toBeGreaterThan(initialGets);
      expect(await page.$eval("#options-csg", element => (element as HTMLElement).hidden)).toBe(true);
      expect(await page.$eval("#options-mirror", element => (element as HTMLElement).hidden)).toBe(false);
      expect(await page.$eval("#delete", element => (element as HTMLElement).hidden)).toBe(true);
      expect(await page.$eval("#mirror-max-parts", element => (element as HTMLInputElement).getAttribute("aria-describedby"))).toContain("mirror-max-parts-help");
      for (const width of [1280, 360]) {
        await page.setViewport({ width, height: 800 });
        const bounds = await page.evaluate(() => {
          const range = document.getElementById("mirror-max-parts")!;
          const section = document.getElementById("options-mirror")!;
          const popup = document.getElementById("options-popout")!;
          const style = getComputedStyle(range);
          return { right: range.getBoundingClientRect().right, sectionRight: section.getBoundingClientRect().right,
            scroll: popup.scrollWidth, client: popup.clientWidth, sizing: style.boxSizing, padding: style.padding, margin: style.margin };
        });
        expect(bounds.right, JSON.stringify(bounds)).toBeLessThanOrEqual(bounds.sectionRight);
        expect(bounds.scroll, JSON.stringify(bounds)).toBeLessThanOrEqual(bounds.client);
        console.log("Mirror options bounds", width, bounds);
      }
      await page.screenshot({ path: join(tmpdir(), "buildkit-mirror-options.png") });
      console.log("Mirror options screenshot", join(tmpdir(), "buildkit-mirror-options.png"));

      await page.evaluate(() => (window as any).__mirrorOptionsTest.input(5000));
      expect(posts).toEqual([]);
      await page.evaluate(() => (window as any).__mirrorOptionsTest.change());
      await page.waitForFunction(() => (window as any).__mirrorOptionsTest.state().disabled === true);
      expect(posts).toEqual([{ maxParts: 5000 }]);
      releasePost?.();
      releasePost = undefined;
      await page.waitForFunction(() => (window as any).__mirrorOptionsTest.state().value === "5000");
      expect((await page.evaluate(() => (window as any).__mirrorOptionsTest.state())).status).toContain("set to 5000");

      failNextPost = true;
      await page.evaluate(() => (window as any).__mirrorOptionsTest.input(6000));
      await page.evaluate(() => (window as any).__mirrorOptionsTest.change());
      await page.waitForFunction(() => (window as any).__mirrorOptionsTest.state().disabled === true);
      expect(posts).toHaveLength(2);
      releasePost?.();
      releasePost = undefined;
      await page.waitForFunction(() => {
        const state = (window as any).__mirrorOptionsTest.state();
        return state.value === "6000" && state.disabled === false;
      });
      const failed = await page.evaluate(() => (window as any).__mirrorOptionsTest.state());
      expect(failed.status).toContain("restart Studio");
      expect(failed.options).toContain("Autosync paused");

      const sync = await page.evaluate(dump => (window as any).__mirrorOptionsTest.sync(dump), nextScene);
      expect(sync).toMatchObject({ replaced: true, parts: 2 });
      expect(sync.hud).toContain("2/2 parts");
      await page.evaluate(dump => (window as any).__mirrorOptionsTest.sync(dump), {...nextScene, truncated:true, coverage:'truncated', totalParts:21311, scope:{maxParts:20000}});
      expect(await page.$eval('#mirror-limit-warning', element => element.textContent)).toContain('21,309 omitted');
      await page.evaluate(() => (window as any).__mirrorOptionsTest.warning('Mirror upload exceeded the 64 MiB limit.'));
      expect(await page.$eval('#mirror-limit-warning', element => element.textContent)).toContain('64 MiB');
      await page.setViewport({width:360,height:800});
      const warningBounds = await page.$eval('#mirror-limit-warning', element => { const r=element.getBoundingClientRect();return {left:r.left,right:r.right}; });
      expect(warningBounds.left).toBeGreaterThanOrEqual(0);
      expect(warningBounds.right).toBeLessThanOrEqual(360);
      await page.screenshot({path:join(tmpdir(),'buildkit-mirror-warning.png')});
      await page.evaluate(dump => (window as any).__mirrorOptionsTest.sync(dump), nextScene);
      expect(await page.$eval('#mirror-limit-warning', element => (element as HTMLElement).hidden)).toBe(false);
      await page.evaluate(() => (window as any).__mirrorOptionsTest.warning(null));
      expect(await page.$eval('#mirror-limit-warning', element => (element as HTMLElement).hidden)).toBe(true);
      expect(errors).toEqual([]);
    } finally { await page.close(); }
  }, 30_000);
});
