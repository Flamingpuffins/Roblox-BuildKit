import * as THREE from 'three';
import { createLibraryCard, libraryDeleteButton } from './library-card.js';
import { addPart, initScene } from './shared.js';
import { disposeObject } from './viewport.js';
import { setupPanelLayout } from './panel-layout.js';
import { applyWorkbenchNavigation } from './workbench-nav.js';
import { applyPhotoboothArt } from './photobooth-model.js';
import { directorPropPart } from './director-scene.js';

const $ = id => document.getElementById(id);
const view = await initScene({ container: $('viewport'), studio: true, alpha: true, aspect: 1, renderOnDemand: true });
view.camera.position.set(10, 7, -15);
view.controls.update();
const root = new THREE.Group(); view.scene.add(root);
let models = [], selectedId = '', previous = null, dirty = false;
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
  view.invalidate();
  const model = models.find(model => model.id === selectedId);
  $('photo-art').disabled = !model;
  for (const group of root.children) group.visible = !$('photo-isolate').checked || group.userData.modelId === selectedId;
  $('photo-focus').disabled = !model;
  $('photo-scope').textContent = !model ? 'Select one model.' : $('photo-bulk').checked ? `Editing all ${models.length} models. Rotations preserved.` : `Editing only ${model.name}.`;
  for (const button of $('photo-models').children) button.setAttribute('aria-pressed', String(button.dataset.model === selectedId));
  const part = model?.parts[0];
  if (!part) return;
  $('photo-color').value = '#' + (part.color || [200, 200, 200]).map(value => Math.round(value).toString(16).padStart(2, '0')).join('');
  const material = typeof part.material === 'string' ? part.material : 'Plastic';
  if (![...$('photo-material').options].some(option => option.value === material)) $('photo-material').add(new Option(material, material));
  $('photo-material').value = material;
  $('photo-transparency').value = part.transparency ?? 0; $('photo-reflectance').value = part.reflectance ?? 0; $('photo-shadow').checked = part.castShadow !== false;
}
function render(fit = false) {
  for (const child of [...root.children]) { root.remove(child); disposeObject(child); }
  let approximations = 0;
  for (const model of models) {
    const group = new THREE.Group(); group.userData.modelId = model.id; root.add(group);
    for (const part of model.parts) {
      const mesh = addPart(group, { ...part, size: part.exactSize || part.size, mirrorMaterial: true });
      // CFrame is row-major, unlike Matrix4.fromArray. Keep Studio precision and orientation.
      if (part.cframe && !mesh.userData.rebuiltCsg) {
        const [x,y,z,...r] = part.cframe;
        mesh.matrix.set(r[0],r[1],r[2],x,r[3],r[4],r[5],y,r[6],r[7],r[8],z,0,0,0,1);
        mesh.matrixAutoUpdate = false;
      }
      if ((part.meshId && !part.meshPreview) || (mesh.userData.operation && !mesh.userData.rebuiltCsg) || !['box','block','ball','cylinder'].includes(String(part.shape || 'box').toLowerCase()) && !part.meshPreview && !mesh.userData.rebuiltCsg) approximations++;
    }
  }
  $('photo-warning').textContent = approximations ? `${approximations} parts use approximate geometry. Verify final art in Studio; this is not a pixel-identical Roblox render.` : 'Uses the shared BuildKit material renderer. Lighting and shading can differ from Studio.';
  $('photo-models').replaceChildren(...models.map(model => {
    const button = document.createElement('button'); button.textContent = model.name; button.dataset.model = model.id;
    button.onclick = () => { selectedId = model.id; selection(); if ($('photo-isolate').checked) focusModel(); }; return button;
  }));
  selection(); $('photo-undo').disabled = !previous;
  if (fit && models.length) focusModel();
}
function focusModel() {
  const groups = root.children.filter(group => group.visible);
  const bounds = new THREE.Box3(); groups.forEach(group => bounds.union(new THREE.Box3().setFromObject(group)));
  if (bounds.isEmpty()) return;
  const center = bounds.getCenter(new THREE.Vector3()), inverse = view.camera.quaternion.clone().invert();
  const tangent = Math.tan(THREE.MathUtils.degToRad(view.camera.fov / 2));
  let distance = 0;
  for (const x of [bounds.min.x, bounds.max.x]) for (const y of [bounds.min.y, bounds.max.y]) for (const z of [bounds.min.z, bounds.max.z]) {
    const corner = new THREE.Vector3(x,y,z).sub(center).applyQuaternion(inverse);
    distance = Math.max(distance, corner.z + Math.abs(corner.x) / (tangent * view.camera.aspect), corner.z + Math.abs(corner.y) / tangent);
  }
  distance = Math.max(1, distance * 1.12);
  view.camera.position.copy(center).add(new THREE.Vector3(0,0,distance).applyQuaternion(view.camera.quaternion));
  view.controls.target.copy(center); view.camera.far = Math.max(5000, distance * 10); view.camera.updateProjectionMatrix(); view.controls.update();
}
$('photo-focus').onclick = focusModel;
$('photo-isolate').onchange = () => { selection(); focusModel(); };
function background() {
  const transparent = $('photo-transparent').checked;
  view.scene.background = transparent ? null : new THREE.Color('#121722');
  view.renderer.setClearAlpha(transparent ? 0 : 1);
  $('viewport').classList.toggle('photo-checker', transparent); view.invalidate();
}
$('photo-transparent').onchange = background; background();
let effectsReady = Promise.resolve();
function effects() {
  const values = Object.fromEntries(['brightness','contrast','saturation'].map(key => [key, Number($('photo-'+key).value)]));
  values.tint = $('photo-tint').value.slice(1).match(/../g).map(value => parseInt(value,16));
  view.renderer.toneMappingExposure = Number($('photo-exposure').value);
  effectsReady = view.setColorCorrection(values);
  effectsReady.catch(error => status(error.message));
}
for (const key of ['exposure','brightness','contrast','saturation','tint']) $('photo-'+key).oninput = effects;
$('photo-effects-reset').onclick = () => {
  for (const key of ['exposure','brightness','contrast','saturation','tint']) $('photo-'+key).value = key === 'tint' ? '#ffffff' : key === 'exposure' ? '1' : '0';
  effects();
};
function load(scene) {
  if (dirty && !confirm('Replace the unsaved Photobooth scene? Saved library entries and Studio originals are untouched.')) return;
  models = structuredClone(scene.models); selectedId = models[0]?.id || ''; previous = null; dirty = false;
  $('photo-bulk').checked = false; render(true);
}
function art(patch) {
  try { const next = applyPhotoboothArt(models, selectedId, $('photo-bulk').checked, patch); previous = models; models = next; dirty = true; render(); status('Appearance updated; transforms preserved.'); }
  catch (error) { status(error.message); }
}
$('photo-bulk').onchange = selection;
$('photo-color').onchange = event => art({ color: event.target.value.slice(1).match(/../g).map(value => parseInt(value, 16)) });
$('photo-material').onchange = event => art({ material: event.target.value });
for (const property of ['transparency', 'reflectance']) $('photo-' + property).onchange = event => art({ [property]: Number(event.target.value) });
$('photo-shadow').onchange = event => art({ castShadow: event.target.checked });
$('photo-undo').onclick = () => { if (previous) { models = previous; previous = null; dirty = true; render(); } };
action($('photo-import'), async () => {
  const { capture } = await request('/photobooth/selection');
  if (!capture) throw new Error('Use Studio’s Photobooth button to send selected models first.');
  load(capture.scene);
});
let images = [], imageBusy = false;
const imageSelection = new Set(), imageUploads = new Map();
function renderImages() {
  const bulk = $('photo-image-bulk').checked;
  $('photo-image-selection').textContent = `${imageSelection.size} selected${imageBusy ? ' · Working…' : ''}`;
  for (const id of ['photo-image-bulk','photo-image-all','photo-image-clear','photo-image-refresh']) $(id).disabled = imageBusy;
  $('photo-image-library').replaceChildren(...images.map(entry => {
    const image = document.createElement('img'); image.src = entry.image; image.alt = entry.name; image.className = 'photo-image-preview';
    const select = document.createElement('input'); select.type = 'checkbox'; select.hidden = !bulk; select.checked = imageSelection.has(entry.id); select.disabled = imageBusy; select.setAttribute('aria-label', `Select ${entry.name}`);
    select.onchange = () => { if(select.checked) imageSelection.add(entry.id); else imageSelection.delete(entry.id); renderImages(); };
    const actions = ['Download','Export to Roblox','Delete'].map(label => {
      const button = document.createElement('button'); button.textContent = label; button.dataset.imageAction = label; button.disabled = imageBusy; button.setAttribute('aria-label', `${label} ${entry.name}`);
      button.onclick = () => void imageAction(label,entry); return button;
    });
    const card = createLibraryCard(entry.name, new Date(entry.savedAt).toLocaleString(), actions, image); card.prepend(select); card.dataset.imageId = entry.id;
    const result = imageUploads.get(entry.id);
    if (result) {
      const note=document.createElement('small'); note.setAttribute('role','status');
      if(result.status==='ready' && /^[1-9]\d*$/.test(result.assetId)) { const link=document.createElement('a');link.href=`https://create.roblox.com/store/asset/${result.assetId}`;link.target='_blank';link.rel='noopener';link.textContent=`Roblox asset ${result.assetId}`;note.append(link); }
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
      const settings=await request('/photobooth/upload');
      if(!settings.openCloudKeySet || !settings.creatorId || !settings.creatorType) throw Error('Configure an Open Cloud API key and creator user/group in BuildKit settings first.');
      $('photo-upload-owner').textContent=`Destination: ${settings.creatorType} ${settings.creatorId}`;
      if(!confirm(`Export/check ${targets.length} saved image(s) for Roblox ${settings.creatorType} ${settings.creatorId}?`)) return;
    }
    for(const entry of targets) {
      if(kind==='Download') { const a=document.createElement('a');a.href=entry.image;a.download=entry.name.replace(/[<>:"/\\|?*]/g,'_')+'-'+entry.id.slice(0,8)+'.png';a.click(); }
      else if(kind==='Delete') {
        const response=await fetch('/photobooth/library?id='+encodeURIComponent(entry.id),{method:'DELETE'}); const result=await response.json();if(!response.ok || result.ok===false)throw Error(result.error || `Could not delete ${entry.name}`);
        imageSelection.delete(entry.id);images=images.filter(image=>image.id!==entry.id);imageUploads.delete(entry.id);
      } else {
        const prior=imageUploads.get(entry.id);
        if(prior?.status==='ready') { completed++;continue; }
        const body=prior?.operationPath ? {operationPath:prior.operationPath} : {name:entry.name,dataBase64:entry.image.split(',')[1]};
        const {result}=await request('/photobooth/upload',body);imageUploads.set(entry.id,result);
        if(result.status==='rejected')throw Error(`${entry.name}: ${result.reason || 'Roblox rejected the upload'}`);
      }
      completed++;
    }
    status(`${kind}: processed ${completed} saved image(s).`);
  } catch(error) { status(`${kind}: ${completed}/${targets.length} completed. ${error.message}`); }
  finally { imageBusy=false;renderImages(); }
}
$('photo-image-bulk').onchange=()=>{imageSelection.clear();renderImages();};
$('photo-image-all').onclick=()=>{$('photo-image-bulk').checked=true;images.forEach(entry=>imageSelection.add(entry.id));renderImages();};
$('photo-image-clear').onclick=()=>{imageSelection.clear();renderImages();};
action($('photo-image-refresh'),library);
async function library() {
  const { entries } = await request('/photobooth/library');
  $('photo-library').replaceChildren(...entries.filter(entry => !entry.image).map(entry => {
    const button = document.createElement('button'); button.textContent = 'Load scene';
    button.onclick = () => load(entry.scene); return createLibraryCard(entry.name, `${entry.scene.models.length} models`, [button, libraryDeleteButton(entry.name, '/photobooth/library?id='+encodeURIComponent(entry.id), library)]);
  }));
  images=entries.filter(entry=>entry.image);
  for(const id of imageSelection)if(!images.some(entry=>entry.id===id))imageSelection.delete(id);
  renderImages();
}
action($('photo-save-image'), async () => {
  const scene = structuredClone({models}), capture = await capturePhoto();
  await request('/photobooth/library',{name:$('photo-image-name').value.trim() || 'Photobooth image',scene,image:capture.dataUrl});
  await library(); status('Image saved locally. Nothing uploaded to Roblox.');
});
let stagePresets = [];
function stageLibrary() {
  const query = $('photo-library-search').value.trim().toLowerCase();
  const cards = stagePresets.filter(entry => (entry.name || entry.file || '').toLowerCase().includes(query)).map(entry => {
    const button = document.createElement('button'); button.textContent = 'Import copy';
    action(button, () => {
      const parts = entry.ops.flatMap(op => op.args.parts.map(part => directorPropPart({ colour: 'c8c8c8' }, op.args, structuredClone(part))));
      if (!parts.length || models.length >= 100 || models.reduce((count, model) => count + model.parts.length, parts.length) > 20000) throw Error('Photobooth supports 100 models and 20,000 parts.');
      const model = { id: crypto.randomUUID(), name: entry.name || entry.file, parts };
      previous = models; models = [...models, model]; selectedId = model.id; dirty = true;
      $('photo-bulk').checked = false; render(true); status('Imported an independent copy. Source library unchanged.');
    });
    return createLibraryCard(entry.name || entry.file, `${entry.origin === 'ai' ? 'AI' : 'My'} Library · Stage / Mirror`, [button, ...(entry.file ? [libraryDeleteButton(entry.name || entry.file, '/library', async () => { stagePresets = stagePresets.filter(item => item !== entry); stageLibrary(); }, {action:'delete',filename:entry.file})] : [])]);
  });
  if (!cards.length) { const empty = document.createElement('small'); empty.textContent = 'No matching built presets.'; cards.push(empty); }
  $('photo-stage-library').replaceChildren(...cards);
}
action($('photo-library-refresh'), async () => {
  const data = await request('/library');
  if (!Array.isArray(data.presets)) throw Error('Invalid Stage / Mirror library response');
  stagePresets = [...(data.sources || []).map(entry => ({ ...entry, origin: 'ai' })), ...data.presets].filter(entry => (entry.kind || 'saved') === 'saved' && entry.ops?.length && entry.ops.every(op => Array.isArray(op.args?.parts)));
  stageLibrary();
});
$('photo-library-search').oninput = stageLibrary;
$('photo-stage-section').addEventListener('toggle', () => { if ($('photo-stage-section').open && !stagePresets.length) $('photo-library-refresh').click(); });
action($('photo-save'), async () => {
  const savedModels = models;
  await request('/photobooth/library', { name: $('photo-library-name').value, scene: { models: savedModels } });
  if (models === savedModels) dirty = false;
  await library(); status('Saved to Photobooth library.');
});
async function capturePhoto() {
  if (!models.length) throw new Error('Load a model first.');
  await effectsReady; await view.ready();
  const size = Number($('photo-resolution').value);
  return view.capture({width:size,height:size});
}
action($('photo-export'), async () => {
  const capture = await capturePhoto(), link = document.createElement('a'); link.download = 'photobooth.png'; link.href = capture.dataUrl; link.click();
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
applyWorkbenchNavigation(document, { page: 'photobooth' });
const compact = innerWidth <= 760;
setupPanelLayout({ panels: [$('photo-explorer'), $('photo-properties'), $('photo-images-panel')], toolbar: $('toolbar'), menu: $('panel-menu-list'), storageKey: `buildkit.photobooth.panels.v2.${compact ? 'compact' : 'desktop'}`, defaultDock: compact ? { 'photo-explorer': 'top', 'photo-properties': 'bottom', 'photo-images-panel':'bottom' } : { 'photo-explorer': 'left', 'photo-properties': 'right', 'photo-images-panel':'bottom' }, dockSizes: compact ? { top: 155, bottom: 250 } : { left: 220, right: 290, bottom:300 }, onViewportChange: ({ left, top, width, height }) => { Object.assign($('viewport').style, { left: `${left}px`, top: `${top}px`, width: `${width}px`, height: `${height}px`, right: 'auto', bottom: 'auto' }); view.resize(); } });
window.addEventListener('beforeunload', event => { if (dirty) { event.preventDefault(); event.returnValue = ''; } });
globalThis.__buildkitPhotobooth = { getScene: () => structuredClone({ models }) };
await library().catch(error => status(error.message));
