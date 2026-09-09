import * as THREE from "three";
import { initScene } from "./shared.js";
import { setupPanelLayout } from "./panel-layout.js";
import { applyWorkbenchNavigation } from "./workbench-nav.js";
import { loadLiveAvatar } from "./avatar-model.js";
import { setupDirectorCamera } from "./director-camera.js";
import { createDirectorHistory } from "./director-history.js";
import { RIG_JOINTS, clone } from "./animation-model.js";
import { toAnimationProject, validateProject, createActor, sampleActor, sampleCamera, snapTime, timelineTime, keyAt, upsertKey, moveKey, formatTime } from "./animation-project.js";
import { createAnimationVfx } from "./animation-vfx.js";

const $ = id => document.getElementById(id), status = $("status"), viewport = $("viewport"), playhead = $("playhead");
let project = toAnimationProject(), actorId = project.actors[0].id, selected = "RightUpperArm", playing = false, time = 0, draft = null, outfits = [], disposed = false;
const history = createDirectorHistory(project), characters = new Map(), labels = new Map();
// Keep the authored shot identical when docks move or the preview is rendered at 16:9.
const view = await initScene({ container: viewport, studio: true, aspect: 16 / 9 });
const { scene, camera, renderer, controls } = view;
camera.position.set(0, 3, -12); controls.target.set(0, 3, 0); camera.fov = 60; camera.updateProjectionMatrix(); controls.update();
let navigation, savedCamera = null;
function navigate() { controls.enabled = $("camera-mode").value === "orbit"; navigation = setupDirectorCamera({ camera, controls, element: renderer.domElement, mode: $("camera-mode").value, speed: 7, onFrame: view.onFrame }); }
navigate();
renderer.domElement.setAttribute("aria-label", "Animation viewport. Click a body part to select its track. Right-drag to navigate.");
const selectionBox = new THREE.BoxHelper(undefined, 0x4da7ff); selectionBox.visible = false; scene.add(selectionBox);
const actor = () => project.actors.find(item => item.id === actorId) || project.actors[0];
const keys = () => selected === "Camera" ? project.camera.keyframes : selected ? (actor().tracks[selected] ||= []) : [];
const report = fn => async (...args) => { try { await fn(...args); } catch (error) { status.textContent = error.message; } };
function record(label) { project = validateProject(project); history.record(project, label); renderTimeline(); updateHistory(); vfx.refresh(); }
function edit(label, fn) { const before = clone(project); try { fn(); record(label); } catch (error) { project = before; throw error; } }
function updateHistory() { const state = history.state(); $("undo").disabled = !state.canUndo; $("redo").disabled = !state.canRedo; }
function cameraPreview(enabled) {
  if (enabled && project.camera.keyframes.length) {
    if (!savedCamera) { savedCamera = { position: camera.position.clone(), quaternion: camera.quaternion.clone(), fov: camera.fov, target: controls.target.clone() }; navigation?.dispose(); navigation = null; controls.enabled = false; }
    const frame = sampleCamera(project, time);
    camera.position.fromArray(frame.position); camera.quaternion.fromArray(frame.quaternion); camera.fov = frame.fov; camera.updateProjectionMatrix();
  } else if (savedCamera) {
    const previous = savedCamera; camera.position.copy(previous.position); camera.quaternion.copy(previous.quaternion); camera.fov = previous.fov; controls.target.copy(previous.target); camera.updateProjectionMatrix(); savedCamera = null; navigate(); camera.quaternion.copy(previous.quaternion);
  }
}
function playbackButtons() { for (const id of ["play", "timeline-play"]) { $(id).textContent = playing ? "Pause" : "Play"; $(id).setAttribute("aria-label", playing ? "Pause animation" : "Play animation"); $(id).setAttribute("aria-pressed", String(playing)); } }
function pause() { playing = false; playbackButtons(); cameraPreview($("camera-preview").checked); }
function seek(next) { pause(); time = Math.max(0, Math.min(project.duration, next)); draft = null; playhead.value = time; refreshSelection(); renderTimeline(); renderPose(); }

