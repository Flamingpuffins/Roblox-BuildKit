// One selected model is the default. Bulk edits are appearance-only, never transforms.
export function applyForgeArt(models, selectedId, bulkEditing, art) {
  if (typeof bulkEditing !== 'boolean') throw new Error('Bulk editing must be explicitly enabled');
  const allowed = ['color', 'material', 'transparency', 'reflectance', 'castShadow'];
  if (!art || typeof art !== 'object' || Array.isArray(art) || !Object.keys(art).length || Object.keys(art).some(key => !allowed.includes(key))) throw new Error('Only appearance properties can be applied');
  if ('color' in art && (!Array.isArray(art.color) || art.color.length !== 3 || !art.color.every(value => Number.isFinite(value) && value >= 0 && value <= 255))) throw new Error('Invalid color');
  if ('material' in art && (typeof art.material !== 'string' || !/^[A-Za-z]{1,40}$/.test(art.material))) throw new Error('Invalid material');
  for (const key of ['transparency', 'reflectance']) if (key in art && (!Number.isFinite(art[key]) || art[key] < 0 || art[key] > 1)) throw new Error(`Invalid ${key}`);
  if ('castShadow' in art && typeof art.castShadow !== 'boolean') throw new Error('Invalid shadow setting');
  if (!models.some(model => model.id === selectedId)) throw new Error('Select one model first');
  return models.map(model => {
    if (!bulkEditing && model.id !== selectedId) return model;
    return { ...model, ...(model.outfit ? {appearance:{...model.appearance,...structuredClone(art)}} : {}), parts: model.parts.map(part => ({ ...part, ...structuredClone(art), forgeArt: { ...(part.forgeArt ?? part.photoboothArt), ...structuredClone(art) },
      ...('color' in art ? { sourceColor: [...art.color], colorNormalized: art.color.map(value => value / 255), usePartColor: true } : {}),
    })) };
  });
}

function sourceRoot(model) {
  const part = model.parts.find(part => part.fullPath || part.path);
  if (!part) return null;
  const path = part.fullPath || part.path;
  return part.relativePath && path.endsWith('.' + part.relativePath) ? path.slice(0, -part.relativePath.length - 1) : path;
}

export function mergeForgeTransfer(current, incoming) {
  const result = structuredClone(current);
  for (const fresh of incoming) {
    const key = sourceRoot(fresh);
    const matches = current.filter(model => key && sourceRoot(model) === key);
    if (matches.length > 1) throw Error('Multiple copies match this Studio object; reset or load a saved scene before refreshing.');
    const old = matches[0];
    if (!old) { result.push(structuredClone(fresh)); continue; }
    const edited = new Map(old.parts.map(part => [part.fullPath || part.path, part]));
    const model = { ...structuredClone(fresh), id: old.id, parts: fresh.parts.map(part => {
      const prior = edited.get(part.fullPath || part.path), art = prior?.forgeArt ?? prior?.photoboothArt;
      if (!art) return structuredClone(part);
      return applyForgeArt([{ id: old.id, parts: [part] }], old.id, false, art)[0].parts[0];
    }) };
    result[result.findIndex(model => model.id === old.id)] = model;
  }
  if (result.length > 100 || result.reduce((count, model) => count + model.parts.length, 0) > 20000) throw Error('Keeping existing scenes would exceed 100 models or 20,000 parts. Save and reset first.');
  return result;
}
