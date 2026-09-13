import { expect, it } from 'vitest';
// @ts-ignore shared browser helper
import { animationOntoAvatar, emptyAnimationProject } from '../viewer/animation-library.js';
import { toAnimationProject, createActor } from '../viewer/animation-project.js';
import { toVfxProject } from '../viewer/vfx-model.js';

it('transfers motion, notes, props, camera and VFX to the chosen rig without replacing its outfit or other actors', () => {
  const source = toAnimationProject(), destination = emptyAnimationProject();
  source.actors[0].tracks.RightUpperArm[1].comment='Flaming fist';
  source.camera.keyframes=[{time:0,position:[1,2,3],quaternion:[0,0,0,1],fov:50}];
  source.props=[{source:'library',name:'Lamp',position:[0,0,0],rotation:[0,0,0],scale:1,ops:[{action:'build',args:{parts:[{pos:[0,0,0],size:[1,2,1]}]}}]}];
  source.vfx=[{id:'fire',name:'Fire',time:0,enabled:true,actorId:source.actors[0].id,joint:'RightHand',follow:true,position:[0,0,0],rotation:[0,0,0],scale:1,effect:toVfxProject()}];
  destination.actors=[createActor('R6','target'),createActor('R15','other')];
  destination.actors[0].outfit={assets:[],rigType:'R6',hideFace:true}; destination.actors[0].position=[9,0,0];
  const original=structuredClone(destination), result=animationOntoAvatar(destination,source,'target',source.actors[0].id);
  expect(destination).toEqual(original);
  expect(result.actors[0].outfit).toEqual(original.actors[0].outfit);
  expect(result.actors[0].position).toEqual([9,0,0]); expect(result.actors[1]).toEqual(original.actors[1]);
  expect(result.actors[0].tracks['Right Arm'][1].comment).toContain('Flaming fist');
  expect(result.vfx[0]).toMatchObject({actorId:'target',joint:'Right Arm',follow:true});
  expect(result.props).toEqual(source.props);expect(result.camera).toEqual(source.camera);
  expect(()=>animationOntoAvatar(destination,source,'missing',source.actors[0].id)).toThrow(/Select/);
  expect(emptyAnimationProject().camera.keyframes).toEqual([]);
});