const vfx = createAnimationVfx({ view, getProject: () => project, getTime: () => time, edit, seek, container: $("animation-vfx"), status, resolveOrigin(cue, at) {
  if (!cue.actorId) return new THREE.Matrix4();
  const item = project.actors.find(a => a.id === cue.actorId), entry = characters.get(cue.actorId);
  if (!item || !entry?.model) return null;
  const part = entry.parts.get(cue.joint);
  if (!part) return null;
  if (Math.abs(at - time) < 1e-7) return part.matrixWorld.clone();
  const original = sampleActor(item, time); if (draft && item.id === actorId && selected !== "Camera") original[selected] = draft;
  try { entry.model.setPose({ poses: sampleActor(item, at) }, { space: "studio" }); entry.model.object.updateMatrixWorld(true); return part.matrixWorld.clone(); }
  finally { entry.model.setPose({ poses: original }, { space: "studio" }); entry.model.object.updateMatrixWorld(true); }
} });

function baseOutfit(rig) { return { assets: [], rigType: rig, bodyColors: Object.fromEntries(["head", "torso", "leftArm", "rightArm", "leftLeg", "rightLeg"].map(name => [name, "c08e6c"])) }; }
function currentOutfit() { try { const value = JSON.parse(localStorage.getItem("buildkit.avatar.last.v1") || "null"); return value && Array.isArray(value.assets) ? value : null; } catch { return null; } }
function outfitChoice() {
  let outfit;
  if ($("avatar-outfit").value === "project") return clone(actor().outfit || baseOutfit(actor().rig));
  if ($("avatar-outfit").value === "current") outfit = currentOutfit();
  else if ($("avatar-outfit").value !== "base") outfit = outfits.find(item => item.id === $("avatar-outfit").value)?.outfit;
  return { ...(outfit || baseOutfit(actor().rig)), rigType: actor().rig };
}
async function syncCharacters() {
  for (const [id, entry] of characters) if (!project.actors.some(item => item.id === id)) { entry.model?.object.removeFromParent(); entry.model?.dispose(); characters.delete(id); }
  await Promise.all(project.actors.map(async item => {
    const outfit = { ...(item.outfit || baseOutfit(item.rig)), rigType: item.rig }, signature = JSON.stringify(outfit);
    if (characters.get(item.id)?.signature === signature) return;
    const previous = characters.get(item.id); previous?.model?.object.removeFromParent(); previous?.model?.dispose();
    const entry = { signature, model: null, parts: new Map(), error: "", lastPose: "" }; characters.set(item.id, entry);
    try {
      const model = await loadLiveAvatar(outfit);
      if (disposed || characters.get(item.id) !== entry) { model.dispose(); return; }
      if (model.outfit?.rigType !== item.rig) { model.dispose(); throw new Error(`Outfit requires ${model.outfit?.rigType}`); }
      entry.model = model;
      model.object.traverse(node => { if (node.isMesh && !entry.parts.has(node.userData.avatarPartName)) entry.parts.set(node.userData.avatarPartName, node); });
      scene.add(model.object);
    } catch (error) { if (characters.get(item.id) === entry) entry.error = error.message; }
  }));
  renderPose();
}
async function loadOutfits() {
  try { const result = await request("/avatar/library"); outfits = result.outfits || []; } catch { /* base and current remain usable */ }
  $("avatar-outfit").replaceChildren(new Option("Project outfit", "project"), new Option("Current Avatar", "current"), new Option("Base character", "base"), ...outfits.map(item => new Option(item.name, item.id)));
  $("avatar-outfit").value = actor().outfit ? "project" : "base";
}
function renderPose() {
  for (const item of project.actors) {
    const entry = characters.get(item.id); if (!entry?.model) continue;
    const poses = sampleActor(item, time); if (draft && item.id === actorId && selected !== "Camera") poses[selected] = draft;
    const signature = JSON.stringify(poses);
    if (signature !== entry.lastPose) { entry.model.setPose({ poses }, { space: "studio" }); entry.lastPose = signature; }
    entry.model.object.position.fromArray(item.position); entry.model.object.rotation.set(...item.rotation, "XYZ"); entry.model.object.updateMatrixWorld(true);
  }
  const current = characters.get(actorId), mesh = current?.parts.get(selected);
  selectionBox.visible = Boolean(mesh); if (mesh) selectionBox.setFromObject(mesh);
  for (const [joint, label] of labels) {
    const part = current?.parts.get(joint); label.hidden = joint !== selected || !part; if (label.hidden) continue;
    const point = new THREE.Box3().setFromObject(part).getCenter(new THREE.Vector3()).project(camera);
    const canvas = renderer.domElement;
    label.style.left = `${canvas.offsetLeft + (point.x + 1) * canvas.clientWidth / 2}px`; label.style.top = `${canvas.offsetTop + (1 - point.y) * canvas.clientHeight / 2}px`;
    label.hidden = point.z < -1 || point.z > 1 || Math.abs(point.x) > 1 || Math.abs(point.y) > 1;
  }
  $("avatar-status").textContent = current?.error ? `Character unavailable: ${current.error}` : current?.model ? `${actor().rig} · ${project.actors.length} avatar(s)` : "Loading character…";
  $("timer").textContent = `${formatTime(time, project.fps)} / ${formatTime(project.duration, project.fps)}`;
  cameraPreview(playing || $("camera-preview").checked);
  vfx.render(time);
  $("keyframes").style.setProperty("--playhead", `${time / project.duration * 100}%`);
}
function refreshSelection() {
  $("selected-joint").textContent = selected === null ? "No track selected" : selected === "Camera" ? "Camera · CFrame / FOV" : `${actor().name} / ${selected}`;
  const pose = selected === "Camera" ? null : (draft || sampleActor(actor(), time)[selected]);
  for (const [index, name] of ["pitch", "yaw", "roll"].entries()) { $(name).disabled = !pose; const degrees = (pose?.rotation[index] || 0) * 180 / Math.PI; $(name).value = degrees; $(`${name}-value`).textContent = `${degrees.toFixed(1)}°`; }
  for (const [index, axis] of ["x", "y", "z"].entries()) { $(`pose-${axis}`).disabled = !pose; $(`pose-${axis}`).value = pose?.position[index] || 0; }
  $("add-keyframe").disabled = !pose;
  const key = keyAt(keys(), time);
  $("camera-cut").disabled = selected !== "Camera"; $("camera-cut").checked = selected === "Camera" && Boolean(key?.cut);
  $("key-time").value = time; $("key-time").max = project.duration; $("key-time").step = 1 / project.fps;
  $("easing-style").value = key?.easing?.style || "Linear"; $("easing-direction").value = key?.easing?.direction || "InOut"; $("key-comment").value = key?.comment || "";
  $("remove-keyframe").disabled = !key; $("move-key").disabled = !key; $("update-key").disabled = !key;
  $("joint-list").querySelectorAll("button").forEach(button => button.classList.toggle("active", button.textContent === selected));
}
function selectTrack(id, joint) { pause(); actorId = id; selected = joint; draft = null; renderActor(); renderTimeline(); renderPose(); }
function renderActor() {
  const item = actor(); actorId = item.id;
  if (selected !== null && selected !== "Camera" && !RIG_JOINTS[item.rig].includes(selected)) selected = RIG_JOINTS[item.rig][0];
  $("actor").replaceChildren(...project.actors.map(item => new Option(item.name, item.id))); $("actor").value = actorId;
  $("actor-name").value = item.name; $("rig").value = item.rig; $("priority").value = item.priority;
  $("avatar-outfit").value = item.outfit ? "project" : "base";
  ["x", "y", "z"].forEach((axis, i) => $(`actor-${axis}`).value = item.position[i]); $("actor-heading").value = item.rotation[1] * 180 / Math.PI;
  $("remove-actor").disabled = project.actors.length === 1; $("add-actor").disabled = project.actors.length >= 8;
  $("joint-list").replaceChildren(...RIG_JOINTS[item.rig].map(joint => { const button = document.createElement("button"); button.textContent = joint; button.onclick = () => selectTrack(actorId, joint); return button; }));
  labels.forEach(label => label.remove()); labels.clear();
  for (const joint of RIG_JOINTS[item.rig]) { const label = document.createElement("button"); label.type = "button"; label.className = "joint-label"; label.textContent = joint; label.onclick = () => selectTrack(actorId, joint); label.hidden = true; viewport.append(label); labels.set(joint, label); }
  refreshSelection();
}
function renderTimeline() {
  const container = $("keyframes"); container.replaceChildren();
  const ruler = document.createElement("div"); ruler.className = "timeline-ruler";
  container.append(ruler);
  function row(id, joint, frames, name) {
    const row = document.createElement("div"); row.className = "track-row"; row.classList.toggle("selected", (joint === "Camera" || id === actorId) && joint === selected);
    const label = document.createElement("button"); label.className = "track-label"; label.textContent = name; label.title = name; label.onclick = () => { selectTrack(id, joint); container.focus({preventScroll:true}); };
    const lane = document.createElement("div"); lane.className = "track-lane";
    lane.onclick = event => { if (event.target !== lane) return; const box = lane.getBoundingClientRect(), next = snapTime(project, (event.clientX - box.left) / box.width * project.duration); selectTrack(id, joint); seek(next); container.focus({preventScroll:true}); };
    for (const frame of frames) {
      const button = document.createElement("button"); button.className = "key-diamond"; button.textContent = "◆"; button.style.left = `${frame.time / project.duration * 100}%`; button.classList.toggle("active", Math.abs(frame.time - time) < 1e-6); button.classList.toggle("has-comment", Boolean(frame.comment));
      Object.assign(button.dataset, {actor:id, joint, time:String(frame.time)});
      button.title = `${name} · ${frame.time.toFixed(3)}s · ${frame.easing?.style || "Linear"} ${frame.easing?.direction || "Out"}${frame.comment ? `\n${frame.comment}` : ""}`; button.setAttribute("aria-label", button.title);
      button.onclick = () => { selectTrack(id, joint); seek(frame.time); focusKey(id, joint, frame.time); };
      button.onkeydown = report(event => {
        if (!["ArrowLeft", "ArrowRight", "Delete"].includes(event.key)) return;
        event.preventDefault(); selectTrack(id, joint); time = frame.time;
        try { if (event.key === "Delete") removeKey(); else { const next = snapTime(project, time + (event.key === "ArrowLeft" ? -1 : 1) / project.fps); edit("Move key", () => moveKey(keys(), time, next)); seek(next); } }
        finally { focusKey(id, joint, time); }
      });
      lane.append(button);
    }
    row.append(label, lane); container.append(row);
  }
  for (const item of project.actors) {
    const heading = document.createElement("button"); heading.className = "track-group"; heading.textContent = `${item.name} · ${item.rig}`; heading.onclick = () => selectTrack(item.id, RIG_JOINTS[item.rig].includes(selected) ? selected : RIG_JOINTS[item.rig][0]); container.append(heading);
    for (const joint of RIG_JOINTS[item.rig]) row(item.id, joint, item.tracks[joint] || [], joint);
  }
  row(actorId, "Camera", project.camera.keyframes, "Camera · CFrame / FOV");
  vfx.tracks(container);
  container.style.setProperty("--playhead", `${time / project.duration * 100}%`);
  scaleTimeline();
}
function focusKey(id, joint, at) {
  const key = [...$("keyframes").querySelectorAll('.key-diamond')].find(node => node.dataset.actor === id && node.dataset.joint === joint && Math.abs(Number(node.dataset.time) - at) < 1e-6);
  (key || $("keyframes")).focus({preventScroll:true});
  key?.scrollIntoView({block:'nearest', inline:'nearest'});
}
function timelineRuler() {
  const scroll = $("timeline-scroll"), lane = $("keyframes").querySelector('.track-lane'), ruler = $("keyframes").querySelector('.timeline-ruler');
  if (!lane || !ruler) return;
  const frames = project.duration * project.fps, width = lane.clientWidth, pixels = width / frames;
  const gutter = lane.getBoundingClientRect().left - scroll.getBoundingClientRect().left + scroll.scrollLeft;
  const step = Math.max(1, Math.ceil(56 / pixels));
  const first = Math.max(0, Math.floor((scroll.scrollLeft - gutter) / pixels / step) * step), last = Math.min(frames, (scroll.scrollLeft + scroll.clientWidth - gutter) / pixels + step);
  ruler.replaceChildren();
  // Only visible ruler labels are needed, even on a 600-second zoomed-in clip.
  for (let frame = first; frame <= last; frame += step) { const mark = document.createElement('span'); mark.textContent = `${frame}f`; mark.title = formatTime(frame / project.fps, project.fps); mark.style.left = `${frame / frames * 100}%`; ruler.append(mark); }
  $("keyframes").style.setProperty('--tick-width', `${pixels >= 6 ? pixels : pixels * step}px`);
}
function scaleTimeline(anchor = null) {
  const scroll = $("timeline-scroll"), container = $("keyframes");
  const gutter = parseFloat(getComputedStyle(container).getPropertyValue('--track-label')) + 30;
  const fit = Math.max(40, scroll.clientWidth - gutter), zoom = Number($("timeline-zoom").value) / 100;
  const laneWidth = fit * Math.pow(Math.max(1, project.duration * project.fps * 24 / fit), zoom);
  container.style.width = `${gutter + laneWidth}px`;
  $("timeline-zoom-value").textContent = zoom ? `${(laneWidth / fit).toFixed(1)}×` : 'Fit';
  if (anchor) scroll.scrollLeft = gutter - 20 + anchor.fraction * laneWidth - anchor.x;
  timelineRuler();
}
function metadata() { return { easing: { style: $("easing-style").value, direction: $("easing-direction").value }, comment: $("key-comment").value, ...(selected === "Camera" ? { cut: $("camera-cut").checked } : {}) }; }
function addKey() { if (!selected || selected === "Camera") return; pause(); const pose = draft || sampleActor(actor(), time)[selected]; edit("Key joint", () => upsertKey(keys(), { ...clone(pose), time, ...metadata() })); draft = null; refreshSelection(); status.textContent = `Keyed ${selected} at ${time.toFixed(3)}s`; }
function removeKey() { pause(); edit("Remove key", () => { const key = keyAt(keys(), time); if (!key) throw new Error("Select a keyframe first"); keys().splice(keys().indexOf(key), 1); }); draft = null; refreshSelection(); }
function setProject(input, resetHistory = true) {
  const next = toAnimationProject(input);
  if (input.version === 1 && currentOutfit()) next.actors[0].outfit = { ...currentOutfit(), rigType: next.actors[0].rig };
  pause(); $("camera-preview").checked = false; cameraPreview(false); project = next; draft = null; time = 0;
  $("name").value = project.name; $("duration").value = $("timeline-duration").value = project.duration; $("fps").value = project.fps; $("looping").checked = project.looping; playhead.max = project.duration; playhead.step = "any"; playhead.value = 0;
  if (resetHistory) history.reset(project); renderActor(); renderTimeline(); updateHistory(); vfx.refresh(); void syncCharacters();
}

