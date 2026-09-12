import { mkdir } from "node:fs/promises";
import path from "node:path";
import puppeteer from "puppeteer";

const baseUrl = process.env.BUILDKIT_VIEWER_URL || "http://127.0.0.1:8642/";
const outputDir = path.resolve("output", "playwright");
await mkdir(outputDir, { recursive: true });
const browser = await puppeteer.launch({ headless: true, args: ["--no-sandbox", "--disable-dev-shm-usage", "--use-angle=swiftshader"] });

function byteDifference(before, after) {
  const length = Math.max(before.length, after.length);
  let different = Math.abs(before.length - after.length);
  for (let index = 0; index < Math.min(before.length, after.length); index += 17) if (before[index] !== after[index]) different++;
  return length ? different / length : 0;
}

async function runViewport(width, height, label) {
  const page = await browser.newPage();
  page.on("dialog", dialog => dialog.accept());
  try {
    await page.setRequestInterception(true);
    page.on("request", request => { if (new URL(request.url()).pathname === "/animation/saved") void request.respond({ status: 200, contentType: "application/json", body: '{"ok":true,"document":null}' }); else void request.continue(); });
    await page.evaluateOnNewDocument(() => localStorage.setItem("buildkit.avatar.last.v1", JSON.stringify({ rigType: "R15", assets: [{ id: 9683332649, typeId: 11, name: "Black classic shirt" }] })));
    await page.setViewport({ width, height });
    await page.goto(new URL("animation.html", baseUrl).href, { waitUntil: "domcontentloaded", timeout: 30_000 });
    await page.waitForFunction(() => Boolean(globalThis.__buildkitAnimation), { timeout: 30_000 });
    await page.waitForFunction(() => globalThis.__buildkitAnimation.getAvatarPreview().ready, { timeout: 120_000 });

    const before = await page.evaluate(() => {
      const frame = document.querySelector('#viewport canvas[data-renderer="buildkit"]');
      const box = frame.getBoundingClientRect();
      return {
        preview: globalThis.__buildkitAnimation.getAvatarPreview(),
        pixelReady: Boolean(frame && globalThis.__buildkitAnimation.getModel()),
        outfit: globalThis.__buildkitAnimation.getDocument().actors[0].outfit,
        orientation: globalThis.__buildkitAnimation.getJointRotation("RightUpperArm"),
        frame: { left: box.left, top: box.top, right: box.right, bottom: box.bottom },
        overflow: { width: document.documentElement.scrollWidth, height: document.documentElement.scrollHeight },
      };
    });
    if (!before.pixelReady || before.preview.mappedJoints.RightUpperArm !== "RightShoulder") throw new Error(`${label}: avatar mapping/readiness failed: ${JSON.stringify(before)}`);
    if (!before.outfit?.assets?.some(asset => asset.id === 9683332649)) throw new Error(`${label}: current outfit was not preserved`);
    if (before.frame.left < -1 || before.frame.top < -1 || before.frame.right > width + 1 || before.frame.bottom > height + 1) throw new Error(`${label}: preview iframe escaped viewport: ${JSON.stringify(before.frame)}`);
    if (before.overflow.width > width + 1 || before.overflow.height > height + 1) throw new Error(`${label}: page overflow: ${JSON.stringify(before.overflow)}`);

    const iframe = await page.$('#viewport canvas[data-renderer="buildkit"]');
    const beforePixels = await iframe.screenshot({ encoding: "binary" });
    await page.$eval("#playhead", (input) => { input.value = "0.8"; input.dispatchEvent(new Event("input", { bubbles: true })); });
    await page.waitForFunction((previous) => {
      return globalThis.__buildkitAnimation.getJointRotation("RightUpperArm").some((value, index) => Math.abs(value - previous[index]) > 0.01);
    }, { timeout: 30_000 }, before.orientation);
    await new Promise((resolve) => setTimeout(resolve, 120));
    const after = await page.evaluate(() => {
      return { orientation: globalThis.__buildkitAnimation.getJointRotation("RightUpperArm"), status: document.getElementById("status")?.textContent };
    });
    const afterPixels = await iframe.screenshot({ encoding: "binary" });
    const visualDifference = byteDifference(beforePixels, afterPixels);
    if (visualDifference < 0.01) throw new Error(`${label}: dressed avatar pixels did not change (${visualDifference})`);
    const screenshot = path.join(outputDir, `animation-dressed-avatar-proof-${label}.png`);
    await page.screenshot({ path: screenshot });
    await page.evaluate(() => { [...document.querySelectorAll('.dock-tab')].find(tab => tab.textContent === 'Authoring')?.click(); document.getElementById('rig').closest('details').open = true; });
    await page.select("#rig", "R6");
    await page.waitForFunction(() => globalThis.__buildkitAnimation.getAvatarPreview().ready, { timeout: 120_000 });
    const r6 = await page.evaluate(() => ({ rig: __buildkitAnimation.getDocument().actors[0].rig, joints: __buildkitAnimation.getModel().joints.length, error: __buildkitAnimation.getAvatarPreview().error }));
    if (r6.rig !== "R6" || r6.joints !== 6 || r6.error) throw new Error(`${label}: R6 migration failed: ${JSON.stringify(r6)}`);
    const converted = await page.evaluate(() => __buildkitAnimation.getDocument());
    if (!converted.actors[0].tracks['Right Arm']?.length) throw Error('R6 conversion cleared the animation');
    await page.select('#rig','R15');
    await page.waitForFunction(() => __buildkitAnimation.getAvatarPreview().ready && __buildkitAnimation.getDocument().actors[0].rig === 'R15', {timeout:120000});
    await page.evaluate(() => [...document.querySelectorAll('.dock-tab')].find(tab => tab.textContent === 'Explorer')?.click());
    await page.click('[data-select-avatar]');
    const highlighted = await page.evaluate(() => {
      const {scene} = __buildkitAnimation.getViewport();
      return {count:scene.children.filter(mesh => mesh.material?.opacity === .24 && mesh.visible).length,
        selected:document.querySelector('[data-select-avatar]').getAttribute('aria-pressed'),
        cards:document.querySelectorAll('#animation-explorer .panel-section').length,
        keys:__buildkitAnimation.getDocument().actors[0].tracks.RightUpperArm.length};
    });
    if (highlighted.count < 6 || highlighted.selected !== 'true' || highlighted.cards || !highlighted.keys) throw Error('Whole-avatar highlight / flat explorer / R15 roundtrip failed: '+JSON.stringify(highlighted));
    await page.screenshot({path:path.join(outputDir, 'animation-whole-avatar-'+label+'.png')});
    return { label, width, height, before, after, visualDifference, screenshot, r6 };
  } finally {
    await page.close();
  }
}

try {
  const desktop = await runViewport(1280, 900, "desktop");
  const narrow = await runViewport(420, 760, "narrow");
  console.log(JSON.stringify({ baseUrl, desktop, narrow }));
} finally {
  await browser.close();
}
