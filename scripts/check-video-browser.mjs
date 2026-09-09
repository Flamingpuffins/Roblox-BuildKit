import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import puppeteer from "puppeteer";
import { captureViewportVideo, formatVideo } from "../dist/video-render.js";

const run = promisify(execFile), output = path.resolve("output/playwright/video-capture"), base = process.env.BUILDKIT_VIEWER_URL || "http://127.0.0.1:8642/";
await mkdir(output, { recursive: true });
const browser = await puppeteer.launch({ headless: true, args: ["--use-angle=swiftshader"] });
try {
  const page = await browser.newPage(); await page.setViewport({ width: 1100, height: 800 });
  await page.goto(new URL("vfx.html", base).href, { waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => globalThis.__buildkitVfx?.ready, { timeout: 120000 });
  console.log("VFX ready");
  const checks = await page.evaluate(async () => {
    const vfx = __buildkitVfx, view = vfx.getView(); vfx.seek(1.7);
    const before = { time: vfx.getPreviewTime(), width: view.renderer.domElement.width, height: view.renderer.domElement.height, camera: view.camera.position.toArray(), grid: view.grid.visible };
    const a = [], b = [], settings = { width: 160, height: 90, start: 1.2, duration: .3, fps: 10 };
    let ticks = 0; const off = view.onFrame(() => ticks++);
    await view.captureFrames(settings, async frame => { a.push(frame); await new Promise(resolve => setTimeout(resolve, 20)); });
    const paused = ticks === 0; off();
    await view.captureFrames(settings, frame => b.push(frame));
    let rejected = false; try { await view.captureFrames(settings, () => { throw Error("test sink failure"); }); } catch (error) { rejected = error.message === "test sink failure"; }
    let concurrent = false;
    await view.captureFrames({ ...settings, duration: .1 }, async () => { try { await view.captureFrames(settings, () => {}); } catch (error) { concurrent = /already running/.test(error.message); } });
    const abort = new AbortController(); abort.abort(); let cancelled = false;
    try { await view.captureFrames({ ...settings, signal: abort.signal }, () => {}); } catch (error) { cancelled = /cancelled/.test(error.message); }
    const after = { time: vfx.getPreviewTime(), width: view.renderer.domElement.width, height: view.renderer.domElement.height, camera: view.camera.position.toArray(), grid: view.grid.visible };
    return { before, after, paused, rejected, concurrent, cancelled, exactTimes: a.map(f => f.time), repeatable: a.every((f, i) => f.dataUrl === b[i].dataUrl), moving: a[0].dataUrl !== a[2].dataUrl };
  });
  assert.deepEqual(checks.before, checks.after); assert.deepEqual(checks.exactTimes, [1.2, 1.3, 1.4]);
  for (const key of ["paused", "rejected", "concurrent", "cancelled", "repeatable", "moving"]) assert.equal(checks[key], true, key);
  console.log("Determinism, cancellation, failure recovery and state restoration passed");
  const mp4 = await captureViewportVideo(page, { width: 320, height: 180, start: 1, duration: 1, fps: 12 }, { root: output });
  const gif = await formatVideo(mp4.video, { width: 180, height: 320, format: "gif", fps: 10, fit: "contain" }, { root: output });
  const webm = await formatVideo(mp4.video, { width: 180, height: 180, format: "webm", fps: 12, fit: "cover" }, { root: output });
  async function probe(file) { const { stdout } = await run("ffprobe", ["-v", "error", "-count_frames", "-show_entries", "stream=width,height,nb_read_frames,codec_name:format=duration", "-of", "json", file], { windowsHide: true }); return JSON.parse(stdout); }
  const probes = await Promise.all([mp4, gif, webm].map(result => probe(result.video)));
  for (const [i, width, height, codec, frames] of [[0, 320, 180, "h264", 12], [1, 180, 320, "gif", 10], [2, 180, 180, "vp9", 12]]) {
    const stream = probes[i].streams[0]; assert.equal(stream.width, width); assert.equal(stream.height, height); assert.equal(stream.codec_name, codec); assert.equal(Number(stream.nb_read_frames), frames); assert.ok(Math.abs(Number(probes[i].format.duration) - 1) <= .11);
  }
  await assert.rejects(captureViewportVideo(page, { width: 160, height: 90, duration: .1, fps: 10 }, { root: output, ffmpeg: "buildkit-missing-ffmpeg-test" }));
  assert.equal(await page.evaluate(() => __buildkitVfx.getPreviewTime()), 1.7);
  assert.equal(await page.$("#capture-video"), null, "capture is model-only, not editor UI");
  await page.goto(new URL("animation.html", base).href, { waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => !!globalThis.__buildkitAnimation, { timeout: 120000 });
  assert.equal(await page.$("#capture-video"), null, "animation capture is model-only");
  await page.evaluate(async () => {
    const { toAnimationProject } = await import("./animation-project.js"), { createVfxLayer, validateVfxProject } = await import("./vfx-model.js");
    const project = toAnimationProject(); project.duration = 2;
    const layer = createVfxLayer("shape"); layer.effect.shape = "sphere"; layer.effect.texture = ""; layer.effect.dimensions = [.5, .5, .5];
    project.vfx = [{ id: "orb", name: "Hand orb", time: .5, enabled: true, actorId: project.actors[0].id, joint: "RightHand", follow: true, position: [0, 0, 0], rotation: [0, 0, 0], scale: 1, effect: validateVfxProject({ version: 2, duration: 1, layers: [layer] }) }];
    __buildkitAnimation.setDocument(project);
  });
  await page.waitForFunction(() => __buildkitAnimation.getActorPreviews().every(a => a.ready || a.error), { timeout: 120000 });
  const animationBefore = await page.evaluate(() => { __buildkitAnimation.renderAt(.25); return { time: __buildkitAnimation.getTime(), playing: __buildkitAnimation.getPlaying(), doc: JSON.stringify(__buildkitAnimation.getDocument()) }; });
  const animation = await captureViewportVideo(page, { width: 320, height: 180, duration: 2, fps: 12 }, { root: output });
  const animationAfter = await page.evaluate(() => ({ time: __buildkitAnimation.getTime(), playing: __buildkitAnimation.getPlaying(), doc: JSON.stringify(__buildkitAnimation.getDocument()) }));
  assert.deepEqual(animationAfter, animationBefore); assert.equal(Number((await probe(animation.video)).streams[0].nb_read_frames), 24);
  console.log("Animation with attached VFX captured and editor restored");
  await writeFile(path.join(output, "checks.json"), JSON.stringify({ checks, probes, mp4, gif, webm, animation }, null, 2));
  console.log(JSON.stringify({ passed: true, checks, videos: [mp4.video, gif.video, webm.video, animation.video], probes }));
} finally { await browser.close(); }
