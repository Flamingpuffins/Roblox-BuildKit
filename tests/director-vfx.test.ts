import { expect, it } from 'vitest';
import { DEFAULT_DIRECTOR_SCENE, directorSceneSchema } from '../src/director.js';
// @ts-ignore browser contract
import { validateDirectorVfx } from '../viewer/director-vfx-model.js';
import { compositionPreset } from '../viewer/vfx-model.js';

it('round-trips bounded fixed-time Director VFX without changing old scenes', () => {
  const effect = compositionPreset('magic');
  const vfx = [{ id: 'relic', name: 'Relic', effect, time: .75, position: [1,3,2], rotation: [20,0,0], scale: .8, enabled: true }];
  const scene = directorSceneSchema.parse({ ...DEFAULT_DIRECTOR_SCENE, vfx });
  expect(scene.vfx).toEqual(vfx);
  expect(directorSceneSchema.parse(JSON.parse(JSON.stringify(scene))).vfx).toEqual(vfx);
  expect(directorSceneSchema.parse(DEFAULT_DIRECTOR_SCENE).vfx).toBeUndefined();
  for (const invalid of [[...vfx,...vfx], [{...vfx[0], time: -1}], [{...vfx[0], time: 61}], [{...vfx[0], position: [NaN,0,0]}], [{...vfx[0], scale:0}], [{...vfx[0], effect:null}]]) expect(() => validateDirectorVfx(invalid)).toThrow();
  expect(() => validateDirectorVfx(Array.from({length:9}, (_,i) => ({...vfx[0],id:`vfx-${i}`})))).toThrow();
  expect(() => validateDirectorVfx([{...vfx[0],id:undefined}])).toThrow();
});