$("actor").onchange = () => selectTrack($("actor").value, selected);
$("add-actor").onclick = report(() => { edit("Add avatar", () => { const next = createActor($("rig").value, `avatar-${crypto.randomUUID().slice(0, 8)}`, `Avatar ${project.actors.length + 1}`); next.position[0] = project.actors.length * 4; project.actors.push(next); actorId = next.id; }); renderActor(); void syncCharacters(); });
$("remove-actor").onclick = report(() => { if (project.actors.length === 1 || !confirm(`Remove ${actor().name} and its animation tracks?`)) return; edit("Remove avatar", () => { project.actors = project.actors.filter(item => item.id !== actorId); actorId = project.actors[0].id; }); renderActor(); void syncCharacters(); });
$("actor-name").onchange = report(() => { edit("Rename avatar", () => actor().name = $("actor-name").value.trim()); renderActor(); });
$("rig").onchange = report(() => { const rig = $("rig").value; if (Object.values(actor().tracks).some(keys => keys.length) && !confirm("Changing this avatar's rig clears its joint tracks. Continue?")) { $("rig").value = actor().rig; return; } edit("Change rig", () => { actor().rig = rig; actor().tracks = createActor(rig).tracks; if (actor().outfit) actor().outfit.rigType = rig; }); renderActor(); void syncCharacters(); });
$("priority").onchange = report(() => edit("Priority", () => actor().priority = $("priority").value));
for (const [index, axis] of ["x", "y", "z"].entries()) $(`actor-${axis}`).onchange = report(() => edit("Avatar placement", () => actor().position[index] = Number($(`actor-${axis}`).value)));
$("actor-heading").onchange = report(() => edit("Avatar heading", () => actor().rotation[1] = Number($("actor-heading").value) * Math.PI / 180));
$("avatar-outfit").onchange = report(() => { edit("Avatar outfit", () => actor().outfit = outfitChoice()); return syncCharacters(); });
$("reload-avatar").onclick = report(async () => { const outfit = outfitChoice(); await loadOutfits(); edit("Reload outfit", () => actor().outfit = outfit); const entry = characters.get(actorId); if (entry) entry.signature = ""; await syncCharacters(); });
for (const id of ["name", "duration", "timeline-duration", "fps", "looping"]) $(id).onchange = report(() => {
  if (id === "timeline-duration") $("duration").value = $(id).value;
  try { edit("Project settings", () => { project.name = $("name").value.trim(); project.duration = Number($("duration").value); project.fps = Number($("fps").value); project.looping = $("looping").checked; }); playhead.max = project.duration; seek(Math.min(time, project.duration)); }
  finally { $("name").value = project.name; $("duration").value = $("timeline-duration").value = project.duration; $("fps").value = project.fps; $("looping").checked = project.looping; }
});
playhead.oninput = () => seek(snapTime(project, Number(playhead.value)));
$("timeline").addEventListener('keydown', event => {
  if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) return;
  if (event.target !== playhead && event.target.closest('input,select,textarea,[contenteditable="true"]')) return;
  if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') { event.preventDefault(); seek(snapTime(project, time + (event.key === 'ArrowLeft' ? -1 : 1) / project.fps)); }
  else if (event.code === 'Space' && !event.target.closest('button')) { event.preventDefault(); $("timeline-play").click(); }
});
$("timeline-zoom").oninput = () => scaleTimeline({fraction:time / project.duration, x:$("timeline-scroll").clientWidth / 2});
$("timeline-scroll").addEventListener('scroll', timelineRuler);
$("timeline-scroll").addEventListener('wheel', event => {
  if (!event.ctrlKey) return;
  event.preventDefault();
  const lane = $("keyframes").querySelector('.track-lane'); if (!lane) return;
  const box = lane.getBoundingClientRect(), scroll = $("timeline-scroll").getBoundingClientRect();
  $("timeline-zoom").value = Math.max(0, Math.min(100, Number($("timeline-zoom").value) - Math.sign(event.deltaY) * 5));
  scaleTimeline({fraction:Math.max(0, Math.min(1, (event.clientX - box.left) / box.width)), x:event.clientX - scroll.left});
}, {passive:false});
let timelineWidth = 0;
const timelineResize = new ResizeObserver(() => { const width = $("timeline-scroll").clientWidth; if (width !== timelineWidth) { timelineWidth = width; scaleTimeline(); } });
timelineResize.observe($("timeline-scroll"));
$("add-keyframe").onclick = report(addKey); $("remove-keyframe").onclick = report(removeKey);
for (const [index, name] of ["pitch", "yaw", "roll"].entries()) $(name).oninput = () => { if (selected === "Camera") return; pause(); draft ||= sampleActor(actor(), time)[selected]; draft.rotation[index] = Number($(name).value) * Math.PI / 180; $(`${name}-value`).textContent = `${$(name).value}°`; renderPose(); };
for (const [index, axis] of ["x", "y", "z"].entries()) $(`pose-${axis}`).oninput = () => { if (selected === "Camera") return; pause(); draft ||= sampleActor(actor(), time)[selected]; draft.position[index] = Number($(`pose-${axis}`).value); renderPose(); };
$("update-key").onclick = report(() => { edit("Key easing / comment", () => { const key = keyAt(keys(), time); if (!key) throw new Error("Select a keyframe first"); Object.assign(key, metadata()); }); refreshSelection(); });
$("move-key").onclick = report(() => { const next = snapTime(project, Number($("key-time").value)); edit("Move key", () => moveKey(keys(), time, next)); seek(next); });
$("capture-camera").onclick = report(() => {
  if (savedCamera) throw new Error("Stop playback and uncheck Preview camera track before capturing a new view");
  // Capture the actual camera, including roll. Never substitute orbit target or avatar position.
  const frame = { time, position: camera.position.toArray(), quaternion: camera.quaternion.toArray(), fov: camera.fov };
  edit("Capture camera", () => { const existing = keyAt(project.camera.keyframes, time); upsertKey(project.camera.keyframes, { ...frame, easing: existing?.easing || { style: "Sine", direction: "InOut" }, comment: existing?.comment || "" }); }); selectTrack(actorId, "Camera"); status.textContent = `Captured current camera at ${time.toFixed(3)}s`;
});
$("camera-mode").onchange = () => { if (!savedCamera) navigation.setMode($("camera-mode").value); };
$("camera-preview").onchange = () => cameraPreview($("camera-preview").checked);
$("fov").oninput = () => { if (savedCamera) { status.textContent = "Leave camera preview to change the view"; return; } camera.fov = Number($("fov").value); camera.updateProjectionMatrix(); $("fov-value").textContent = `${camera.fov}°`; };
$("play").onclick = $("timeline-play").onclick = () => { if (playing) { pause(); return; } if (time >= project.duration) time = 0; draft = null; playing = true; playbackButtons(); };
$("stop").onclick = () => seek(0);
for (const [id, delta] of [["undo", -1], ["redo", 1]]) $(id).onclick = () => { const next = history.select(history.state().index + delta); if (next) setProject(next, false); };

