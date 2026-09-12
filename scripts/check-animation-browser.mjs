import { mkdir, readFile } from "node:fs/promises";
import { createServer } from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import puppeteer from "puppeteer";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "viewer");
const mime = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json" };
let insertPayload;
let savedDocument = null, exportPayload, libraryEntries = [];
const avatarPresets = [{id:'blue', name:'Blue scout', outfit:{rigType:'R6', assets:[], bodyColors:{head:'ffcc99', torso:'2266cc', leftArm:'ffcc99', rightArm:'ffcc99', leftLeg:'333333', rightLeg:'333333'}}}, {id:'red', name:'Red scout', outfit:{rigType:'R15', assets:[], bodyColors:{head:'ffcc99', torso:'cc3322'}}}];
const server = createServer(async (request, response) => {
  const requested = decodeURIComponent((request.url || "/animation.html").split("?", 1)[0]).replace(/^[/\\]+/, "");
  if (requested === 'avatar/library') { response.writeHead(200, {'content-type':'application/json'}); response.end(JSON.stringify({outfits:avatarPresets})); return; }
  if (requested === 'library') { response.writeHead(200, {'content-type':'application/json'}); response.end(JSON.stringify({presets:[], sources:[]})); return; }
  if (requested === 'animation/library') {
    if (request.method === 'POST') {
      let body = ''; for await (const chunk of request) body += chunk;
      libraryEntries.push({id:'test-animation', ...JSON.parse(body)});
    }
    response.writeHead(200, {'content-type':'application/json'}); response.end(JSON.stringify({ok:true, entries:libraryEntries})); return;
  }
  if (requested.startsWith("avatar/") && request.method === "GET") {
    try {
      const upstream = await fetch(new URL(request.url, process.env.BUILDKIT_VIEWER_URL || "http://127.0.0.1:8642"));
      response.writeHead(upstream.status, { "content-type": upstream.headers.get("content-type") || "application/octet-stream" });
      response.end(Buffer.from(await upstream.arrayBuffer()));
    } catch { response.writeHead(502); response.end(); }
    return;
  }
  if (requested === 'animation/saved' && request.method === 'GET') {
    response.writeHead(200, { 'content-type': 'application/json' }); response.end(JSON.stringify({ ok: true, document: savedDocument })); return;
  }
  if (request.method === "POST" && ["animation/insert", "animation/saved", "animation/action"].includes(requested)) {
    let body = "";
    request.setEncoding("utf8");
    request.on("data", (chunk) => { body += chunk; });
    request.on("end", () => { const payload = JSON.parse(body); if (requested === "animation/insert") insertPayload = payload; else if (requested === "animation/saved") savedDocument = payload.document; else exportPayload = payload; response.writeHead(200, { "content-type": "application/json" }); response.end(JSON.stringify({ ok: true, directory: "isolated-test", saved: { directory: "isolated-export" } })); });
    return;
  }
  const file = path.resolve(root, requested);
  if (path.relative(root, file).startsWith("..")) { response.writeHead(403); response.end(); return; }
  try { const stat = await readFile(file); response.writeHead(200, { "content-type": mime[path.extname(file)] || "application/octet-stream" }); response.end(stat); }
  catch { response.writeHead(404); response.end(); }
});

await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const port = server.address().port;
const browser = await puppeteer.launch({ headless: true, args: ["--no-sandbox", "--disable-dev-shm-usage", "--use-angle=swiftshader"] });
const outputDir = path.resolve("output", "playwright");
await mkdir(outputDir, { recursive: true });

