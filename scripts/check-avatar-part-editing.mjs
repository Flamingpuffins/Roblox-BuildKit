// Uses live avatar assets but intercepts every Stage write: no user scene is changed.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import puppeteer from "puppeteer";

const base = process.env.BUILDKIT_VIEWER_URL || "http://127.0.0.1:8642/";
const browser = await puppeteer.launch({ headless: true, args: ["--no-sandbox", "--enable-unsafe-swiftshader"] });
const errors = [], writes = [];
// RoAvatar's frame settling varies by a few thousandths of a stud across exports.
const near = (a, b, message, epsilon = .01) => assert.ok(a.length === b.length && a.every((v, i) => Math.abs(v - b[i]) < epsilon), `${message}: ${JSON.stringify(a)} != ${JSON.stringify(b)}`);
const outfit = rigType => ({ rigType, assets: [], bodyColors: Object.fromEntries(["head", "torso", "leftArm", "rightArm", "leftLeg", "rightLeg"].map(k => [k, "c08e6c"])) });
const hooks = `
window.__parts = {
  async load(outfit) { const op = await stageAvatarOp(outfit); stageOps = [op]; stageGenerations = []; replaceStage(stageOps); },
  ready() { return Boolean(findObject(0, 0)?.userData.avatarReady); },
  select(name) { selectByRefs([{ opIndex: 0, partIndex: 0, avatarJoint: name }]); },
  clickPart(name) {
    const proxy = findObject(0, 0); let mesh;
    proxy.traverse(node => { if (!mesh && node.isMesh && node.userData.avatarPartName === name) mesh = node; });
    scene.updateMatrixWorld(true);
    const center = new THREE.Box3().setFromObject(mesh).getCenter(new THREE.Vector3());
    camera.position.copy(center).add(new THREE.Vector3(0, 0, 10)); controls.target.copy(center); camera.lookAt(center); camera.updateMatrixWorld(true);
    const point = center.project(camera), rect = renderer.domElement.getBoundingClientRect();
    selectAt(rect.left + (point.x + 1) * rect.width / 2, rect.top + (1 - point.y) * rect.height / 2);
  },
  snapshot() {
    scene.updateMatrixWorld(true);
    const proxy = findObject(0, 0), parts = {};
    proxy.traverse(node => { if (node.isMesh && node.userData.avatarPartName && !parts[node.userData.avatarPartName]) parts[node.userData.avatarPartName] = new THREE.Box3().setFromObject(node).getCenter(new THREE.Vector3()).toArray(); });
    return { parts, pivot: selectionTransformProxy.position.toArray(), bounds: selected ? selectionBounds().getCenter(new THREE.Vector3()).toArray() : [], selected: selected?.avatarJoint, count: selectedObjects.length, op: clone(stageOps[0]) };
  },
  move() { captureDragSnapshot(); selectionTransformProxy.position.x += .4; selectionTransformProxy.updateMatrixWorld(true); applyGroupTransform(); },
  rotate() { selectionTransformProxy.quaternion.premultiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), .35)); selectionTransformProxy.updateMatrixWorld(true); applyGroupTransform(); },
  commit() { commitTransform(); },
  reload() { replaceStage(stageOps); },
  delete() { deleteStageSelection(); },
};`;
try {
  const page = await browser.newPage();
  page.on("pageerror", error => errors.push(error.message));
  await page.setViewport({ width: 1280, height: 900 });
  await page.evaluateOnNewDocument(() => { window.EventSource = class extends EventTarget { close() {} }; });
  await page.setRequestInterception(true);
  const stage = (await readFile(new URL("../viewer/stage.html", import.meta.url), "utf8")).replace(/<\/script>\s*<\/body>/, `${hooks}</script></body>`);
  page.on("request", request => {
    const url = new URL(request.url());
    if (url.pathname === "/stage.html") return void request.respond({ status: 200, contentType: "text/html", body: stage });
    if (url.pathname.startsWith("/stage/") || url.pathname === "/generations") {
      if (request.method() === "POST") writes.push(JSON.parse(request.postData()));
      return void request.respond({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true, generations: [], history: [], index: 0 }) });
    }
    return void request.continue();
  });
  await page.goto(new URL("stage.html?session=part-edit-proof", base).href);
  await page.waitForFunction(() => Boolean(window.__parts));
  for (const rig of ["R6", "R15"]) {
    await page.evaluate(outfit => window.__parts.load(outfit), outfit(rig));
    await page.waitForFunction(() => window.__parts.ready(), { timeout: 120000 });
    const joint = rig === "R6" ? "Right Shoulder" : "RightShoulder";
    const limb = rig === "R6" ? "Right Arm" : "RightUpperArm", torso = rig === "R6" ? "Torso" : "UpperTorso";
    await page.evaluate(name => window.__parts.clickPart(name), limb);
    const before = await page.evaluate(() => window.__parts.snapshot());
    assert.equal(before.selected, joint); assert.equal(before.count, 1);
    near(before.pivot, before.bounds, `${rig} Stage centered XYZ pivot`);
    const count = writes.length; await page.evaluate(() => window.__parts.delete());
    assert.equal(writes.length, count, "joint delete must not delete whole avatar");
    await page.evaluate(() => window.__parts.move());
    const preview = await page.evaluate(() => window.__parts.snapshot());
    near(preview.parts[torso], before.parts[torso], `${rig} Stage torso stationary during drag`);
    near(preview.parts[limb], before.parts[limb].map((v, i) => v + (i === 0 ? .4 : 0)), `${rig} Stage limb-only drag`);
    await page.evaluate(() => window.__parts.rotate());
    const rotated = await page.evaluate(() => window.__parts.snapshot());
    await page.evaluate(() => window.__parts.commit());
    await page.waitForFunction(() => window.__parts.ready() && Boolean(window.__parts.snapshot().selected), { timeout: 120000 });
    const after = await page.evaluate(() => window.__parts.snapshot());
    near(after.parts[torso], before.parts[torso], `${rig} Stage torso survives rebuild`);
    for (const name of Object.keys(rotated.parts)) near(after.parts[name], rotated.parts[name], `${rig} Stage rotated ${name} survives rebuild`);
    assert.ok(after.op.args.avatar.pose[joint]);
    assert.ok(writes.length > count); assert.equal(writes.at(-1).partIndex, undefined);
    await page.evaluate(() => window.__parts.reload());
    await page.waitForFunction(() => window.__parts.ready() && Boolean(window.__parts.snapshot().selected), { timeout: 120000 });
    near((await page.evaluate(() => window.__parts.snapshot())).parts[limb], after.parts[limb], `${rig} Stage saved reload`);
    await page.$eval('input[title="Rotation Z"]', node => { node.value = "30"; node.dispatchEvent(new Event("change", { bubbles: true })); });
    await page.waitForFunction(() => window.__parts.ready() && Boolean(window.__parts.snapshot().selected), { timeout: 120000 });
    const numeric = await page.evaluate(() => window.__parts.snapshot());
    assert.ok(Math.abs(numeric.op.args.avatar.pose[joint].rotation[2] - 30) < .001, `${rig} Stage uses Studio degrees`);
    near(numeric.parts[torso], before.parts[torso], `${rig} Stage numeric rotation keeps torso stationary`);
    console.log(`${rig} Stage: centered pivot, isolated drag, torso anchor, persisted pose, safe delete PASS`);
  }
  await page.close();
  const director = await browser.newPage(); director.on("pageerror", error => errors.push(error.message));
  await director.goto(new URL("director.html", base).href);
  await director.waitForFunction(() => Boolean(window.__buildkitDirectorReady));
  for (const rig of ["R6", "R15"]) {
    const result = await director.evaluate(async outfit => {
      const THREE = await import("three"), api = window.__buildkitDirectorReady;
      const scene = structuredClone(api.scene); scene.cast = [{ name: "Hero", outfit, position: [2, 3, 1], facing: 35, scale: 1.2, pose: "idle" }]; scene.props = [];
      await window.__buildkitDirectorSetScene(scene);
      const joint = outfit.rigType === "R6" ? "Right Shoulder" : "RightShoulder", limb = outfit.rigType === "R6" ? "Right Arm" : "RightUpperArm", torso = outfit.rigType === "R6" ? "Torso" : "UpperTorso";
      const snapshot = () => {
        const parts = {}; api.avatars.updateMatrixWorld(true);
        api.avatars.traverse(node => { if (node.isMesh && node.userData.avatarPartName && !parts[node.userData.avatarPartName]) parts[node.userData.avatarPartName] = new THREE.Box3().setFromObject(node).getCenter(new THREE.Vector3()).toArray(); });
        return parts;
      };
      api.editing.select({ kind: "avatar", index: 0 });
      const wholePivot = api.editing.transform.object.position.toArray(), wholeBounds = new THREE.Box3().setFromObject(api.avatars.children[0]).getCenter(new THREE.Vector3()).toArray();
      api.editing.select({ kind: "avatar", index: 0, joint });
      const pivot = api.editing.transform.object.position.toArray(), bounds = new THREE.Box3().setFromObject(api.editing.object).getCenter(new THREE.Vector3()).toArray();
      const before = snapshot(), control = api.editing.transform;
      control.setMode("translate"); control.dragging = true;
      control.object.position.x += .4;
      control.dispatchEvent({ type: "objectChange" });
      control.object.quaternion.premultiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), .35));
      control.dispatchEvent({ type: "objectChange" });
      const preview = snapshot(), saved = structuredClone(api.scene);
      control.dragging = false;
      await api.refreshAvatars();
      const after = snapshot();
      await window.__buildkitDirectorSetScene(saved);
      return { before, preview, after, restored: snapshot(), pivot, bounds, wholePivot, wholeBounds, torso, limb, saved };
    }, outfit(rig));
    near(result.wholePivot, result.wholeBounds, `${rig} Director whole pivot XYZ`);
    near(result.pivot, result.bounds, `${rig} Director part pivot XYZ`);
    near(result.preview[result.torso], result.before[result.torso], `${rig} Director stationary torso`);
    near(result.preview[result.limb], result.before[result.limb].map((v, i) => v + (i === 0 ? .4 : 0)), `${rig} Director limb-only drag`);
    for (const name of Object.keys(result.preview)) near(result.after[name], result.preview[name], `${rig} Director rebuilt rotated ${name}`);
    near(result.after[result.torso], result.before[result.torso], `${rig} Director rebuilt torso`);
    near(result.restored[result.limb], result.preview[result.limb], `${rig} Director restored pose`);
    assert.deepEqual(result.saved.cast[0].position, [2, 3, 1]);
    console.log(`${rig} Director: centered pivots, rotated/scaled limb-only drag, stable root/torso, reload PASS`);
  }
  assert.deepEqual(errors, []);
} finally { await browser.close(); }
