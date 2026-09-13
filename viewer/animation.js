import * as THREE from "three";
import { createLibraryCard, libraryDeleteButton, replaceLibraryCards } from './library-card.js';
import { libraryThumbnail } from './library-thumbnail.js';
import { confirmDialog } from './confirm-dialog.js';
import { emptyAnimationProject, animationOntoAvatar } from './animation-library.js';
import { avatarThumbnail } from './avatar-thumbnail.js';
import { retargetAnimation } from './animation-retarget.js';
import { animationQuality } from './animation-quality.js';
import { initScene, addPart } from "./shared.js";
import { disposeObject } from './viewport.js';
import { directorPropPart } from './director-scene.js';
import { setupPanelLayout } from "./panel-layout.js";
import { applyWorkbenchNavigation } from "./workbench-nav.js";
import { loadLiveAvatar } from "./avatar-model.js";
import { setupDirectorCamera } from "./director-camera.js";
import { createDirectorHistory } from "./director-history.js";
import { RIG_JOINTS, clone } from "./animation-model.js";
import { toAnimationProject, validateProject, createActor, sampleActor, sampleCamera, snapTime, timelineTime, keyAt, upsertKey, moveKey, formatTime } from "./animation-project.js";
import { createAnimationVfx } from "./animation-vfx.js";
import { setupAnimationTransform } from "./animation-transform.js";