async function assertLayout(page, width, height, label) {
  const layout = await page.evaluate(() => {
    const rect = (selector) => {
      const element = document.querySelector(selector);
      if (!element) return null;
      const box = element.getBoundingClientRect();
      return { left: box.left, top: box.top, right: box.right, bottom: box.bottom, width: box.width, height: box.height };
    };
    const panels = [...document.querySelectorAll(".panel")].filter(element => !element.hidden).map((element) => {
      const box = element.getBoundingClientRect();
      return { id: element.id, left: box.left, top: box.top, right: box.right, bottom: box.bottom, width: box.width, height: box.height };
    });
    const controls = [...document.querySelectorAll("#authoring button, #authoring input, #authoring select, #authoring fieldset, #timeline input, #timeline button")].filter(element => element.checkVisibility()).map((element) => {
      const box = element.getBoundingClientRect();
      return { id: element.id || element.textContent?.trim().slice(0, 24), left: box.left, top: box.top, right: box.right, bottom: box.bottom };
    });
    const overlaps = panels.some((left, index) => panels.slice(index + 1).some((right) => left.left < right.right && left.right > right.left && left.top < right.bottom && left.bottom > right.top));
    const dockOverlap = [...document.querySelectorAll('.dock-stack')].filter(element => !element.hidden).some(element => element.getBoundingClientRect().top < document.querySelector('#toolbar').getBoundingClientRect().bottom);
    return { panels, controls, overlaps:overlaps || dockOverlap, scrollX, scrollY, body: { scrollWidth: document.body.scrollWidth, scrollHeight: document.body.scrollHeight }, viewport: rect("#viewport"), toolbar: rect("#toolbar"), lane: rect(".track-lane") };
  });
  const outside = [...layout.panels.filter((box) => box.left < -1 || box.right > width + 1 || box.top < -1 || box.bottom > height + 1), ...layout.controls.filter((box) => box.left < -1 || box.right > width + 1)];
  if (layout.overlaps || outside.length || layout.body.scrollWidth > width || layout.body.scrollHeight > height || layout.scrollX !== 0 || layout.scrollY !== 0 || layout.lane.width < 100 || (width <= 760 && layout.panels.some(panel => panel.width < width - 5))) {
    throw new Error(`${label} layout failed at ${width}x${height}: ${JSON.stringify({ layout, outside })}`);
  }
  return layout;
}

