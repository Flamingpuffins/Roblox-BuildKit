// Browser CPU timings; existing viewer server required, no Studio writes.
import puppeteer from 'puppeteer';
const browser=await puppeteer.launch({headless:true,args:['--enable-unsafe-swiftshader']});
try {
const page=await browser.newPage();
await page.goto(new URL('stage.html?mirror=1&capture=1',process.env.BUILDKIT_VIEWER_URL||'http://127.0.0.1:8642/').href,{waitUntil:'domcontentloaded'});
await page.waitForFunction(()=>Boolean(window.__buildkitSetMirrorSnapshot));
const result=await page.evaluate(async()=>{
const THREE=await import('three');
const {addMirrorParts,selectionTargetForHit}=await import('./shared.js');

const parts = Array.from({length:10000}, (_,i) => ({
  class:'Part', shape:'box', path:`Workspace.p${i}`, size:[2,2,2],
  pos:[(i%100)*4, 2, Math.floor(i/100)*4], color:[100,150,90],
}));
const dispose = group => {
  group.traverse(node => {
    if(node.userData.instancedProxy) return;
    if(node.isInstancedMesh) node.dispose();
    node.geometry?.dispose();node.material?.dispose();
  });
};
const median = values => [...values].sort((a,b)=>a-b)[Math.floor(values.length/2)];
let previous = new THREE.Group();addMirrorParts(previous,parts);
const rebuild=[],incremental=[];let retained=0;
for(let i=0;i<7;i++) {
  parts[0].color=[i%2?120:100,150,90];
  // Alternate order to reduce systematic warmup/GC bias.
  const full=()=>{const root=new THREE.Group(),start=performance.now();addMirrorParts(root,parts);const ms=performance.now()-start;dispose(root);if(i)rebuild.push(ms);};
  const delta=()=>{
    const root=new THREE.Group(),ids=new Set(previous.children.map(node=>node.uuid)),start=performance.now();
    addMirrorParts(root,parts,previous);const ms=performance.now()-start;
    retained=root.children.filter(node=>ids.has(node.uuid)).length;
    dispose(previous);previous=root;if(i)incremental.push(ms);
  };
  if(i%2){full();delta();}else{delta();full();}
}
previous.updateMatrixWorld(true);
const targets=previous.children.filter(node=>node.isMesh&&!node.userData.instancedProxy);
const ray=new THREE.Raycaster(),recursive=[],filtered=[];
for(let i=0;i<30;i++) {
  ray.set(new THREE.Vector3((i%10)*4,2,450),new THREE.Vector3(0,0,-1));
  const run=(objects,recurse,times)=>{const start=performance.now(),hits=ray.intersectObjects(objects,recurse);times.push(performance.now()-start);return selectionTargetForHit(hits[0])?.userData.path;};
  const before=run(previous.children,true,recursive),after=run(targets,false,filtered);
  if(before!==after)throw new Error(`Picking mismatch: ${before} != ${after}`);
}
const result={parts:parts.length,rebuildMedianMs:median(rebuild),incrementalMedianMs:median(incremental),retainedObjects:retained,totalObjects:previous.children.length,pickTargets:targets.length,recursivePickMedianMs:median(recursive.slice(5)),filteredPickMedianMs:median(filtered.slice(5)),pickResultsEqual:true};
dispose(previous);
return result;
});
console.log(JSON.stringify(result,null,2));
} finally {await browser.close();}
