import * as THREE from "three";
import { createLibraryCard, libraryDeleteButton, replaceLibraryCards } from './library-card.js';
import { libraryThumbnail } from './library-thumbnail.js';
import { createViewport } from "./viewport.js";
import { setupPanelLayout } from "./panel-layout.js";
import { applyWorkbenchNavigation } from "./workbench-nav.js";
import { setupDirectorCamera } from "./director-camera.js";
import { createDirectorHistory } from "./director-history.js";
import { createVfxLayer, validateVfxProject, toVfxProject, compositionPreset, energySequencePreset, TEXTURES, DIRECTIONS, scaleVfxProject, retimeVfxProject } from "./vfx-model.js";
import { createVfxRenderer } from "./vfx-renderer.js";
import { mountVfxCurve } from "./vfx-curve-editor.js";

const $ = id => document.getElementById(id), clone = value => structuredClone(value), status = $("status"), viewport = $("viewport");
let project = energySequencePreset(), selected = project.layers[1].id, selectedPresetId = null, time = 0, playing = true, valid = true, solo = null;
const history = createDirectorHistory(project);
const api = async (path, options = {}) => { const response = await fetch(path, { headers: { "content-type": "application/json" }, ...options }), data = await response.json(); if (!response.ok || !data.ok) throw Error(data.error || `HTTP ${response.status}`); return data; };
const view = createViewport({ container: viewport, studio: true });
view.renderer.domElement.id = "vfx-canvas"; view.scene.background = new THREE.Color(0x080c18); view.grid.visible = true;
view.camera.position.set(8, 6, 17); view.controls.target.set(0, 3, 4); view.camera.lookAt(view.controls.target); view.controls.update();
const navigation = setupDirectorCamera({ camera: view.camera, controls: view.controls, element: view.renderer.domElement, mode: "free", speed: 10, onFrame: view.onFrame });
view.renderer.domElement.setAttribute("aria-label", "VFX viewport. Right-drag to look, WASD to move, Q/E vertical, Shift to move faster, Escape to release.");
const renderer = createVfxRenderer(view, { onWarning: message => status.textContent = message });
const panels = [$("emitter-panel"), $("library-panel")];
$("emitter-panel").querySelector(".panel-title").textContent = "Layer inspector";
$("emitter-panel").querySelector(".panel-body").innerHTML = '<div id="inspector"></div><div id="curve-error" role="status"></div>';
$("library-panel").querySelector(".panel-title").textContent = "Composition";
$("library-panel").querySelector(".panel-body").innerHTML = `<div id="project-fields"></div><div class="button-row"><button id="undo">Undo</button><button id="redo">Redo</button></div><h3>Layers</h3><div class="row"><select id="add-kind" aria-label="New layer type">${["emitter", "beam", "trail", "shape", "light", "screen"].map(k => `<option>${k}</option>`).join("")}</select><button id="add-layer">+ Layer</button></div><div id="layers"></div><div class="button-row"><button id="duplicate">Duplicate</button><button id="delete-layer">Delete</button></div><div class="button-row"><button id="move-up">↑ Layer</button><button id="move-down">↓ Layer</button></div><details class="panel-section"><summary>Starting points</summary><div class="panel-section-body"><select id="preset" aria-label="Composition preset"><option value="energy">Astral discharge</option><option value="impact">Ember impact</option><option value="magic">Arcane impact</option><option value="beam">Energy arc</option><option value="trail">Orbital slash</option><option value="fire">Layered flame</option></select><button id="reset">Load starting point</button></div></details><h3>Shared library</h3><div id="preset-list"></div><div class="button-row"><button id="export">Export runtime</button><button id="import">Import JSON</button></div><input id="import-file" type="file" accept=".json,application/json" hidden><details class="panel-section"><summary>Scale and retime composition</summary><div class="panel-section-body"><div class="row"><input id="factor" aria-label="Scale or retime factor" type="number" value="2" min=".05" max="20" step=".1"><button id="scale">Scale</button><button id="retime">Retime</button></div></div></details>`;
const timeline = document.createElement("section"); timeline.id = "vfx-timeline-panel"; timeline.className = "workbench-panel"; timeline.dataset.panel = "timeline"; timeline.setAttribute("aria-label", "Effect timeline");
timeline.innerHTML = '<div class="panel-title">Effect timeline · seconds</div><div class="panel-body"><div class="row"><button id="play">Pause</button><button id="restart">Restart</button><input id="seek" aria-label="Preview time" type="range" min="0" step=".001"><output id="time"></output><select id="play-speed" aria-label="Preview speed"><option value=".25">¼×</option><option value=".5">½×</option><option value="1" selected>1×</option><option value="2">2×</option></select></div><div id="timeline-tracks"></div><div id="stats" role="status"></div></div>'; document.body.append(timeline); panels.push(timeline);
const panelMenu = document.createElement("details"); panelMenu.className = "toolbar-menu"; panelMenu.innerHTML = '<summary>Panels</summary><div id="panel-menu-list" class="toolbar-menu-popover"></div>'; $("toolbar").querySelector("nav").append(panelMenu);
applyWorkbenchNavigation(document, { page: "vfx" });
const compact = innerWidth <= 760;
setupPanelLayout({ panels, toolbar: $("toolbar"), menu: $("panel-menu-list"), storageKey: `buildkit.vfx.layout.v5.${compact ? "compact" : "desktop"}`, defaultDock: { "emitter-panel": compact ? "top" : "right", "library-panel": compact ? "top" : "left", "vfx-timeline-panel": "bottom" }, dockSizes: compact ? { top: 250, bottom: 185 } : { left: 245, right: 325, bottom: 210 }, onViewportChange: ({ left, top, width, height }) => { Object.assign(viewport.style, { left: `${left}px`, top: `${top}px`, width: `${width}px`, height: `${height}px`, right: "auto", bottom: "auto" }); view.resize(); } });
const current = () => project.layers.find(l => l.id === selected) || project.layers[0];
function error(error) { valid = false; $("curve-error").textContent = error.message; status.textContent = error.message; }
function change(work, label = "Edit effect", refresh = true) {
  try { const next = clone(project); work(next); project = validateVfxProject(next); valid = true; $("curve-error").textContent = ""; history.record(project, label); renderer.setProject(project); view.setBloom(project.bloom).catch(error); if (refresh) renderUI(); else renderTracks(); sample(); }
  catch (e) { error(e); }
}
function field(parent, label, value, set, { options, min, max, step = .1, id } = {}) {
  const row = document.createElement("div"); row.className = "field"; const title = document.createElement("label"); title.textContent = label;
  let input;
  if (options) { input = document.createElement("select"); for (const option of options) input.add(new Option(typeof option === "object" ? option.name : option, typeof option === "object" ? option.value : option)); input.value = value; }
  else { input = document.createElement("input"); input.type = typeof value === "boolean" ? "checkbox" : typeof value === "number" ? "number" : "text"; if (typeof value === "boolean") input.checked = value; else input.value = Array.isArray(value) ? value.join(", ") : value; if (min !== undefined) input.min = min; if (max !== undefined) input.max = max; input.step = step; }
  input.id = id || `vfx-${label.toLowerCase().replace(/\W+/g, "-")}`; input.setAttribute("aria-label", label); title.htmlFor = input.id;
  input.onchange = () => { if (!input.checkValidity()) { error(Error(`${label}: ${input.validationMessage}`)); return; } const next = Array.isArray(value) ? input.value.split(",").map(v => v.trim() === "" ? NaN : Number(v)) : typeof value === "boolean" ? input.checked : typeof value === "number" ? Number(input.value) : input.value; set(next); };
  row.append(title, input); parent.append(row); return input;
}
const sectionState = new Map();
function inspectorSection(root, label, open = false) {
  const details = document.createElement("details"), summary = document.createElement("summary"), body = document.createElement("div");
  details.className = "panel-section"; body.className = "panel-section-body"; summary.textContent = label;
  details.open = sectionState.get(label) ?? open;
  details.addEventListener("toggle", () => { if (details.isConnected) sectionState.set(label, details.open); });
  details.append(summary, body); root.append(details); return body;
}
function renderInspector() {
  const root = $("inspector"), layer = current(), e = layer.effect; root.replaceChildren();
  let parent = root;
  const edit = (key, value, effect = false) => change(p => { const l = p.layers.find(l => l.id === selected); (effect ? l.effect : l)[key] = value; }, `Change ${key}`, false);
  const f = (label, key, options = {}) => field(parent, label, e[key], value => edit(key, value, true), options);
  field(parent, "Layer name", e.name, value => edit("name", value, true), { id: "name" });
  field(parent, "Type", e.kind, value => { edit("kind", value, true); renderInspector(); }, { id: "kind", options: ["emitter", "beam", "trail", "shape", "light", "screen"] });
  for (const [label, key] of [["Enabled", "enabled"], ["Start (s)", "start"], ["Duration (s)", "duration"]]) field(parent, label, layer[key], value => edit(key, value));
  if (e.kind !== "screen") {
    parent = inspectorSection(root, "Placement and motion");
    f("Origin (x,y,z)", "attachment0", { id: "a0" });
    field(parent, "Orientation ° (x,y,z)", layer.orientation, value => edit("orientation", value));
    field(parent, "Motion", layer.motion, value => edit("motion", value), { options: ["none", "line", "orbit"] });
    field(parent, "Travel (x,y,z)", layer.travel, value => edit("travel", value));
    field(parent, "Motion speed", layer.motionSpeed, value => edit("motionSpeed", value), { min: 0, max: 50 });
  }
  if (e.kind === "emitter") {
    parent = inspectorSection(root, "Spawning", true);
    field(parent, "Emission", layer.mode, value => edit("mode", value), { options: ["burst", "continuous"] });
    field(parent, "Burst count", layer.emitCount, value => edit("emitCount", value), { min: 0, max: 1000, step: 1 });
    f("Rate / second", "rate", { id: "rate", min: 0, max: 10000 }); f("Lifetime (min,max)", "lifetime");
    f("Direction", "direction", { options: Object.keys(DIRECTIONS) }); f("Spread ° (x,y)", "spread");
    parent = inspectorSection(root, "Movement");
    f("Speed (min,max)", "speed"); f("Acceleration (x,y,z)", "acceleration"); f("Drag", "drag", { min: 0, max: 100 }); f("Rotation ° (min,max)", "rotation"); f("Spin °/s (min,max)", "rotSpeed"); f("Locked to host", "lockedToPart");
  }
  parent = inspectorSection(root, "Appearance", true);
  if (e.kind === "beam" || e.kind === "trail") { f("Endpoint (x,y,z)", "attachment1", { id: "a1" }); f(e.kind === "trail" ? "Width scale (0–1)" : "Start width", "width", { id: "width", min: .001, max: e.kind === "trail" ? 1 : 100 }); if (e.kind === "beam") { f("End width", "width1"); f("Curve 0", "curve0"); f("Curve 1", "curve1"); } else f("Lifetime (min,max)", "lifetime"); f("Texture speed", "textureSpeed"); f("Texture length", "textureLength"); }
  if (e.kind === "shape") { f("Shape", "shape", { options: ["ring", "slash", "sphere", "dome", "box", "cylinder"] }); f("Dimensions (x,y,z)", "dimensions"); f("Ring thickness", "thickness", { min: .005, max: .49, step: .005 }); f("Arc °", "arc", { min: 1, max: 360 }); field(parent, "Spin °/s (x,y,z)", layer.spin, value => edit("spin", value)); }
  if (!["screen", "light"].includes(e.kind)) { f("Texture", "texture", { id: "texture" }); field(parent, "Texture gallery", e.texture, value => { edit("texture", value, true); renderInspector(); }, { options: [{ name: "Custom / none", value: "" }, ...TEXTURES] }); f("Light emission", "lightEmission", { min: 0, max: 1, step: .05 }); }
  if (e.kind !== "screen") f("Brightness", "brightness", { min: 0, max: 10 });
  if (e.kind === "light") f("Light range", "lightRange", { min: 0, max: 60 });
  if (e.kind === "screen") f("Screen mode", "screenMode", { options: ["flash", "vignette"] });
  for (const [label, key, isLayer] of [["Color", "colors", false], ["Transparency", "transparency", false], ...(e.kind === "emitter" ? [["Size", "size", false]] : e.kind === "shape" ? [["Scale", "scale", true]] : [])]) {
    const box = document.createElement("div"); box.className = "curve-editor"; inspectorSection(root, `${label} over lifetime`).append(box); const keys = isLayer ? layer[key] : e[key];
    mountVfxCurve(box, { keys, color: key === "colors", label, max: key === "transparency" ? 1 : Math.max(2, ...keys.map(p => p.value || 0)) * 1.25, onChange: value => edit(key, value, !isLayer) });
  }
}
function renderTracks() {
  $("layers").replaceChildren(); $("timeline-tracks").replaceChildren();
  for (const layer of project.layers) {
    const row = document.createElement("div"); row.className = `layer-row ${selected === layer.id ? "selected" : ""}`;
    const enabled = document.createElement("input"); enabled.type = "checkbox"; enabled.checked = layer.enabled; enabled.setAttribute("aria-label", `Enable ${layer.effect.name}`); enabled.onchange = () => change(p => p.layers.find(l => l.id === layer.id).enabled = enabled.checked);
    const button = document.createElement("button"); button.textContent = layer.effect.name; button.onclick = () => { selected = layer.id; renderUI(); };
    const isolate = document.createElement("button"); isolate.textContent = "S"; isolate.title = `Solo ${layer.effect.name}`; isolate.setAttribute("aria-pressed", String(solo === layer.id)); isolate.onclick = () => { solo = solo === layer.id ? null : layer.id; renderTracks(); sample(); }; row.append(enabled, button, isolate); $("layers").append(row);
    const track = document.createElement("div"); track.className = "vfx-track"; const name = document.createElement("button"); name.textContent = layer.effect.name; name.onclick = button.onclick;
    const lane = document.createElement("div"); lane.className = "vfx-lane"; const bar = document.createElement("button"); bar.className = "vfx-bar"; bar.textContent = `${layer.start.toFixed(2)}s`; bar.title = "Drag to move; use Start/Duration for exact timing"; bar.style.left = `${layer.start / project.duration * 100}%`; bar.style.width = `${layer.duration / project.duration * 100}%`; bar.dataset.layer = layer.id; bar.onclick = () => { selected = layer.id; renderUI(); };
    bar.onpointerdown = event => { const startX = event.clientX, start = layer.start, width = lane.getBoundingClientRect().width; bar.setPointerCapture(event.pointerId); let next = start;
      const move = event => { next = Math.max(0, Math.min(project.duration - layer.duration, start + (event.clientX - startX) / width * project.duration)); bar.style.left = `${next / project.duration * 100}%`; };
      const end = () => { bar.removeEventListener("pointermove", move); bar.removeEventListener("pointerup", end); bar.removeEventListener("pointercancel", end); change(p => p.layers.find(l => l.id === layer.id).start = Math.floor(next * 1000) / 1000, "Move layer"); }; bar.addEventListener("pointermove", move); bar.addEventListener("pointerup", end); bar.addEventListener("pointercancel", end);
    }; lane.append(bar); track.append(name, lane); $("timeline-tracks").append(track);
  }
  $("seek").max = project.duration; const h = history.state(); $("undo").disabled = !h.canUndo; $("redo").disabled = !h.canRedo;
}
function renderUI() {
  if (!project.layers.some(l => l.id === selected)) selected = project.layers[0].id;
  const parent = $("project-fields"); parent.replaceChildren();
  for (const [label, key] of [["Project name", "name"], ["Length (s)", "duration"]]) field(parent, label, project[key], value => change(p => p[key] = value));
  const glow = inspectorSection(parent, "Playback and glow");
  for (const [label, key] of [["Seed", "seed"], ["Loop", "looping"]]) field(glow, label, project[key], value => change(p => p[key] = value));
  for (const key of ["strength", "radius", "threshold"]) field(glow, `Glow ${key}`, project.bloom[key], value => change(p => p.bloom[key] = value), { min: 0, max: key === "radius" ? 1 : key === "strength" ? 3 : 4, step: .05 });
  renderInspector(); renderTracks();
}
function sample() { const stats = renderer.sample(time, { solo }); $("seek").value = time; $("time").textContent = `${time.toFixed(2)} / ${project.duration.toFixed(2)}s`; $("stats").textContent = `${stats.particles} particles · ${stats.layers} active layers${stats.clipped ? " · preview cap reached" : ""} · Browser approximation; verify textures/physics in Studio`; }
function replace(next, label) { change(p => { Object.keys(p).forEach(key => delete p[key]); Object.assign(p, toVfxProject(next)); }, label); time = 0; sample(); }
$("play").onclick = () => { playing = !playing; $("play").textContent = playing ? "Pause" : "Play"; };
$("restart").onclick = () => { time = 0; sample(); };
$("seek").oninput = () => { time = Number($("seek").value); playing = false; $("play").textContent = "Play"; sample(); };
$("add-layer").onclick = () => { const layer = createVfxLayer($("add-kind").value, `layer-${crypto.randomUUID().slice(0, 8)}`); layer.duration = Math.min(1, project.duration); selected = layer.id; change(p => p.layers.push(layer), "Add layer"); };
$("duplicate").onclick = () => { const layer = clone(current()); layer.id = `layer-${crypto.randomUUID().slice(0, 8)}`; layer.effect.name = `${layer.effect.name.slice(0, 74)} copy`; selected = layer.id; change(p => p.layers.push(layer), "Duplicate layer"); };
$("delete-layer").onclick = () => change(p => { p.layers = p.layers.filter(l => l.id !== selected); }, "Delete layer");
for (const [id, direction] of [["move-up", -1], ["move-down", 1]]) $(id).onclick = () => change(p => { const index = p.layers.findIndex(l => l.id === selected), to = index + direction; if (to >= 0 && to < p.layers.length) [p.layers[index], p.layers[to]] = [p.layers[to], p.layers[index]]; }, "Reorder layer");
for (const [id, direction] of [["undo", -1], ["redo", 1]]) $(id).onclick = () => { const next = history.select(history.state().index + direction); if (next) { project = next; valid = true; renderer.setProject(project); renderUI(); sample(); } };
$("reset").onclick = () => { selectedPresetId = null; replace($("preset").value === "energy" ? energySequencePreset() : compositionPreset($("preset").value), "Load composition"); };
$("scale").onclick = () => { try { replace(scaleVfxProject(project, Number($("factor").value)), "Scale composition"); } catch (e) { error(e); } };
$("retime").onclick = () => { try { replace(retimeVfxProject(project, Number($("factor").value)), "Retime composition"); } catch (e) { error(e); } };
$("import").onclick = () => $("import-file").click(); $("import-file").onchange = async () => { try { const file = $("import-file").files[0]; if (!file) return; if (file.size > 1024 * 1024) throw Error("Import exceeds 1 MiB"); const raw = JSON.parse(await file.text()); replace(raw.effect || raw, "Import composition"); selectedPresetId = null; } catch (e) { error(e); } };
async function library() { try { const data = await api("/vfx/presets"); replaceLibraryCards($("preset-list"), data.presets.map(entry => { const button = document.createElement("button"); button.textContent = 'Load effect'; button.onclick = () => { replace(entry.effect, "Load library effect"); selectedPresetId = entry.id; }; return createLibraryCard(entry.name, `${entry.effect.duration}s · VFX`, [button, libraryDeleteButton(entry.name, '/vfx/presets?id='+encodeURIComponent(entry.id), async () => { if(selectedPresetId === entry.id) selectedPresetId=null; await library(); })],libraryThumbnail({effect:entry.effect},entry.name)); })); } catch (e) { $("preset-list").textContent = e.message; } }
for (const [id, route] of [["save", "presets"], ["export", "export"], ["insert", "insert"]]) $(id).onclick = async () => { if (!valid) return; try { const data = await api(`/vfx/${route}`, { method: "POST", body: JSON.stringify({ effect: project, ...(id === "save" && selectedPresetId ? { id: selectedPresetId } : {}) }) }); if (id === "save") { selectedPresetId = data.preset.id; await library(); } status.textContent = id === "save" ? "Saved to shared VFX library" : id === "insert" ? "Inserted VFX runtime into Studio" : `Runtime exported: ${data.saved?.directory || "ready"}`; } catch (e) { status.textContent = e.message; } };
window.__buildkitVfx = { getProject: () => clone(project), setProject: next => replace(next, "Set composition"), getEffect: () => clone(current().effect), getPreviewTime: () => time, seek(value) { time = value; playing = false; sample(); view.render(); }, getParticleCount: () => renderer.getStats().particles, getRenderer: () => renderer, getView: () => view, isFormValid: () => valid, getCanvas: () => view.renderer.domElement, getCamera: () => ({ position: view.camera.position.toArray(), direction: view.camera.getWorldDirection(new THREE.Vector3()).toArray(), orbitEnabled: view.controls.enabled }), setRate: value => change(p => p.layers.find(l => l.id === selected).effect.rate = value), setKind: value => change(p => p.layers.find(l => l.id === selected).effect.kind = value), setCurve: (id, value) => change(p => p.layers.find(l => l.id === selected).effect[({ "size-curve": "size", "transparency-curve": "transparency", "color-curve": "colors" })[id]] = value) };
renderer.setProject(project); await view.setBloom(project.bloom); renderUI(); sample(); library();
window.__buildkitVfx.ready = true;
view.setCaptureSource({ duration: () => project.duration, snapshot: () => ({ time, playing }), ready: () => renderer.ready(), renderAt: next => { time = next; playing = false; sample(); }, restore: state => { time = state.time; playing = state.playing; sample(); } });
window.__buildkitVfx.getParticlePositions = () => renderer.getRecords().filter(r => r.layer.effect.kind === "emitter").flatMap(r => Array.from({ length: r.object.geometry.instanceCount }, (_, i) => [r.object.geometry.attributes.offset.getX(i), r.object.geometry.attributes.offset.getY(i), r.object.geometry.attributes.offset.getZ(i)]));
window.__buildkitVfx.getTextureSize = () => { const record = renderer.getRecords().find(r => r.layer.id === selected), texture = record?.texture || record?.fallback; return [texture?.image?.width, texture?.image?.height]; };
view.onFrame((_, elapsed) => { if (playing) { time += elapsed * Number($("play-speed").value); if (time >= project.duration) { if (project.looping) time %= project.duration; else { time = project.duration; playing = false; $("play").textContent = "Play"; } } } sample(); });
addEventListener("pagehide", () => { navigation.dispose(); renderer.dispose(); }, { once: true });