try {
  const page = await browser.newPage();
  const errors = []; page.on("pageerror", error => errors.push(error.message));
  page.on("dialog", dialog => dialog.accept());
  await page.setViewport({ width: 1280, height: 900 });
  await page.goto(`http://127.0.0.1:${port}/animation.html`, { waitUntil: "networkidle0", timeout: 30_000 });
  await page.waitForFunction(() => Boolean(globalThis.__buildkitAnimation));
  await page.waitForFunction(() => globalThis.__buildkitAnimation.getAvatarPreview().ready, { timeout: 120_000 });
  const desktopInitialLayout = await assertLayout(page, 1280, 900, "desktop initial");
  // Actual input regression: frame editing survives timeline rebuilds and zoom.
  if (await page.$('#previous-frame, #next-frame')) throw Error('Frame buttons must be replaced');
  await page.click('#timeline-duration', {clickCount:3});
  await page.keyboard.down('Control'); await page.keyboard.press('A'); await page.keyboard.up('Control');
  await page.keyboard.type('2.75'); await page.keyboard.press('Tab');
  const durationEdit = await page.evaluate(() => ({duration:__buildkitAnimation.getDocument().duration, input:document.getElementById('duration').value, timeline:document.getElementById('timeline-duration').value, max:document.getElementById('playhead').max, status:document.getElementById('status').textContent}));
  if (durationEdit.duration !== 2.75 || durationEdit.input !== '2.75' || durationEdit.max !== '2.75') throw Error(`Typed duration was not applied: ${JSON.stringify(durationEdit)}`);
  await page.click('#timeline-duration', {clickCount:3});
  await page.keyboard.down('Control'); await page.keyboard.press('A'); await page.keyboard.up('Control');
  await page.keyboard.type('1.6'); await page.keyboard.press('Tab');
  await page.click('#timeline-play');
  if (!await page.evaluate(() => __buildkitAnimation.getPlaying() && document.getElementById('play').textContent === 'Pause')) throw Error('Timeline playback did not start');
  await page.click('#timeline-play');
  await page.focus('#keyframes');
  await page.keyboard.press('ArrowRight');
  const stepTime = await page.evaluate(() => __buildkitAnimation.getTime());
  await page.keyboard.press('ArrowRight');
  if (Math.abs(await page.evaluate(() => __buildkitAnimation.getTime()) - stepTime - 1 / 30) > 1e-6) throw Error('Repeated frame stepping failed');
  const movingKey = '.key-diamond[data-joint="RightUpperArm"][data-time="0.8"]';
  await page.$eval(movingKey, node => node.scrollIntoView({block:'nearest'}));
  await page.click(movingKey);
  await page.keyboard.press('ArrowRight'); await page.keyboard.press('ArrowRight');
  if (!await page.evaluate(() => Math.abs(__buildkitAnimation.getDocument().actors[0].tracks.RightUpperArm[1].time - 26 / 30) < 1e-6 && document.activeElement.classList.contains('key-diamond'))) throw Error('Repeated key editing lost focus');
  await page.keyboard.press('ArrowLeft'); await page.keyboard.press('ArrowLeft');
  await page.$eval('#timeline-zoom', node => { node.value = '100'; node.dispatchEvent(new Event('input')); });
  const zoomed = await page.evaluate(() => ({ frameWidth: document.querySelector('.track-lane').clientWidth / (__buildkitAnimation.getDocument().duration * 30), scrollWidth: document.getElementById('timeline-scroll').scrollWidth, width: document.getElementById('timeline-scroll').clientWidth, body: document.body.scrollWidth }));
  if (Math.abs(zoomed.frameWidth - 24) > .1 || zoomed.scrollWidth <= zoomed.width || zoomed.body > 1280) throw Error(`Frame zoom failed: ${JSON.stringify(zoomed)}`);
  await page.screenshot({ path: path.join(outputDir, 'animation-frame-zoom.png') });
  await page.$eval('#timeline-zoom', node => { node.value = '0'; node.dispatchEvent(new Event('input')); });
  const background = await page.$eval('#viewport canvas', node => { const box = node.getBoundingClientRect(); return { x: box.left + 12, y: box.top + 12 }; });
  await page.mouse.click(background.x, background.y);
  if (!await page.evaluate(() => document.getElementById('selected-joint').textContent === 'No track selected' && document.getElementById('add-keyframe').disabled && !document.querySelector('.track-row.selected') && !document.querySelector('.joint-label:not([hidden])'))) throw Error('Background did not clear selection');
  await page.click('#animation-explorer button[data-joint="RightUpperArm"]');
  await page.mouse.move(background.x, background.y); await page.mouse.down(); await page.mouse.move(background.x + 30, background.y + 15, {steps:4}); await page.mouse.up();
  if (await page.$eval('#selected-joint', node => node.textContent === 'No track selected')) throw Error('Camera drag cleared selection');
  await page.click('#stop');
  await page.screenshot({ path: path.join(outputDir, "animation-authoring-initial-desktop.png") });
  const initial = await page.evaluate(() => ({ joints: document.querySelectorAll(".joint-label").length, frames: __buildkitAnimation.getDocument().actors[0].tracks.RightUpperArm.length, rotation: __buildkitAnimation.getJointRotation("RightUpperArm"), upper: __buildkitAnimation.getJointWorldPosition("RightUpperArm"), lower: __buildkitAnimation.getJointWorldPosition("RightLowerArm") }));
  if (initial.joints !== 16 || initial.frames !== 3 || !Array.isArray(initial.rotation) || initial.upper[1] === initial.lower[1]) throw new Error(`initial rig/bind check failed: ${JSON.stringify(initial)}`);
  await page.click('#animation-explorer button[data-joint="RightUpperArm"]');
  await page.$eval("#playhead", (input) => { input.value = "0.4"; input.dispatchEvent(new Event("input", { bubbles: true })); });
  if (await page.$('#pitch,#yaw,#roll,#joint-list')) throw Error('Legacy joint pose controls must be removed');
  await page.click('#selected-joint'); await page.keyboard.press('r');
  // Drive the renderer's joint-edit path rather than a removed numeric slider.
  await page.evaluate(() => { const transform = __buildkitAnimation.getTransform(); transform.dragging = true; transform.object.rotateZ(Math.PI / 6); transform.dispatchEvent({type:'objectChange'}); transform.dragging = false; });
  await page.click("#add-keyframe");
  const added = await page.evaluate(() => __buildkitAnimation.getDocument().actors[0].tracks.RightUpperArm.length);
  if (added !== 4) throw new Error(`add keyframe check failed: ${added}`);
  await page.click("#remove-keyframe");
  const removedAdded = await page.evaluate(() => __buildkitAnimation.getDocument().actors[0].tracks.RightUpperArm.length);
  if (removedAdded !== 3) throw new Error(`remove added keyframe check failed: ${removedAdded}`);
  await page.$eval("#playhead", (input) => { input.value = "0.8"; input.dispatchEvent(new Event("input", { bubbles: true })); });
  await page.click("#play");
  await new Promise((resolve) => setTimeout(resolve, 140));
  const playing = await page.evaluate(() => ({ playing: __buildkitAnimation.getPlaying(), rotation: __buildkitAnimation.getJointRotation("RightUpperArm") }));
  if (!playing.playing || !playing.rotation.some((value) => Math.abs(value) > 0.01)) throw new Error(`playback pose check failed: ${JSON.stringify(playing)}`);
  await page.click("#stop");
  await page.click("#insert");
  await page.waitForFunction(() => document.getElementById("status").textContent.includes("Inserted animation"));
  if (!insertPayload?.document || insertPayload.parent !== "ReplicatedStorage" || insertPayload.document.actors[0].tracks.RightUpperArm.length !== 3) throw new Error(`insert request check failed: ${JSON.stringify(insertPayload)}`);
  // Distinct per-joint keys, comments/easing, frame timer and collision-safe retiming.
  await page.$eval("#playhead", input => { input.value = ".8"; input.dispatchEvent(new Event("input")); });
  await page.select("#easing-style", "Sine"); await page.select("#easing-direction", "InOut");
  await page.$eval("#key-comment", input => input.value = "Shoulder turn cue");
  await page.$eval("#update-key", button => button.click());
  const edited = await page.evaluate(() => __buildkitAnimation.getDocument().actors[0].tracks.RightUpperArm[1]);
  if (edited.comment !== "Shoulder turn cue" || edited.easing.style !== "Sine") throw new Error("key metadata was not saved");
  await page.$eval("#key-time", input => input.value = "1"); await page.$eval("#move-key", button => button.click());
  if (await page.$eval("#timer", element => !element.textContent.startsWith("00:01:00"))) throw new Error("frame timer failed");
  await page.$eval("#undo", button => button.click());
  if (await page.evaluate(() => __buildkitAnimation.getDocument().actors[0].tracks.RightUpperArm[1].time !== .8)) throw new Error("key undo failed");
  const originalTracks = await page.evaluate(() => JSON.stringify(__buildkitAnimation.getDocument().actors[0].tracks));
  await page.$eval("#add-actor", button => button.click());
  await page.waitForFunction(() => __buildkitAnimation.getAvatarPreview().ready, { timeout: 120_000 });
  const multi = await page.evaluate(() => ({ actors: __buildkitAnimation.getDocument().actors.length, rows: document.querySelectorAll(".track-row").length, first: JSON.stringify(__buildkitAnimation.getDocument().actors[0].tracks) }));
  if (multi.actors !== 2 || multi.rows !== 33 || multi.first !== originalTracks) throw new Error(`multi-avatar failed: ${JSON.stringify(multi)}`);
  // Capture the real camera next to an avatar, including a rolled orientation.
  await page.$eval('#camera-mode', node => node.closest('details').open = true);
  await page.select("#camera-mode", "free");
  const captured = await page.evaluate(() => { const { camera } = __buildkitAnimation.getViewport(); camera.position.set(3.2, 4.4, -1.1); camera.rotation.set(.15, .5, .1); camera.fov = 52; camera.updateProjectionMatrix(); document.getElementById("capture-camera").click(); return { position: camera.position.toArray(), quaternion: camera.quaternion.toArray(), fov: camera.fov }; });
  const firstCamera = await page.evaluate(() => __buildkitAnimation.getDocument().camera.keyframes[0]);
  if (JSON.stringify(firstCamera.position) !== JSON.stringify(captured.position) || JSON.stringify(firstCamera.quaternion) !== JSON.stringify(captured.quaternion) || firstCamera.fov !== 52) throw new Error("camera capture did not match actual viewport");
  const framing = await page.evaluate(() => {
    const view = __buildkitAnimation.getViewport();
    const before = view.camera.projectionMatrix.toArray();
    view.resize({ width: 960, height: 540 });
    const after = view.camera.projectionMatrix.toArray(); view.resize();
    return { before, after };
  });
  if (framing.before.some((value, i) => Math.abs(value - framing.after[i]) > .005)) throw new Error("Editor and rendered shot framing differ");
  await page.$eval("#playhead", input => { input.value = "1"; input.dispatchEvent(new Event("input")); });
  await page.evaluate(() => { const { camera } = __buildkitAnimation.getViewport(); camera.position.x += 2; camera.fov = 72; document.getElementById("capture-camera").click(); });
  await page.$eval("#playhead", input => { input.value = ".5"; input.dispatchEvent(new Event("input")); });
  await page.$eval("#camera-preview", input => { input.checked = true; input.dispatchEvent(new Event("change")); });
  const midCamera = await page.evaluate(() => { const { camera } = __buildkitAnimation.getViewport(); return { x: camera.position.x, fov: camera.fov }; });
  if (Math.abs(midCamera.x - 4.2) > .00001 || Math.abs(midCamera.fov - 62) > .00001) throw new Error(`camera preview interpolation failed: ${JSON.stringify(midCamera)}`);
  await page.$eval("#camera-preview", input => { input.checked = false; input.dispatchEvent(new Event("change")); });
  const playbackCamera = await page.evaluate(async () => {
    const { sampleCamera } = await import("./animation-project.js");
    const { camera } = __buildkitAnimation.getViewport();
    camera.position.set(99, 99, 99);
    document.getElementById("play").click();
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const expected = sampleCamera(__buildkitAnimation.getDocument(), __buildkitAnimation.getTime());
    const actual = { position: camera.position.toArray(), quaternion: camera.quaternion.toArray(), fov: camera.fov };
    document.getElementById("play").click();
    return { expected, actual, restored: camera.position.toArray() };
  });
  for (const name of ["position", "quaternion"]) if (playbackCamera.actual[name].some((value, i) => Math.abs(value - playbackCamera.expected[name][i]) > 1e-6)) throw new Error(`Play did not use keyed camera ${name}`);
  if (Math.abs(playbackCamera.actual.fov - playbackCamera.expected.fov) > 1e-6 || playbackCamera.restored.some(value => value !== 99)) throw new Error("Camera FOV/playback restore failed");
  await page.$eval("#save", button => button.click());
  await page.$eval('#animation-library-save', button => button.click());
  await page.waitForSelector('#animation-library-list .bk-library-card');
  const libraryDocument = await page.evaluate(() => __buildkitAnimation.getDocument());
  await page.$eval('#name', input => { input.value = 'History regression'; input.dispatchEvent(new Event('change')); });
  await page.$eval('#animation-library-list button', button => button.click());
  if (JSON.stringify(await page.evaluate(() => __buildkitAnimation.getDocument())) !== JSON.stringify(libraryDocument)) throw Error('Library did not restore the complete animation');
  await page.$eval('#undo', button => button.click());
  if (await page.evaluate(() => __buildkitAnimation.getDocument().name) !== 'History regression') throw Error('Library load lost the prior history state');
  await page.$eval('#animation-history-list button[aria-current] + button', button => button.click());
  if (JSON.stringify(await page.evaluate(() => __buildkitAnimation.getDocument())) !== JSON.stringify(libraryDocument)) throw Error('History panel did not restore the selected state');
  await page.$$eval('.dock-tab', tabs => tabs.find(tab => tab.textContent === 'Animator history').click());
  await page.screenshot({path:path.join(outputDir, 'animation-history-desktop.png')});
  await page.$$eval('.dock-tab', tabs => tabs.find(tab => tab.textContent === 'Animator library').click());
  await page.waitForSelector('[data-avatar-preset="blue"]');
  await page.click('[data-avatar-preset="blue"]');
  if (!await page.$eval('#avatar-replace', button => button.disabled)) throw Error('Replacement must require an explicit target');
  const beforeReplacement = await page.evaluate(() => __buildkitAnimation.getDocument());
  await page.select('#avatar-replace-target', beforeReplacement.actors[1].id);
  await page.type('#avatar-library-search', 'Blue');
  if (await page.$$eval('[data-avatar-preset]', cards => cards.length) !== 1) throw Error('Avatar search did not filter the cards');
  if (JSON.stringify(await page.evaluate(() => __buildkitAnimation.getDocument())) !== JSON.stringify(beforeReplacement)) throw Error('Selecting/searching a card changed the animation');
  await page.waitForFunction(() => document.querySelector('[data-avatar-preset="blue"] img')?.naturalWidth === 160, {timeout:120000});
  await page.click('#avatar-replace');
  await page.waitForFunction(() => document.getElementById('status').textContent.startsWith('Replaced '), {timeout:120000});
  const replaced = await page.evaluate(() => __buildkitAnimation.getDocument());
  if (JSON.stringify(replaced.actors[0]) !== JSON.stringify(beforeReplacement.actors[0])) throw Error('Replaced the wrong avatar');
  if (replaced.actors[1].outfit.bodyColors.torso !== '2266cc' || replaced.actors[1].outfit.rigType !== beforeReplacement.actors[1].rig) throw Error('Replacement failed or changed the target rig');
  const {outfit: ignoredBefore, ...originalActor} = beforeReplacement.actors[1], {outfit: ignoredAfter, ...replacementActor} = replaced.actors[1];
  if (JSON.stringify(originalActor) !== JSON.stringify(replacementActor)) throw Error('Replacement changed tracks, placement or metadata');
  await page.screenshot({path:path.join(outputDir, 'animation-avatar-picker-desktop.png')});
  await page.$eval('#undo', button => button.click());
  if (JSON.stringify(await page.evaluate(() => __buildkitAnimation.getDocument())) !== JSON.stringify(beforeReplacement)) throw Error('Replacement undo failed');
  await page.screenshot({path:path.join(outputDir, 'animation-library-desktop.png')});
  await page.$$eval('.dock-tab', tabs => { tabs.find(tab => tab.textContent === 'Explorer').click(); tabs.find(tab => tab.textContent.startsWith('Timeline')).click(); });
  await page.$eval("#save", button => button.click());
  await page.waitForFunction(() => document.getElementById("status").textContent.startsWith("Saved project:"));
  await page.$eval("#export", button => button.click());
  await page.waitForFunction(() => document.getElementById("status").textContent.startsWith("Roblox assets exported:"));
  if (exportPayload?.document.actors.length !== 2 || exportPayload.document.camera.keyframes.length !== 2) throw new Error("export omitted tracks");
  await page.reload({ waitUntil: "networkidle0" }); await page.waitForFunction(() => Boolean(globalThis.__buildkitAnimation));
  if (await page.evaluate(() => __buildkitAnimation.getDocument().actors.length !== 2 || __buildkitAnimation.getDocument().actors[0].tracks.RightUpperArm[1].comment !== "Shoulder turn cue")) throw new Error("saved timeline did not survive reload");
  const desktopFinalLayout = await assertLayout(page, 1280, 900, "desktop final");
  await page.screenshot({ path: path.join(outputDir, "animation-authoring-final-desktop.png") });

  await page.close();
  const narrow = await browser.newPage();
  await narrow.setViewport({ width: 390, height: 700 });
  await narrow.goto(`http://127.0.0.1:${port}/animation.html`, { waitUntil: "networkidle0", timeout: 30_000 });
  await narrow.waitForFunction(() => Boolean(globalThis.__buildkitAnimation));
  await narrow.waitForFunction(() => globalThis.__buildkitAnimation.getAvatarPreview().ready, { timeout: 120_000 });
  const narrowLayout = await assertLayout(narrow, 390, 700, "narrow initial");
  await narrow.screenshot({ path: path.join(outputDir, "animation-authoring-initial-narrow.png") });
  await narrow.click("#play");
  await new Promise((resolve) => setTimeout(resolve, 120));
  await narrow.click("#stop");
  await narrow.$eval("#authoring .panel-body", (element) => { element.scrollTop = element.scrollHeight; });
  const narrowFinalLayout = await assertLayout(narrow, 390, 700, "narrow final");
  await narrow.screenshot({ path: path.join(outputDir, "animation-authoring-final-narrow.png") });
  await narrow.$$eval('.dock-tab', tabs => tabs.find(tab => tab.textContent === 'Animator library').click());
  await narrow.type('#avatar-library-search', 'Blue');
  await narrow.click('[data-avatar-preset="blue"]');
  await narrow.waitForFunction(() => document.querySelector('[data-avatar-preset="blue"] img')?.naturalWidth === 160, {timeout:120000});
  await narrow.$eval('#avatar-replace', button => button.scrollIntoView({block:'nearest'}));
  const pickerBounds = await narrow.$$eval('#animation-avatar-library-cards, #avatar-replace, #avatar-library-search', nodes => nodes.map(node => {
    const box = node.getBoundingClientRect(), parent = node.closest('.panel-section-body').getBoundingClientRect();
    return {left:box.left, right:box.right, parentLeft:parent.left, parentRight:parent.right};
  }));
  if (pickerBounds.some(box => box.left < box.parentLeft - 1 || box.right > box.parentRight + 1 || box.right > 390)) throw Error('Avatar picker escaped its narrow panel');
  await narrow.screenshot({path:path.join(outputDir, 'animation-avatar-picker-narrow.png')});
  await narrow.close();
  if (errors.length) throw new Error(`Browser errors: ${errors.join("; ")}`);
  console.log(JSON.stringify({ initial, added, removedAdded, playing, layouts: { desktopInitialLayout, desktopFinalLayout, narrowLayout, narrowFinalLayout }, screenshots: ["animation-authoring-initial-desktop.png", "animation-authoring-final-desktop.png", "animation-authoring-initial-narrow.png", "animation-authoring-final-narrow.png"] }));
} finally {
  await browser.close();
  server.close();
}
