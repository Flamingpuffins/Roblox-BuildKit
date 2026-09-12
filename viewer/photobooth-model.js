// One selected model is the default. Bulk edits are appearance-only, never transforms.
export function applyPhotoboothArt(models, selectedId, bulkEditing, art) {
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
    return { ...model, parts: model.parts.map(part => ({ ...part, ...structuredClone(art),
      ...('color' in art ? { sourceColor: [...art.color], colorNormalized: art.color.map(value => value / 255), usePartColor: true } : {}),
    })) };
  });
}
