// Real Stage routes and catalog meshes, isolated from saved user scenes.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { mkdtemp, mkdir, readFile, rm } from "node:fs/promises";
import { once } from "node:events";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import puppeteer from "puppeteer";

const repo = fileURLToPath(new URL("..", import.meta.url));
const assetProxy = process.env.BUILDKIT_VIEWER_URL || "http://127.0.0.1:8642/";
const temp = await mkdtemp(path.join(os.tmpdir(), "buildkit-avatar-proof-"));
const freePort = async () => { const server = createServer(); await new Promise(resolve => server.listen(0, "127.0.0.1", resolve)); const port = server.address().port; await new Promise(resolve => server.close(resolve)); return port; };
let child, browser;
try {
  await mkdir(path.join(temp, "config"));
  const viewerPort = await freePort(), bridgePort = await freePort();
  child = spawn(process.execPath, ["dist/index.js"], { cwd: repo, windowsHide: true, stdio: ["pipe", "pipe", "pipe"], env: { ...process.env, BUILDKIT_PORT: String(bridgePort), BUILDKIT_VIEWER_PORT: String(viewerPort), BUILDKIT_CONFIG_DIR: path.join(temp, "config"), BUILDKIT_DATA_DIR: path.join(temp, "data"), BUILDKIT_LIBRARY_DIR: path.join(temp, "library") } });
  let logs = ""; child.stderr.on("data", data => { logs += data; }); child.stdout.resume();
  for (let i = 0; i < 150 && !logs.includes("MCP server ready"); i++) await new Promise(resolve => setTimeout(resolve, 100));
  assert.match(logs, /MCP server ready/);
  const base = `http://127.0.0.1:${viewerPort}`;
  const json = async (route, body) => {
    const response = await fetch(base + route, body ? { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : {});
    const value = await response.json(); assert.ok(response.ok && value.ok !== false, JSON.stringify(value)); return value;
  };
  const baseline = (await json("/stage/snapshot")).snapshot.ops.length;
  const outfit = { assets: [], rigType: "R15", bodyColors: { head: "c08e6c", torso: "c08e6c", leftArm: "c08e6c", rightArm: "c08e6c", leftLeg: "c08e6c", rightLeg: "c08e6c" } };
  const dressed = { ...outfit, assets: [{ id: 9683332649, typeId: 11, name: "Black classic shirt" }] };
  const saved = (await json("/avatar/library", { name: "Dressed proof", outfit: dressed })).saved;
  browser = await puppeteer.launch({ headless: true, args: ["--no-sandbox", "--use-angle=swiftshader"] });
  const page = await browser.newPage();
  await page.setViewport({ width: 1000, height: 800 });
  const source = await readFile(path.join(repo, "viewer/stage.html"), "utf8");
  const hook = `window.__avatarProof = { get group() { return group; }, scene, camera, renderer, controls, THREE, clearSelection: () => setSelection([]) };`;
  await page.setRequestInterception(true);
  page.on("request", async request => {
    const url = new URL(request.url());
    if (url.pathname === "/stage.html") return request.respond({ status: 200, contentType: "text/html", body: source.replace(/<\/script>\s*<\/body>/, `${hook}</script></body>`) });
    // Reuse the signed-in, read-only asset proxy without copying account credentials.
    if (url.pathname === "/avatar/asset") {
      try {
        const response = await fetch(new URL(url.pathname + url.search, assetProxy));
        return request.respond({ status: response.status, contentType: response.headers.get("content-type") || "application/octet-stream", body: Buffer.from(await response.arrayBuffer()) });
      } catch { return request.abort(); }
    }
    request.continue();
  });
  const errors = []; page.on("pageerror", error => errors.push(error.message));
  await page.goto(base + "/stage.html?capture=1", { waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => window.__avatarProof && window.__buildkitStageReady);
  await page.evaluate(async ({ outfit, dressed }) => {
    await window.__buildkitStageAvatars.add(outfit, "Default proof");
    await window.__buildkitStageAvatars.add(dressed, "Dressed proof");
  }, { outfit, dressed: saved.outfit });
  await page.waitForFunction(() => { const avatars = window.__avatarProof.group.children.filter(node => node.userData.avatar); return avatars.length === 2 && avatars.every(node => node.userData.avatarReady); }, { timeout: 120000 });
  const result = await page.evaluate(() => {
    const { group, scene, renderer, camera, controls } = window.__avatarProof;
    window.__avatarProof.clearSelection();
    group.children.forEach(node => { node.visible = Boolean(node.userData.avatar); });
    const stats = group.children.filter(node => node.userData.avatar).map((proxy, index) => {
      proxy.position.set(index ? 3 : -3, 2.6, 0);
      const meshes = []; proxy.traverse(node => { if (node.userData.avatarGeometry) meshes.push(node); });
      let hash = 2166136261;
      for (const mesh of meshes) {
        const image = mesh.material.map?.image; if (!image) continue;
        const canvas = document.createElement("canvas"); canvas.width = image.width; canvas.height = image.height;
        const context = canvas.getContext("2d"); context.drawImage(image, 0, 0);
        for (const value of context.getImageData(0, 0, canvas.width, canvas.height).data) hash = Math.imul(hash ^ value, 16777619) >>> 0;
      }
      return { meshes: meshes.length, textured: meshes.filter(mesh => mesh.material.map).length, proxyHidden: proxy.material.visible === false, textureHash: hash };
    });
    const canvas = document.createElement("canvas"); canvas.width = renderer.domElement.width; canvas.height = renderer.domElement.height;
    const context = canvas.getContext("2d");
    const pixels = () => { renderer.render(scene, camera); context.drawImage(renderer.domElement, 0, 0); return context.getImageData(0, 0, canvas.width, canvas.height).data; };
    const view = (position) => {
      camera.position.set(...position); controls.target.set(0, 2.5, 0); controls.update();
      group.visible = false; const background = pixels(); group.visible = true; const avatar = pixels();
      let changed = 0;
      for (let i = 0; i < avatar.length; i += 4) if (Math.abs(avatar[i] - background[i]) + Math.abs(avatar[i + 1] - background[i + 1]) + Math.abs(avatar[i + 2] - background[i + 2]) > 20) changed++;
      return changed;
    };
    const sidePixels = view([14, 5, -8]), frontPixels = view([0, 5, -17]);
    return { stats, frontPixels, sidePixels };
  });
  assert.ok(result.stats.every(value => value.meshes >= 10 && value.textured >= 10 && value.proxyHidden));
  assert.notEqual(result.stats[0].textureHash, result.stats[1].textureHash);
  assert.ok(result.frontPixels > 1000 && result.sidePixels > 1000);
  const snapshot = (await json("/stage/snapshot")).snapshot;
  assert.equal(snapshot.ops.length, baseline + 2);
  assert.equal(snapshot.ops.at(-1).args.avatar.outfit.assets[0].id, 9683332649);
  assert.deepEqual(errors, []);
  await mkdir(path.join(repo, "output/playwright"), { recursive: true });
  await page.screenshot({ path: path.join(repo, "output/playwright/stage-avatar-proof.png") });
  console.log(JSON.stringify({ ...result, canonicalAvatarOps: snapshot.ops.length - baseline, isolated: true }));
} finally {
  await browser?.close();
  if (child && child.exitCode === null) { const exited = once(child, "exit"); child.stdin.end(); await Promise.race([exited, new Promise(resolve => setTimeout(resolve, 5000))]); if (child.exitCode === null) { child.kill(); await exited; } }
  assert.ok(path.basename(temp).startsWith("buildkit-avatar-proof-") && path.dirname(temp) === os.tmpdir());
  await rm(temp, { recursive: true, force: true });
}