async function request(url, body) { const response = await fetch(url, body === undefined ? undefined : { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }); const result = await response.json(); if (!response.ok || result.ok === false) throw new Error(result.error || `Request failed (${response.status})`); return result; }
$("save").onclick = report(async () => { const result = await request("/animation/saved", { document: validateProject(project) }); localStorage.setItem("buildkit.animation", JSON.stringify(project)); status.textContent = `Saved project: ${result.directory}`; });
$("export").onclick = report(async () => { const button = $("export"); button.disabled = true; try { const result = await request("/animation/action", { action: "export", document: validateProject(project) }); status.textContent = `Roblox assets exported: ${result.saved.directory} · publish in Studio for asset IDs`; status.title = status.textContent; } finally { button.disabled = false; } });
$("insert").onclick = report(async () => { const button = $("insert"); button.disabled = true; try { await request("/animation/insert", { document: validateProject(project), parent: "ReplicatedStorage" }); status.textContent = `Inserted animations for ${project.actors.length} avatar(s) into Studio`; } finally { button.disabled = false; } });
$("import").onclick = () => $("file").click(); $("file").onchange = report(async event => { const file = event.target.files[0]; if (!file) return; if (file.size > 8 * 1024 * 1024) throw new Error("Project file exceeds 8 MiB"); setProject(JSON.parse(await file.text())); event.target.value = ""; status.textContent = "Imported animation project"; });

