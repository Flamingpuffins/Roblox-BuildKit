import assert from "node:assert/strict";
import puppeteer from "puppeteer";

const baseUrl = process.env.BUILDKIT_VIEWER_URL || "http://127.0.0.1:8642/";
const browser = await puppeteer.launch({ headless: true, args: ["--no-sandbox", "--use-angle=swiftshader"] });
try {
  const page = await browser.newPage();
  await page.goto(new URL("animation.html", baseUrl).href, { waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => globalThis.__buildkitAnimation?.getAvatarPreview().ready, { timeout: 120000 });
  const result = await page.evaluate(async () => {
    const { createViewport } = await import("./viewport.js");
    const container = document.createElement("div");
    Object.assign(container.style, { position: "fixed", width: "320px", height: "200px" }); document.body.append(container);
    const view = createViewport({ container, studio: true });
    let frames = 0; view.onFrame(() => frames++);
    const settle = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    await settle();
    const capture = view.capture({ width: 128, height: 96 });
    const restored = [view.renderer.domElement.width, view.renderer.domElement.height];
    let invalidRejected = false;
    try { view.capture({ width: NaN }); } catch { invalidRejected = true; }
    container.style.width = "240px"; await settle(); await settle();
    const resized = [view.renderer.domElement.width, view.renderer.domElement.height];
    view.dispose(); view.dispose(); const stopped = frames; await settle();
    const disposed = frames === stopped && !container.querySelector("canvas"); container.remove();
    const model = __buildkitAnimation.getModel(); let meshes = 0, localBuffers = true, standardMaterials = true;
    model.object.traverse(node => {
      if (!node.isMesh) return; meshes++;
      localBuffers &&= node.geometry.attributes.position.array instanceof Float32Array;
      standardMaterials &&= [].concat(node.material).every(material => material.isMeshStandardMaterial);
    });
    return { capture: [capture.width, capture.height], restored, resized, invalidRejected, disposed, frames, meshes, localBuffers, standardMaterials };
  });
  assert.deepEqual(result.capture, [128, 96]); assert.deepEqual(result.restored, [320, 200]); assert.deepEqual(result.resized, [240, 200]);
  assert.ok(result.invalidRejected && result.disposed && result.frames > 0);
  assert.ok(result.meshes >= 15 && result.localBuffers && result.standardMaterials);
  await page.goto(new URL("avatar.html?capture=1", baseUrl).href, { waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => Boolean(window.__buildkitAvatarReady), { timeout: 120000 });
  const avatarCapture = await page.evaluate(async () => {
    const capture = await window.__buildkitAvatarCapture({ width: 320, height: 320 });
    return { width: capture.width, height: capture.height, viewport: capture.projection.viewport, shared: Boolean(document.querySelector('#viewport canvas[data-renderer="buildkit"]')) };
  });
  assert.ok(avatarCapture.shared && avatarCapture.width > 10 && avatarCapture.height > 10);
  assert.deepEqual(avatarCapture.viewport, { width: 320, height: 320 });
  console.log(JSON.stringify({ ...result, avatarCapture }));
} finally { await browser.close(); }