const $ = id => document.getElementById(id), status = $("status"), viewport = $("viewport"), playhead = $("playhead");
let project = toAnimationProject(), actorId = project.actors[0].id, selected = "RightUpperArm", playing = false, time = 0, draft = null, outfits = [], disposed = false;
const history = createDirectorHistory(project), characters = new Map(), labels = new Map();
const collapsedActors = new Set();
// Keep the authored shot identical when docks move or the preview is rendered at 16:9.
const view = await initScene({ container: viewport, studio: true, aspect: 16 / 9 });
const { scene, camera, renderer, controls } = view;
const propsRoot = new THREE.Group(); propsRoot.name = 'Animator scene props'; scene.add(propsRoot);
let renderedProps = null, propPresets = [];
function renderProps() {
  if (renderedProps === project.props) return;
  renderedProps = project.props;
  for (const child of [...propsRoot.children]) { propsRoot.remove(child); disposeObject(child); }
  for (const prop of project.props || []) {
    const group = new THREE.Group(); propsRoot.add(group); group.position.fromArray(prop.position); group.rotation.set(...prop.rotation.map(THREE.MathUtils.degToRad)); group.scale.setScalar(prop.scale);
    for (const op of prop.ops) for (const part of op.args.parts) addPart(group, directorPropPart(prop, op.args, part));
  }
  $('animation-props').replaceChildren(...(project.props || []).map((prop, index) => {
    const row = document.createElement('fieldset'), legend = document.createElement('legend'); legend.textContent = prop.name; row.append(legend);
    for (const key of ['position', 'rotation', 'scale']) {
      const label = document.createElement('label'); label.textContent = key === 'rotation' ? 'Rotation °' : key;
      const input = document.createElement('input'); input.setAttribute('aria-label', `${prop.name} ${key}`); input.value = Array.isArray(prop[key]) ? prop[key].join(', ') : prop[key];
      input.onchange = report(() => { edit(`Prop ${key}`, () => { project.props[index][key] = key === 'scale' ? Number(input.value) : input.value.split(',').map(value => value.trim() ? Number(value) : NaN); }); renderPose(); }); label.append(input); row.append(label);
    }
    const remove = document.createElement('button'); remove.textContent = 'Remove from scene'; remove.onclick = report(() => { edit('Remove scene prop', () => project.props.splice(index, 1)); renderPose(); }); row.append(remove); return row;
  }));
}
async function loadPropPresets() {
  const response = await fetch('/library'), data = await response.json(); if (!response.ok || !Array.isArray(data.presets)) throw Error(data.error || 'Scene library unavailable');
  propPresets = [...(data.sources || []), ...data.presets].filter(preset => preset.ops?.length && preset.ops.every(op => Array.isArray(op.args?.parts)));
  $('animation-prop-preset').replaceChildren(...propPresets.map((preset, index) => new Option(preset.name || preset.file, String(index)))); $('animation-prop-add').disabled = !propPresets.length;
  let cards = $('animation-prop-library-cards');
  if (!cards) { cards = document.createElement('div'); cards.id = 'animation-prop-library-cards'; $('animation-prop-add').after(cards); }
  replaceLibraryCards(cards,propPresets.map((preset, index) => {
    const add = document.createElement('button'); add.textContent = 'Add to scene';
    add.onclick = () => { $('animation-prop-preset').value = String(index); $('animation-prop-add').click(); };
    return createLibraryCard(preset.name || preset.file, 'Stage / Mirror preset', [add, ...(preset.file ? [libraryDeleteButton(preset.name || preset.file, '/library', loadPropPresets, {action:'delete',filename:preset.file})] : [])],libraryThumbnail({ops:preset.ops,preview:preset.preview},preset.name));
  }));
}
$('animation-prop-refresh').onclick = async () => { try { await loadPropPresets(); } catch (error) { status.textContent = error.message; } };
$('animation-prop-add').onclick = () => {
  try {
    const preset = propPresets[Number($('animation-prop-preset').value)]; if (!preset) throw Error('Choose a built preset first');
    edit('Add scene prop', () => { (project.props ||= []).push({ source:'library', name:preset.name || preset.file, ops:clone(preset.ops), position:[0,0,0], rotation:[0,0,0], scale:1, size:[2,2,2], colour:'ffffff' }); }); renderPose();
  } catch (error) { status.textContent = error.message; }
};
camera.position.set(0, 3, -12); controls.target.set(0, 3, 0); camera.fov = 60; camera.updateProjectionMatrix(); controls.update();
let navigation, savedCamera = null;
function navigate() { controls.enabled = $("camera-mode").value === "orbit"; navigation = setupDirectorCamera({ camera, controls, element: renderer.domElement, mode: $("camera-mode").value, speed: 7, onFrame: view.onFrame }); }
navigate();
renderer.domElement.setAttribute("aria-label", "Animation viewport. Click a body part to select its track. Right-drag to navigate.");
const selectionBox = new THREE.BoxHelper(undefined, 0x4da7ff); selectionBox.visible = false; scene.add(selectionBox);
let wholeAvatarSelected = false, highlightedModel = null;
const highlightParts = [], highlightMaterial = new THREE.MeshBasicMaterial({color:0x42aaff,transparent:true,opacity:.24,depthWrite:false,polygonOffset:true,polygonOffsetFactor:-1,polygonOffsetUnits:-1});
addEventListener('pagehide', event => { if (!event.persisted) { highlightAvatar(null); highlightMaterial.dispose(); } });
function highlightAvatar(object) {
  if (object !== highlightedModel) {
    for (const {overlay} of highlightParts) scene.remove(overlay);
    highlightParts.length = 0; highlightedModel = object;
    object?.traverse(mesh => { if (mesh.isMesh && mesh.visible && [mesh.material].flat().some(material => material.visible && material.opacity > 0)) {
      const overlay = new THREE.Mesh(mesh.geometry, highlightMaterial); overlay.matrixAutoUpdate = false; overlay.renderOrder = 2;
      scene.add(overlay); highlightParts.push({mesh,overlay});
    } });
  }
  for (const {mesh,overlay} of highlightParts) { overlay.matrix.copy(mesh.matrixWorld); overlay.visible = mesh.visible; }
}
const editing = setupAnimationTransform({ scene, camera, controls, canvas: renderer.domElement,
  getSelection: () => ({ model: characters.get(actorId)?.model, part: selected, enabled: !playing && !savedCamera }),
  onPose: pose => { draft = pose; renderPose(); status.textContent = `Adjusted ${selected} · add/update keyframe to keep this pose`; },
  onError: error => { status.textContent = error.message; }
});
const actor = () => project.actors.find(item => item.id === actorId) || project.actors[0];
const keys = () => selected === "Camera" ? project.camera.keyframes : selected ? (actor().tracks[selected] ||= []) : [];
const report = fn => async (...args) => { try { await fn(...args); } catch (error) { status.textContent = error.message; } };
function record(label) { project = validateProject(project); history.record(project, label); renderTimeline(); updateHistory(); vfx.refresh(); renderQuality(); }
function renderQuality() {
  const report = animationQuality(project), container = $('animation-quality-report');
  container.replaceChildren();
  const summary = document.createElement('small'); summary.textContent = report.totalFindings ? report.totalFindings + ' advisory findings · highest rank ' + report.highestRank : 'No sampled advisories. Review motion and contacts visually.'; container.append(summary);
  for (const warning of report.warnings) {
    const button = document.createElement('button'); button.textContent = 'R' + warning.rank + ' · ' + warning.joint + ' · ' + warning.time.toFixed(2) + 's · ' + warning.code;
    button.title = warning.message; button.onclick = () => { selectTrack(warning.actorId,warning.joint); seek(warning.time); status.textContent = warning.message; }; container.append(button);
  }
  const details = document.createElement('details'), label = document.createElement('summary'), json = document.createElement('pre');
  label.textContent = 'Model-readable evidence'; json.textContent = JSON.stringify(report,null,2); details.append(label,json); container.append(details);
}
function edit(label, fn) { const before = clone(project); try { fn(); record(label); } catch (error) { project = before; throw error; } }
function updateHistory() {
  const state = history.state(); $('undo').disabled = !state.canUndo; $('redo').disabled = !state.canRedo;
  $('animation-history-position').textContent = `${state.index + 1} / ${state.entries.length} · This session`;
  $('animation-history-list').replaceChildren(...state.entries.map(entry => {
    const button = document.createElement('button'); button.type = 'button'; button.textContent = `${entry.index + 1}. ${entry.label}`;
    button.dataset.historyIndex = entry.index;
    if (entry.index === state.index) button.setAttribute('aria-current', 'step');
    button.onclick = () => { const next = history.select(entry.index); if (next) setProject(next, false); };
    return button;
  }));
}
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
let replacementTarget = '', replacementPreset = '';
function avatarChoices() {
  const current = currentOutfit();
  return [...outfits, ...(current ? [{id:'current', name:'Current Avatar', outfit:current}] : []), {id:'base', name:'Base character', outfit:baseOutfit('R15')}];
}
function updateReplacement() {
  const target = project.actors.find(item => item.id === replacementTarget), preset = avatarChoices().find(item => item.id === replacementPreset);
  $('avatar-replace').disabled = !target || !preset;
  $('avatar-replace-selection').textContent = target && preset ? `Replace ${target.name} with ${preset.name}` : 'Select an avatar and a preset.';
  document.getElementById('avatar-preset-delete')?.remove();
  if (preset && outfits.some(item => item.id === preset.id)) {
    const remove = libraryDeleteButton(preset.name, '/avatar/library?id='+encodeURIComponent(preset.id), async () => { replacementPreset = ''; await loadOutfits(); });
    remove.id = 'avatar-preset-delete'; $('avatar-replace').after(remove);
  }
}
function renderAvatarCards() {
  const query = $('avatar-library-search').value.trim().toLocaleLowerCase();
  const choices = avatarChoices().filter(item => item.name.toLocaleLowerCase().includes(query));
  replaceLibraryCards($('animation-avatar-library-cards'), choices.map(item => {
    const card = document.createElement('button'); card.type = 'button'; card.className = 'bk-library-card avatar-preset-card'; card.dataset.avatarPreset = item.id;
    const title = document.createElement('strong'); title.className = 'bk-library-title'; title.textContent = item.name;
    card.append(avatarThumbnail(item.outfit, item.name), title);
    card.setAttribute('aria-pressed', String(item.id === replacementPreset));
    card.onclick = () => {
      replacementPreset = item.id;
      for (const node of $('animation-avatar-library-cards').children) node.setAttribute('aria-pressed', String(node.dataset.avatarPreset === item.id));
      updateReplacement();
    };
    return card;
  }));
  if (!choices.length) $('animation-avatar-library-cards').textContent = 'No matching avatars.';
  updateReplacement();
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
  renderAvatarCards();
}
function renderPose() {
  renderProps();
  for (const item of project.actors) {
    const entry = characters.get(item.id); if (!entry?.model) continue;
    const poses = sampleActor(item, time); if (draft && item.id === actorId && selected !== "Camera") poses[selected] = draft;
    const signature = JSON.stringify(poses);
    if (signature !== entry.lastPose) { entry.model.setPose({ poses }, { space: "studio" }); entry.lastPose = signature; }
    entry.model.object.position.fromArray(item.position); entry.model.object.rotation.set(...item.rotation, "XYZ"); entry.model.object.updateMatrixWorld(true);
  }
  const current = characters.get(actorId), mesh = current?.parts.get(selected);
  const whole = wholeAvatarSelected ? current?.model?.object : null;
  highlightAvatar(whole || null);
  selectionBox.visible = Boolean(whole || mesh); if (whole || mesh) selectionBox.setFromObject(whole || mesh);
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
  editing.sync();
  $("keyframes").style.setProperty("--playhead", `${time / project.duration * 100}%`);
}
function refreshSelection() {
  $("selected-joint").textContent = selected === null ? (wholeAvatarSelected ? actor().name + ' · whole avatar' : "No track selected") : selected === "Camera" ? "Camera · CFrame / FOV" : `${actor().name} / ${selected}`;
  const pose = selected === "Camera" ? null : (draft || sampleActor(actor(), time)[selected]);
  $("add-keyframe").disabled = !pose;
  const key = keyAt(keys(), time);
  $("camera-cut").disabled = selected !== "Camera"; $("camera-cut").checked = selected === "Camera" && Boolean(key?.cut);
  $("key-time").value = time; $("key-time").max = project.duration; $("key-time").step = 1 / project.fps;
  $("easing-style").value = key?.easing?.style || "Linear"; $("easing-direction").value = key?.easing?.direction || "InOut"; $("key-comment").value = key?.comment || "";
  $("remove-keyframe").disabled = !key; $("move-key").disabled = !key; $("update-key").disabled = !key;
  $("animation-explorer").querySelectorAll("button[data-joint]").forEach(button => button.setAttribute("aria-pressed", String(button.dataset.actor === actorId && button.dataset.joint === selected)));
}
function selectTrack(id, joint) { pause(); actorId = id; selected = joint; wholeAvatarSelected = joint === null; draft = null; renderActor(); renderTimeline(); renderPose(); }
function renderActor() {
  const loadTarget = $('animation-load-target'), previousTarget = loadTarget.value;
  loadTarget.replaceChildren(new Option('Choose destination avatar…',''), ...project.actors.map(item=>new Option(item.name,item.id)));
  loadTarget.value = project.actors.some(item=>item.id===previousTarget) ? previousTarget : '';
  const item = actor(); actorId = item.id;
  if (selected !== null && selected !== "Camera" && !RIG_JOINTS[item.rig].includes(selected)) selected = RIG_JOINTS[item.rig][0];
  $("actor").replaceChildren(...project.actors.map(item => new Option(item.name, item.id))); $("actor").value = actorId;
  $("actor-name").value = item.name; $("rig").value = item.rig; $("priority").value = item.priority;
  if (!project.actors.some(item => item.id === replacementTarget)) replacementTarget = '';
  $('avatar-replace-target').replaceChildren(new Option('Choose an avatar…', ''), ...project.actors.map(item => new Option(item.name, item.id)));
  $('avatar-replace-target').value = replacementTarget; updateReplacement();
  ["x", "y", "z"].forEach((axis, i) => $(`actor-${axis}`).value = item.position[i]); $("actor-heading").value = item.rotation[1] * 180 / Math.PI;
  $("remove-actor").disabled = project.actors.length === 1; $("add-actor").disabled = project.actors.length >= 8;
  const explorer = $("animation-explorer"), closed = new Set([...explorer.querySelectorAll('details:not([open])')].map(node => node.dataset.actor));
  const focused = document.activeElement?.closest('#animation-explorer button')?.dataset;
  explorer.replaceChildren(...project.actors.map(item => {
    const group = document.createElement("details"), summary = document.createElement("summary");
    group.className = "avatar-explorer-row"; group.dataset.actor = item.id; group.open = !closed.has(item.id);
    const select = document.createElement('button'); select.type = 'button'; select.textContent = `${item.name} · ${item.rig}`; select.dataset.selectAvatar = item.id;
    select.setAttribute('aria-pressed', String(wholeAvatarSelected && actorId === item.id));
    select.onclick = event => { event.preventDefault(); selectTrack(item.id, null); };
    summary.append(select); group.append(summary);
    for (const joint of RIG_JOINTS[item.rig]) {
      const button = document.createElement("button"); button.type = "button"; button.textContent = joint;
      Object.assign(button.dataset, { actor:item.id, joint }); button.onclick = () => selectTrack(item.id, joint); group.append(button);
    }
    return group;
  }));
  if (focused) [...explorer.querySelectorAll('button')].find(button => button.dataset.actor === focused.actor && button.dataset.joint === focused.joint)?.focus({preventScroll:true});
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
    const collapsed = collapsedActors.has(item.id);
    const heading = document.createElement("button"); heading.className = "track-group"; heading.dataset.actorGroup = item.id;
    heading.textContent = `${collapsed ? '▸' : '▾'} ${item.name} · ${item.rig}`; heading.setAttribute('aria-expanded', String(!collapsed));
    heading.onclick = () => { if (collapsed) collapsedActors.delete(item.id); else collapsedActors.add(item.id); renderTimeline(); container.querySelector(`[data-actor-group="${CSS.escape(item.id)}"]`)?.focus(); }; container.append(heading);
    if (!collapsed) for (const joint of RIG_JOINTS[item.rig]) row(item.id, joint, item.tracks[joint] || [], joint);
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
  if (next.editorCamera) {camera.position.fromArray(next.editorCamera.position);controls.target.fromArray(next.editorCamera.target);camera.fov=next.editorCamera.fov;camera.updateProjectionMatrix();controls.update();}
  $("name").value = project.name; $("duration").value = $("timeline-duration").value = project.duration; $("fps").value = project.fps; $("looping").checked = project.looping; playhead.max = project.duration; playhead.step = "any"; playhead.value = 0;
  if (resetHistory) history.reset(project); renderActor(); renderTimeline(); updateHistory(); vfx.refresh(); renderQuality(); void syncCharacters();
}