const raycaster = new THREE.Raycaster(); let pointerStart;
renderer.domElement.addEventListener("pointerdown", event => { if (event.button === 0) pointerStart = [event.clientX, event.clientY]; });
renderer.domElement.addEventListener("pointerup", event => {
  if (event.button !== 0 || !pointerStart) return; const start = pointerStart; pointerStart = null; if (Math.hypot(event.clientX - start[0], event.clientY - start[1]) > 4) return;
  const box = renderer.domElement.getBoundingClientRect(); raycaster.setFromCamera(new THREE.Vector2((event.clientX - box.left) / box.width * 2 - 1, 1 - (event.clientY - box.top) / box.height * 2), camera);
  const hits = [...characters.entries()].flatMap(([id, entry]) => entry.model ? raycaster.intersectObject(entry.model.object, true).filter(hit => RIG_JOINTS[project.actors.find(item => item.id === id).rig].includes(hit.object.userData.avatarPartName)).map(hit => ({ id, hit })) : []).sort((a, b) => a.hit.distance - b.hit.distance);
  if (hits[0]) selectTrack(hits[0].id, hits[0].hit.object.userData.avatarPartName);
  else { selected = null; draft = null; renderActor(); renderTimeline(); renderPose(); }
});
const compact = innerWidth <= 760;
setupPanelLayout({ panels: [$("authoring"), $("timeline")], toolbar: $("toolbar"), menu: $("panel-menu-list"), storageKey: `buildkit.animation.panels.v2.${compact ? "compact" : "desktop"}`, defaultDock: compact ? { authoring: "top", timeline: "bottom" } : { authoring: "left", timeline: "bottom" }, dockSizes: compact ? { top: 205, bottom: 185 } : { left: 300, bottom: 280 }, onViewportChange: ({ left, top, width, height }) => { Object.assign(viewport.style, { left: `${left}px`, top: `${top}px`, width: `${width}px`, height: `${height}px`, right: "auto", bottom: "auto" }); view.resize(); } });
applyWorkbenchNavigation(document, { page: "animation" });
try {
  const outfit = currentOutfit();
  if (outfit) project.actors[0].outfit = { ...outfit, rigType: project.actors[0].rig };
  const result = await request("/animation/saved"); setProject(result.document || JSON.parse(localStorage.getItem("buildkit.animation") || "null") || project);
}
catch (error) { setProject(project); status.textContent = `Could not load saved project: ${error.message}`; }
void loadOutfits();
globalThis.__buildkitAnimation = {
  getDocument: () => clone(project), getPlaying: () => playing, getTime: () => time, setDocument: setProject,
  getActorPreviews: () => project.actors.map(item => ({ id: item.id, ready: Boolean(characters.get(item.id)?.model), error: characters.get(item.id)?.error || "" })),
  renderAt: next => { pause(); time = timelineTime(project, next); draft = null; renderPose(); view.render(); },
  getAvatarPreview: () => { const current = characters.get(actorId); return { open: true, ready: Boolean(current?.model), error: current?.error || "", mappedJoints: Object.fromEntries((current?.model?.joints || []).map(joint => [joint.part1, joint.name])) }; },
  getJointRotation: joint => characters.get(actorId)?.model?.getJointPose(joint, { space: "studio" })?.rotation || null,
  getJointWorldPosition: joint => { const mesh = characters.get(actorId)?.parts.get(joint); return mesh ? new THREE.Box3().setFromObject(mesh).getCenter(new THREE.Vector3()).toArray() : null; },
  getModel: () => characters.get(actorId)?.model, getViewport: () => view,
  getVfxStats: () => vfx.getStats(),
};
view.onFrame((now, elapsed) => { if (playing) { const next = time + elapsed; time = timelineTime(project, next, true); playhead.value = time; if (!project.looping && next >= project.duration) pause(); } renderPose(); });
view.setCaptureSource({
  duration: () => project.duration,
  snapshot: () => ({ time, playing, draft, preview: $("camera-preview").checked }),
  async ready() { if (project.actors.some(item => !characters.get(item.id)?.model)) throw Error("Wait for all animation avatars to load before capturing"); await vfx.ready(); },
  renderAt: next => { playing = false; draft = null; time = timelineTime(project, next); $("camera-preview").checked = true; renderPose(); },
  restore: state => { time = state.time; playing = state.playing; draft = state.draft; $("camera-preview").checked = state.preview; renderPose(); },
});
addEventListener("pagehide", event => { if (!event.persisted) { disposed = true; timelineResize.disconnect(); vfx.dispose(); for (const entry of characters.values()) entry.model?.dispose(); navigation?.dispose(); selectionBox.geometry.dispose(); selectionBox.material.dispose(); } });
