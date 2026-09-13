import * as THREE from "three";
import { createLibraryCard, libraryDeleteButton, replaceLibraryCards } from './library-card.js';
import { libraryThumbnail } from './library-thumbnail.js';
import { avatarThumbnail } from './avatar-thumbnail.js';
import { addPart, addPlaceholder, initScene } from "./shared.js";
import { STUDIO_LIGHTING, applyStudioLighting, disposeObject } from "./viewport.js";
import { validateTerrain } from './terrain-data.js';
import { setupPanelLayout } from "./panel-layout.js";
import { applyWorkbenchNavigation } from "./workbench-nav.js";
import { mountMeshImport } from "./mesh-import.js";
import { directorPropPart } from "./director-scene.js";
import { createDirectorAvatarPreview } from "./director-avatar.js";
import { setupDirectorCamera } from "./director-camera.js";
import { mountDirectorInspector } from "./director-inspector.js";
import { setupDirectorTransform } from "./director-transform.js";
import { createDirectorHistory } from "./director-history.js";
import { createDirectorVfx } from './director-vfx.js';
import { validateDirectorVfx } from './director-vfx-model.js';
import { artEffectsPanel } from './art-effects.js';

const $ = (id) => document.getElementById(id);
const params = new URLSearchParams(location.search);
const captureMode = params.get("capture") === "1";
if (captureMode) document.documentElement.classList.add("capture-mode"), document.body.classList.add("capture-mode");
const ratios = { "16:9": 16 / 9, "1:1": 1, "4:3": 4 / 3, "9:16": 9 / 16 };
const fallback = {
  camera: { position: [18, 12, 18], target: [0, 4, 0], fov: 45, aspect: "16:9" },
  lighting: structuredClone(STUDIO_LIGHTING),
  cast: [{ name: "Hero", position: [0, 0, 0], facing: 180, pose: "idle", scale: 1 }], props: [],
};
function decodeScene() { const encoded = params.get("scene"); if (!encoded) return null; try { return JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(encoded.replace(/-/g, "+").replace(/_/g, "/")), char => char.charCodeAt(0)))); } catch { return null; } }
const sceneState = decodeScene() || structuredClone(fallback);
const textureLoader = new THREE.TextureLoader();
const view = await initScene({ container: $("director-viewport"), alpha: true, studio: true, renderOnDemand: true, aspect: () => ratios[sceneState.camera.aspect] || ratios["16:9"] });
await view.setBloom({ strength:.25, threshold:1 });
const { scene, camera, renderer, controls, grid } = view;
const effectSection = document.createElement('details'); effectSection.className = 'panel-section';
const effectTitle = document.createElement('summary'); effectTitle.textContent = 'Post-processing'; effectSection.append(effectTitle);
$('lighting').querySelector('.panel-body').append(effectSection);
const artEffects = artEffectsPanel(effectSection, 'director-effect', () => { sceneState.postEffects = artEffects.values(); void applyArtEffects(); queueHistory(); });
const resetEffects = document.createElement('button'); resetEffects.textContent = 'Reset effects'; effectSection.append(resetEffects);
resetEffects.onclick = () => { delete sceneState.postEffects; artEffects.set(); void applyArtEffects(); queueHistory(); };
function applyArtEffects() {
  const extra = sceneState.postEffects;
  return Promise.all([
    view.setColorCorrection(extra ? {...sceneState.environment?.colorCorrection,...extra} : sceneState.environment?.colorCorrection),
    view.setBloom(extra ? {strength:extra.bloom,radius:extra.bloomRadius,threshold:extra.bloomThreshold} : sceneState.environment?.bloom || {strength:.25,threshold:1})
  ]).catch(error => setStatus(error.message,true));
}
renderer.domElement.setAttribute("aria-label", "Director camera viewport");
const propTextures = new Map();
let avatarPreview, inspector, editing, restoring = false, sceneRevision = 0, avatarPresets = [];
const history = createDirectorHistory(sceneState);
let historyTimer, historyBusy = false, historyStarted = false, historyGesture = false;
const historyKeys = new Set();
function renderHistory() {
  const state = history.state();
  $('director-undo').disabled = historyBusy || !state.canUndo;
  $('director-redo').disabled = historyBusy || !state.canRedo;
  $('history-position').textContent = `${state.index + 1} / ${state.entries.length} · This session`;
  $('history-list').replaceChildren(...state.entries.map(entry => {
    const button = document.createElement('button'); button.type = 'button'; button.textContent = `${entry.index + 1}. ${entry.label}`;
    button.dataset.historyIndex = entry.index; button.disabled = historyBusy;
    if (entry.index === state.index) button.setAttribute('aria-current', 'step');
    return button;
  }));
}
function flushHistory() {
  clearTimeout(historyTimer);
  if (!historyStarted || historyBusy || historyGesture || historyKeys.size || captureMode) return;
  const before = history.current();
  const changed = ['camera', 'lighting', 'cast', 'props', 'vfx', 'terrain', 'environment'].filter(key => JSON.stringify(before[key]) !== JSON.stringify(sceneState[key]));
  const label = changed.length === 1 ? { camera:'Camera', lighting:'Lighting & backdrop', cast:'Cast / pose', props:'Props' }[changed[0]] : 'Scene edit';
  if (history.record(sceneState, label)) renderHistory();
}
function queueHistory() {
  if (!historyStarted || historyBusy || captureMode) return;
  clearTimeout(historyTimer); historyTimer = setTimeout(flushHistory, 400);
}
async function restoreHistory(index) {
  if (historyBusy || editing?.transform.dragging) return;
  flushHistory();
  const next = history.select(index); if (!next) return;
  historyBusy = true; renderHistory();
  try { await restoreScene(next); setStatus(`History: ${history.state().entries[index].label}`); }
  catch (error) { setStatus(`History restored; preview: ${error.message}`, true); }
  finally { historyBusy = false; renderHistory(); queueHistory(); }
}
function cameraChanged() {
  if (restoring) return;
  view.invalidate(false);
  sceneRevision++;
  sceneState.camera.position = camera.position.toArray();
  sceneState.camera.target = controls.target.toArray();
  sceneState.camera.fov = camera.fov;
  directorVfx.render();
  queueHistory();
}
function scheduleAvatars() {
  refreshAvatars().catch(error => setStatus(error.message, true));
}
async function refreshAvatars() {
  const result = await avatarPreview?.render(sceneState);
  if (!result?.stale) { avatars.traverse(node => { if (node.isMesh) node.castShadow = node.receiveShadow = true; }); inspector?.refresh(); view.invalidate(); }
  return result;
}
const root = new THREE.Group(); root.name = "Director set"; scene.add(root);
const avatars = new THREE.Group(); avatars.name = "Director cast"; scene.add(avatars);
const terrainRoot = new THREE.Group(); terrainRoot.name = 'Director terrain'; scene.add(terrainRoot);
const directorVfx = createDirectorVfx({ view, getScene: () => sceneState, container: captureMode ? null : $('director-vfx'), onChange: () => draw(), onWarning: message => setStatus(message, true) });
let renderedTerrain, terrainRequest = 0, environmentRequest = 0, usingEnvironment = false;
let backgroundKey, backgroundTexture, backgroundPending = Promise.resolve(), backdropUpload = 0;
function backgroundFallbackMessage() {
  const lighting = sceneState.lighting, mode = lighting.backgroundMode;
  return (mode === "image" || mode === "skybox") && !lighting.backdrop && !(mode === "skybox" && lighting.skybox?.length === 6)
    ? "No backdrop configured — using solid-color fallback." : "";
}
function updateBackground() {
  if (sceneState.environment) return;
  const lighting = sceneState.lighting, mode = lighting.backgroundMode || (lighting.transparent ? "transparent" : "solid");
  const nextKey = JSON.stringify([mode, lighting.background, lighting.gradientTop, lighting.backdrop, lighting.skybox]);
  if (nextKey !== backgroundKey) {
    backgroundKey = nextKey; backgroundTexture?.dispose(); backgroundTexture = null;
    scene.background = mode === "transparent" ? null : colour(lighting.background);
    renderer.setClearColor(0, mode === "transparent" ? 0 : 1);
    if ((mode === "image" || mode === "skybox") && (lighting.backdrop || mode === "skybox" && lighting.skybox?.length === 6)) {
      const load = mode === "skybox" && !lighting.backdrop ? new THREE.CubeTextureLoader().loadAsync(lighting.skybox) : textureLoader.loadAsync(lighting.backdrop);
      backgroundPending = load.then(texture => {
        if (backgroundKey !== nextKey) { texture.dispose(); return; }
        texture.colorSpace = THREE.SRGBColorSpace;
        if (mode === "skybox" && !texture.isCubeTexture) texture.mapping = THREE.EquirectangularReflectionMapping;
        backgroundTexture = texture;
        updateBackground(); view.invalidate(false);
      });
      backgroundPending.catch(error => setStatus(`Backdrop failed: ${error.message}`, true));
    } else {
      backgroundPending = Promise.resolve();
      if (mode === "gradient") {
        const canvas = document.createElement("canvas"); canvas.width = 2; canvas.height = 256;
        const context = canvas.getContext("2d"), gradient = context.createLinearGradient(0, 0, 0, 256);
        gradient.addColorStop(0, `#${lighting.gradientTop || lighting.background}`); gradient.addColorStop(1, `#${lighting.background}`);
        context.fillStyle = gradient; context.fillRect(0, 0, 2, 256);
        backgroundTexture = new THREE.CanvasTexture(canvas); backgroundTexture.colorSpace = THREE.SRGBColorSpace;
      }
    }
  }
  if (backgroundTexture) {
    if (mode === "skybox") { scene.background = backgroundTexture; return; }
    const aspect = backgroundTexture.image.width / backgroundTexture.image.height;
    const repeatX = mode === "image" ? Math.min(1, camera.aspect / aspect) : 1;
    const repeatY = mode === "image" ? Math.min(1, aspect / camera.aspect) : 1;
    backgroundTexture.repeat.set(repeatX, repeatY); backgroundTexture.offset.set((1 - repeatX) / 2, (1 - repeatY) / 2);
    scene.background = backgroundTexture;
  }
}
const colour = (value) => new THREE.Color(`#${String(value || "ffffff").replace(/^#/, "")}`);
const finiteVec = (value, fallbackValue) => Array.isArray(value) && value.length === 3 && value.every(Number.isFinite) ? value : fallbackValue;
function setStatus(message, warn = false) { $("status").textContent = message; $("status").classList.toggle("warn", warn); }
function propTexture(url) {
  if (!propTextures.has(url)) propTextures.set(url, textureLoader.loadAsync(url).then(texture => { texture.colorSpace = THREE.SRGBColorSpace; return texture; }));
  return propTextures.get(url);
}
function prunePropTextures(keep = new Set()) {
  for (const [url, pending] of propTextures) {
    if (keep.has(url)) continue;
    propTextures.delete(url);
    pending.then(texture => texture.dispose(), () => {});
  }
}
function drawProp(entry) {
  if ((entry.source === "sprite" || entry.source === "asset") && entry.image) {
    const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ transparent: true, depthWrite: false, opacity: 0 }));
    sprite.name = entry.name || `Asset ${entry.assetId || ""}`;
    propTexture(entry.image).then(texture => { if (!sprite.parent) return; sprite.material.map = texture; sprite.material.opacity = 1; sprite.material.needsUpdate = true; view.invalidate(); }).catch(error => { if (sprite.parent) setStatus(`Prop image failed: ${error.message}`, true); });
    sprite.position.fromArray(finiteVec(entry.position, [0, 0, 0])); const size = entry.size || [2, 2, 2]; sprite.scale.set(size[0] * entry.scale, size[1] * entry.scale, 1); sprite.material.rotation = (entry.rotation?.[1] || 0) * Math.PI / 180; root.add(sprite); return;
  }
  if (!Array.isArray(entry.ops)) return;
  const group = new THREE.Group(); group.name = entry.name || entry.presetId || `Library prop ${entry.assetId || ""}`; group.position.fromArray(finiteVec(entry.position, [0, 0, 0])); group.rotation.set(...finiteVec(entry.rotation, [0, 0, 0]).map((value) => value * Math.PI / 180)); group.scale.setScalar(entry.scale || 1);
  for (const operation of entry.ops) {
    const args = operation?.args || {};
    if (!Array.isArray(args.parts)) { addPlaceholder(group, args.center || [0, 0, 0], args.size || [4, 4, 4], args.name || args.kind); continue; }
    for (const part of args.parts) addPart(group, directorPropPart(entry, args, part)).receiveShadow = true;
  }
  root.add(group);
}
function draw() {
  sceneRevision++;
  if (renderedTerrain !== sceneState.terrain) {
    if (sceneState.terrain && terrainRoot.children[0]) view.updateTerrain(terrainRoot.children[0], sceneState.terrain);
    else {
      disposeObject(terrainRoot); terrainRoot.clear();
      if (sceneState.terrain) view.addTerrain(terrainRoot, sceneState.terrain);
    }
    renderedTerrain = sceneState.terrain;
  }
  $('terrain-remove').disabled = !sceneState.terrain;
  camera.updateMatrixWorld(true);
  root.traverse(object => { if (!object.isSprite) object.geometry?.dispose(); for (const material of [].concat(object.material || [])) material.dispose(); });
  root.clear();
  prunePropTextures(new Set((sceneState.props || []).filter(entry => entry.source === "sprite" || entry.source === "asset").map(entry => entry.image)));
  for (const entry of sceneState.props || []) drawProp(entry);
  const lighting = sceneState.lighting || fallback.lighting;
  if (sceneState.environment) {
    usingEnvironment = true;
    const bounds = new THREE.Box3().setFromObject(root).union(new THREE.Box3().setFromObject(terrainRoot));
    view.setEnvironment(sceneState.environment,bounds).then(applyArtEffects).catch(error=>setStatus(error.message,true));
  } else {
    if (usingEnvironment) { view.setEnvironment(undefined).then(()=>{if(!sceneState.environment){updateBackground();applyStudioLighting(view,sceneState.lighting);void applyArtEffects();}}).catch(error=>setStatus(error.message,true)); usingEnvironment = false; }
    updateBackground(); applyStudioLighting(view, lighting);
    void applyArtEffects();
  }
  $('environment-remove').disabled = !sceneState.environment;
  if (captureMode) { document.documentElement.style.background = "transparent"; document.body.style.background = "transparent"; $("director-viewport").style.background = "transparent"; }
  directorVfx.render(); directorVfx.refresh();
  renderLists(); inspector?.refresh(); updateFrame(); view.render();
  queueHistory();
}
function renderLists() { const castList = $("cast-list"), propList = $("prop-list"); castList.replaceChildren(...(sceneState.cast || []).map((entry, index) => { const row = document.createElement("div"); row.className = "item"; const label = document.createElement("span"); label.textContent = entry.name || "Avatar"; const button = document.createElement("button"); button.type = "button"; button.textContent = "×"; button.dataset.removeCast = index; button.setAttribute("aria-label", `Remove ${entry.name || "avatar"}`); row.append(label, button); return row; })); propList.replaceChildren(...(sceneState.props || []).map((entry, index) => { const row = document.createElement("div"); row.className = "item"; const label = document.createElement("span"); label.textContent = entry.name || entry.presetId || (entry.assetId ? `Asset ${entry.assetId}` : entry.source || "Prop"); const button = document.createElement("button"); button.type = "button"; button.textContent = "×"; button.dataset.removeProp = index; button.setAttribute("aria-label", "Remove prop"); row.append(label, button); return row; })); }
function updateFrame() { const box = renderer.domElement.getBoundingClientRect(); Object.assign($("preview-frame").style, { display: $("preview").checked ? "block" : "none", left: `${box.left}px`, top: `${box.top}px`, width: `${box.width}px`, height: `${box.height}px` }); }
function resize({ width, height } = {}) {
  view.resize({ width, height });
}
view.onResize(() => {
  updateBackground();
  updateFrame();
});
function applyCamera() {
  restoring = true;
  try { camera.position.fromArray(finiteVec(sceneState.camera.position, fallback.camera.position)); controls.target.fromArray(finiteVec(sceneState.camera.target, fallback.camera.target)); camera.fov = Number(sceneState.camera.fov) || fallback.camera.fov; camera.lookAt(controls.target); camera.updateProjectionMatrix(); controls.update(); camera.updateMatrixWorld(true); }
  finally { restoring = false; }
}
function syncControls() {
  artEffects.set(sceneState.postEffects);
  const l = sceneState.lighting;
  for (const name of ["key", "fill", "rim", "ambient"]) {
    const data = l[name] || fallback.lighting[name];
    $(name + "-color").value = `#${data.colour}`;
    for (const field of name === "ambient" ? ["intensity"] : ["intensity", "azimuth", "elevation"]) {
      $(name + "-" + field).value = data[field];
      $(name + "-" + (field === "intensity" ? "output" : field + "-output")).value = Number(data[field]).toFixed(field === "intensity" ? 2 : 0);
    }
  }
  $("exposure").value = l.exposure ?? 1; $("exposure-output").value = Number(l.exposure ?? 1).toFixed(2);
  $("background").value = `#${l.background}`; $("gradient-top").value = `#${l.gradientTop || l.background}`;
  $("background-mode").value = l.backgroundMode || (l.transparent ? "transparent" : "solid");
  $("backdrop-status").textContent = backgroundFallbackMessage() || (l.backdrop ? "Image embedded — saved with this shot." : "PNG, JPEG or WebP. Stored with each shot.");
  $("backdrop-remove").disabled = !l.backdrop;
  $("shadows").checked = l.shadows !== false; $("grid").checked = l.grid === true;
  $("fov").value = sceneState.camera.fov; $("fov-output").value = sceneState.camera.fov; $("aspect").value = sceneState.camera.aspect;
}
for (const name of ["key", "fill", "rim", "ambient"]) {
  const disclosure = document.createElement("details"), legend = document.createElement("summary"), section = document.createElement("div");
  disclosure.className = "panel-section"; disclosure.open = name === "key"; section.className = "panel-section-body";
  legend.textContent = name[0].toUpperCase() + name.slice(1) + " light"; disclosure.append(legend, section);
  const colorLabel = document.createElement("label"); colorLabel.textContent = "Color "; const input = document.createElement("input"); input.type = "color"; input.id = name + "-color"; input.setAttribute("aria-label", `${name} light color`); colorLabel.append(input); section.append(colorLabel);
  input.oninput = () => { sceneState.lighting[name] ||= structuredClone(fallback.lighting[name]); sceneState.lighting[name].colour = input.value.slice(1); draw(); };
  for (const [field, min, max, step] of name === "ambient" ? [["intensity", 0, 10, .05]] : [["intensity", 0, 10, .05], ["azimuth", -180, 180, 1], ["elevation", -90, 90, 1]]) {
    const label = document.createElement("label"); label.className = "field"; const text = document.createElement("span"); text.textContent = field;
    const range = document.createElement("input"); Object.assign(range, { type: "range", min, max, step, id: name + "-" + field }); range.setAttribute("aria-label", `${name} ${field}`);
    const output = document.createElement("output"); output.id = name + "-" + (field === "intensity" ? "output" : field + "-output");
    range.oninput = () => { sceneState.lighting[name] ||= structuredClone(fallback.lighting[name]); sceneState.lighting[name][field] = Number(range.value); output.value = range.value; draw(); };
    label.append(text, range, output); section.append(label);
  }
  $("light-controls").append(disclosure);
}
async function loadDefaults() { if (decodeScene() || captureMode) return; const revision = sceneRevision; try { const response = await fetch("/director/defaults"); const body = await response.json(); if (revision === sceneRevision && body.ok && body.scene) { const loaded = restoreScene(body.scene); history.reset(sceneState); renderHistory(); await loaded; } } catch (error) { setStatus(`Defaults unavailable: ${error.message}`, true); } }
async function loadPropLibrary() {
  const response = await fetch('/library');
  if (!response.ok) throw new Error(`Library unavailable (HTTP ${response.status})`);
  const body = await response.json();
  if (body.ok === false || !Array.isArray(body.presets)) throw new Error(body.error || 'Invalid library response');
  const entries = [...(body.sources || []).map(source => ({ ...source, origin:'ai', kind:'saved' })), ...body.presets];
  for (const origin of ['ai', 'user']) {
    const presets = entries.filter(item => (item.origin || 'user') === origin && (item.kind || 'saved') === 'saved' && item.ops?.length);
    const buttons = presets.map(preset => {
      const button = document.createElement('button'); button.type = 'button'; button.textContent = preset.name || preset.file;
      button.setAttribute('aria-label', `Add ${button.textContent}`);
      if (typeof preset.preview === 'string' && /^data:image\/(png|jpeg|webp);base64,/.test(preset.preview)) {
        const image = document.createElement('img'); image.src = preset.preview; image.alt = ''; image.loading = 'lazy'; button.prepend(image);
      }
      button.onclick = () => { sceneState.props.push({ source:'library', ...(preset.file ? { presetId:preset.file } : {}), name:preset.name, ops:structuredClone(preset.ops), position:[0,0,0], rotation:[0,0,0], scale:1, size:[2,2,2], colour:'7aa2d8' }); draw(); setStatus(`Added ${preset.name || preset.file}`); };
      const preview = button.querySelector('img'); if (preview) preview.remove(); button.textContent = 'Add to scene';
      return createLibraryCard(preset.name || preset.file, `${origin === 'ai' ? 'AI' : 'My'} Library · scene prop`, [button, ...(preset.file ? [libraryDeleteButton(preset.name || preset.file, '/library', loadPropLibrary, {action:'delete',filename:preset.file})] : [])], preview || libraryThumbnail({ops:preset.ops},preset.name));
    });
    if (!buttons.length) { const empty = document.createElement('small'); empty.textContent = `No ${origin === 'ai' ? 'AI' : 'user'} props saved yet.`; buttons.push(empty); }
    replaceLibraryCards($(`${origin}-presets`), buttons);
  }
}
async function loadSources() {
  if (captureMode) return;
  try {
    avatarPresets = (await (await fetch('/avatar/library')).json()).outfits || [];
    const select = $('cast-outfit'), selected = select.value;
    select.replaceChildren(new Option('Base avatar', ''), ...avatarPresets.map(item => new Option(item.name,item.id)));
    select.value = avatarPresets.some(item => item.id === selected) ? selected : '';
    let cards = $('director-avatar-library');
    if (!cards) { cards = document.createElement('div'); cards.id = 'director-avatar-library'; $('add-cast').after(cards); }
    replaceLibraryCards(cards, avatarPresets.map(item => {
      const add = document.createElement('button'); add.textContent = 'Add to scene';
      add.onclick = () => { select.value = item.id; $('cast-name').value = item.name; $('add-cast').click(); };
      return createLibraryCard(item.name, 'Avatar preset', [add, libraryDeleteButton(item.name,'/avatar/library?id='+encodeURIComponent(item.id),loadSources)],avatarThumbnail(item.outfit,item.name));
    }));
    inspector?.refresh(); await loadPropLibrary();
  } catch (error) { setStatus(`Sources unavailable: ${error.message}`, true); }
}
$("add-cast").onclick = () => { if (sceneState.cast.length >= 4) return setStatus("Cast limit is four", true); sceneState.cast.push({ name: $("cast-name").value.trim() || `Avatar ${sceneState.cast.length + 1}`, outfitId: $("cast-outfit").value || undefined, position: [sceneState.cast.length * 2, 0, 0], facing: 180, pose: "idle", scale: 1 }); $("cast-name").value = ""; draw(); scheduleAvatars(); };
$("import-cast").onclick = async () => { try { const query = $("cast-user").value.trim(); if (!query) throw new Error("Enter a Roblox username"); const body = await (await fetch(`/avatar/catalog/user?${new URLSearchParams({ query })}`)).json(); if (!body.ok) throw new Error(body.error); if (sceneState.cast.length >= 4) throw new Error("Cast limit is four"); const avatar = body.avatar; sceneState.cast.push({ name: avatar.username || query, outfit: { assets: avatar.assets, bodyColors: avatar.bodyColors, scales: avatar.scales, rigType: avatar.rigType }, position: [sceneState.cast.length * 2, 0, 0], facing: 180, pose: "idle", scale: 1 }); $("cast-user").value = ""; draw(); await refreshAvatars(); } catch (error) { setStatus(error.message, true); } };
$("add-prop").onclick = async () => { const assetId = Number($("prop-asset").value); if (!Number.isSafeInteger(assetId) || assetId < 1) return setStatus("Enter a positive asset id", true); try { const response = await fetch(`/asset/${assetId}`); if (!response.ok) throw new Error(`asset fetch failed (HTTP ${response.status})`); const type = response.headers.get("content-type") || ""; if (!type.startsWith("image/")) throw new Error("This asset is not a supported image; use the library or FBX import for model props"); sceneState.props.push({ source: "asset", assetId, image: `/asset/${assetId}`, position: [0, 1, 0], rotation: [0, 0, 0], scale: 1, size: [2, 2, 2], colour: "7aa2d8" }); $("prop-asset").value = ""; draw(); setStatus(`Loaded asset ${assetId}`); } catch (error) { setStatus(error.message, true); } };
$('refresh-library').onclick = () => loadPropLibrary().catch(error => setStatus(error.message, true));
$("cast-list").onclick = (event) => { const index = Number(event.target.dataset.removeCast); if (Number.isInteger(index)) { sceneState.cast.splice(index, 1); inspector?.clearSelection(); draw(); scheduleAvatars(); } }; $("prop-list").onclick = (event) => { const index = Number(event.target.dataset.removeProp); if (Number.isInteger(index)) { sceneState.props.splice(index, 1); inspector?.clearSelection(); draw(); } };
$("background").oninput = () => { sceneState.lighting.background = $("background").value.slice(1); draw(); };
$("gradient-top").oninput = () => { sceneState.lighting.gradientTop = $("gradient-top").value.slice(1); draw(); };
$("exposure").oninput = () => { sceneState.lighting.exposure = Number($("exposure").value); $("exposure-output").value = sceneState.lighting.exposure.toFixed(2); draw(); };
$("shadows").onchange = () => { sceneState.lighting.shadows = $("shadows").checked; draw(); };
$("background-mode").append(new Option("Skybox (360° panorama)", "skybox"));
$("background-mode").onchange = () => { const mode = $("background-mode").value; sceneState.lighting.backgroundMode = mode; sceneState.lighting.transparent = mode === "transparent"; syncControls(); draw(); };
$("backdrop-remove").onclick = () => { backdropUpload++; delete sceneState.lighting.backdrop; sceneState.lighting.backgroundMode = "solid"; sceneState.lighting.transparent = false; syncControls(); draw(); };
$("backdrop-upload").onchange = async () => {
  const file = $("backdrop-upload").files?.[0]; if (!file) return;
  const ticket = ++backdropUpload;
  const backgroundMode = $("background-mode").value === "skybox" ? "skybox" : "image";
  sceneRevision++;
  try {
    if (!["image/png", "image/jpeg", "image/webp"].includes(file.type) || file.size > 20 * 1024 * 1024) throw new Error("Use a PNG, JPEG or WebP image under 20 MiB");
    const bitmap = await createImageBitmap(file);
    let data;
    try {
      if (!bitmap.width || !bitmap.height) throw new Error("Backdrop image is empty");
      const scale = Math.min(1, 1600 / Math.max(bitmap.width, bitmap.height)), canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(bitmap.width * scale)); canvas.height = Math.max(1, Math.round(bitmap.height * scale)); canvas.getContext("2d").drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      data = canvas.toDataURL(file.type, .9);
      if (data.length > 2 * 1024 * 1024) data = canvas.toDataURL("image/webp", .85);
      if (data.length > 2 * 1024 * 1024) throw new Error("Backdrop is too detailed to embed; use a smaller image");
    } finally { bitmap.close(); }
    if (ticket !== backdropUpload) return;
    Object.assign(sceneState.lighting, { backdrop: data, backgroundMode, transparent: false }); syncControls(); draw(); await backgroundPending; if (ticket === backdropUpload) setStatus("Backdrop ready — included in saved shots");
  } catch (error) { if (ticket === backdropUpload) setStatus(error.message, true); }
  finally { if (ticket === backdropUpload) $("backdrop-upload").value = ""; }
};
$("grid").onchange = () => { sceneState.lighting.grid = $("grid").checked; draw(); };
$("fov").oninput = () => { camera.fov = Number($("fov").value); camera.updateProjectionMatrix(); cameraChanged(); syncControls(); };
$("aspect").onchange = () => { sceneRevision++; sceneState.camera.aspect = $("aspect").value; resize(); queueHistory(); };
$("preview").onchange = updateFrame;
async function saveShot() {
  $("capture").disabled = true;
  try {
    cameraChanged(); const saved = structuredClone(sceneState);
    // Legacy shot sprites are not needed: capture loads the same 3D outfits.
    for (const entry of saved.cast) delete entry.sprite;
    setStatus("Capturing shot…");
    const response = await fetch("/director/shots", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: "Director shot", scene: saved }) }); const body = await response.json();
    if (!response.ok || !body.ok) throw new Error(body.error || `Capture failed (HTTP ${response.status})`);
    setStatus(["Shot saved", backgroundFallbackMessage()].filter(Boolean).join(" · ")); await loadShots();
  } finally { $("capture").disabled = false; }
}
async function loadShots() {
  if (captureMode) return;
  const response = await fetch('/director/shots'); if (!response.ok) return;
  const body = await response.json(); if (!body.ok) return;
  $('shot-list').replaceChildren(...body.shots.map(shot => {
    const row = document.createElement('div'); row.className = 'item shot-item'; row.dataset.scene = JSON.stringify(shot.scene);
    const preview = document.createElement('button'); preview.type = 'button'; preview.className = 'shot-thumbnail'; preview.dataset.previewShot = shot.id; preview.setAttribute('aria-label', `Preview ${shot.name}`);
    const image = document.createElement('img'); image.src = `/director/shots/${encodeURIComponent(shot.id)}.png`; image.alt = shot.name; image.loading = 'lazy'; preview.append(image);
    const details = document.createElement('div'); details.className = 'shot-details';
    const text = document.createElement('span'); text.textContent = `${shot.name} (${shot.width}×${shot.height})`;
    const restore = document.createElement('button'); restore.textContent = 'Restore'; restore.dataset.restoreShot = shot.id;
    const remove = document.createElement('button'); remove.textContent = '×'; remove.dataset.deleteShot = shot.id; remove.setAttribute('aria-label', `Delete ${shot.name}`);
    details.append(text, restore, remove); row.append(preview, details); return row;
  }));
}
const shotPreview = $('shot-preview'), shotImage = $('shot-preview-image');
$('close-shot-preview').onclick = () => shotPreview.close();
shotPreview.onclick = event => { if (event.target === shotPreview) shotPreview.close(); };
shotImage.onload = () => shotPreview.style.setProperty('--shot-ratio', shotImage.naturalWidth / shotImage.naturalHeight);
$("capture").onclick = () => saveShot().catch((error) => setStatus(error.message, true));
$("shot-list").onclick = async (event) => {
  const row = event.target.closest(".item"); if (!row) return;
  try {
    const preview = event.target.closest('[data-preview-shot]');
    if (preview) { const image = preview.querySelector('img'); shotImage.src = image.src; shotImage.alt = image.alt; shotPreview.showModal(); }
    if (event.target.dataset.restoreShot) { await restoreScene(JSON.parse(row.dataset.scene)); setStatus(`Restored ${event.target.dataset.restoreShot}`); }
    if (event.target.dataset.deleteShot) { const response = await fetch(`/director/shots?id=${encodeURIComponent(event.target.dataset.deleteShot)}`, { method: "DELETE" }); if (!response.ok) throw new Error("Could not delete shot"); await loadShots(); }
  } catch (error) { setStatus(error.message, true); }
};
window.__buildkitDirectorSources = { addCapturedProp(input = {}) { if (typeof input.image !== "string" || input.image.startsWith("blob:")) throw new Error("captured prop must use a durable image URL"); const entry = { source: "sprite", image: input.image, position: finiteVec(input.position, [0, 1, 0]), rotation: finiteVec(input.rotation, [0, 0, 0]), scale: Number.isFinite(input.scale) ? input.scale : 1, size: finiteVec(input.size, [2, 2, 2]), colour: "ffffff", name: input.target || "Studio prop" }; sceneState.props.push(entry); draw(); return structuredClone(entry); }, getScene: () => structuredClone(sceneState) };
async function restoreScene(nextScene) {
  if (!nextScene || typeof nextScene !== "object" || !nextScene.camera || !nextScene.lighting || !Array.isArray(nextScene.cast) || !Array.isArray(nextScene.props)) throw new Error("director scene is malformed");
  const vfx = validateDirectorVfx(nextScene.vfx);
  backdropUpload++;
  if (nextScene.terrain !== undefined) validateTerrain(nextScene.terrain);
  terrainRequest++;
  delete sceneState.terrain;
  environmentRequest++;
  delete sceneState.environment;
  delete sceneState.postEffects;
  Object.assign(sceneState, structuredClone(nextScene), { vfx }); applyCamera(); syncControls(); resize(); draw();
  inspector?.clearSelection(); await backgroundPending;
  await Promise.all(sceneState.props.filter(entry => entry.image).map(entry => propTexture(entry.image)));
  await refreshAvatars();
  return structuredClone(sceneState);
}
window.__buildkitDirectorSetScene = restoreScene;
const terrainInputs = [...document.querySelectorAll('[data-terrain-axis]')];
$('terrain-capture').onclick = async () => {
  const request = ++terrainRequest, button = $('terrain-capture'); button.disabled = true;
  try {
    const center = terrainInputs.map(input => Number(input.value)), size = Number($('terrain-size').value);
    if (terrainInputs.some(input => !input.value.trim()) || !center.every(Number.isFinite) || !Number.isFinite(size) || size <= 0) throw Error('Enter a finite terrain center and positive size');
    const region = { min: center.map(n => n - size / 2), max: center.map(n => n + size / 2) };
    const response = await fetch('/director/studio-terrain', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ region }) });
    const body = await response.json();
    if (!response.ok || !body.ok) throw Error(body.error || 'Terrain capture failed');
    const terrain = validateTerrain(body.terrain);
    if (request !== terrainRequest) return;
    sceneState.terrain = terrain;
    sceneState.camera.target = center; sceneState.camera.position = center.map((n, axis) => n + size * (axis === 1 ? .75 : 1));
    applyCamera(); draw();
    setStatus(`Captured ${terrain.cells.length} terrain voxels across ${terrain.dimensions.map(n => n * 4).join(' × ')} studs. Smooth region preview; saved with shots.`);
  } catch (error) { if (request === terrainRequest) setStatus(error.message, true); }
  finally { button.disabled = false; }
};
$('terrain-remove').onclick = () => { terrainRequest++; delete sceneState.terrain; draw(); setStatus('Terrain removed from Director only'); };
$('environment-capture').onclick = async () => {
  const request=++environmentRequest,button=$('environment-capture');button.disabled=true;
  try {
    const response=await fetch('/director/studio-environment',{method:'POST',headers:{'content-type':'application/json'},body:'{}'}),body=await response.json();
    if(!response.ok||!body.ok||body.environment?.version!==1)throw Error(body.error||'Studio lighting capture failed');
    if(request!==environmentRequest)return;
    sceneState.environment=body.environment;draw();await view.ready();setStatus(`Studio lighting / sky captured. ${view.environmentWarnings.join('; ')}`);
  }catch(error){if(request===environmentRequest)setStatus(error.message,true);}finally{button.disabled=false;}
};
$('environment-remove').onclick=()=>{environmentRequest++;delete sceneState.environment;draw();};
window.__buildkitDirectorCapture = async ({ width, height } = {}) => {
  await refreshAvatars(); draw(); await Promise.all(propTextures.values()); await backgroundPending;
  await view.ready();
  await directorVfx.ready();
  editing?.setVisible(false);
  try {
    return { ...view.capture({ width, height }), backgroundFallback: backgroundFallbackMessage() || null };
  } finally { editing?.setVisible(true); view.invalidate(false); }
};
applyWorkbenchNavigation(document, { page: "director" });
setupPanelLayout({ panels: ["explorer", "library", "inspector", "lighting", "shots", "history"].map($), toolbar: $("toolbar"), menu: $("panel-menu-list"), storageKey: innerWidth <= 700 ? "buildkit.director.panels.v4.compact" : "buildkit.director.panels.v4", defaultDock: innerWidth <= 700 ? { explorer:"top", library:"top", inspector:"top", lighting:"top", shots:"bottom", history:"bottom" } : { explorer: "left", library: "left", inspector: "right", lighting: "right", shots: "bottom", history: "bottom" }, dockSizes: { left: 250, right: 280, top:250, bottom:170 }, onViewportChange: ({ left, right, top, bottom }) => { Object.assign($("director-viewport").style, { left: `${left}px`, right: `${right}px`, top: `${top}px`, bottom: `${bottom}px` }); resize(); } });
applyCamera(); syncControls(); resize(); draw();
avatarPreview = createDirectorAvatarPreview({ root: avatars, onStatus: update => {
    if (update.state === "error") setStatus(update.error, true);
    else if (update.state === "loading") setStatus("Updating avatar pose…");
    else if (update.state === "ready" && !$("capture").disabled) setStatus(`Director ready · ${update.count} avatar${update.count === 1 ? "" : "s"}`);
} });
if (!captureMode) {
  historyStarted = true;
  $('director-undo').onclick = () => { flushHistory(); void restoreHistory(history.state().index - 1); };
  $('director-redo').onclick = () => { flushHistory(); void restoreHistory(history.state().index + 1); };
  $('history-list').onclick = event => { const button = event.target.closest('[data-history-index]'); if (button) void restoreHistory(Number(button.dataset.historyIndex)); };
  document.addEventListener('pointerdown', event => { flushHistory(); historyGesture = event.target.matches?.('canvas,input[type=range]') || false; }, true);
  const endHistoryGesture = () => { historyGesture = false; queueMicrotask(flushHistory); };
  document.addEventListener('pointerup', endHistoryGesture);
  document.addEventListener('pointercancel', endHistoryGesture);
  document.addEventListener('change', () => queueMicrotask(flushHistory));
  document.addEventListener('keyup', event => { historyKeys.delete(event.code); queueMicrotask(flushHistory); });
  window.addEventListener('blur', () => { historyKeys.clear(); endHistoryGesture(); });
  document.addEventListener('keydown', event => {
    if (!event.metaKey && !event.altKey && event.target === renderer.domElement && ['KeyW','KeyA','KeyS','KeyD','KeyQ','KeyE'].includes(event.code)) { if (!historyKeys.size) flushHistory(); historyKeys.add(event.code); }
    if (event.key === 'Escape') { historyKeys.clear(); endHistoryGesture(); }
    if (shotPreview.open || (!event.ctrlKey && !event.metaKey) || event.altKey || event.target.closest?.('input,textarea,select,[contenteditable=true]')) return;
    const key = event.key.toLowerCase(); if (key !== 'z' && key !== 'y') return;
    event.preventDefault(); if (event.repeat || historyBusy) return;
    flushHistory(); void restoreHistory(history.state().index + (key === 'y' || event.shiftKey ? 1 : -1));
  });
  renderHistory();
  const changed = () => { draw(); return refreshAvatars().catch(error => setStatus(error.message, true)); };
  editing = setupDirectorTransform({ scene, sceneState, avatars, root, camera, controls, canvas: renderer.domElement, onChange: () => { inspector.clearDrafts(); return changed(); } });
  editing.transform.addEventListener('change', () => view.invalidate());
  inspector = mountDirectorInspector({ THREE, sceneState, avatars, root, camera, controls, canvas: renderer.domElement, onChange: changed, onSelectionChange: selected => editing.select(selected), getAvatarPresets: () => avatarPresets, isTransforming: editing.isTransforming }); inspector.refresh();
  const navigation = setupDirectorCamera({ camera, controls, element: renderer.domElement, onChange: cameraChanged, mode: "orbit", onFrame: view.onFrame });
  controls.addEventListener("change", cameraChanged);
  addEventListener("pagehide", () => { avatarPreview.dispose(); navigation.dispose(); editing.dispose(); inspector.dispose(); });
  mountMeshImport({ root: $("mesh-tools"), onImport: async ({ name, bytes, preview }) => {
    const base64 = await new Promise((resolve, reject) => { const reader = new FileReader(); reader.onload = () => resolve(String(reader.result).split(",")[1]); reader.onerror = () => reject(reader.error); reader.readAsDataURL(new Blob([bytes])); });
    const response = await fetch("/mesh/import", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name, base64, preview }) });
    const body = await response.json(); if (!response.ok || !body.ok) throw new Error(body.error || `mesh import failed (HTTP ${response.status})`);
    if (body.result?.status === "approved" && body.result.ops?.length) { sceneState.props.push({ source: "library", name, ops: body.result.ops, position: [0, 0, 0], rotation: [0, 0, 0], scale: 1, size: [2, 2, 2], colour: "ffffff" }); draw(); }
    else setStatus(`FBX ${body.result?.status || "submitted"}; check its status in the library`);
  }, onStatus: (message, error) => { if (message !== "FBX imported") setStatus(message, error); } });
  loadDefaults().then(() => refreshAvatars()).catch(error => setStatus(error.message, true));
  loadShots().catch(error => setStatus(error.message, true)); loadSources();
}
addEventListener("pagehide", () => { directorVfx.dispose(); prunePropTextures(); backgroundKey = null; backgroundTexture?.dispose(); });
window.__buildkitDirectorReady = { scene: sceneState, camera, root, avatars, grid, refreshAvatars, editing, controls, viewport: view, vfx: directorVfx, history: () => history.state() };
