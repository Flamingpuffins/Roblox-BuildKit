import * as THREE from 'three';
import { createVfxRenderer } from './vfx-renderer.js';
import { validateDirectorVfx } from './director-vfx-model.js';
import { createLibraryCard, libraryDeleteButton, replaceLibraryCards } from './library-card.js';
import { libraryThumbnail } from './library-thumbnail.js';
import { toVfxProject } from './vfx-model.js';

export function createDirectorVfx({ view, getScene, container, onChange, onWarning }) {
  const previews = new Map();
  let bloomKey, bloomPending = Promise.resolve();
  function render() {
    const entries = validateDirectorVfx(getScene().vfx), ids = new Set(entries.filter(e => e.enabled).map(e => e.id));
    for (const [id, preview] of previews) if (!ids.has(id)) { preview.renderer.dispose(); previews.delete(id); }
    for (const entry of entries.filter(e => e.enabled)) {
      const key = JSON.stringify(entry.effect);
      let preview = previews.get(entry.id);
      if (!preview) { preview = { renderer: createVfxRenderer(view, { onWarning }) }; previews.set(entry.id, preview); }
      if (preview.key !== key) { preview.renderer.setProject(entry.effect); preview.key = key; }
      const origin = new THREE.Matrix4().compose(new THREE.Vector3(...entry.position), new THREE.Quaternion().setFromEuler(new THREE.Euler(...entry.rotation.map(n => n * Math.PI / 180))), new THREE.Vector3().setScalar(entry.scale));
      preview.renderer.sample(entry.time, { origin });
      if (preview.renderer.getStats().clipped) onWarning(`${entry.name}: particle preview clipped`);
    }
    const art = getScene().postEffects;
    const bloom = art ? {strength:art.bloom,radius:art.bloomRadius,threshold:art.bloomThreshold} : entries.filter(e => e.enabled).reduce((value, e) => e.effect.bloom.strength > value.strength ? e.effect.bloom : value, getScene().environment?.bloom || { strength: .25, radius: .4, threshold: 1 });
    const key = JSON.stringify([bloom, getScene().environment]);
    if (key !== bloomKey) { bloomKey = key; bloomPending = view.setBloom(bloom); bloomPending.catch(error => onWarning(error.message)); }
  }
  function edit(change) {
    try { const next = structuredClone(getScene().vfx || []); change(next); getScene().vfx = validateDirectorVfx(next); onChange(); }
    catch (error) { onWarning(error.message); refresh(); }
  }
  let list, library;
  function refresh() {
    if (!list) return;
    list.replaceChildren(...(getScene().vfx || []).map(entry => {
      const details = document.createElement('details'); details.className = 'panel-section'; details.open = true;
      const summary = document.createElement('summary'); summary.textContent = entry.name; details.append(summary);
      const fields = document.createElement('div'); fields.className = 'panel-section-body'; details.append(fields);
      for (const [label, key] of [['Enabled','enabled'], ['Sample time (s)','time'], ['Position x,y,z','position'], ['Rotation ° x,y,z','rotation'], ['Scale','scale']]) {
        const row = document.createElement('label'); row.className = 'director-inspector-field'; row.textContent = label;
        const input = document.createElement('input'), value = entry[key];
        input.type = typeof value === 'boolean' ? 'checkbox' : Array.isArray(value) ? 'text' : 'number'; input.step = 'any';
        input.setAttribute('aria-label', `${entry.name}: ${label}`); input.dataset.vfxField = key;
        if (key === 'enabled') input.checked = value; else input.value = Array.isArray(value) ? value.join(', ') : value;
        input.onchange = () => edit(items => { items.find(e => e.id === entry.id)[key] = key === 'enabled' ? input.checked : Array.isArray(value) ? input.value.split(',').map(v => v.trim() ? Number(v) : NaN) : input.value.trim() ? Number(input.value) : NaN; });
        row.append(input); fields.append(row);
      }
      const remove = document.createElement('button'); remove.textContent = 'Remove effect'; remove.setAttribute('aria-label', `Remove ${entry.name}`);
      remove.onclick = () => edit(items => items.splice(items.findIndex(e => e.id === entry.id), 1)); fields.append(remove);
      return details;
    }));
  }
  async function loadLibrary() {
    try {
      const response = await fetch('/vfx/presets'), data = await response.json();
      if (!response.ok || !data.ok) throw Error(data.error || 'VFX library unavailable');
      replaceLibraryCards(library, data.presets.map(preset => {
        const add = document.createElement('button'); add.textContent = 'Add to shot';
        add.onclick = () => edit(items => { const effect = toVfxProject(preset.effect); items.push({ id: `vfx-${crypto.randomUUID().slice(0,8)}`, name: preset.name, effect, time: Math.min(.5, effect.duration / 2), position: [0,3,0], rotation: [0,0,0], scale: 1, enabled: true }); });
        return createLibraryCard(preset.name, 'VFX · editable snapshot', [add, libraryDeleteButton(preset.name, '/vfx/presets?id='+encodeURIComponent(preset.id), loadLibrary)],libraryThumbnail({effect:preset.effect},preset.name));
      }));
      if (!data.presets.length) library.textContent = 'Save a preset in VFX Studio first.';
    } catch (error) { onWarning(error.message); }
  }
  if (container) {
    container.innerHTML = '<details class="panel-section"><summary>VFX library</summary><div class="panel-section-body"><button type="button" data-vfx-refresh>Refresh effects</button><small>World-space copies, frozen at the chosen time. Saved with the shot; edit layers in VFX Studio.</small><div data-vfx-library></div></div></details><div data-vfx-list></div>';
    library = container.querySelector('[data-vfx-library]'); list = container.querySelector('[data-vfx-list]');
    container.querySelector('[data-vfx-refresh]').onclick = loadLibrary; void loadLibrary();
  }
  return { render, refresh, async ready() { await bloomPending; await Promise.all([...previews.values()].map(p => p.renderer.ready())); }, stats: () => [...previews].map(([id,p]) => ({ id, ...p.renderer.getStats() })), dispose() { for (const p of previews.values()) p.renderer.dispose(); previews.clear(); } };
}
