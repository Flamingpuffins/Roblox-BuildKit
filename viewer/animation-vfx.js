import * as THREE from "three";
import { createLibraryCard, libraryDeleteButton, replaceLibraryCards } from './library-card.js';
import { libraryThumbnail } from './library-thumbnail.js';
import { RIG_JOINTS } from "./animation-model.js";
import { snapTime } from "./animation-project.js";
import { toVfxProject } from "./vfx-model.js";
import { createVfxRenderer } from "./vfx-renderer.js";

export function createAnimationVfx({ view, getProject, getTime, edit, seek, resolveOrigin, container, status }) {
  let selected = null, library = [], previousCues, glow = "";
  const previews = new Map();
  container.innerHTML = '<legend>VFX frame cues</legend><div class="row"><select id="vfx-library" aria-label="Saved VFX composition"></select><button id="vfx-refresh">Refresh library</button></div><button id="vfx-add">Add VFX at current frame</button><small>Imports an editable snapshot from VFX Studio. Library changes do not alter this animation.</small><div id="vfx-cues"></div><div id="vfx-cue-fields"></div>';
  const $ = id => container.querySelector(`#${id}`), cues = () => getProject().vfx || [];
  function run(fn) { try { fn(); refresh(); } catch (error) { status.textContent = error.message; } }
  async function loadLibrary() {
    try { const response = await fetch("/vfx/presets"), data = await response.json(); if (!response.ok || !data.ok) throw Error(data.error || "VFX library unavailable"); library = data.presets; $("vfx-library").replaceChildren(...library.map(entry => new Option(entry.name, entry.id))); $("vfx-add").disabled = !library.length; if (!library.length) $("vfx-library").add(new Option("Save an effect in VFX Studio first", "")); }
    catch (error) { library = []; $("vfx-library").replaceChildren(new Option(error.message, "")); $("vfx-add").disabled = true; }
    let cards = $('vfx-library-cards');
    if (!cards) { cards = document.createElement('div'); cards.id = 'vfx-library-cards'; $('vfx-add').after(cards); }
    replaceLibraryCards(cards, library.map(entry => {
      const add = document.createElement('button'); add.textContent = 'Add at current frame';
      add.onclick = () => { $('vfx-library').value = entry.id; $('vfx-add').click(); };
      return createLibraryCard(entry.name, 'VFX preset · editable copy', [add, libraryDeleteButton(entry.name, '/vfx/presets?id='+encodeURIComponent(entry.id), loadLibrary)],libraryThumbnail({effect:entry.effect},entry.name));
    }));
  }
  $("vfx-refresh").onclick = loadLibrary;
  $("vfx-add").onclick = () => run(() => {
    const entry = library.find(e => e.id === $("vfx-library").value); if (!entry) throw Error("Choose a saved effect first");
    const time = snapTime(getProject(), getTime());
    if (time >= getProject().duration) throw Error("Move the playhead before the animation's end");
    selected = `vfx-${crypto.randomUUID().slice(0, 8)}`;
    edit("Add VFX cue", () => { (getProject().vfx ||= []).push({ id: selected, name: entry.name, time, enabled: true, actorId: null, joint: "", follow: false, position: [0, 0, 0], rotation: [0, 0, 0], scale: 1, libraryId: entry.id, effect: toVfxProject(entry.effect) }); });
  });
  function refresh() {
    const list = $("vfx-cues"); list.replaceChildren();
    if (!cues().some(c => c.id === selected)) selected = cues()[0]?.id;
    for (const cue of cues()) { const button = document.createElement("button"); button.textContent = `${cue.name} · frame ${Math.round(cue.time * getProject().fps)}`; button.classList.toggle("active", cue.id === selected); button.onclick = () => { selected = cue.id; seek(cue.time); refresh(); }; list.append(button); }
    const fields = $("vfx-cue-fields"); fields.replaceChildren(); const cue = cues().find(c => c.id === selected); if (!cue) return;
    function field(label, key, options) {
      const row = document.createElement("label"); row.textContent = label;
      const input = document.createElement(options ? "select" : "input"), value = key === "frame" ? Math.round(cue.time * getProject().fps) : cue[key];
      if (options) { input.replaceChildren(...options.map(([label, value]) => new Option(label, value))); input.value = value ?? ""; }
      else { input.type = typeof value === "boolean" ? "checkbox" : typeof value === "number" ? "number" : "text"; if (typeof value === "boolean") input.checked = value; else input.value = Array.isArray(value) ? value.map(n => key === "rotation" ? n * 180 / Math.PI : n).join(", ") : value; input.step = key === "frame" ? "1" : "any"; }
      input.id = `cue-${key}`; input.setAttribute("aria-label", `VFX ${label}`);
      input.onchange = () => run(() => edit(`VFX ${label}`, () => {
        const target = cues().find(c => c.id === selected);
        if (key === "frame") { const frame = Number(input.value); if (!Number.isInteger(frame)) throw Error("Frame must be an integer"); target.time = frame / getProject().fps; }
        else if (key === "actorId") { target.actorId = input.value || null; target.joint = target.actorId ? "HumanoidRootPart" : ""; }
        else target[key] = Array.isArray(value) ? input.value.split(",").map(v => (v.trim() ? Number(v) : NaN) * (key === "rotation" ? Math.PI / 180 : 1)) : typeof value === "boolean" ? input.checked : typeof value === "number" ? Number(input.value) : input.value;
      })); row.append(input); fields.append(row);
    }
    field("Name", "name"); field("Frame", "frame"); field("Enabled", "enabled"); field("Attach to", "actorId", [["World", ""], ...getProject().actors.map(a => [a.name, a.id])]);
    if (cue.actorId) { field("Joint", "joint", RIG_JOINTS[getProject().actors.find(a => a.id === cue.actorId).rig].map(j => [j, j])); field("Follow joint", "follow"); }
    field("Offset x,y,z", "position"); field("Rotation ° x,y,z", "rotation"); field("Scale", "scale");
    const noteLabel = document.createElement('label'); noteLabel.textContent = 'Keyframe note';
    const note = document.createElement('textarea'); note.id = 'cue-comment'; note.maxLength = 2000; note.rows = 3; note.value = cue.comment || ''; note.setAttribute('aria-label', 'VFX keyframe note');
    note.onchange = () => run(() => edit('VFX keyframe note', () => { cues().find(item => item.id === selected).comment = note.value; })); noteLabel.append(note); fields.append(noteLabel);
    const remove = document.createElement("button"); remove.textContent = "Remove VFX cue"; remove.id = "vfx-remove"; remove.onclick = () => run(() => edit("Remove VFX cue", () => getProject().vfx = cues().filter(c => c.id !== selected))); fields.append(remove);
  }
  function tracks(container) {
    if (!cues().length) return;
    const heading = document.createElement("div"); heading.className = "track-group"; heading.textContent = "VFX · frame triggers"; container.append(heading);
    for (const cue of cues()) {
      const row = document.createElement("div"); row.className = "track-row vfx-cue-track"; const name = document.createElement("button"); name.className = "track-label"; name.textContent = cue.name; name.onclick = () => { selected = cue.id; refresh(); seek(cue.time); };
      const lane = document.createElement("div"); lane.className = "track-lane"; const key = document.createElement("button"); key.className = "key-diamond"; key.textContent = "◆"; key.style.left = `${cue.time / getProject().duration * 100}%`; key.title = `${cue.name}: frame ${Math.round(cue.time * getProject().fps)} (${cue.time.toFixed(3)}s)`; key.setAttribute("aria-label", key.title); key.onclick = name.onclick;
      key.onkeydown = event => { if (!["ArrowLeft", "ArrowRight", "Delete"].includes(event.key)) return; event.preventDefault(); selected = cue.id; run(() => edit("Move/remove VFX cue", () => { if (event.key === "Delete") getProject().vfx = cues().filter(c => c.id !== cue.id); else cues().find(c => c.id === cue.id).time = snapTime(getProject(), cue.time + (event.key === "ArrowLeft" ? -1 : 1) / getProject().fps); })); };
      if (cue.comment) { key.title += `\n${cue.comment}`; key.setAttribute('aria-label', key.title); key.classList.add('has-comment'); }
      const span = document.createElement("div"); span.className = "vfx-cue-duration"; span.style.left = key.style.left; span.style.width = `${Math.min(cue.effect.duration, getProject().duration - cue.time) / getProject().duration * 100}%`; lane.append(span, key); row.append(name, lane); container.append(row);
    }
  }
  function render(time) {
    if (getProject().vfx !== previousCues) { previews.forEach(p => p.renderer.dispose()); previews.clear(); previousCues = getProject().vfx; }
    const active = cues().filter(c => c.enabled && time >= c.time && time < c.time + c.effect.duration), ids = new Set(active.map(c => c.id));
    for (const [id, p] of previews) if (!ids.has(id)) { p.renderer.dispose(); previews.delete(id); }
    for (const cue of active) {
      let preview = previews.get(cue.id);
      if (!preview) { preview = { renderer: createVfxRenderer(view, { onWarning: text => status.textContent = text }), frozen: null }; preview.renderer.setProject(cue.effect); previews.set(cue.id, preview); }
      let origin = cue.follow ? resolveOrigin(cue, time) : preview.frozen;
      if (!cue.follow && !origin) { origin = resolveOrigin(cue, cue.time); preview.frozen = origin?.clone(); }
      if (!origin) { preview.renderer.root.visible = false; status.textContent = `${cue.name}: attachment unavailable`; continue; }
      preview.renderer.root.visible = true;
      const offset = new THREE.Matrix4().compose(new THREE.Vector3(...cue.position), new THREE.Quaternion().setFromEuler(new THREE.Euler(...cue.rotation, "XYZ")), new THREE.Vector3().setScalar(cue.scale));
      preview.renderer.sample(time - cue.time, { origin: origin.clone().multiply(offset) });
    }
    // Bloom affects the entire scene, including emissive props. Keep it stable
    // across cue boundaries; cue-local emission still starts and stops normally.
    const bloom = cues().filter(cue => cue.enabled).reduce((result, cue) => cue.effect.bloom.strength > result.strength ? cue.effect.bloom : result, { strength: 0, radius: .4, threshold: .75 });
    const signature = JSON.stringify(bloom); if (signature !== glow) { glow = signature; view.setBloom(bloom).catch(error => status.textContent = error.message); }
  }
  void loadLibrary();
  return { refresh, tracks, render, ready: () => Promise.all([...previews.values()].map(p => p.renderer.ready())), getStats: () => [...previews.entries()].map(([id, p]) => ({ id, ...p.renderer.getStats() })), dispose() { previews.forEach(p => p.renderer.dispose()); previews.clear(); } };
}
