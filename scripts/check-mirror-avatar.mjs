import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import puppeteer from "puppeteer";

const base = process.env.BUILDKIT_VIEWER_URL || "http://127.0.0.1:8642/";
const fixture = {
  parts: [
    { name: "Head", class: "MeshPart", shape: "Mesh", fullPath: "Workspace.Proof.Head", pos: [10, 4.5, 5], size: [2, 1, 1], color: [190, 140, 110] },
    { name: "Other", class: "Part", shape: "block", fullPath: "Workspace.Other", pos: [5, 1, 5], size: [2, 2, 2], color: [20, 80, 200] },
  ],
  avatars: [{ path: "Workspace.Proof", name: "Proof", complete: true, outfit: { assets: [], rigType: "R15" }, rootCFrame: [10, 3, 5, 1, 0, 0, 0, 1, 0, 0, 0, 1], scale: 1, partPaths: ["Workspace.Proof.Head"] }],
  dumped: 2, totalParts: 2, coverage: "complete", tree: [],
};
const browser = await puppeteer.launch({ headless: true, args: ["--no-sandbox", "--use-angle=swiftshader"] });
try {
  const page = await browser.newPage();
  await page.setViewport({ width: 1000, height: 800 });
  const source = await readFile(new URL("../viewer/stage.html", import.meta.url), "utf8");
  const hook = `window.__mirrorAvatarProof = { get group() { return group; }, scene, camera, renderer, controls, THREE };`;
  await page.setRequestInterception(true);
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.pathname === "/stage.html") return request.respond({ status: 200, contentType: "text/html", body: source.replace(/<\/script>\s*<\/body>/, `${hook}</script></body>`) });
    if (url.pathname === "/scene.json") return request.respond({ status: 200, contentType: "application/json", body: JSON.stringify(fixture) });
    if (url.pathname === "/live/events") return request.respond({ status: 200, contentType: "text/event-stream", body: "" });
    if (request.method() !== "GET") return request.respond({ status: 403, body: "Read-only proof" });
    request.continue();
  });
  await page.goto(new URL("stage.html?mirror=1&capture=1", base).href, { waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => Boolean(window.__buildkitSetMirrorSnapshot));
  await page.evaluate(dump => window.__buildkitSetMirrorSnapshot(dump), fixture);
  await page.waitForFunction(() => window.__mirrorAvatarProof?.group.children.some((node) => node.name === "Avatar"), { timeout: 120000 });
  const result = await page.evaluate(() => {
    const { group, scene, camera, renderer, controls, THREE } = window.__mirrorAvatarProof;
    const avatar = group.children.find((node) => node.name === "Avatar");
    const box = new THREE.Box3().setFromObject(avatar);
    const meshes = []; avatar.traverse((node) => { if (node.isMesh) meshes.push(node); });
    const proxy = group.children.find((node) => node.userData.fullPath === "Workspace.Proof.Head");
    const unrelated = group.children.find((node) => node.userData.fullPath === "Workspace.Other");
    camera.position.set(17, 7, 18); controls.target.set(9, 3, 5); controls.update(); renderer.render(scene, camera);
    return { center: box.getCenter(new THREE.Vector3()).toArray(), size: box.getSize(new THREE.Vector3()).toArray(), meshes: meshes.length, textured: meshes.filter((node) => node.material.map).length, proxyHidden: proxy.material.visible === false, unrelatedVisible: unrelated.material.visible !== false };
  });
  assert.ok(result.meshes >= 10 && result.textured >= 10);
  assert.ok(Math.abs(result.center[0] - 10) < 0.5 && Math.abs(result.center[2] - 5) < 0.5);
  assert.ok(result.proxyHidden && result.unrelatedVisible);
  await page.screenshot({ path: "output/playwright/mirror-avatar-proof.png" });
  console.log(JSON.stringify(result));
} finally { await browser.close(); }
