import { toVfxProject, VFX_LIMITS } from './vfx-model.js';

// Shared by the HTTP schema and the editor: fixed-time, world-space VFX snapshots.
export function validateDirectorVfx(input = []) {
  if (!Array.isArray(input) || input.length > 8) throw Error('Director supports up to 8 VFX instances');
  const ids = new Set();
  const number = (v, min, max) => { if (!Number.isFinite(v) || v < min || v > max) throw Error(`VFX value must be within ${min} and ${max}`); return v; };
  const vector = v => { if (!Array.isArray(v) || v.length !== 3) throw Error('VFX needs three coordinates'); return v.map(n => number(n, -100000, 100000)); };
  const result = input.map(raw => {
    if (!raw || typeof raw.id !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(raw.id) || ids.has(raw.id)) throw Error('VFX IDs must be unique safe identifiers');
    ids.add(raw.id);
    if (typeof raw.name !== 'string' || !raw.name.trim() || raw.name.length > 80) throw Error('VFX name needs 1–80 characters');
    if (raw.enabled !== undefined && typeof raw.enabled !== 'boolean') throw Error('VFX enabled must be boolean');
    if (!raw.effect || typeof raw.effect !== 'object') throw Error('VFX effect is required');
    const effect = toVfxProject(raw.effect);
    return { id: raw.id, name: raw.name.trim(), enabled: raw.enabled ?? true, time: number(raw.time ?? 0, 0, effect.duration), position: vector(raw.position ?? [0,0,0]), rotation: vector(raw.rotation ?? [0,0,0]), scale: number(raw.scale ?? 1, .01, 100), effect };
  });
  const layers = result.flatMap(entry => entry.effect.layers);
  const births = layers.reduce((sum, layer) => sum + (layer.effect.kind === 'emitter' ? layer.mode === 'burst' ? layer.emitCount : Math.ceil(layer.effect.rate * layer.duration) : 0), 0);
  if (layers.length > 32 || births > VFX_LIMITS.births) throw Error('Director VFX exceeds 32 layers or 20000 particle births');
  return result;
}
