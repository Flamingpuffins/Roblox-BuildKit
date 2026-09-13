import * as THREE from 'three';
import { createLibraryCard, libraryDeleteButton, replaceLibraryCards } from './library-card.js';
import { libraryThumbnail } from './library-thumbnail.js';
import { addPart, initScene } from './shared.js';
import { disposeObject } from './viewport.js';
import { setupPanelLayout } from './panel-layout.js';
import { applyWorkbenchNavigation } from './workbench-nav.js';
import { applyForgeArt, mergeForgeTransfer } from './forge-model.js';
import { readPhotoDraft, writePhotoDraft } from './forge-draft.js';
import { forgeCamera } from './forge-camera.js';
import { mountPhotoHistory } from './forge-history.js';
import { ART_EFFECTS, artEffectsPanel } from './art-effects.js';
import { directorPropPart } from './director-scene.js';
import { applyPhotoStyles } from './photo-image-effects.js';
import { photoEffectsPanel } from './photo-effects-panel.js';
import {loadAvatarModel} from './avatar-model.js';
import {avatarThumbnail} from './avatar-thumbnail.js';
import {photoBatch} from './photo-batch.js';
import {photoParticles} from './photo-particles.js';

const $ = id => document.getElementById(id);
const view = await initScene({ container: $('viewport'), studio: true, alpha: true, aspect: 1, autoResize: false, renderOnDemand: true });
const updateProjection = view.camera.updateProjectionMatrix.bind(view.camera);
view.camera.updateProjectionMatrix = () => {
  updateProjection();
  const roll = Math.max(-180,Math.min(180,Number($('photo-roll').value)||0))*Math.PI/180;
  view.camera.projectionMatrix.premultiply(new THREE.Matrix4().makeRotationZ(-roll));
  view.camera.projectionMatrixInverse.copy(view.camera.projectionMatrix).invert();
};
function presentationControls() {
  view.camera.updateProjectionMatrix();
  const scale=Math.max(80,Math.min(140,Number($('photo-ui-scale').value)||100))/100;
  for(const panel of document.querySelectorAll('.panel')) panel.style.fontSize=`${12*scale}px`;
  document.documentElement.style.setProperty('--photo-control-font',`${12*scale}px`);
  view.invalidate();queueFinish();
}
$('photo-roll').oninput=$('photo-ui-scale').oninput=presentationControls;
const resizePhoto = view.resize.bind(view);
view.resize = (size) => {
  if (size) return resizePhoto(size);
  const box = $('viewport').getBoundingClientRect();
  const side = Math.max(16, Math.floor(Math.min(box.width, box.height) * .8));
  resizePhoto({width:side,height:side});
};
new ResizeObserver(() => view.resize()).observe($('viewport'));
view.resize();
view.camera.position.set(10, 7, -15);
view.controls.update();
const stopCamera = forgeCamera(view, () => $('photo-camera-center').checked);
function centerCamera() {
  view.controls.enablePan = !$('photo-camera-center').checked;
  if ($('photo-camera-center').checked) focusModel();
}
$('photo-camera-center').onchange = centerCamera;
view.controls.enablePan = false;
window.addEventListener('pagehide', stopCamera);
const root = new THREE.Group(); view.scene.add(root);
let models = [], selectedId = '', dirty = false;
const particles=photoParticles(view,()=>({mode:$('photo-particles').value,time:$('photo-particle-time').value,selected:selectedId,isolate:$('photo-isolate').checked}),status);
for(const id of ['photo-particles','photo-particle-time']) $(id).oninput=()=>{particles.sample();view.invalidate();queueFinish();};
window.addEventListener('pagehide',()=>particles.dispose());
var renderReady = Promise.resolve();
var batchPanel;
var exportBusy = false;
const finishPreview = document.createElement('img'); finishPreview.id = 'photo-finish-preview'; finishPreview.alt = ''; finishPreview.hidden = true; $('viewport').append(finishPreview);
var finishTimer, finishRevision = 0, finishBusy = false, finishPending = false;
const imageEffects = photoEffectsPanel($('photo-layer-effects'), () => { dirty = true; queueDraftSave(); queueFinish(); });
function queueFinish() {
  if (exportBusy || batchPanel?.busy) return;
  if (!models.length || !imageEffects.get().some(effect => effect.enabled)) {
    finishRevision++; finishPreview.hidden = true; clearTimeout(finishTimer); finishTimer = null; return;
  }
  if (finishBusy) { finishPending = true; return; }
  if (finishTimer) return;
  const revision = finishRevision;
  finishTimer = setTimeout(async () => {
    finishTimer = null; finishBusy = true;
    try {
      await effectsReady; await renderReady; await view.ready();
      if (revision !== finishRevision) return;
      const size = Math.min(1024,Math.max(16,Math.floor(view.renderer.domElement.clientWidth)));
      const capture = await captureFinish(size);
      if (revision !== finishRevision) return;
      const decoded = new Image(); decoded.src = capture.dataUrl; await decoded.decode();
      if (revision !== finishRevision) return;
      finishPreview.src = capture.dataUrl;
      finishPreview.style.width = view.renderer.domElement.style.width; finishPreview.style.height = view.renderer.domElement.style.height;
      finishPreview.hidden = false;
    } catch(error) { status(`Effect preview: ${error.message}`); }
    finally { finishBusy = false; if (finishPending) {finishPending = false; queueFinish();} }
  },50);
}
view.controls.addEventListener('change',queueFinish);
view.renderer.domElement.addEventListener('pointerup',queueFinish);
new ResizeObserver(queueFinish).observe($('viewport'));
function status(text) { $('status').textContent = text; }
async function request(url, body) {
  const response = await fetch(url, body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {});
  const result = await response.json();
  if (!response.ok || result.ok === false) throw new Error(result.error || `Request failed (${response.status})`);
  return result;
}
function action(button, work) {
  button.onclick = async () => { button.disabled = true; try { await work(); } catch (error) { status(error.message); } finally { button.disabled = false; } };
}
function selection() {
  particles.sample();
  queueDraftSave();
  view.invalidate();
  queueFinish();
  $('photo-prev').disabled = $('photo-next').disabled = models.length < 2;
  $('photo-scene-count').textContent = `${Math.max(0, models.findIndex(model => model.id === selectedId) + 1)}/${models.length} Scenes sent`;
  const model = models.find(model => model.id === selectedId);
  $('photo-art').disabled = !model;
  for (const group of root.children) group.visible = !$('photo-isolate').checked || group.userData.modelId === selectedId;
  $('photo-focus').disabled = !model;
  $('photo-scope').textContent = !model ? 'Select one model.' : $('photo-bulk').checked ? `Editing all ${models.length} models. Rotations preserved.` : `Editing only ${model.name}.`;
  $('photo-export').textContent = $('photo-bulk').checked ? `Export ${models.length} PNGs` : 'Export PNG';
  for (const button of $('photo-models').children) button.setAttribute('aria-pressed', String(button.dataset.model === selectedId));
  const part = model?.outfit ? model.appearance || {} : model?.parts[0];
  if (!part) return;
  $('photo-color').value = '#' + (part.color || [200, 200, 200]).map(value => Math.round(value).toString(16).padStart(2, '0')).join('');
  const material = typeof part.material === 'string' ? part.material : 'Plastic';
  if (![...$('photo-material').options].some(option => option.value === material)) $('photo-material').add(new Option(material, material));
  $('photo-material').value = material;
  $('photo-transparency').value = part.transparency ?? 0; $('photo-reflectance').value = part.reflectance ?? 0; $('photo-shadow').checked = part.castShadow !== false;
}
function render(fit = false) {
  particles.rebuild(models);
  for (const child of [...root.children]) { root.remove(child); disposeObject(child); }
  let approximations = 0;
  const loads = [];
  for (const model of models) {
    const group = new THREE.Group(); group.userData.modelId = model.id; root.add(group);
    if(model.terrain) {view.addTerrain(group,model.terrain);loads.push(view.ready());}
    if (model.outfit) loads.push(loadAvatarModel(model.outfit).then(avatar=>{
      if (group.parent!==root) {disposeObject(avatar.object);return;}
      const art=model.appearance || {};
      avatar.object.traverse(node=>{
        if (!node.isMesh) return;
        if (art.castShadow!==undefined) node.castShadow=art.castShadow;
        for (const material of Array.isArray(node.material)?node.material:[node.material]) {
          if (art.color) material.color.setRGB(...art.color.map(value=>value/255),THREE.SRGBColorSpace);
          if (art.transparency!==undefined) {material.opacity=1-art.transparency;material.transparent=art.transparency>0;}
          if (art.reflectance!==undefined) material.metalness=art.reflectance;
        }
      });
      group.add(avatar.object);view.invalidate();
    }));
    for (const part of model.parts) {
      const mesh = addPart(group, { ...part, size: part.exactSize || part.size, mirrorMaterial: true });
      // CFrame is row-major, unlike Matrix4.fromArray. Keep Studio precision and orientation.
      if (part.cframe && !mesh.userData.rebuiltCsg) {
        const [x,y,z,...r] = part.cframe;
        mesh.matrix.set(r[0],r[1],r[2],x,r[3],r[4],r[5],y,r[6],r[7],r[8],z,0,0,0,1);
        mesh.matrixAutoUpdate = false;
      }
      if ((part.meshId && !part.meshPreview) || part.hasGeometryOverride && !part.meshPreview || (mesh.userData.operation && !mesh.userData.rebuiltCsg) || !['box','block','ball','cylinder'].includes(String(part.shape || 'box').toLowerCase()) && !part.meshPreview && !mesh.userData.rebuiltCsg) approximations++;
    }
  }
  $('photo-warning').textContent = approximations ? `${approximations} parts use approximate geometry. Verify final art in Studio; this is not a pixel-identical Roblox render.` : 'Uses the shared BuildKit material renderer. Lighting and shading can differ from Studio.';
  const particleWarnings=models.flatMap(model=>model.particleWarnings||[]);if(particleWarnings.length)$('photo-warning').textContent+=` ${particleWarnings.length} particle limitations: ${[...new Set(particleWarnings)].join('; ')}`;
  $('photo-models').replaceChildren(...models.map(model => {
    const button = document.createElement('button'); button.textContent = model.name; button.dataset.model = model.id;
    button.onclick = () => { selectedId = model.id; selection(); if ($('photo-isolate').checked && $('photo-auto-fit').checked) focusModel(); }; return button;
  }));
  selection();
  if (fit && models.length && $('photo-auto-fit').checked) focusModel();
  const current = models;
  renderReady = Promise.all(loads).then(()=>{if (models===current) {if (fit && $('photo-auto-fit').checked) focusModel();queueFinish();}});
  renderReady.catch(error=>status(`Model failed to load: ${error.message}. Export is blocked until it loads.`));
}
function focusModel() {
  const groups = root.children.filter(group => group.visible);
  const bounds = new THREE.Box3(); groups.forEach(group => bounds.union(new THREE.Box3().setFromObject(group)));
  if (bounds.isEmpty()) return;
  const center = bounds.getCenter(new THREE.Vector3()), inverse = view.camera.quaternion.clone().multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0,0,1),(Number($('photo-roll').value)||0)*Math.PI/180)).invert();
  const tangent = Math.tan(THREE.MathUtils.degToRad(view.camera.fov / 2)) / Math.max(1,Number($('photo-crop').value));
  let distance = 0;
  for (const x of [bounds.min.x, bounds.max.x]) for (const y of [bounds.min.y, bounds.max.y]) for (const z of [bounds.min.z, bounds.max.z]) {
    const corner = new THREE.Vector3(x,y,z).sub(center).applyQuaternion(inverse);
    distance = Math.max(distance, corner.z + Math.abs(corner.x) / (tangent * view.camera.aspect), corner.z + Math.abs(corner.y) / tangent);
  }
  distance = Math.max(1, distance * (1 + Math.max(0,Math.min(20,Number($('photo-padding').value)))/100));
  view.camera.position.copy(center).add(new THREE.Vector3(0,0,distance).applyQuaternion(view.camera.quaternion));
  view.controls.target.copy(center); view.camera.far = Math.max(5000, distance * 10); view.camera.updateProjectionMatrix(); view.controls.update();
}
$('photo-focus').onclick = () => { $('photo-crop-x').value=$('photo-crop-y').value='0'; crop(); focusModel(); };
function crop() {
  const zoom=Math.max(1,Math.min(4,Number($('photo-crop').value) || 1));
  const offset=id=>Math.max(-1,Math.min(1,Number($(id).value) || 0));
  view.camera.setViewOffset(1000*zoom,1000*zoom,500*(zoom-1)*(1+offset('photo-crop-x')),500*(zoom-1)*(1+offset('photo-crop-y')),1000,1000);
  view.invalidate();queueFinish();
}
for(const id of ['photo-crop','photo-crop-x','photo-crop-y']) $(id).oninput=crop;
$('photo-fov').oninput = () => { if (!$('photo-fov').checkValidity()) return; view.camera.fov = Number($('photo-fov').value); view.camera.updateProjectionMatrix(); view.invalidate(); if ($('photo-auto-fit').checked) focusModel(); queueFinish(); };
$('photo-padding').onchange = () => { if ($('photo-auto-fit').checked) focusModel(); };
$('photo-angle').onchange = () => {
  const direction = {front:[0,0,-1],back:[0,0,1],left:[-1,0,0],right:[1,0,0],top:[0,1,.001],iso:[1,.65,1]}[$('photo-angle').value];
  if (!direction) return;
  view.camera.position.copy(view.controls.target).add(new THREE.Vector3(...direction).normalize().multiplyScalar(view.camera.position.distanceTo(view.controls.target) || 10));
  view.controls.update(); focusModel();
};
$('photo-isolate').onchange = () => { selection(); focusModel(); };
function background() {
  const transparent = $('photo-transparent').checked;
  view.scene.background = transparent ? null : new THREE.Color('#121722');
  view.renderer.setClearAlpha(transparent ? 0 : 1);
  $('viewport').classList.toggle('photo-checker', transparent); view.invalidate(); queueFinish();
}
$('photo-transparent').onchange = background; background();
let effectsReady = Promise.resolve();
const artEffects = artEffectsPanel($('photo-effects').querySelector('.panel-section-body'), 'photo', effects);
for (const [id,light] of [['photo-key','sun'],['photo-fill','fill'],['photo-ambient','hemisphere']]) {
  $(id).value=String(view.lights[light].intensity);
  $(id).oninput=()=>{view.lights[light].intensity=Number($(id).value);view.invalidate();queueFinish();};
}
function effects() {
  const values = Object.fromEntries(['brightness','contrast','saturation'].map(key => [key, Number($('photo-'+key).value)]));
  values.tint = $('photo-tint').value.slice(1).match(/../g).map(value => parseInt(value,16));
  view.renderer.toneMappingExposure = Number($('photo-exposure').value);
  const extra = artEffects.values();
  artEffects.set(extra);
  effectsReady = Promise.all([view.setColorCorrection({...values,...extra}), view.setBloom({strength:extra.bloom,radius:extra.bloomRadius,threshold:extra.bloomThreshold})]);
  effectsReady.catch(error => status(error.message));
  queueFinish();
}
for (const key of ['exposure','brightness','contrast','saturation','tint']) $('photo-'+key).oninput = effects;
$('photo-effects-reset').onclick = () => {
  artEffects.set();
  for (const key of ['exposure','brightness','contrast','saturation','tint']) $('photo-'+key).value = key === 'tint' ? '#ffffff' : key === 'exposure' ? '1' : '0';
  effects();
};
function load(scene) {
  if (dirty && !confirm('Replace the unsaved Forge scene? Saved library entries and Studio originals are untouched.')) return false;
  models = structuredClone(scene.models); selectedId = models[0]?.id || ''; dirty = false;
  $('photo-bulk').checked = false; render(true);
  if (scene.settings) restoreSettings(scene.settings);
  $('photo-bulk').checked = false;
  return true;
}
function resetPhotoSettings() {
  $('photo-roll').value='0';$('photo-particles').value='freeze';$('photo-particle-time').value='2';
  $('photo-effects-reset').onclick();
  imageEffects.set([]); $('photo-camera-center').checked = true; view.controls.enablePan = false; $('photo-auto-fit').checked = true; $('photo-padding').value = '12'; $('photo-fov').value = '60'; view.camera.fov = 60;
  $('photo-crop').value='1';$('photo-crop-x').value=$('photo-crop-y').value='0';crop();
  for (const id of ['photo-isolate', 'photo-transparent', 'photo-shadow']) $(id).checked = true;
  for (const [id, value] of Object.entries({ 'photo-resolution': '1024', 'photo-color': '#c8c8c8', 'photo-material': 'Plastic', 'photo-transparency': '0', 'photo-reflectance': '0' })) $(id).value = value;
  view.camera.position.set(10, 7, -15);
  view.camera.far = 5000; view.camera.updateProjectionMatrix();
  view.controls.target.set(0, 0, 0); view.controls.update();
  background(); selection();
}
$('photo-reset').onclick = () => {
  const keep = $('photo-reset-keep').checked;
  if (!load({ models: [] })) return;
  if (!keep) resetPhotoSettings();
  status(`Scene cleared${keep ? '; camera and effects kept' : '; settings reset'}. Saved library items and Studio originals are unchanged.`);
};
function art(patch) {
  photoHistory?.flush();
  try { const next = applyForgeArt(models, selectedId, $('photo-bulk').checked, patch); models = next; dirty = true; render(); status('Appearance updated; transforms preserved.'); }
  catch (error) { status(error.message); }
}
$('photo-bulk').onchange = selection;
$('photo-color').onchange = event => art({ color: event.target.value.slice(1).match(/../g).map(value => parseInt(value, 16)) });
$('photo-material').onchange = event => art({ material: event.target.value });
for (const property of ['transparency', 'reflectance']) $('photo-' + property).onchange = event => art({ [property]: Number(event.target.value) });
$('photo-shadow').onchange = event => art({ castShadow: event.target.checked });
let lastStudioCapture = '', studioRefreshBusy = false;
async function refreshStudioCopy(automatic = false) {
  if (studioRefreshBusy || exportBusy || batchPanel?.busy || (automatic && (!draftReady || !$('photo-auto-refresh').checked || document.hidden))) return;
  studioRefreshBusy = true;
  const before = models;
  try {
  const { capture } = await request('/forge/selection');
  if (exportBusy || batchPanel?.busy) return;
  if (!capture) { if (automatic) return; throw new Error('Use Studio’s Forge button to send selected models first.'); }
  if (automatic && (capture.id === lastStudioCapture || !$('photo-auto-refresh').checked || document.hidden || models !== before)) return;
  const merged = mergeForgeTransfer(models, capture.scene.models);
  models = merged;
  if (!models.some(model => model.id === selectedId)) selectedId = models[0]?.id || '';
  dirty = true; lastStudioCapture = capture.id; render(true);
  status(`Refreshed ${capture.scene.models.length} Studio model(s); per-model edits preserved.`);
  } finally { studioRefreshBusy = false; }
}
action($('photo-import'), () => refreshStudioCopy());
function cycleModel(direction) {
  if (models.length < 2) return;
  const index = Math.max(0, models.findIndex(model => model.id === selectedId));
  selectedId = models[(index + direction + models.length) % models.length].id;
  $('photo-isolate').checked = true;
  selection(); if ($('photo-auto-fit').checked) focusModel();
  status(`Model ${models.findIndex(model => model.id === selectedId) + 1}/${models.length}: ${models.find(model => model.id === selectedId).name}`);
}
$('photo-prev').onclick = () => cycleModel(-1);
$('photo-next').onclick = () => cycleModel(1);
function autoRefreshStudio() { void refreshStudioCopy(true).catch(error => status(`Auto-refresh failed: ${error.message}`)); }
$('photo-auto-refresh').onchange = autoRefreshStudio;
const studioRefreshTimer = setInterval(autoRefreshStudio, 2000);
window.addEventListener('pagehide', () => clearInterval(studioRefreshTimer));
let images = [], imageBusy = false;
const imageSelection = new Set(), imageUploads = new Map();
function renderImages() {
  const bulk = $('photo-image-bulk').checked;
  $('photo-image-selection').textContent = `${imageSelection.size} selected${imageBusy ? ' · Working…' : ''}`;
  for (const id of ['photo-image-bulk','photo-image-all','photo-image-clear','photo-image-refresh']) $(id).disabled = imageBusy;
  const query=$('photo-image-search').value.trim().toLowerCase();
  replaceLibraryCards($('photo-image-library'), images.filter(entry=>`${entry.name} ${entry.folder || ''} ${entry.upload?.assetId || ''}`.toLowerCase().includes(query)).map(entry => {
    const image = document.createElement('img'); image.src = entry.image; image.alt = entry.name; image.className = 'photo-image-preview';
    const select = document.createElement('input'); select.type = 'checkbox'; select.hidden = !bulk; select.checked = imageSelection.has(entry.id); select.disabled = imageBusy; select.setAttribute('aria-label', `Select ${entry.name}`);
    select.onchange = () => { if(select.checked) imageSelection.add(entry.id); else imageSelection.delete(entry.id); renderImages(); };
    const actions = ['Download','Export to Roblox','Delete'].map(label => {
      const button = document.createElement('button'); button.textContent = label; button.dataset.imageAction = label; button.disabled = imageBusy; button.setAttribute('aria-label', `${label} ${entry.name}`);
      button.onclick = () => void imageAction(label,entry); return button;
    });
    const card = createLibraryCard(entry.name, new Date(entry.savedAt).toLocaleString(), actions, image); card.prepend(select); card.dataset.imageId = entry.id;
    const result = imageUploads.get(entry.id) || entry.upload;
    if (result) {
      const note=document.createElement('small'); note.setAttribute('role','status');
      if(result.status==='ready' && /^[1-9]\d*$/.test(result.assetId)) { const link=document.createElement('a');link.href=`https://create.roblox.com/store/asset/${result.assetId}`;link.target='_blank';link.rel='noopener';link.textContent=`Roblox asset ${result.assetId}`;note.append(link);const copy=document.createElement('button');copy.textContent='Copy ID';action(copy,()=>navigator.clipboard.writeText(result.assetId));note.append(copy); }
      else note.textContent=result.status==='pending' ? 'Processing/moderation pending. Export again to check status—not resubmit.' : result.reason || 'Upload failed';
      card.append(note);
    }
    return card;
  }));
  if(!images.length) $('photo-image-library').textContent = 'No screenshots yet. Take a screenshot to save one here.';
}
async function imageAction(kind, clicked) {
  if(imageBusy) return;
  const targets = $('photo-image-bulk').checked && imageSelection.size ? images.filter(entry=>imageSelection.has(entry.id)) : [clicked];
  if(kind==='Delete' && !confirm(`Delete ${targets.length} saved image(s): ${targets.map(entry=>entry.name).join(', ')}? This cannot be undone. Models and Roblox assets remain unchanged.`)) return;
  imageBusy=true;renderImages();let completed=0;
  try {
    if(kind==='Export to Roblox') {
      const settings=await request('/forge/upload');
      if(!settings.openCloudKeySet || !settings.creatorId || !settings.creatorType) throw Error('Configure an Open Cloud API key and creator user/group in BuildKit settings first.');
      $('photo-upload-owner').textContent=`Destination: ${settings.creatorType} ${settings.creatorId}`;
      if(!confirm(`Export/check ${targets.length} saved image(s) for Roblox ${settings.creatorType} ${settings.creatorId}?`)) return;
    }
    for(const entry of targets) {
      if(kind==='Download') { const a=document.createElement('a');a.href=entry.image;a.download=entry.name.replace(/[<>:"/\\|?*]/g,'_')+'-'+entry.id.slice(0,8)+'.png';a.click(); }
      else if(kind==='Delete') {
        const response=await fetch('/forge/library?id='+encodeURIComponent(entry.id),{method:'DELETE'}); const result=await response.json();if(!response.ok || result.ok===false)throw Error(result.error || `Could not delete ${entry.name}`);
        imageSelection.delete(entry.id);images=images.filter(image=>image.id!==entry.id);imageUploads.delete(entry.id);
      } else {
        const prior=imageUploads.get(entry.id) || entry.upload;
        if(prior?.status==='ready') { completed++;continue; }
        const {result}=await request('/forge/upload',{entryId:entry.id});imageUploads.set(entry.id,result);entry.upload=result;
        if(result.status==='rejected')throw Error(`${entry.name}: ${result.reason || 'Roblox rejected the upload'}`);
      }
      completed++;
    }
    status(`${kind}: processed ${completed} saved image(s).`);
  } catch(error) { status(`${kind}: ${completed}/${targets.length} completed. ${error.message}`); }
  finally { imageBusy=false;renderImages(); }
}
$('photo-image-bulk').onchange=()=>{imageSelection.clear();renderImages();};
$('photo-image-search').oninput=renderImages;
$('photo-image-all').onclick=()=>{$('photo-image-bulk').checked=true;images.forEach(entry=>imageSelection.add(entry.id));renderImages();};
$('photo-image-clear').onclick=()=>{imageSelection.clear();renderImages();};
action($('photo-image-refresh'),library);
async function library() {
  const { entries } = await request('/forge/library');
  replaceLibraryCards($('photo-library'), entries.filter(entry => !entry.image).map(entry => {
    const button = document.createElement('button'); button.textContent = 'Load scene';
    button.onclick = () => load(entry.scene); return createLibraryCard(entry.name, `${entry.scene.models.length} models`, [button, libraryDeleteButton(entry.name, '/forge/library?id='+encodeURIComponent(entry.id), library)], libraryThumbnail(entry.scene,entry.name));
  }));
  images=entries.filter(entry=>entry.image);
  for(const id of imageSelection)if(!images.some(entry=>entry.id===id))imageSelection.delete(id);
  renderImages();
}
action($('photo-save-image'), async () => {
  const scene = structuredClone({models,settings:captureSettings()}), capture = await capturePhoto();
  await request('/forge/library',{name:$('photo-image-name').value.trim() || 'Forge image',scene,image:capture.dataUrl,folder:$('photo-image-folder').value.trim()});
  await library(); status('Image saved locally. Nothing uploaded to Roblox.');
});
let stagePresets = [];
function stageLibrary() {
  const query = $('photo-library-search').value.trim().toLowerCase();
  const cards = stagePresets.filter(entry => (entry.name || entry.file || '').toLowerCase().includes(query)).map(entry => {
    const button = document.createElement('button'); button.textContent = 'Import copy';
    action(button, () => {
      const parts = entry.ops.flatMap(op => op.args.parts.map(part => directorPropPart({ colour: 'c8c8c8' }, op.args, structuredClone(part))));
      if (!parts.length || models.length >= 100 || models.reduce((count, model) => count + model.parts.length, parts.length) > 20000) throw Error('Forge supports 100 models and 20,000 parts.');
      const model = { id: crypto.randomUUID(), name: entry.name || entry.file, parts };
      models = [...models, model]; selectedId = model.id; dirty = true;
      $('photo-bulk').checked = false; render(true); status('Imported an independent copy. Source library unchanged.');
    });
    return createLibraryCard(entry.name || entry.file, `${entry.origin === 'ai' ? 'AI' : 'My'} Library · Stage / Mirror`, [button, ...(entry.file ? [libraryDeleteButton(entry.name || entry.file, '/library', async () => { stagePresets = stagePresets.filter(item => item !== entry); stageLibrary(); }, {action:'delete',filename:entry.file})] : [])], libraryThumbnail({ops:entry.ops,preview:entry.preview},entry.name || entry.file));
  });
  if (!cards.length) { const empty = document.createElement('small'); empty.textContent = 'No matching built presets.'; cards.push(empty); }
  replaceLibraryCards($('photo-stage-library'),cards);
}
action($('photo-library-refresh'), async () => {
  const data = await request('/library');
  if (!Array.isArray(data.presets)) throw Error('Invalid Stage / Mirror library response');
  stagePresets = [...(data.sources || []).map(entry => ({ ...entry, origin: 'ai' })), ...data.presets].filter(entry => (entry.kind || 'saved') === 'saved' && entry.ops?.length && entry.ops.every(op => Array.isArray(op.args?.parts)));
  stageLibrary();
});
$('photo-library-search').oninput = stageLibrary;
function appendModels(incoming) {
  if (models.length+incoming.length>100 || [...models,...incoming].reduce((count,model)=>count+model.parts.length,0)>20000) throw Error('Forge supports 100 models and 20000 parts');
  models=[...models,...incoming];selectedId=incoming[0]?.id || selectedId;dirty=true;render(true);
}
action($('photo-full-scene'),async()=>{
  const input={};if($('photo-terrain').checked){const vector=id=>$(id).value.split(',').map(v=>v.trim()===''?NaN:Number(v));input.terrainRegion={min:vector('photo-terrain-min'),max:vector('photo-terrain-max')};if(Object.values(input.terrainRegion).some(v=>v.length!==3||v.some(n=>!Number.isFinite(n))))throw Error('Enter three finite terrain coordinates per boundary');}
  const {scene}=await request('/forge/scene',input);appendModels(scene.models);await renderReady;status('Copied Workspace geometry'+(input.terrainRegion?' and bounded terrain':'')+' as one scene. Studio originals unchanged; scripts excluded.');
});
action($('photo-import-assets'),async()=>{
  const entries=$('photo-import-ids').value.split(/[,\n]+/).map(value=>value.trim()).filter(Boolean),kind=$('photo-import-kind').value;
  if (!entries.length || entries.length>20) throw Error('Import 1–20 items at a time');
  const incoming=[];
  if (kind==='user') for (const query of entries) {
    const {avatar}=await request('/avatar/catalog/user?query='+encodeURIComponent(query));
    incoming.push({id:crypto.randomUUID(),name:avatar.username,parts:[],outfit:{assets:avatar.assets.map(({id,typeId,name,order})=>({id,typeId,name,...(order===undefined?{}:{order})})),rigType:avatar.rigType,scales:avatar.scales,bodyColors:avatar.bodyColors,hideFace:false,hideHead:false}});
  } else {
    const ids=entries.map(value=>Number(value.replace(/^rbxassetid:\/\//,'')));
    if (ids.some(value=>!Number.isSafeInteger(value)||value<1)) throw Error('Enter positive Roblox asset IDs');
    incoming.push(...(await request('/forge/import',{kind,ids})).scene.models);
  }
  appendModels(incoming);await renderReady;status(`Imported ${incoming.length} independent copies.`);
});
action($('photo-import-avatars'),async()=>{
  const {outfits}=await request('/avatar/library');
  replaceLibraryCards($('photo-avatar-library'),outfits.map(entry=>{
    const button=document.createElement('button');button.textContent='Import copy';button.onclick=()=>appendModels([{id:crypto.randomUUID(),name:entry.name,parts:[],outfit:structuredClone(entry.outfit)}]);
    return createLibraryCard(entry.name,entry.outfit.rigType,[button],avatarThumbnail(entry.outfit,entry.name));
  }));
});
$('photo-local-mesh').onchange=async event=>{
  try {
    const files=[...event.target.files];if (files.length>20) throw Error('Import up to 20 FBX files');
    const {parseFbxPreview}=await import('./mesh-import.js'),incoming=[];
    for (const file of files) {
      if (file.size>20*1024*1024) throw Error('FBX exceeds 20 MiB');
      const meshPreview=parseFbxPreview(await file.arrayBuffer(),file.name);
      incoming.push({id:crypto.randomUUID(),name:file.name,parts:[{pos:[0,0,0],rot:[0,0,0],size:meshPreview.bounds.size.map(value=>Math.max(.001,value)),meshPreview}]});
    }
    appendModels(incoming);status(`Imported ${files.length} local FBX copies. Nothing uploaded.`);
  }catch(error){status(error.message);}finally{event.target.value='';}
};
$('photo-stage-section').addEventListener('toggle', () => { if ($('photo-stage-section').open && !stagePresets.length) $('photo-library-refresh').click(); });
action($('photo-save'), async () => {
  const savedModels = models;
  await request('/forge/library', { name: $('photo-library-name').value, scene: { models: savedModels, settings:captureSettings() } });
  if (models === savedModels) dirty = false;
  await library(); status('Saved to Forge library.');
});
async function capturePhoto() {
  if (!models.length) throw new Error('Load a model first.');
  await effectsReady; await renderReady; await view.ready(); await particles.ready();
  const size = Number($('photo-resolution').value);
  if (!Number.isInteger(size) || size < 16 || size > 4096) throw Error('PNG size must be 16–4096 pixels.');
  return captureFinish(size);
}
function captureFinish(size) {
  const background = view.scene.background, alpha = view.renderer.getClearAlpha();
  let capture;
  try { particles.sample(true);view.scene.background=null;view.renderer.setClearAlpha(0);capture=view.capture({width:size,height:size}); }
  finally {particles.sample();view.scene.background=background;view.renderer.setClearAlpha(alpha);view.invalidate();}
  return applyPhotoStyles(capture,imageEffects.get(),$('photo-transparent').checked ? undefined : '#121722');
}
action($('photo-export'), async () => {
  if (!models.length) throw Error('Load a model first.');
  const bulk = $('photo-bulk').checked, items = bulk ? [...models] : [models.find(model=>model.id===selectedId) || models[0]];
  const selected = selectedId, settings = captureSettings();
  let completed = 0;
  const progress = message => { $('photo-export-progress').textContent = message; status(message); };
  exportBusy = true; setPhotoBusy(true);
  try {
    for (const [index,model] of items.entries()) {
      progress(`Exporting PNG ${index+1}/${items.length}…`);
      if (bulk) { selectedId = model.id; $('photo-isolate').checked = true; selection(); await renderReady; if ($('photo-auto-fit').checked) focusModel(); }
      const capture = await capturePhoto(), link = document.createElement('a');
      link.download = bulk ? `${String(index+1).padStart(3,'0')}-${model.name.replace(/[<>:"/\\|?*\x00-\x1f]/g,'_').slice(0,100) || 'model'}.png` : 'forge.png';
      link.href = capture.dataUrl; link.click(); completed++;
    }
    progress(`${bulk ? 'Bulk export' : 'Export'}: ${completed}/${items.length} PNG downloads requested. Check browser downloads${bulk ? '; allow multiple downloads if prompted' : ''}.`);
  } catch(error) { progress(`Export stopped: ${completed}/${items.length} PNG downloads requested. ${error.message}`); }
  finally { selectedId = selected; restoreSettings(settings); selection(); exportBusy = false; setPhotoBusy(false); }
});
const ray = new THREE.Raycaster();
view.renderer.domElement.addEventListener('click', event => {
  if (event.button !== 0) return;
  const box = view.renderer.domElement.getBoundingClientRect();
  ray.setFromCamera(new THREE.Vector2((event.clientX-box.left)/box.width*2-1, -(event.clientY-box.top)/box.height*2+1), view.camera);
  let hit = ray.intersectObjects(root.children.filter(group => group.visible), true)[0]?.object;
  while (hit && !hit.userData.modelId) hit = hit.parent;
  if (hit) { selectedId = hit.userData.modelId; selection(); }
});
applyWorkbenchNavigation(document, { page: 'forge' });
const compact = innerWidth <= 760;
// Carry over layout preferences without changing or deleting the legacy copy.
const panelKey = `buildkit.forge.panels.v2.${compact ? 'compact' : 'desktop'}`;
try { const old = localStorage.getItem(panelKey.replace('forge', 'photobooth')); if (old && !localStorage.getItem(panelKey)) localStorage.setItem(panelKey, old); } catch {}
$('photo-undo').textContent = 'Undo'; $('photo-undo').after($('photo-redo'));
setupPanelLayout({ panels: [$('photo-explorer'), $('photo-properties'), $('photo-images-panel'), $('photo-history')], toolbar: $('toolbar'), menu: $('panel-menu-list'), storageKey: `buildkit.forge.panels.v2.${compact ? 'compact' : 'desktop'}`, defaultDock: compact ? { 'photo-explorer': 'top', 'photo-properties': 'bottom', 'photo-images-panel':'bottom', 'photo-history':'bottom' } : { 'photo-explorer': 'left', 'photo-properties': 'right', 'photo-images-panel':'bottom', 'photo-history':'left' }, dockSizes: compact ? { top: 155, bottom: 250 } : { left: 220, right: 290, bottom:300 }, onViewportChange: ({ left, top, width, height }) => { Object.assign($('viewport').style, { left: `${left}px`, top: `${top}px`, width: `${width}px`, height: `${height}px`, right: 'auto', bottom: 'auto' }); view.resize(); } });
window.addEventListener('beforeunload', event => { if (dirty && models !== draftSavedModels) { event.preventDefault(); event.returnValue = ''; } });
globalThis.__buildkitForge = { getScene: () => structuredClone({ models }) };
var draftReady = false, draftTimer, draftSavedModels = null, photoHistory;
const draftControls = ['photo-roll','photo-ui-scale','photo-camera-center','photo-key','photo-fill','photo-ambient','photo-crop','photo-crop-x','photo-crop-y','photo-auto-fit','photo-padding','photo-fov','photo-angle','photo-isolate','photo-transparent','photo-resolution','photo-exposure','photo-brightness','photo-contrast','photo-saturation','photo-tint','photo-bulk','photo-reset-keep','photo-auto-refresh', ...Object.keys(ART_EFFECTS).map(key=>'photo-'+key)];
draftControls.push('photo-particles','photo-particle-time');
draftControls.push('photo-terrain','photo-terrain-min','photo-terrain-max');
function captureSettings() {
  return {controls:Object.fromEntries(draftControls.map(id => [id,$(id).type === 'checkbox' ? $(id).checked : $(id).value])), styles:imageEffects.get(),camera:{position:view.camera.position.toArray(),target:view.controls.target.toArray()}};
}
function restoreSettings(settings) {
  for (const id of draftControls) if (settings.controls?.[id] !== undefined) {
    if ($(id).type === 'checkbox') $(id).checked = settings.controls[id]; else $(id).value = settings.controls[id];
  }
  imageEffects.set(settings.styles || []);
  presentationControls();
  particles.sample();
  crop();
  for (const [id,light] of [['photo-key','sun'],['photo-fill','fill'],['photo-ambient','hemisphere']]) view.lights[light].intensity=Math.max(0,Math.min(6,Number($(id).value)||0));
  view.camera.fov = Math.max(5,Math.min(120,Number($('photo-fov').value) || 60)); view.camera.updateProjectionMatrix();
  if (settings.camera) {view.camera.position.fromArray(settings.camera.position);view.controls.target.fromArray(settings.camera.target);view.controls.update();}
  view.controls.enablePan = !$('photo-camera-center').checked;
  background(); effects(); queueFinish();
}
function saveDraft() {
  if (!draftReady || exportBusy || batchPanel?.busy) return;
  const controls = Object.fromEntries(draftControls.map(id => [id, $(id).type === 'checkbox' ? $(id).checked : $(id).value]));
  const draft = { version: 1, models, selectedId, dirty, lastStudioCapture, ...captureSettings() };
  const savedModels = models;
  return writePhotoDraft(structuredClone(draft)).then(() => { draftSavedModels = savedModels; }).catch(error => status(`Draft could not be saved: ${error.message}. Save to Library before reloading.`));
}
function queueDraftSave() {
  if (!draftReady) return;
  photoHistory?.queue();
  clearTimeout(draftTimer); draftTimer = setTimeout(saveDraft, 100);
}
try {
  const draft = await readPhotoDraft();
  if (draft?.version === 1 && Array.isArray(draft.models)) {
    models = draft.models; draftSavedModels = models; selectedId = draft.selectedId; dirty = draft.dirty; lastStudioCapture = draft.lastStudioCapture || '';
    for (const id of draftControls) if (draft.controls?.[id] !== undefined) {
      if ($(id).type === 'checkbox') $(id).checked = draft.controls[id]; else $(id).value = draft.controls[id];
    }
    restoreSettings(draft); render(); background(); effects();
    if (draft.camera) { view.camera.position.fromArray(draft.camera.position); view.controls.target.fromArray(draft.camera.target); view.controls.update(); }
    status('Restored your Forge draft and settings.');
  }
} catch (error) { status(`Draft restoration unavailable: ${error.message}`); }
draftReady = true;
photoHistory = mountPhotoHistory({
  isBusy:()=>exportBusy || batchPanel?.busy,
  snapshot: () => structuredClone({models, selectedId, lastStudioCapture, styles:imageEffects.get(),
    controls:Object.fromEntries(draftControls.map(id => [id, $(id).type === 'checkbox' ? $(id).checked : $(id).value])),
    camera:{position:view.camera.position.toArray(),target:view.controls.target.toArray()}}),
  restore: next => {
    models = next.models; selectedId = next.selectedId; lastStudioCapture = next.lastStudioCapture; dirty = true;
    restoreSettings(next);
    for (const [id,value] of Object.entries(next.controls)) { if ($(id).type === 'checkbox') $(id).checked = value; else $(id).value = value; }
    view.controls.enablePan = !$('photo-camera-center').checked;
    render(); background(); effects(); view.camera.position.fromArray(next.camera.position); view.controls.target.fromArray(next.camera.target); view.controls.update(); queueDraftSave();
  }, list:$('photo-history-list'), position:$('photo-history-position'), undo:$('photo-undo'), redo:$('photo-redo')
});
document.addEventListener('input', queueDraftSave);
document.addEventListener('change', queueDraftSave);
view.controls.addEventListener('change', queueDraftSave);
window.addEventListener('pagehide', () => { clearTimeout(draftTimer); void saveDraft(); });
await library().catch(error => status(error.message));
const batchDisabled = new Map();
batchPanel = photoBatch($('photo-batch'),{
  models:()=>models,getSettings:captureSettings,
  setSettings:settings=>{restoreSettings(settings);$('photo-isolate').checked=true;selection();if($('photo-auto-fit').checked)focusModel();},
  select:id=>{if(!models.some(model=>model.id===id))throw Error('Batch model no longer exists');selectedId=id;selection();},
  capture:async()=>{
    const capture=await capturePhoto();
    return {...capture,scene:structuredClone({models:models.filter(model=>model.id===selectedId),settings:captureSettings()})};
  },
  save:async job=>{await request('/forge/library',{name:job.name,scene:job.capture.scene,image:job.capture.dataUrl,folder:$('photo-image-folder').value.trim()});await library();},
  restore:()=>{const settings=captureSettings(),selected=selectedId;return()=>{selectedId=selected;restoreSettings(settings);selection();};},
  setBusy:setPhotoBusy,status,
});
function setPhotoBusy(busy) {
    for(const id of ['photo-properties','photo-explorer','photo-history']) $(id).inert=busy;
    for(const details of $('photo-images-panel').querySelectorAll('.panel-body > details')) if(!details.contains($('photo-batch')))details.inert=busy;
    for(const button of $('toolbar').querySelectorAll('button')) {
      if(busy){batchDisabled.set(button,button.disabled);button.disabled=true;}else if(batchDisabled.has(button))button.disabled=batchDisabled.get(button);
    }
    view.controls.enabled=!busy;if(busy)view.renderer.domElement.blur();else {batchDisabled.clear();queueDraftSave();queueFinish();}
}
