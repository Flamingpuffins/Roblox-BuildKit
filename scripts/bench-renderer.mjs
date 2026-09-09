import { readFile } from 'node:fs/promises';
import * as THREE from 'three';
import { addTerrain } from '../viewer/terrain.js';

const input = process.argv.find(arg => arg.endsWith('.json'));
const terrain = input ? JSON.parse(await readFile(input, 'utf8')) : {
  version:1, resolution:4, origin:[-256,-64,-256], dimensions:[128,32,128],
  palette:[{name:'Grass',color:[70,120,45],opacity:1}], cells:[],
};
if (!input) for(let z=0;z<128;z++) for(let x=0;x<128;x++) for(let y=0;y<8;y++) terrain.cells.push([x,y,z,0,y===7?.7:1]);
const median = values => [...values].sort((a,b)=>a-b)[Math.floor(values.length/2)];
const times=[]; let triangles=0, bytes=0, meshes=0;
for(let run=0;run<6;run++) {
  const start=performance.now(), parent=new THREE.Group(), group=addTerrain(parent,terrain);
  if(run) times.push(performance.now()-start);
  triangles=0;bytes=0;meshes=group.children.length;
  const materials=new Set();
  group.traverse(mesh=>{if(mesh.geometry){triangles+=mesh.geometry.attributes.position.count/3;for(const attr of Object.values(mesh.geometry.attributes))bytes+=attr.array.byteLength;if(!group.userData.terrainController)mesh.geometry.dispose();}if(mesh.material)materials.add(mesh.material);});
  if(group.userData.terrainController)group.userData.terrainController.dispose();else materials.forEach(material=>material.dispose());
}
const result={voxels:terrain.cells.length,buildMedianMs:median(times),buildRunsMs:times,triangles,meshes,geometryBytes:bytes};
if(process.argv.includes('--browser')) {
  const {default:puppeteer}=await import('puppeteer');
  const browser=await puppeteer.launch({headless:true,args:['--enable-unsafe-swiftshader']});
  try {
    const page=await browser.newPage(); await page.setViewport({width:1000,height:700});
    await page.goto(new URL('stage.html?mirror=1&capture=1',process.env.BUILDKIT_VIEWER_URL || 'http://127.0.0.1:8642/').href,{waitUntil:'domcontentloaded'});
    await page.waitForFunction(()=>!!window.__buildkitSetMirrorSnapshot);
    result.browser=await page.evaluate(async terrain=>{
      const view=document.getElementById('stage-viewport').buildkitViewport;
      const snapshot={parts:[],terrain,coverage:'complete',dumped:0,totalParts:0};
      const builds=[];
      for(let i=0;i<4;i++){const start=performance.now();window.__buildkitSetMirrorSnapshot(snapshot);await view.ready();if(i)builds.push(performance.now()-start);}
      await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));view.render();
      const render=view.renderer.render.bind(view.renderer);let renderCalls=0;
      view.renderer.render=(...args)=>{renderCalls++;return render(...args);};
      await new Promise(resolve=>setTimeout(resolve,1000));
      view.renderer.render=render;
      return {repeatSnapshotMs:builds,idleRenderCallsPerSecond:renderCalls,triangles:view.renderer.info.render.triangles};
    },terrain);
  } finally {await browser.close();}
}
console.log(JSON.stringify(result,null,2));