$("actor").onchange = () => selectTrack($("actor").value, null);
$("add-actor").onclick = report(() => { edit("Add avatar", () => { const next = createActor($("rig").value, `avatar-${crypto.randomUUID().slice(0, 8)}`, `Avatar ${project.actors.length + 1}`); next.position[0] = project.actors.length * 4; project.actors.push(next); actorId = next.id; }); renderActor(); void syncCharacters(); });
$("remove-actor").onclick = report(() => { if (project.actors.length === 1 || !confirm(`Remove ${actor().name} and its animation tracks?`)) return; edit("Remove avatar", () => { project.actors = project.actors.filter(item => item.id !== actorId); actorId = project.actors[0].id; }); renderActor(); void syncCharacters(); });
$("actor-name").onchange = report(() => { edit("Rename avatar", () => actor().name = $("actor-name").value.trim()); renderActor(); });
$("rig").onchange = report(() => {
  const rig = $("rig").value;
  if (rig === actor().rig) return;
  if (!confirm('Convert animation to ' + rig + '? Motion and notes are mapped where possible. R6 cannot reproduce separate waist, elbow, wrist, knee or ankle motion; collapsed motion is approximate. Undo restores the original.')) { $("rig").value = actor().rig; return; }
  try { edit('Convert rig to ' + rig, () => { project = retargetAnimation(project, actorId, rig); }); selected = null; wholeAvatarSelected = true; draft = null; renderActor(); void syncCharacters(); status.textContent = 'Converted to ' + rig + ' — review the approximate motion; Undo restores the original'; }
  finally { $("rig").value = actor().rig; }
});
$("priority").onchange = report(() => edit("Priority", () => actor().priority = $("priority").value));
for (const [index, axis] of ["x", "y", "z"].entries()) $(`actor-${axis}`).onchange = report(() => edit("Avatar placement", () => actor().position[index] = Number($(`actor-${axis}`).value)));
$("actor-heading").onchange = report(() => edit("Avatar heading", () => actor().rotation[1] = Number($("actor-heading").value) * Math.PI / 180));
$('avatar-library-search').oninput = renderAvatarCards;
$('avatar-replace-target').onchange = () => { replacementTarget = $('avatar-replace-target').value; if (replacementTarget) selectTrack(replacementTarget, null); updateReplacement(); };
$('avatar-replace').onclick = report(async () => {
  const target = project.actors.find(item => item.id === replacementTarget), preset = avatarChoices().find(item => item.id === replacementPreset);
  if (!target || !preset) throw Error('Choose a target avatar and a library preset first');
  pause(); draft = null;
  edit('Replace avatar', () => { target.outfit = {...clone(preset.outfit), rigType:target.rig}; });
  await syncCharacters(); status.textContent = `Replaced ${target.name} with ${preset.name}; animation preserved`;
});
$("reload-avatar").onclick = report(loadOutfits);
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
$("insert").onclick = report(async () => { const button = $("insert"); button.disabled = true; try { await request("/animation/insert", { document: validateProject(project) }); status.textContent = `Inserted full scene with ${project.actors.length} avatar(s); approach the avatar in Play and choose Play animation`; } finally { button.disabled = false; } });
$("import").onclick = () => $("file").click(); $("file").onchange = report(async event => { const file = event.target.files[0]; if (!file) return; if (file.size > 8 * 1024 * 1024) throw new Error("Project file exceeds 8 MiB"); setProject(JSON.parse(await file.text())); event.target.value = ""; status.textContent = "Imported animation project"; });

