import puppeteer from "puppeteer";
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";

const base = process.env.BUILDKIT_VIEWER_URL || "http://127.0.0.1:8642/";
const browser = await puppeteer.launch({ headless: true, args: ["--no-sandbox", "--use-angle=swiftshader"] });
const out = new URL("../output/playwright/", import.meta.url);
await mkdir(out, { recursive: true });
try {
  const page = await browser.newPage();
  await page.setViewport({ width: 1200, height: 800, deviceScaleFactor: 1 });
  await page.goto(new URL("director.html?capture=1", base).href, { waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => window.__buildkitDirectorReady, { timeout: 120000 });
  const result = await page.evaluate(async () => {
    const THREE = await import("three");
    const api = window.__buildkitDirectorReady;
    const defaults = await (await fetch("/director/defaults")).json();
    const scene = structuredClone(defaults.scene || api.scene);
    const defaultFacing = scene.cast.map(entry => ({ name: entry.name, facing: entry.facing }));
    scene.cast = scene.cast.map(entry => ({ ...entry, facing: 0 }));
    scene.props = [];
    Object.assign(scene.lighting, { backgroundMode: "transparent", transparent: true, ground: false, grid: false });
    scene.camera = { position: [0, 4.6, -3], target: [0, 4.6, 0], fov: 28, aspect: "1:1" };
    await window.__buildkitDirectorSetScene(scene);
    let head; api.avatars.children[0].traverse(node => { if (!head && node.isMesh && node.userData.avatarPartName === "Head") head = node; });
    if (!head?.material?.map) throw new Error("A textured Head is required for the face check");
    const oldMaterial = head?.material, old = Array.isArray(oldMaterial) ? oldMaterial[0] : oldMaterial;
    const flat = new THREE.MeshBasicMaterial({ map: old?.map, color: old?.color, vertexColors: old?.vertexColors, toneMapped: false });
    if (head) head.material = flat;
    const front = await window.__buildkitDirectorCapture({ width: 720, height: 720 });
    const rendered = new Image(); rendered.src = front.dataUrl; await rendered.decode();
    const renderedCanvas = document.createElement("canvas"); renderedCanvas.width = renderedCanvas.height = 720;
    const renderedContext = renderedCanvas.getContext("2d"); renderedContext.drawImage(rendered, 0, 0);
    const image = old?.map?.image;
    const mapCanvas = document.createElement("canvas"); mapCanvas.width = image?.width || 1; mapCanvas.height = image?.height || 1;
    const mapContext = mapCanvas.getContext("2d"); if (image) mapContext.drawImage(image, 0, 0);
    const mapPixels = mapContext.getImageData(0, 0, mapCanvas.width, mapCanvas.height).data;
    let blackFeatures = 0; for (let i = 0; i < mapPixels.length; i += 4) if (mapPixels[i] < 8 && mapPixels[i + 1] < 8 && mapPixels[i + 2] < 8 && mapPixels[i + 3] > 250) blackFeatures++;
    const camera = api.camera;
    const raycaster = new THREE.Raycaster(), samples = [];
    for (const [x, y, label] of [[.25, .58, "left-cheek"], [.75, .58, "right-cheek"], [.50, .22, "forehead"], [.50, .65, "chin"]]) {
      raycaster.setFromCamera(new THREE.Vector2(x * 2 - 1, 1 - y * 2), camera);
      const hit = head ? raycaster.intersectObject(head, false)[0] : null;
      if (!hit?.uv || !image) { samples.push({ label, hit: false }); continue; }
      const px = Math.min(mapCanvas.width - 1, Math.max(0, Math.floor(hit.uv.x * mapCanvas.width)));
      const pyUp = Math.min(mapCanvas.height - 1, Math.max(0, Math.floor((1 - hit.uv.y) * mapCanvas.height)));
      const pyDown = Math.min(mapCanvas.height - 1, Math.max(0, Math.floor(hit.uv.y * mapCanvas.height)));
      const read = py => Array.from(mapPixels.slice((py * mapCanvas.width + px) * 4, (py * mapCanvas.width + px) * 4 + 4));
      samples.push({ label, hit: true, uv: hit.uv.toArray(), pixelYUp: read(pyUp), pixelYDown: read(pyDown), renderedPixel: [...renderedContext.getImageData(Math.floor(x * 720), Math.floor(y * 720), 1, 1).data] });
    }
    if (head) head.material = oldMaterial;
    flat.dispose();
    return { defaultFacing, appliedFacing: scene.cast.map(entry => ({ name: entry.name, facing: entry.facing })), camera: scene.camera, head: { name: head?.name, mapSize: image ? [image.width, image.height] : null, blackFeatures, samples }, front };
  });
  assert.ok(result.head.blackFeatures > 10, "Facial features are missing");
  assert.equal(result.head.samples.length, 4);
  for (const sample of result.head.samples) {
    assert.ok(sample.hit, `${sample.label} missed the Head`);
    assert.deepEqual(sample.renderedPixel, [192, 142, 108, 255], `${sample.label} does not match the head skin color`);
  }
  await writeFile(new URL("head-director-facing0-front.png", out), Buffer.from(result.front.dataUrl.split(",")[1], "base64"));
  console.log(JSON.stringify({ ...result, front: "output/playwright/head-director-facing0-front.png" }));
} finally { await browser.close(); }
