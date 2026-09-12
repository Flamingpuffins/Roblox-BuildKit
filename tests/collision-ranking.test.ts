import { expect, it } from 'vitest';
import * as THREE from 'three';
import { scanStageCollisions, scanMirrorCollisions } from '../viewer/seam-qa.js';
const box=(pos=[0,0,0], extra={})=>({shape:'box',pos,size:[2,2,2],...extra});
const ops=(parts:any[])=>[{action:'build',args:{kind:'prop',parts}}];
it('ranks deep, shallow and approximate overlaps while ignoring touching and non-collidable parts',()=>{
  expect(scanStageCollisions(ops([box(),box([2,0,0])])).counts.total).toBe(0);
  expect(scanStageCollisions(ops([box(),box([1,0,0],{canCollide:false})])).counts.total).toBe(0);
  const deep=scanStageCollisions(ops([box(),box([1,0,0])])).issues[0];
  const shallow=scanStageCollisions(ops([box(),box([1.9,0,0])])).issues[0];
  const mesh=scanStageCollisions(ops([box(),box([1,0,0],{shape:'mesh'})])).issues[0];
  expect(deep.rank).toBe(3);expect(deep.penetration).toBe(1);expect(shallow.rank).toBe(2);expect(mesh.rank).toBe(1);
  expect(mesh.confidence).toBe('approximate');expect(deep.fix).toBeUndefined();
  expect(scanStageCollisions([{action:'build',args:{kind:'prop',meshImport:{},parts:[box(),box([1,0,0])]}}]).issues[0].confidence).toBe('approximate');
});
it('rejects rotated AABB false positives and preserves Mirror YXZ rotation',()=>{
  const a=box([0,0,0],{size:[10,.2,.2],rot:[0,45,0]}),b={...a,pos:[.5,0,.5]};
  expect(scanStageCollisions(ops([a,b])).counts.total).toBe(0);
  const parts=[box([0,0,0],{rot:[25,35,45]}),box([.5,0,0],{rot:[-15,15,60]})];
  const mirror=parts.map(p=>{const e=new THREE.Euler(...p.rot.map(THREE.MathUtils.degToRad),'XYZ').reorder('YXZ');return {...p,shape:'Block',rot:[e.x,e.y,e.z]};});
  const report=scanMirrorCollisions({parts:mirror,coverage:'complete'});
  expect(report.issues[0].penetration).toBeCloseTo(scanStageCollisions(ops(parts)).issues[0].penetration);
  expect(report.issues[0].a.partIndex).toBe(-1);
});
it('respects captured collision groups and reports bounded partial coverage',()=>{
  const parts=[box(),box([1,0,0])].map(p=>({...p,shape:'Block',collisionGroup:'Ghost'}));
  expect(scanMirrorCollisions({parts,coverage:'complete',collisionGroups:{Ghost:{Ghost:false}}}).counts.total).toBe(0);
  const report=scanStageCollisions(ops(Array.from({length:30},()=>box())),{maxPairs:20,maxIssues:3});
  expect(report.issues).toHaveLength(3);expect(report.counts.total).toBe(20);expect(report.coverage.status).toBe('partial');expect(report.coverage.resultsTruncated).toBe(true);
  expect(scanMirrorCollisions({parts:[{...box(),class:'Terrain'},...parts],coverage:'truncated'}).coverage.status).toBe('partial');
});