const raycaster = new THREE.Raycaster(); let pointerStart;
renderer.domElement.addEventListener("pointerdown", event => { if (event.button === 0) pointerStart = [event.clientX, event.clientY]; });
renderer.domElement.addEventListener("pointerup", event => {
  if (editing.isTransforming()) { pointerStart = null; return; }
  if (event.button !== 0 || !pointerStart) return; const start = pointerStart; pointerStart = null; if (Math.hypot(event.clientX - start[0], event.clientY - start[1]) > 4) return;
  const box = renderer.domElement.getBoundingClientRect(); raycaster.setFromCamera(new THREE.Vector2((event.clientX - box.left) / box.width * 2 - 1, 1 - (event.clientY - box.top) / box.height * 2), camera);
  const hits = [...characters.entries()].flatMap(([id, entry]) => entry.model ? raycaster.intersectObject(entry.model.object, true).filter(hit => RIG_JOINTS[project.actors.find(item => item.id === id).rig].includes(hit.object.userData.avatarPartName)).map(hit => ({ id, hit })) : []).sort((a, b) => a.hit.distance - b.hit.distance);
  if (hits[0]) selectTrack(hits[0].id, hits[0].hit.object.userData.avatarPartName);
  else { selected = null; wholeAvatarSelected = false; draft = null; renderActor(); renderTimeline(); renderPose(); }
});
applyWorkbenchNavigation(document, { page: "animation" });
const compact = innerWidth <= 760;
setupPanelLayout({ panels: [$("explorer"), $("animation-library"), $("authoring"), $("timeline"), $('animation-history')], toolbar: $("toolbar"), menu: $("panel-menu-list"), storageKey: `buildkit.animation.panels.v3.${compact ? "compact" : "desktop"}`, defaultDock: compact ? { explorer: "top", 'animation-library': 'top', authoring: "top", timeline: "bottom", 'animation-history':'bottom' } : { explorer: "left", 'animation-library': 'left', authoring: "right", timeline: "bottom", 'animation-history':'bottom' }, dockSizes: compact ? { top: 205, bottom: 185 } : { left: 230, right: 300, bottom: 280 }, onViewportChange: ({ left, top, width, height }) => { Object.assign(viewport.style, { left: `${left}px`, top: `${top}px`, width: `${width}px`, height: `${height}px`, right: "auto", bottom: "auto" }); view.resize(); } });
try {
  const outfit = currentOutfit();
  if (outfit) project.actors[0].outfit = { ...outfit, rigType: project.actors[0].rig };
  const result = await request("/animation/saved"); setProject(result.document || JSON.parse(localStorage.getItem("buildkit.animation") || "null") || project);
}
catch (error) { setProject(project); status.textContent = `Could not load saved project: ${error.message}`; }
void loadOutfits();
async function loadAnimationLibrary() {
  const data = await request('/animation/library');
  replaceLibraryCards($('animation-library-list'),data.entries.map(entry => {
    const button = document.createElement('button'); button.textContent = 'Load All';
    button.onclick = report(async () => {
      if (!await confirmDialog(`Load all of ${entry.name}? This replaces the entire current project: avatars, animation, scene props, effects and camera tracks. Undo can restore your current project. Saved library entries are unchanged.`, 'Load All')) return;
      setProject(entry.document, false); record(`Load ${entry.name}`);
    });
    const source = toAnimationProject(entry.document), sourceChoice = document.createElement('select');
    sourceChoice.setAttribute('aria-label', `Animation actor from ${entry.name}`);
    sourceChoice.replaceChildren(...source.actors.map(item => new Option(item.name,item.id)));
    sourceChoice.hidden = source.actors.length === 1;
    const motion = document.createElement('button'); motion.textContent = 'Load Animation onto Avatar';
    motion.onclick = report(async () => {
      const targetId = $('animation-load-target').value, target = project.actors.find(item => item.id === targetId);
      if (!target) throw Error('Select a destination avatar above the animation cards first');
      if (!await confirmDialog(`Load ${entry.name} onto ${target.name}? Replaces that avatar’s motion and attached cues, adds the saved scene props and world effects, and loads its camera track if present. Outfit, placement and other avatars stay unchanged. Cross-rig conversion is approximate. Undo restores the current project.`, 'Load Animation')) return;
      const next = animationOntoAvatar(project, entry.document, targetId, sourceChoice.value);
      setProject(next, false); record(`Load motion onto ${target.name}`);
    });
    const preview = entry.preview ? libraryThumbnail({preview:entry.preview},entry.name) : avatarThumbnail(source.actors[0].outfit || baseOutfit(source.actors[0].rig), entry.name);
    const card = createLibraryCard(entry.name, `${entry.document.duration}s · ${source.actors.length} avatars`, [button,motion,libraryDeleteButton(entry.name, '/animation/library?id='+encodeURIComponent(entry.id), loadAnimationLibrary)], preview);
    card.append(sourceChoice); return card;
  }));
}
$('animation-library-refresh').onclick = report(loadAnimationLibrary);
$('animation-library-save').onclick = report(async () => {
  const button = $('animation-library-save'); button.disabled = true;
  try {
    pause();
    if (project.actors.some(item => !characters.get(item.id)?.model)) throw Error('Wait for all avatars to load before saving a preview');
    await view.ready(); await vfx.ready();
    const saved = clone(project);
    for (const item of saved.actors) item.outfit ||= baseOutfit(item.rig);
    saved.editorCamera = {position:camera.position.toArray(),target:controls.target.toArray(),fov:camera.fov};
    const oldSelected = selected, oldWhole = wholeAvatarSelected;
    let preview;
    try { selected = null; wholeAvatarSelected = false; renderPose(); preview = view.capture({width:320,height:180}).dataUrl; }
    finally { selected = oldSelected; wholeAvatarSelected = oldWhole; renderPose(); }
    await request('/animation/library', { name:$('animation-library-name').value.trim() || project.name, document:saved, preview }); await loadAnimationLibrary(); status.textContent = 'Saved full animation project: avatars, scene props, VFX, camera tracks and notes';
  }
  finally { button.disabled = false; }
});
void loadAnimationLibrary().catch(error => { $('animation-library-list').textContent = error.message; });
void loadPropPresets().catch(error => { $('animation-prop-preset').replaceChildren(new Option(error.message, '')); $('animation-prop-add').disabled = true; });
const resetScene = document.createElement('button'); resetScene.textContent = 'Reset scene'; resetScene.id = 'animation-reset'; resetScene.style.marginLeft = 'auto'; $('toolbar').append(resetScene);
resetScene.onclick = report(() => {
  if (!confirm('Clear avatars, props, VFX and animation keys? A blank base avatar remains ready for authoring. Undo restores this project; saved library entries are unchanged.')) return;
  setProject(emptyAnimationProject(), false); record('Reset scene');
});
globalThis.__buildkitAnimation = {
  getQualityReport: () => animationQuality(project),
  readyVfx: () => vfx.ready(),
  getDocument: () => clone(project), getPlaying: () => playing, getTime: () => time, setDocument: setProject,
  getActorPreviews: () => project.actors.map(item => ({ id: item.id, ready: Boolean(characters.get(item.id)?.model), error: characters.get(item.id)?.error || "" })),
  renderAt: next => { pause(); time = timelineTime(project, next); draft = null; renderPose(); view.render(); },
  getAvatarPreview: () => { const current = characters.get(actorId); return { open: true, ready: Boolean(current?.model), error: current?.error || "", mappedJoints: Object.fromEntries((current?.model?.joints || []).map(joint => [joint.part1, joint.name])) }; },
  getJointRotation: joint => characters.get(actorId)?.model?.getJointPose(joint, { space: "studio" })?.rotation || null,
  getJointWorldPosition: joint => { const mesh = characters.get(actorId)?.parts.get(joint); return mesh ? new THREE.Box3().setFromObject(mesh).getCenter(new THREE.Vector3()).toArray() : null; },
  getModel: () => characters.get(actorId)?.model, getViewport: () => view,
  getTransform: () => editing.transform,
  getVfxStats: () => vfx.getStats(),
};
view.onFrame((now, elapsed) => { if (playing) { const next = time + elapsed; time = timelineTime(project, next, true); playhead.value = time; if (!project.looping && next >= project.duration) pause(); } renderPose(); });
view.setCaptureSource({
  duration: () => project.duration,
  snapshot: () => ({ time, playing, draft, selected, wholeAvatarSelected, preview: $("camera-preview").checked }),
  async ready() { if (project.actors.some(item => !characters.get(item.id)?.model)) throw Error("Wait for all animation avatars to load before capturing"); await vfx.ready(); },
  renderAt: next => { playing = false; draft = null; selected = null; wholeAvatarSelected = false; time = timelineTime(project, next); $("camera-preview").checked = true; renderPose(); },
  restore: state => { time = state.time; playing = state.playing; draft = state.draft; selected = state.selected; wholeAvatarSelected = state.wholeAvatarSelected; $("camera-preview").checked = state.preview; renderPose(); },
});
addEventListener("pagehide", event => { if (!event.persisted) { disposed = true; timelineResize.disconnect(); vfx.dispose(); editing.dispose(); for (const entry of characters.values()) entry.model?.dispose(); navigation?.dispose(); selectionBox.geometry.dispose(); selectionBox.material.dispose(); } });
