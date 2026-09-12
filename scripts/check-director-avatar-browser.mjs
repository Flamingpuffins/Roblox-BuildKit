// Read-only proof of actual Director geometry and its own canvas capture bridge.
import assert from "node:assert/strict";
import puppeteer from "puppeteer";
import { mkdir, writeFile } from "node:fs/promises";

const baseUrl = process.env.BUILDKIT_VIEWER_URL || "http://127.0.0.1:8642/";
const proofDir = new URL("../output/playwright/", import.meta.url);
const browser = await puppeteer.launch({ headless: true, args: ["--no-sandbox", "--use-angle=swiftshader"] });
try {
  const page = await browser.newPage();
  const errors = []; page.on("pageerror", error => errors.push(error.message));
  await page.setViewport({ width: 1200, height: 800, deviceScaleFactor: 1 });
  await page.goto(new URL("director.html?capture=1", baseUrl).href, { waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => Boolean(window.__buildkitDirectorReady));
  const result = await page.evaluate(async () => {
    const THREE = await import("three");
    const api = window.__buildkitDirectorReady;
    const outfit = { rigType: "R15", assets: [], bodyColors: { head: "c08e6c", torso: "c08e6c", leftArm: "c08e6c", rightArm: "c08e6c", leftLeg: "c08e6c", rightLeg: "c08e6c" } };
    const scene = structuredClone(api.scene);
    scene.cast = [
      { name: "Default 3D", outfit, position: [-3, 0, 0], facing: 0, pose: "idle", scale: 1 },
      { name: "Dressed 3D", outfit: { ...outfit, assets: [{ id: 9683332649, typeId: 11, name: "Black classic shirt" }] }, position: [3, 0, 0], facing: 0, pose: "idle", scale: 1 },
    ];
    scene.props = [];
    Object.assign(scene.lighting, { backgroundMode: "transparent", transparent: true, ground: false, grid: false });
    scene.camera = { position: [0, 4, -17], target: [0, 2.7, 0], fov: 45, aspect: "4:3" };
    await window.__buildkitDirectorSetScene(scene);
    const identities = api.avatars.children.slice();
    const stats = identities.map(avatar => {
      avatar.updateMatrixWorld(true);
      let meshes = 0, textured = 0, sprites = 0, hash = 2166136261;
      avatar.traverse(node => {
        if (node.isSprite) sprites++;
        if (!node.isMesh) return;
        meshes++;
        for (const material of [].concat(node.material || [])) {
          const image = material.map?.image; if (!image) continue;
          textured++;
          const canvas = document.createElement("canvas"); canvas.width = image.width; canvas.height = image.height;
          const context = canvas.getContext("2d"); context.drawImage(image, 0, 0);
          for (const value of context.getImageData(0, 0, canvas.width, canvas.height).data) hash = Math.imul(hash ^ value, 16777619) >>> 0;
        }
      });
      return { meshes, textured, sprites, textureHash: hash, size: new THREE.Box3().setFromObject(avatar).getSize(new THREE.Vector3()).toArray() };
    });
    const front = await window.__buildkitDirectorCapture({ width: 900, height: 600 });
    scene.camera.position = [14, 5, -10];
    await window.__buildkitDirectorSetScene(scene);
    const side = await window.__buildkitDirectorCapture({ width: 900, height: 600 });
    const identityStable = identities.every((node, index) => node === api.avatars.children[index]);
    const pixels = async capture => {
      const image = new Image(); image.src = capture.dataUrl; await image.decode();
      const canvas = document.createElement("canvas"); canvas.width = capture.width; canvas.height = capture.height;
      const context = canvas.getContext("2d"); context.drawImage(image, 0, 0);
      const bytes = context.getImageData(0, 0, canvas.width, canvas.height).data;
      let opaque = 0; for (let i = 3; i < bytes.length; i += 4) if (bytes[i] > 10) opaque++;
      return opaque;
    };
    return { stats, identityStable, front, side, frontPixels: await pixels(front), sidePixels: await pixels(side), parent: document.querySelector("#director-viewport canvas").parentElement.id };
  });
  assert.equal(result.stats.length, 2);
  assert.ok(result.stats.every(item => item.meshes >= 10 && item.textured >= 10 && item.sprites === 0 && item.size.every(value => value > 0.1)));
  assert.notEqual(result.stats[0].textureHash, result.stats[1].textureHash);
  assert.ok(result.identityStable); assert.equal(result.parent, "director-viewport");
  assert.ok(result.frontPixels > 3000 && result.sidePixels > 3000);
  assert.notEqual(result.front.dataUrl, result.side.dataUrl);
  assert.deepEqual([result.front.width, result.front.height, result.side.width, result.side.height], [900, 600, 900, 600]);
  assert.deepEqual(errors, []);
  await mkdir(proofDir, { recursive: true });
  for (const [name, capture] of [["director-3d-proof.png", result.front], ["director-3d-proof-side.png", result.side]]) await writeFile(new URL(name, proofDir), Buffer.from(capture.dataUrl.split(",")[1], "base64"));
  console.log(JSON.stringify({ ...result, front: "output/playwright/director-3d-proof.png", side: "output/playwright/director-3d-proof-side.png" }));
} finally { await browser.close(); }
