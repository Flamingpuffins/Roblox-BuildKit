// Live check against an already-running BuildKit viewer. Do not start/restart the
// server here: the parent owns that lifecycle. Run `node scripts/check-director.mjs [url]`.
import assert from "node:assert/strict";
import puppeteer from "puppeteer";
import { DirectorRenderer } from "../dist/director-render.js";

const viewerUrl = process.argv[2] || "http://127.0.0.1:8642/director.html";

function assertPng(dataUrl, width, height) {
  assert.match(dataUrl, /^data:image\/png;base64,/);
  const image = Buffer.from(dataUrl.slice("data:image/png;base64,".length), "base64");
  assert.equal(image.toString("hex", 0, 8), "89504e470d0a1a0a");
  assert.equal(image.readUInt32BE(16), width);
  assert.equal(image.readUInt32BE(20), height);
}

const browser = await puppeteer.launch({ headless: true, args: ["--no-sandbox", "--enable-unsafe-swiftshader"] });
const page = await browser.newPage();
const errors = [];
page.on("pageerror", (error) => errors.push(error.message));
try {
  await page.setViewport({ width: 960, height: 640 });
  await page.goto(viewerUrl, { waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => Boolean(window.__buildkitDirectorReady), { timeout: 30_000 });
  assert.equal(await page.$eval("#toolbar", (node) => getComputedStyle(node).display), "flex");
  await page.$eval("#preview", (node) => node.click());
  assert.equal(await page.$eval("#preview-frame", (node) => getComputedStyle(node).display), "block");
  const fixture = await page.evaluate(() => structuredClone(window.__buildkitDirectorReady.scene));
  const liveRenderer = new DirectorRenderer({ viewerUrl: `${new URL(page.url()).origin}/director.html`, settleMs: 0 });
  try {
    const backendResult = await liveRenderer.capture(fixture, { id: "check-director-backend", width: 640, height: 360 });
    assert.deepEqual(backendResult.sprites, []);
    assert.equal(backendResult.png.toString("hex", 0, 8), "89504e470d0a1a0a");
    assert.equal(backendResult.png.readUInt32BE(16), 640);
    assert.equal(backendResult.png.readUInt32BE(20), 360);
  } finally { await liveRenderer.close(); }

  const captureUrl = `${new URL(page.url()).origin}/director.html?capture=1`;
  const capture = await browser.newPage();
  capture.on("pageerror", (error) => errors.push(error.message));
  await capture.setViewport({ width: 640, height: 360 });
  await capture.goto(captureUrl, { waitUntil: "domcontentloaded" });
  await capture.waitForFunction(() => Boolean(window.__buildkitDirectorReady), { timeout: 30_000 });
  assert.equal(await capture.evaluate(() => typeof window.__buildkitDirectorSetScene), "function");
  await capture.evaluate((scene) => window.__buildkitDirectorSetScene(scene), fixture);
  const rendered = await capture.evaluate(() => window.__buildkitDirectorCapture({ width: 640, height: 360 }));
  assert.equal(rendered.width, 640);
  assert.equal(rendered.height, 360);
  assertPng(rendered.dataUrl, 640, 360);
  assert.equal(await capture.$eval("#toolbar", (node) => getComputedStyle(node).display), "none");
  assert.deepEqual(errors, []);
  console.log("Director browser render passed: live 3D scene, renderer data URL, fixed dimensions, and no DOM screenshot.");
  await capture.close();
} finally { await browser.close(); }
