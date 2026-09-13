import {it,expect} from 'vitest';
import * as THREE from 'three';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {toVfxProject,normalizeEffect,layerPoints} from '../viewer/vfx-model.js';
import {forgeScene} from '../src/forge.js';

it('preserves emitter transforms, hides isolates, freezes exports and disposes previews',()=>{
  const renderers:any[]=[];let tick:any;
  const settings={mode:'animate',time:2,isolate:true,selected:'one'};
  const context=vm.createContext({THREE,toVfxProject,createVfxRenderer:()=>{
    const renderer={root:{visible:true},disposed:false,time:0,origin:null,setProject:()=>{},sample(time:number,{origin}:any){this.time=time;this.origin=origin;},dispose(){this.disposed=true;},ready:async()=>{}};
    renderers.push(renderer);return renderer;
  }});
  vm.runInContext(readFileSync(new URL('../viewer/photo-particles.js',import.meta.url),'utf8').replace(/^import .*;\r?\n/gm,'').replace('export function','function'),context);
  const controller=context.photoParticles({onFrame:(fn:any)=>{tick=fn;return ()=>{};}},()=>settings,()=>{});
  const particle={enabled:true,cframe:[3,4,5,1,0,0,0,1,0,0,0,1],effect:{kind:'emitter'}};
  controller.rebuild([{id:'one',particles:[particle]}]);tick(0,1);expect(renderers[0].time).toBe(3);
  controller.sample(true);expect(renderers[0].time).toBe(2);
  expect(renderers[0].origin.elements.slice(12,15)).toEqual([3,4,5]);
  settings.mode='hide';controller.sample();expect(renderers[0].root.visible).toBe(false);
  settings.mode='freeze';settings.selected='two';controller.sample();expect(renderers[0].root.visible).toBe(false);
  controller.dispose();expect(renderers[0].disposed).toBe(true);
  const model={id:'one',name:'Model',parts:[{pos:[0,0,0],rot:[0,0,0],size:[1,1,1]}],particles:[particle]};
  expect(forgeScene.parse({models:[model]}).models[0].particles).toHaveLength(1);
  expect(()=>forgeScene.parse({models:[{...model,particles:Array(9).fill(particle)}]})).toThrow();
});

it('camera roll updates inverse projection for picking and is not accumulated across updates',()=>{
  const source=readFileSync(new URL('../viewer/forge.js',import.meta.url),'utf8');
  const code=source.slice(source.indexOf('const updateProjection ='),source.indexOf('function presentationControls()'));
  const camera=new THREE.PerspectiveCamera(60,1,.1,100),baseline=camera.projectionMatrix.clone();
  const context=vm.createContext({THREE,view:{camera},$:()=>({value:'45'})});vm.runInContext(code,context);
  camera.updateProjectionMatrix();const rolled=camera.projectionMatrix.clone();camera.updateProjectionMatrix();
  expect(camera.projectionMatrix.equals(rolled)).toBe(true);expect(rolled.equals(baseline)).toBe(false);
  const product=rolled.clone().multiply(camera.projectionMatrixInverse);
  product.elements.forEach((value,index)=>expect(value).toBeCloseTo(index%5===0?1:0,10));
});

it('preserves independent beam tangents and interpolates bounded captured trail motion',()=>{
  const beam=normalizeEffect({kind:'beam',control0:[2,0,0],control1:[0,3,0]});
  expect(beam.control1).toEqual([0,3,0]);
  const samples=[{time:0,a:[0,0,0],b:[0,1,0]},{time:1,a:[4,0,0],b:[4,1,0]}];
  const effect=normalizeEffect({kind:'trail',trailSamples:samples});
  expect(layerPoints({effect},.5)).toEqual({a:[2,0,0],b:[2,1,0]});
  expect(()=>normalizeEffect({trailSamples:[samples[1],samples[0]]})).toThrow();
  expect(()=>normalizeEffect({control0:[Infinity,0,0]})).toThrow();
});
