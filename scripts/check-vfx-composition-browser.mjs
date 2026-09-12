import assert from "node:assert/strict";
import { mkdir, readFile, mkdtemp } from "node:fs/promises";
import { createServer } from "node:http";
import path from "node:path";
import os from "node:os";
import puppeteer from "puppeteer";
import { createVfxHttpHandler, VfxLibrary } from "../dist/vfx.js";
import { validateProject } from "../viewer/animation-project.js";
import { compositionPreset } from "../viewer/vfx-model.js";
import { animationProjectFiles } from "../dist/animation-project.js";

const root = path.resolve("viewer"), output = path.resolve("output/playwright"), temp = await mkdtemp(path.join(os.tmpdir(), "buildkit-vfx-browser-"));
await mkdir(output, { recursive: true });
const library = new VfxLibrary(path.join(temp, "library.json")); await library.save({ name: "QA Impact", effect: compositionPreset() });
let savedDocument = null, exportedAnimation = null; const writes = [], failures = [];
const vfx = createVfxHttpHandler(library, async request => ({ effects: request.project?.layers.length || request.effects.length }));
const server = createServer(async (req, res) => {
  const url = new URL(req.url, "http://localhost"), json = (code, value) => { res.writeHead(code, { "content-type": "application/json" }); res.end(JSON.stringify(value)); };
  const readJson = async () => { let body = ""; for await (const chunk of req) body += chunk; return JSON.parse(body); };
  try {
    if (req.method === "POST") writes.push(url.pathname);
    if (await vfx({ method: req.method, path: url.pathname, query: url.searchParams, readJson, json })) return;
    if (url.pathname.startsWith("/avatar/")) { const response = await fetch(new URL(req.url, "http://127.0.0.1:8642")); res.writeHead(response.status, { "content-type": response.headers.get("content-type") || "application/octet-stream" }); res.end(Buffer.from(await response.arrayBuffer())); return; }
    if (url.pathname === "/animation/saved") { if (req.method === "POST") savedDocument = validateProject((await readJson()).document); json(200, { ok: true, document: savedDocument, directory: temp }); return; }
    if (url.pathname === "/animation/action") { exportedAnimation = animationProjectFiles((await readJson()).document); json(200, { ok: true, saved: { directory: temp } }); return; }
    const file = path.resolve(root, `.${decodeURIComponent(url.pathname)}`); if (path.relative(root, file).startsWith("..")) { json(403, {}); return; }
    const data = await readFile(file); res.writeHead(200, { "content-type": ({ ".html": "text/html", ".js": "text/javascript", ".css": "text/css" })[path.extname(file)] || "application/octet-stream" }); res.end(data);
  } catch (error) { json(400, { ok: false, error: error.message }); }
});
await new Promise(resolve => server.listen(0, "127.0.0.1", resolve)); const base = `http://127.0.0.1:${server.address().port}`;
const browser = await puppeteer.launch({ headless: true, args: ["--no-sandbox", "--use-angle=swiftshader"] });
try {
  const page = await browser.newPage(); page.on("pageerror", e => failures.push(e.message)); page.on("console", m => { if (m.type() === "error" && /THREE|shader|WebGLProgram/.test(m.text())) failures.push(m.text()); });
  await page.setViewport({ width: 1440, height: 1000 }); await page.goto(`${base}/vfx.html`, { waitUntil: "networkidle0" }); await page.waitForFunction(() => __buildkitVfx.ready);
  assert.equal(await page.evaluate(() => __buildkitVfx.getProject().layers.length), 14);
  await page.waitForFunction(() => __buildkitVfx.getRenderer().getRecords().filter(r => r.layer.effect.texture.startsWith("rbxasset://")).every(r => !!r.texture));
  const original = await page.evaluate(() => __buildkitVfx.getProject());
  await page.evaluate(() => __buildkitVfx.seek(1.5)); const before = await page.evaluate(() => __buildkitVfx.getParticlePositions());
  assert(before.length > 0); await page.evaluate(() => { __buildkitVfx.seek(3); __buildkitVfx.seek(1.5); }); assert.deepEqual(await page.evaluate(() => __buildkitVfx.getParticlePositions()), before);
  await page.click("#duplicate"); assert.equal(await page.evaluate(() => __buildkitVfx.getProject().layers.length), 15);
  await page.click("#undo"); assert.equal(await page.evaluate(() => __buildkitVfx.getProject().layers.length), 14);
  await page.click("#redo"); assert.equal(await page.evaluate(() => __buildkitVfx.getProject().layers.length), 15);
  await page.click("#delete-layer"); assert.equal(await page.evaluate(() => __buildkitVfx.getProject().layers.length), 14);
  await page.evaluate(original => __buildkitVfx.setProject(original), original);
  await page.evaluate(() => __buildkitVfx.setCurve("size-curve", [{ time: .2, value: 1 }, { time: 1, value: 0 }]));
  assert.equal(await page.evaluate(() => __buildkitVfx.isFormValid()), false); const count = writes.length; await page.click("#save"); assert.equal(writes.length, count);
  await page.evaluate(() => __buildkitVfx.setCurve("size-curve", Array.from({ length: 32 }, (_, i) => ({ time: i / 31, value: 1 })))); assert.equal(await page.evaluate(() => __buildkitVfx.isFormValid()), true);
  await page.evaluate(original => __buildkitVfx.setProject(original), original); await page.click("#save"); await page.waitForFunction(() => document.querySelector("#status").textContent.includes("Saved to shared"));
  assert.equal((await library.list()).find(e => e.name === "Astral discharge").effect.layers.length, 14);
  await page.click("#export"); await page.waitForFunction(() => document.querySelector("#status").textContent.startsWith("Runtime exported:"));
  await page.evaluate(() => __buildkitVfx.seek(2.8)); await page.screenshot({ path: path.join(output, "vfx-composition-editor.png") });
  const camera = await page.evaluate(() => __buildkitVfx.getCamera()); await page.click("#vfx-canvas"); await page.keyboard.down("w"); await page.waitForFunction(before => __buildkitVfx.getCamera().position.some((v, i) => Math.abs(v - before[i]) > .05), {}, camera.position); await page.keyboard.up("w"); await page.keyboard.press("Escape");
  const frozen = await page.evaluate(() => __buildkitVfx.getCamera().position); await page.focus("#name"); await page.keyboard.down("w"); await new Promise(resolve => setTimeout(resolve, 150)); await page.keyboard.up("w"); assert.deepEqual(await page.evaluate(() => __buildkitVfx.getCamera().position), frozen);
  await page.close();

  const animation = await browser.newPage(); animation.on("pageerror", e => failures.push(e.message)); await animation.setViewport({ width: 1440, height: 1000 }); await animation.goto(`${base}/animation.html`, { waitUntil: "networkidle0" });
  await animation.waitForFunction(() => !!globalThis.__buildkitAnimation); await animation.waitForFunction(() => __buildkitAnimation.getAvatarPreview().ready, { timeout: 120000 });
  await animation.evaluate(() => { const project = __buildkitAnimation.getDocument(); project.duration = 5; __buildkitAnimation.setDocument(project); __buildkitAnimation.renderAt(.5); });
  await animation.waitForFunction(() => document.querySelector("#vfx-library").options.length >= 2);
  await animation.$eval('#vfx-library', input => input.closest('details').open = true);
  const impact = (await library.list()).find(e => e.name === "QA Impact"); await animation.select("#vfx-library", impact.id); await animation.click("#vfx-add");
  assert.equal(await animation.evaluate(() => __buildkitAnimation.getDocument().vfx[0].time), .5); assert.equal(await animation.$$eval(".vfx-cue-track", rows => rows.length), 1);
  await animation.evaluate(() => __buildkitAnimation.renderAt(.49)); assert.deepEqual(await animation.evaluate(() => __buildkitAnimation.getVfxStats()), []);
  await animation.evaluate(() => __buildkitAnimation.renderAt(.7)); const stats = await animation.evaluate(() => __buildkitAnimation.getVfxStats()); assert(stats[0].particles > 0);
  await animation.evaluate(() => { __buildkitAnimation.renderAt(4); __buildkitAnimation.renderAt(.7); }); assert.deepEqual(await animation.evaluate(() => __buildkitAnimation.getVfxStats()), stats);
  await animation.$eval("#cue-frame", input => { input.value = "24"; input.dispatchEvent(new Event("change", { bubbles: true })); });
  assert.equal(await animation.evaluate(() => __buildkitAnimation.getDocument().vfx[0].time), .8);
  await animation.select("#cue-actorId", await animation.evaluate(() => __buildkitAnimation.getDocument().actors[0].id)); await animation.select("#cue-joint", "RightHand"); await animation.click("#cue-follow");
  await animation.evaluate(() => __buildkitAnimation.renderAt(1)); assert((await animation.evaluate(() => __buildkitAnimation.getVfxStats()))[0].particles > 0);
  await animation.click("#save"); await animation.waitForFunction(() => document.querySelector("#status").textContent.startsWith("Saved project:")); assert.equal(savedDocument.vfx[0].time, .8); assert.equal(savedDocument.vfx[0].joint, "RightHand");
  await animation.click("#export"); await animation.waitForFunction(() => document.querySelector("#status").textContent.startsWith("Roblox assets exported:")); assert(exportedAnimation.some(f => f.name === "VfxTimelinePlayer.luau"));
  await animation.screenshot({ path: path.join(output, "animation-vfx-cue.png") });
  await animation.click("#vfx-remove"); assert.equal(await animation.evaluate(() => __buildkitAnimation.getDocument().vfx.length), 0); await animation.click("#undo"); assert.equal(await animation.evaluate(() => __buildkitAnimation.getDocument().vfx.length), 1);
  await animation.close();

  const narrow = await browser.newPage(); narrow.on("pageerror", e => failures.push(e.message)); await narrow.setViewport({ width: 390, height: 760 }); await narrow.goto(`${base}/vfx.html`, { waitUntil: "networkidle0" }); await narrow.waitForFunction(() => __buildkitVfx.ready);
  const layout = await narrow.evaluate(() => ({ width: document.body.scrollWidth, panels: [...document.querySelectorAll(".workbench-panel")].filter(e => !e.hidden).map(e => ({ id: e.id, left: e.getBoundingClientRect().left, right: e.getBoundingClientRect().right })), viewport: document.querySelector("#viewport").getBoundingClientRect().width }));
  assert(layout.width <= 390 && layout.viewport >= 40 && layout.panels.every(p => p.left >= 0 && p.right <= 391), JSON.stringify(layout));
  const fields = await narrow.$$eval("#inspector input:not([type=checkbox]),#inspector select", inputs => inputs.filter(i => i.checkVisibility()).map(i => ({ width: i.getBoundingClientRect().width, right: i.getBoundingClientRect().right })));
  assert(fields.length > 10 && fields.every(f => f.width >= 45 && f.right <= 391), JSON.stringify(fields));
  await narrow.click("#emitter-panel .panel-close"); await narrow.$eval("#panel-menu-list", e => e.closest("details").open = true); await narrow.click('#panel-menu-list input[data-panel="emitter-panel"]'); assert.equal(await narrow.$eval("#emitter-panel", e => e.hidden), false);
  await narrow.screenshot({ path: path.join(output, "vfx-composition-narrow.png") }); await narrow.close();
  assert.deepEqual(failures, []); console.log(JSON.stringify({ passed: true, checks: "layer CRUD/history, deterministic seek, real DDS textures, curve validation/save guard, library roundtrip/export, focus-safe camera, animator library import/frame editing/attachment/scrub/save/export/undo, narrow controls", screenshots: ["vfx-composition-editor.png", "animation-vfx-cue.png", "vfx-composition-narrow.png"] }));
} finally { await browser.close(); await new Promise(resolve => server.close(resolve)); }
