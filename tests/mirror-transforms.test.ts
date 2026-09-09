import {expect,it} from 'vitest';
import * as THREE from 'three';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
// @ts-ignore browser module
import * as textures from '../viewer/material-textures.js';
// CSG is an import-map-only dependency; this fixture exercises the actual shared
// builder/transform code with installed Three, without loading a browser or CSG.
const source=readFileSync(new URL('../viewer/shared.js',import.meta.url),'utf8').replace(/^import .*;\r?$/gm,'').replace(/export /g,'');
const {addMirrorParts,sameMirrorValue,updateMirrorTransforms}=runInNewContext(source+';({addMirrorParts,sameMirrorValue,updateMirrorTransforms})',{THREE,...textures});

it('updates only transforms, matches a full rebuild, and rejects structural deltas atomically',()=>{
  const parts=Array.from({length:8},(_,index)=>({class:'Part',name:`p${index}`,path:`Workspace.p${index}`,size:[2,3,4],pos:[index*4,2,0],rot:[0,0,0],color:[140,140,140],transparency:index===7?.5:0}));
  const root=new THREE.Group();addMirrorParts(root,parts);
  const original=[...root.children],next=structuredClone(parts);
  next[0].pos=[1,3,2];next[0].rot=[.2,.3,.4];next[7].pos=[28,6,2];
  expect(updateMirrorTransforms(root,parts,next)).toEqual([0,7]);
  expect(root.children).toEqual(original);expect(root.userData.mirrorPartCache.size).toBe(0);
  const reference=new THREE.Group();addMirrorParts(reference,next);reference.updateMatrixWorld(true);
  const transforms=(group:THREE.Group)=>group.children.map(object=>[object.matrix.toArray(),object.isInstancedMesh?Array.from(object.instanceMatrix.array):null]);
  expect(transforms(root)).toEqual(transforms(reference));
  expect(new THREE.Box3().setFromObject(root).equals(new THREE.Box3().setFromObject(reference))).toBe(true);
  expect(updateMirrorTransforms(root,next,structuredClone(next))).toEqual([]);
  expect(sameMirrorValue({a:1,b:[2]}, {b:[2],a:1})).toBe(true);
  expect(sameMirrorValue({a:undefined},{b:undefined})).toBe(false);
  const before=transforms(root);
  for(const edit of [(p:any[])=>p[1].size=[3,3,3],(p:any[])=>p[1].pos=[200,2,0],(p:any[])=>p.reverse(),(p:any[])=>p[1].csgPartsJson='[]',(p:any[])=>p[1].pos=[NaN,0,0]]) {
    const invalid=structuredClone(next);invalid[0].pos=[2,3,2];edit(invalid);
    expect(updateMirrorTransforms(root,next,invalid)).toBeNull();expect(transforms(root)).toEqual(before);
  }
  const proxy=root.children.find(object=>object.userData.selection?.opIndex===0)!;
  proxy.userData.rendererHidden=true;const hidden=structuredClone(next);hidden[0].pos=[8,3,2];
  expect(updateMirrorTransforms(root,next,hidden)).toEqual([0]);
  const matrix=new THREE.Matrix4();proxy.userData.instancedSource.getMatrixAt(proxy.userData.instancedInstanceId,matrix);
  expect(matrix.elements.slice(0,15).every(value=>value===0)).toBe(true);
  // Subsequent non-transform rebuild cannot resurrect a stale pre-move mesh.
  const replacement=new THREE.Group();hidden[1].color=[50,50,50];addMirrorParts(replacement,hidden,root);
  expect(replacement.children.find(object=>object.userData.selection?.opIndex===0)!.position.toArray()).toEqual([8,3,2]);
  const resources=new Set<any>();for(const group of [root,reference,replacement])group.traverse((object:any)=>{if(object.geometry)resources.add(object.geometry);if(object.material)resources.add(object.material);if(object.isInstancedMesh)object.dispose();});
  resources.forEach(resource=>resource.dispose());
});

it('keeps only the newest hidden Mirror snapshot and applies it on visibility without revision rollback',()=>{
  const stage=readFileSync(new URL('../viewer/stage.html',import.meta.url),'utf8');
  const body=stage.slice(stage.indexOf('function mirrorRevisionOf('),stage.indexOf('function updateMirrorHud('));
  const rendered:any[]=[],listeners:Function[]=[];
  const context:any={lastMirrorRevision:-1,mirrorMode:true,captureMode:false,document:{hidden:true,addEventListener:(_:string,callback:Function)=>listeners.push(callback)},renderMirrorDump:(dump:any)=>rendered.push(dump)};
  runInNewContext(body,context);
  expect(context.acceptMirrorDump({_buildkitMirrorRevision:1})).toBe(true);
  expect(context.acceptMirrorDump({_buildkitMirrorRevision:3})).toBe(true);
  expect(context.acceptMirrorDump({_buildkitMirrorRevision:2})).toBe(false);
  expect(rendered).toHaveLength(0);context.document.hidden=false;listeners[0]();
  expect(rendered).toEqual([{_buildkitMirrorRevision:3}]);listeners[0]();expect(rendered).toHaveLength(1);
  context.captureMode=true;context.document.hidden=true;context.acceptMirrorDump({_buildkitMirrorRevision:4});
  expect(rendered).toHaveLength(2);
});
