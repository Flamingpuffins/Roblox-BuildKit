// Bounded CPU-only comparison with the existing cached-rebuild path.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import * as THREE from 'three';
import * as textures from '../viewer/material-textures.js';
const source=readFileSync(new URL('../viewer/shared.js',import.meta.url),'utf8').replace(/^import .*;\r?$/gm,'').replace(/export /g,'');
const {addMirrorParts,updateMirrorTransforms}=runInNewContext(source+';({addMirrorParts,updateMirrorTransforms})',{THREE,...textures});
let parts=Array.from({length:2000},(_,i)=>({class:'Part',path:`Workspace.p${i}`,size:[2,2,2],pos:[i%100*4,2,Math.floor(i/100)*4],color:[150,150,150]}));
const dispose=group=>{const resources=new Set();group.traverse(node=>{if(node.geometry)resources.add(node.geometry);if(node.material)resources.add(node.material);if(node.isInstancedMesh)node.dispose();});resources.forEach(resource=>resource.dispose());};
let baseline=new THREE.Group();const incremental=new THREE.Group();
addMirrorParts(baseline,parts);addMirrorParts(incremental,parts);
const original=[...incremental.children],fullTimes=[],fastTimes=[];
try {
  for(let run=0;run<7;run++) {
    const next=parts.map((part,i)=>i%20===0?{...part,pos:[part.pos[0],3+run,part.pos[2]]}:{...part,pos:[...part.pos]});
    const full=()=>{const root=new THREE.Group(),start=performance.now();addMirrorParts(root,next,baseline);if(run)fullTimes.push(performance.now()-start);dispose(baseline);baseline=root;};
    const fast=()=>{const start=performance.now(),changed=updateMirrorTransforms(incremental,parts,next);if(run)fastTimes.push(performance.now()-start);assert.equal(changed.length,100);};
    if(run%2){full();fast();}else{fast();full();}
    assert.ok(original.every(node=>node.parent===incremental));
    baseline.updateMatrixWorld(true);
    for(let i=0;i<baseline.children.length;i++) {
      assert.deepEqual(incremental.children[i].matrix.elements,baseline.children[i].matrix.elements);
      if(baseline.children[i].isInstancedMesh)assert.deepEqual(incremental.children[i].instanceMatrix.array,baseline.children[i].instanceMatrix.array);
    }
    parts=next;
  }
  const median=values=>[...values].sort((a,b)=>a-b)[Math.floor(values.length/2)];
  console.log(JSON.stringify({parts:parts.length,movedPerSync:100,cachedRebuildMedianMs:median(fullTimes),transformUpdateMedianMs:median(fastTimes),allObjectsRetained:true,transformsEqual:true},null,2));
} finally {dispose(baseline);dispose(incremental);}
