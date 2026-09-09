// Read-only Director fidelity proof. Uses only GETs plus POST /director/scene, whose
// server handler validates and echoes a scene without saving shots, library, or Stage data.
import assert from "node:assert/strict";
import puppeteer from "puppeteer";
import { mkdir, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { DirectorRenderer } from "../dist/director-render.js";

const baseUrl = process.env.BUILDKIT_VIEWER_URL || "http://127.0.0.1:8642/";
const proofDir = new URL("../output/playwright/", import.meta.url);
const browser = await puppeteer.launch({ headless: true, args: ["--no-sandbox", "--use-angle=swiftshader"] });
const errors = [];

function finiteArray(value) { return Array.isArray(value) && value.every(Number.isFinite); }
function differentNumbers(left, right, epsilon = 1e-4) {
  return left.length !== right.length || left.some((value, index) => Math.abs(value - right[index]) > epsilon);
}
async function captureToFile(page, name, capture) {
  await mkdir(proofDir, { recursive: true });
  await writeFile(new URL(name, proofDir), Buffer.from(capture.dataUrl.split(",")[1], "base64"));
}
async function pixelAt(page, capture, x = 3, y = 3) {
  return page.evaluate(async ({ dataUrl, width, height, x, y }) => {
    const image = new Image(); image.src = dataUrl; await image.decode();
    const canvas = document.createElement("canvas"); canvas.width = width; canvas.height = height;
    const context = canvas.getContext("2d"); context.drawImage(image, 0, 0);
    return [...context.getImageData(Math.min(x, width - 1), Math.min(y, height - 1), 1, 1).data];
  }, { ...capture, x, y });
}
async function geometrySnapshot(page) {
  return page.evaluate(async () => {
    const THREE = await import("three");
    const group = window.__buildkitDirectorReady.avatars.children[0];
    if (!group) throw new Error("Director has no rendered hero group");
    group.updateMatrixWorld(true);
    const bounds = new THREE.Box3().setFromObject(group);
    if (bounds.isEmpty()) throw new Error("Director hero has empty geometry bounds");
    let vertices = 0, hash = 2166136261, torso = null;
    group.traverse(node => {
      if (!node.isMesh || !node.geometry?.attributes?.position) return;
      const position = node.geometry.attributes.position;
      vertices += position.count;
      for (let index = 0; index < position.array.length; index++) {
        hash = Math.imul(hash ^ Math.round(position.array[index] * 10000), 16777619) >>> 0;
      }
      for (const value of node.matrixWorld.elements) hash = Math.imul(hash ^ Math.round(value * 10000), 16777619) >>> 0;
      if (!torso && ["UpperTorso", "Torso"].includes(node.userData?.avatarPartName)) {
        torso = new THREE.Box3().setFromObject(node).getCenter(new THREE.Vector3()).toArray();
      }
    });
    return { vertices, hash, min: bounds.min.toArray(), max: bounds.max.toArray(), torso };
  });
}
async function sceneAfter(page) {
  return page.evaluate(() => structuredClone(window.__buildkitDirectorReady.scene));
}
async function waitForHero(page) {
  await page.waitForFunction(() => {
    const ready = window.__buildkitDirectorReady;
    return Boolean(ready?.avatars?.children?.length && ready.avatars.children[0].userData?.joints?.length);
  }, { timeout: 120000 });
}
async function applyBackdrop(page) {
  await page.evaluate(async () => {
    const canvas = document.createElement("canvas"); canvas.width = 32; canvas.height = 32;
    const context = canvas.getContext("2d"); context.fillStyle = "#e83d8c"; context.fillRect(0, 0, 32, 32);
    const blob = await new Promise(resolve => canvas.toBlob(resolve, "image/png"));
    const file = new File([blob], "director-fidelity-backdrop.png", { type: "image/png" });
    const transfer = new DataTransfer(); transfer.items.add(file);
    const input = document.querySelector("#backdrop-upload"); input.files = transfer.files;
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await page.waitForFunction(() => {
    const scene = window.__buildkitDirectorReady?.scene;
    return scene?.lighting?.backgroundMode === "image" && typeof scene.lighting.backdrop === "string" && scene.lighting.backdrop.startsWith("data:image/png;base64,");
  }, { timeout: 30000 });
}

try {
  const page = await browser.newPage();
  page.on("pageerror", error => errors.push(error.message));
  await page.setViewport({ width: 1440, height: 900, deviceScaleFactor: 1 });
  await page.goto(new URL("director.html", baseUrl).href, { waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => Boolean(window.__buildkitDirectorReady), { timeout: 30000 });

  const defaultOutfit = { rigType: "R15", assets: [], bodyColors: { head: "c08e6c", torso: "c08e6c", leftArm: "c08e6c", rightArm: "c08e6c", leftLeg: "c08e6c", rightLeg: "c08e6c" } };
  const scene = await page.evaluate(outfit => {
    const next = structuredClone(window.__buildkitDirectorReady.scene);
    next.cast = [{ name: "Hero", outfit, position: [0, 0, 0], facing: 0, pose: "idle", scale: 1 }];
    next.props = [];
    next.camera = { position: [0, 4, -17], target: [0, 2.7, 0], fov: 45, aspect: "16:9" };
    next.lighting = { ...next.lighting, background: "121722", backgroundMode: "solid", transparent: false, ground: false, grid: false, shadows: true };
    return next;
  }, defaultOutfit);
  await page.evaluate(next => window.__buildkitDirectorSetScene(next), scene);
  await waitForHero(page);

  const initialScene = await sceneAfter(page);
  assert.equal(initialScene.cast[0].outfit.rigType, "R15");
  assert.deepEqual(initialScene.cast[0].outfit.assets, []);
  const jointMetadata = await page.evaluate(() => window.__buildkitDirectorReady.avatars.children[0].userData.joints);
  assert.ok(jointMetadata.some(joint => joint.name === "RightShoulder"), "actual RightShoulder metadata is missing");
  const initialGeometry = await geometrySnapshot(page);
  const front = await page.evaluate(() => window.__buildkitDirectorCapture({ width: 960, height: 540 }));
  await captureToFile(page, "director-fidelity-front.png", front);

  const selected = await page.$('button[aria-label="Select Hero"]');
  assert.ok(selected, "Explorer Hero selector is missing");
  await selected.click();
  await page.waitForSelector('select[aria-label="Avatar joint"]', { visible: true });
  await page.$eval('select[aria-label="Avatar joint"]', select => {
    select.value = "RightShoulder";
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await page.waitForSelector("#director-joint-z", { visible: true });
  await page.$eval("#director-joint-z", input => {
    input.value = "-72";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await page.evaluate(() => window.__buildkitDirectorReady.refreshAvatars());
  await waitForHero(page);
  const posedScene = await sceneAfter(page);
  const pose = posedScene.cast[0].pose?.poses?.RightShoulder;
  assert.ok(pose && pose.rotation.some(value => Math.abs(value) > 0.5), "UI pose was not serialized");
  const posedGeometry = await geometrySnapshot(page);
  assert.ok(initialGeometry.vertices > 0 && posedGeometry.vertices > 0, "avatar has no measurable vertices");
  assert.ok(initialGeometry.hash !== posedGeometry.hash || differentNumbers(initialGeometry.min, posedGeometry.min) || differentNumbers(initialGeometry.max, posedGeometry.max), "pose did not change geometry or bounds");
  assert.ok(initialGeometry.torso && posedGeometry.torso, "neutral torso anchor metadata is missing");
  assert.ok(!differentNumbers(initialGeometry.torso, posedGeometry.torso, 0.05), `torso moved with shoulder pose: ${initialGeometry.torso} -> ${posedGeometry.torso}`);
  const posed = await page.evaluate(() => window.__buildkitDirectorCapture({ width: 960, height: 540 }));
  await captureToFile(page, "director-fidelity-pose.png", posed);
  await page.screenshot({ path: fileURLToPath(new URL("director-fidelity-ui.png", proofDir)), fullPage: false });

  // Reset is a no-lock smoke check: it must return the cached idle pose while leaving
  // the real Explorer/Inspector joint metadata usable for another edit.
  const reset = await page.$('button[aria-label="Reset avatar pose to idle"]') || await page.$('button[aria-label="Reset selected joint rotation"]');
  assert.ok(reset, "Reset pose control is missing");
  await reset.click();
  await page.evaluate(() => window.__buildkitDirectorReady.refreshAvatars());
  await waitForHero(page);
  await page.$eval('select[aria-label="Avatar joint"]', select => {
    select.value = "RightShoulder";
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await page.waitForSelector("#director-joint-z", { visible: true });
  const resetControl = await page.$eval("#director-joint-z", input => ({ disabled: input.disabled, value: input.value }));
  assert.equal(resetControl.disabled, false, "RightShoulder control was disabled after reset");

  await applyBackdrop(page);
  const backdropScene = await sceneAfter(page);
  const backdropCapture = await page.evaluate(() => window.__buildkitDirectorCapture({ width: 960, height: 540 }));
  const backdropPixel = await pixelAt(page, backdropCapture);
  await captureToFile(page, "director-fidelity-backdrop.png", backdropCapture);
  assert.ok(backdropScene.lighting.backdrop.startsWith("data:image/png;base64,"));
  assert.ok(backdropPixel[0] > 150 && backdropPixel[2] > 70, `backdrop pixel was not pink: ${backdropPixel.join(",")}`);

  const backendScene = structuredClone(backdropScene);
  backendScene.cast = structuredClone(posedScene.cast);
  const backendRenderer = new DirectorRenderer({ viewerUrl: new URL("director.html", baseUrl).href, settleMs: 0, maxPages: 1 });
  try {
    const backend = await backendRenderer.capture(backendScene, { id: "director-fidelity-backend", width: 960, height: 540 });
    assert.equal(backend.png.toString("hex", 0, 8), "89504e470d0a1a0a");
    assert.equal(backend.png.readUInt32BE(16), 960);
    assert.equal(backend.png.readUInt32BE(20), 540);
    const backendCapture = { dataUrl: `data:image/png;base64,${backend.png.toString("base64")}`, width: 960, height: 540 };
    const backendPixel = await pixelAt(page, backendCapture);
    assert.deepEqual(backendPixel, backdropPixel, "backend DirectorRenderer lost the backdrop pixel");
    await writeFile(new URL("director-fidelity-backend.png", proofDir), backend.png);
  } finally { await backendRenderer.close(); }

  const validate = await page.evaluate(async sceneValue => {
    const response = await fetch("/director/scene", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ scene: sceneValue }) });
    return { status: response.status, body: await response.json() };
  }, backdropScene);
  assert.equal(validate.status, 200, `POST /director/scene validation failed: ${JSON.stringify(validate.body)}`);
  assert.equal(validate.body.ok, true);

  const second = await browser.newPage();
  second.on("pageerror", error => errors.push(`second:${error.message}`));
  await second.setViewport({ width: 1440, height: 900, deviceScaleFactor: 1 });
  await second.goto(new URL("director.html", baseUrl).href, { waitUntil: "domcontentloaded" });
  await second.waitForFunction(() => Boolean(window.__buildkitDirectorReady), { timeout: 30000 });
  await second.evaluate(next => window.__buildkitDirectorSetScene(next), backdropScene);
  await waitForHero(second);
  const restoredScene = await sceneAfter(second);
  assert.equal(restoredScene.lighting.backdrop, backdropScene.lighting.backdrop, "backdrop data URI was not durable across page restore");
  const restoredCapture = await second.evaluate(() => window.__buildkitDirectorCapture({ width: 960, height: 540 }));
  const restoredPixel = await pixelAt(second, restoredCapture);
  assert.deepEqual(restoredPixel, backdropPixel, "restored backdrop capture pixel differs");
  await captureToFile(second, "director-fidelity-backdrop-restored.png", restoredCapture);
  await second.close();

  const r6Outfit = { ...defaultOutfit, rigType: "R6" };
  const r6Scene = structuredClone(scene); r6Scene.cast = [{ name: "R6 Hero", outfit: r6Outfit, position: [0, 0, 0], facing: 0, pose: "idle", scale: 1 }];
  await page.evaluate(next => window.__buildkitDirectorSetScene(next), r6Scene); await waitForHero(page);
  const r6Initial = await sceneAfter(page), r6Joints = await page.evaluate(() => window.__buildkitDirectorReady.avatars.children[0].userData.joints);
  assert.equal(r6Initial.cast[0].outfit.rigType, "R6");
  assert.deepEqual(r6Initial.cast[0].outfit.assets, []);
  assert.ok(Object.values(r6Initial.cast[0].outfit.bodyColors).every(value => value === "c08e6c"), "R6 skin is not uniform");
  assert.ok(r6Joints.some(joint => joint.name === "Right Shoulder"), "actual R6 Right Shoulder metadata is missing");
  const r6InitialGeometry = await geometrySnapshot(page);
  const r6InitialCapture = await page.evaluate(() => window.__buildkitDirectorCapture({ width: 960, height: 540 }));
  await captureToFile(page, "director-fidelity-r6-front.png", r6InitialCapture);
  const r6Selected = await page.$('button[aria-label="Select R6 Hero"]');
  assert.ok(r6Selected, "R6 Explorer selector is missing");
  await r6Selected.click();
  await page.waitForSelector('select[aria-label="Avatar joint"]', { visible: true });
  const r6JointNames = await page.$eval('select[aria-label="Avatar joint"]', select => [...select.options].map(option => option.value));
  assert.ok(r6JointNames.includes("Right Shoulder"), "R6 joint dropdown omitted Right Shoulder");
  await page.$eval('select[aria-label="Avatar joint"]', select => { select.value = "Right Shoulder"; select.dispatchEvent(new Event("change", { bubbles: true })); });
  await page.waitForSelector("#director-joint-z", { visible: true });
  await page.$eval("#director-joint-z", (input, degrees) => { input.value = String(degrees); input.dispatchEvent(new Event("input", { bubbles: true })); input.dispatchEvent(new Event("change", { bubbles: true })); }, -0.8 * 180 / Math.PI);
  await page.evaluate(() => window.__buildkitDirectorReady.refreshAvatars()); await waitForHero(page);
  const r6Posed = await sceneAfter(page), r6Pose = r6Posed.cast[0].pose?.poses?.["Right Shoulder"], r6PosedGeometry = await geometrySnapshot(page);
  assert.ok(r6Pose && Math.abs(r6Pose.rotation[2] + 0.8) < 0.05, "R6 UI pose was not serialized at -0.8 radians");
  assert.ok(r6InitialGeometry.hash !== r6PosedGeometry.hash || differentNumbers(r6InitialGeometry.min, r6PosedGeometry.min) || differentNumbers(r6InitialGeometry.max, r6PosedGeometry.max), "R6 pose did not change geometry or bounds");
  assert.ok(r6InitialGeometry.torso && r6PosedGeometry.torso && !differentNumbers(r6InitialGeometry.torso, r6PosedGeometry.torso, 0.05), "R6 torso anchor moved with shoulder pose");
  assert.ok(Math.abs(r6InitialGeometry.min[1] - r6PosedGeometry.min[1]) < 0.05, "R6 stageAnchor floor moved with shoulder pose");
  const r6PosedCapture = await page.evaluate(() => window.__buildkitDirectorCapture({ width: 960, height: 540 }));
  await captureToFile(page, "director-fidelity-r6-pose.png", r6PosedCapture);
  assert.notEqual(r6InitialCapture.dataUrl, r6PosedCapture.dataUrl, "R6 pose capture pixels did not change");
  assert.ok((await pixelAt(page, r6InitialCapture, 480, 270)).some(Number.isFinite) && (await pixelAt(page, r6PosedCapture, 480, 270)).some(Number.isFinite), "R6 capture pixels were unavailable");

  assert.deepEqual(errors, []);
  console.log(JSON.stringify({
    status: "PASS",
    baseUrl,
    joints: jointMetadata.length,
    initialGeometry,
    posedGeometry,
    pose,
    backdropPixel,
    restoredPixel,
    artifacts: ["director-fidelity-front.png", "director-fidelity-pose.png", "director-fidelity-ui.png", "director-fidelity-backdrop.png", "director-fidelity-backdrop-restored.png", "director-fidelity-backend.png", "director-fidelity-r6-front.png", "director-fidelity-r6-pose.png"],
  }));
} catch (error) {
  console.error(JSON.stringify({ status: "BLOCKED_OR_FAILED", error: error instanceof Error ? error.message : String(error), pageErrors: errors }));
  process.exitCode = 1;
} finally {
  await browser.close();
}
