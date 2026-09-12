import { expect, test } from 'vitest';
// @ts-expect-error browser module
import { applyPhotoboothArt } from '../viewer/photobooth-model.js';

test('Photobooth edits one model unless explicitly bulk enabled, preserving every transform', () => {
  const models = ['left', 'right'].map((id, i) => ({ id, pivot: [i, 2, 3], parts: [{
    pos: [i, 2, 3], rot: [i, .7, -.9], cframe: [i, 2, 3, 1, 0, 0, 0, 1, 0, 0, 0, 1],
    size: [2, 3, 4], color: [20, 30, 40], assets: [{ kind: 'Decal', id: '123' }],
  }] }));
  const before = structuredClone(models);
  const single = applyPhotoboothArt(models, 'left', false, { color: [100, 150, 200] });
  expect(single[1]).toEqual(before[1]);
  expect(single[0].parts[0].color).toEqual([100, 150, 200]);
  const bulk = applyPhotoboothArt(models, 'left', true, { color: [255, 0, 0], material: 'Metal', transparency: .2 });
  for (let i = 0; i < models.length; i++) {
    for (const key of ['pos', 'rot', 'cframe', 'size', 'assets']) expect(bulk[i].parts[0][key]).toEqual(before[i].parts[0][key]);
    expect(bulk[i].pivot).toEqual(before[i].pivot);
    expect(bulk[i].parts[0].color).toEqual([255, 0, 0]);
  }
  expect(models).toEqual(before);
  for (const art of [{ rot: [0, 0, 0] }, { color: [NaN, 0, 0] }, { transparency: 2 }, {}]) expect(() => applyPhotoboothArt(models, 'left', true, art)).toThrow();
  expect(() => applyPhotoboothArt(models, 'missing', false, { material: 'Metal' })).toThrow();
  expect(() => applyPhotoboothArt(models, 'left', 'true', { material: 'Metal' })).toThrow();
});
