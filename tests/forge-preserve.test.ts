import { expect, it } from 'vitest';
// @ts-ignore browser module
import { applyForgeArt, mergeForgeTransfer } from '../viewer/forge-model.js';

it('preserves different appearance edits per scene across new transfer IDs and geometry changes', () => {
  const models = ['A','B'].map(id => ({ id, name: id, parts: [{fullPath:`Workspace.${id}.Part`,relativePath:'Part',pos:[0,0,0],color:[1,2,3],material:'Wood'}] }));
  let edited = applyForgeArt(models, 'A', false, {color:[255,0,0]});
  edited = applyForgeArt(edited, 'B', false, {material:'Metal',reflectance:0.5});
  // Draft/library JSON round trips retain the appearance overlay.
  edited = JSON.parse(JSON.stringify(edited));
  const fresh = models.map(model => ({...model,id:model.id+'new',parts:model.parts.map(part=>({...part,pos:[9,8,7]}))}));
  const merged = mergeForgeTransfer(edited, fresh);
  expect(merged.map((model:any)=>model.id)).toEqual(['A','B']);
  expect(merged[0].parts[0]).toMatchObject({color:[255,0,0],pos:[9,8,7],material:'Wood'});
  expect(merged[1].parts[0]).toMatchObject({color:[1,2,3],pos:[9,8,7],material:'Metal',reflectance:0.5});
  expect(mergeForgeTransfer(edited, [fresh[0]])[1]).toEqual(edited[1]);
  expect(models[0].parts[0].color).toEqual([1,2,3]);
});
