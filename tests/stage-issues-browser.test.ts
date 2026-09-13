import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import puppeteer, { type Browser, type Page } from "puppeteer";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { StageRenderer } from "../src/stage-render.js";

// Browser automation stays in this test. Requests are intercepted: no live server or Studio.
const viewer = new URL("../viewer/", import.meta.url);
const source = readFileSync(new URL("stage.html", viewer), "utf8");
const hooks = `
window.__issuesTest = {
  runtime() { return {THREE,group,view,addMirrorParts,disposeGroup,selectAt,camera,selectionTargetForHit,isSelectableStageObject}; },
  event(snapshot) { es.dispatchEvent(new MessageEvent('stage-sync', {data:JSON.stringify(snapshot)})); },
  busy(value) { stageMutationPending=value ? 1 : 0; if(!value)flushDeferredStageSync(); },
  sync(ops) { applyStageSync({ops, revision:lastStageRevision+1}); },
  mutate(ops) { stageOps = ops; },
  advanceRevision() { lastStageRevision++; },
  report() { return issueReport; },
  ops() { return stageOps; },
  objects() { return group.children.map(o => ({id:o.uuid, geometry:o.geometry?.uuid, op:o.userData.selection?.opIndex, pos:o.position.toArray(), scale:o.scale.toArray(), rotation:o.rotation.toArray(), visible:o.visible})); },
  transform(mode, value) {
    const object=findObject(0,0); setSelection([object],object); setTransformMode(mode); captureDragSnapshot();
    if(mode==='translate') object.position.add(new THREE.Vector3(...value));
    if(mode==='rotate') object.rotateY(value);
    if(mode==='scale') object.scale.multiplyScalar(value);
    commitTransform();
  },
  busyNow() { return stageMutationBusy(); },
  revision() { return lastStageRevision; },
  selectedId() { return selected?.object?.uuid; },
  mirror(dump) { acceptMirrorDump(dump); },
  bounds() { const b=new THREE.Box3().setFromObject(group); return {min:b.min.toArray(),max:b.max.toArray()}; },
  copy(parts) { return copyMirrorPartsToStage(parts,'test'); },
  panels() { return layoutPanelIds; },
  overlays() { return issueOverlay.children.map(n => ({color:n.material.color.getHex(), points:Array.from(n.geometry.attributes.position.array)})); },
  projected() {
    const b = new THREE.Box3().setFromObject(group), out = [];
    for(const x of [b.min.x,b.max.x]) for(const y of [b.min.y,b.max.y]) for(const z of [b.min.z,b.max.z]) out.push(new THREE.Vector3(x,y,z).project(camera).toArray());
    return out;
  },
  camera() { return {target:controls.target.toArray(),position:camera.position.toArray()}; },
  reportOverride(report) { issueReport=report; renderIssues(); },
};
`;
const fixture = (gap = 0.25) => [{ action: "build", args: { kind: "prop", center: [100, 20, -70], parts: [
  { id: "left", name: "Left", shape: "box", pos: [0, 0, 0], size: [2, 2, 2], color: [140, 90, 70] },
  { id: "right", name: "Right", shape: "box", pos: [2 + gap, 0, 0], size: [2, 2, 2], color: [50, 150, 90], material: "Plastic", customMetadata: "preserve" },
] } }];

let browser: Browser;
const remoteModules = new Map<string, Promise<string>>();
const pageErrors: string[] = [];
beforeAll(async () => { browser = await puppeteer.launch({ headless: true, args: ["--enable-unsafe-swiftshader"] }); }, 30_000);
afterAll(async () => { await browser?.close(); });

async function open(mirror = false, mockAvatars = false, terrainRead?: (input:any)=>unknown, library?: Record<string, unknown>) {
  const page = await browser.newPage();
  await page.setViewport({ width: 1200, height: 800 });
  const writes: { path: string; body: any }[] = [];
  const requests: string[] = [];
  let rejectRepair = false;
  page.on("pageerror", (error) => pageErrors.push(String(error)));
  await page.evaluateOnNewDocument(() => {
    (window as any).EventSource = class extends EventTarget { close() {} };
  });
  await page.setRequestInterception(true);
  page.on("request", (request) => { void (async () => {
    const url = new URL(request.url());
    if (url.hostname === "unpkg.com") {
      if (!remoteModules.has(url.href)) remoteModules.set(url.href, fetch(url).then(async r => {
        if (!r.ok) throw new Error(`Module fetch ${r.status}: ${url.href}`);
        return r.text();
      }));
      await request.respond({ status: 200, contentType: "text/javascript", headers: { "access-control-allow-origin": "*" }, body: await remoteModules.get(url.href) });
      return;
    }
    if (url.hostname !== "stage.test") { await request.abort(); return; }
    if (url.pathname === "/library-card.js") return request.respond({ status: 200, contentType: "text/javascript", body: readFileSync(new URL("library-card.js", viewer), "utf8") });
    const path = url.pathname;
    requests.push(path);
    if(path.startsWith('/mirror/texture/')||path.startsWith('/react/content/')){
      await request.respond({status:404,contentType:'application/json',body:JSON.stringify({error:'No Studio textures in this mocked transport'})});return;
    }
    if(path==='/mirror/terrain'&&terrainRead){const body=JSON.parse(request.postData()||'{}');writes.push({path,body});await request.respond({status:200,contentType:'application/json',body:JSON.stringify({ok:true,result:await terrainRead(body)})});return;}
    if (path === '/shared-baseline.js') {
      const shared = readFileSync(new URL('shared.js', viewer), 'utf8').replace("mirrorInstanceKey(part) + ':' + part.pos.map(value => Math.floor(value / 128)).join(',')", 'mirrorInstanceKey(part)');
      await request.respond({status:200,contentType:'text/javascript',body:shared}); return;
    }
    if (mockAvatars && path === '/stage-avatar.js') {
      await request.respond({status:200,contentType:'text/javascript',body:`
        import * as THREE from 'three';
        export {avatarMatrix} from './avatar-model.js';
        export const avatarOutfitQuery=()=>'',fillStageAvatar=()=>{},stageAvatarOp=()=>{},stagePoseFromRadians=x=>x,stagePoseToRadians=x=>x,stageAvatarCenter=()=>new THREE.Vector3();
        window.__avatarLoads=[];
        export function loadStageAvatar() {return new Promise((resolve,reject)=>{
          const object=new THREE.Mesh(new THREE.BoxGeometry(2,4,2),new THREE.MeshStandardMaterial());
          object.userData.avatarGeometry=true;
          const entry={object,reject,disposed:0,resolve:()=>resolve({object,rootCFrame:[0,0,0,1,0,0,0,1,0,0,0,1]})};
          object.geometry.addEventListener('dispose',()=>entry.disposed++);window.__avatarLoads.push(entry);
        });}
        export function disposeStageAvatar(object){object.geometry.dispose();object.material.dispose();}
      `}); return;
    }
    if (path === "/library" && request.method() === "GET" && library) {
      await request.respond({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true, ...library }) });
    } else if (path === "/stage.html") {
      await request.respond({ status: 200, contentType: "text/html", body: source.replace("</script>\n</body>", `${hooks}</script>\n</body>`).replace("</script>\r\n</body>", `${hooks}</script>\r\n</body>`) });
    } else if (["mirror-warnings.js", "viewport.js", "video-options.js", "terrain.js", "terrain-data.js", "terrain-stream.js", "terrain-stream-data.js", "material-assets.js", "material-textures.js", "roblox-environment.js", "avatar-model.js", "avatar-joint-edit.js", "transform-gizmo.js", "stage-avatar.js", "shared.js", "library-preview.js", "stage-delete.js", "stage-bulk-detach.js", "stage-lock.js", "stage-commit.js", "seam-qa.js", "panel-layout.js", "workbench-nav.js", "color-wheel.js", "npc-behavior.js", "mesh-import.js", "script-tools.js"].some(name => path === `/${name}`)) {
      await request.respond({ status: 200, contentType: "text/javascript", body: readFileSync(new URL(path.slice(1), viewer), "utf8") });
    } else if (["panel-layout.css", "toolbar.css", "color-wheel.css", "npc-behavior.css", "script-tools.css"].some(name => path === `/${name}`)) {
      await request.respond({ status: 200, contentType: "text/css", body: readFileSync(new URL(path.slice(1), viewer), "utf8") });
    } else {
      if (request.method() === "POST") writes.push({ path, body: JSON.parse(request.postData() || "{}") });
      const failed = path === "/stage/patches" && rejectRepair;
      await request.respond({ status: failed ? 409 : 200, contentType: "application/json", body: JSON.stringify(failed ? { ok: false, error: "stale stage" } : { ok: true, generations: [], history: [], presets: [], categories: [] }) });
    }
  })().catch(async error => { pageErrors.push(String(error)); try { await request.abort(); } catch {} }); });
  await page.goto(`http://stage.test/stage.html?session=issues-test${mirror ? "&mirror=1" : ""}`);
  await page.waitForFunction(() => Boolean((window as any).__issuesTest), { timeout: 30_000 });
  return { page, writes, requests, rejectRepair: () => { rejectRepair = true; } };
}
const sync = (page: Page, ops = fixture()) => page.evaluate(ops => (window as any).__issuesTest.sync(ops), ops);
const report = (page: Page) => page.evaluate(() => (window as any).__issuesTest.report());
const inspect = (page: Page, id: string, preview = false) => page.evaluate(({ id, preview }) => (window as any).__buildkitInspectIssue(id, preview), { id, preview });
const click = (page: Page, id: string) => page.evaluate(id => (document.getElementById(id) as HTMLButtonElement).click(), id);
const openIssues = (page: Page) => page.evaluate(() => {
  const tab = [...document.querySelectorAll<HTMLButtonElement>('.dock-stack[data-slot="right"] .dock-tab')].find(item => item.textContent === "Issues");
  if (!tab) throw new Error("Issues dock tab not found");
  tab.click();
});

describe("Stage issues and direct camera (real browser, mocked transport)", () => {
  const libraryFixture = () => ({
    categories: [{ id: "props", name: "Props" }, { id: "uncategorized", name: "Uncategorized" }],
    sources: [{ name: "Generator", ops: fixture(), enabled: false }],
    presets: [
      { name: "Chair", category: "props" }, { name: "Loose", category: null },
      { name: "Named category", category: "uncategorized" },
    ].map(item => ({ format: "buildkit-library", version: 2, origin: "ai", kind: "saved", created: "2026-01-01", updated: "2026-01-01", ops: fixture(), ...item })),
  });
  it("filters library generators and separates Uncategorized from the named category", async () => {
    const { page } = await open(false, false, undefined, libraryFixture());
    try {
      // Keep the floating History panel from covering the category buttons.
      await page.locator('#history .panel-close').click();
      await page.click('[data-library-tab="ai"]');
      const names = () => page.$$eval('.library-card-name', nodes => nodes.map(node => node.textContent));
      expect(await names()).toEqual(["Generator", "Chair", "Loose", "Named category"]);
      await page.locator('#library-category-list .library-category-row:nth-child(3) > button').click();
      expect(await names()).toEqual(["Chair"]);
      await page.locator('#library-category-list .library-category-row:nth-child(2) > button').click();
      expect(await names()).toEqual(["Generator", "Loose"]);
      await page.locator('#library-category-list .library-category-row:nth-child(4) > button').click();
      expect(await names()).toEqual(["Named category"]);
      expect(await page.$$eval('#library-category-list button.active', nodes => nodes.length)).toBe(1);
      await page.click('[data-library-tab="user"]');
      expect(await page.$eval('#library-category-list button.active', node => node.textContent)).toBe('All categories');
      await page.click('[data-library-tab="ai"]');
      expect(await names()).toEqual(["Generator", "Chair", "Loose", "Named category"]);
      await page.locator('#library-category-list .library-category-row:first-child > button').click();
      expect(await page.$eval('#library-category-list button.active', node => node.textContent)).toBe('All categories');
      await page.type('#library-search', 'no-match');
      expect(await names()).toEqual([]);
      await page.$eval('#library-search', node => { (node as HTMLInputElement).value = 'generator'; node.dispatchEvent(new Event('input', { bubbles: true })); });
      expect(await names()).toEqual(["Generator"]);
      await page.click('[data-library-tab="user"]');
      expect(await names()).toEqual([]);
    } finally { await page.close(); }
  }, 60_000);

  it("imports library files into the explicitly selected Uncategorized bucket", async () => {
    const { page, writes } = await open(false, false, undefined, libraryFixture());
    try {
      await page.select('#library-save-category', 'props');
      await page.select('#library-save-category', '');
      await page.evaluate(preset => {
        const input = document.getElementById('library-file') as HTMLInputElement;
        const transfer = new DataTransfer();
        transfer.items.add(new File([JSON.stringify(preset)], 'chair.json', { type: 'application/json' }));
        input.files = transfer.files;
        input.dispatchEvent(new Event('change', { bubbles: true }));
      }, libraryFixture().presets[0]);
      await page.waitForFunction(() => document.getElementById('status')?.textContent?.includes('imported library preset'));
      expect(writes.find(write => write.path === '/library' && write.body.action === 'import')?.body.category).toBeNull();
      expect(await page.$eval('#library-save-category', node => (node as HTMLSelectElement).value)).toBe('');
    } finally { await page.close(); }
  }, 60_000);

  it('fetches progressive Studio tiles, connects nearby loading, and applies explicit bounds without changing autosync',async()=>{
    const info={version:1,kind:'terrain-stream',session:'browser-terrain',revision:1,chunkCells:32,halo:2,estimatedCells:2304,autoBounds:false,region:{min:[0,0,0],max:[384,128,128]}};
    const {page,writes}=await open(true,false,args=>{
      if(args.action==='info'){if(args.refresh)info.revision++;return {...info,region:args.region||info.region,autoBounds:!args.region};}
      return {version:1,session:args.session,revision:args.revision,tiles:args.keys.map((key:number[])=>{
        const runs:number[][]=[];let count=0,last:number[]|null=null,index=0;
        for(let z=0;z<36;z++)for(let y=0;y<36;y++)for(let x=0;x<36;x++,index++){
          const gx=key[0]*32+x-2,gy=key[1]*32+y-2,gz=key[2]*32+z-2;
          if(gx<0||gx>=96||gy<0||gy>=3||gz<0||gz>=8){last=null;continue;}
          if(last&&last[0]+last[1]===index)last[1]++;else{last=[index,1,0,1];runs.push(last);}
          if(x>=2&&x<34&&y>=2&&y<34&&z>=2&&z<34)count++;
        }
        return {key,palette:[{name:'Grass',color:[50,120,40],opacity:1}],runs,coreCount:count};
      })};
    });
    try{
      await page.evaluate(async info=>{const api=(window as any).__issuesTest;api.mirror({parts:[],terrainStream:info});await api.runtime().view.ready();},info);
      const stats=()=>page.evaluate(()=>(window as any).__issuesTest.runtime().view.terrainStats()[0]);
      expect(await stats()).toMatchObject({stream:true,complete:true,cells:2304,total:3,resident:3,requests:1});
      await page.evaluate(()=>{const v=(window as any).__issuesTest.runtime().view;v.controls.target.set(-100,0,0);});
      await click(page,'terrain-chunk-loading');
      await page.evaluate(async()=>{await (window as any).__issuesTest.runtime().view.ready();});
      expect((await stats()).meshes).toBeGreaterThan(0);expect((await stats()).total).toBe(1);
      await click(page,'terrain-chunk-loading');await page.evaluate(async()=>{await (window as any).__issuesTest.runtime().view.ready();});
      expect(await stats()).toMatchObject({total:3,resident:3,requests:1});
      await page.evaluate(()=>{(document.getElementById('terrain-bounds-min') as HTMLInputElement).value='0,0,0';(document.getElementById('terrain-bounds-max') as HTMLInputElement).value='128,128,128';(document.getElementById('terrain-refresh') as HTMLButtonElement).click();});
      await page.waitForFunction(()=>!(document.getElementById('terrain-refresh') as HTMLButtonElement).disabled);
      await page.evaluate(async()=>{await (window as any).__issuesTest.runtime().view.ready();});
      expect(await stats()).toMatchObject({complete:true,total:1,cells:768,coverage:'explicit bounds'});
      expect(writes.some(write=>write.path==='/mirror/options')).toBe(false);
      expect(writes.filter(write=>write.path==='/mirror/terrain'&&write.body.action==='read').every(write=>write.body.keys.length<=4)).toBe(true);
    }finally{await page.close();}
  },60_000);
  it('retains unchanged Mirror resources, partitions batches, and preserves exact rendered pixels and picking', async () => {
    const {page}=await open(true);
    try {
      const result=await page.evaluate(async()=>{
        const api=(window as any).__issuesTest;
        const {THREE,view,addMirrorParts,disposeGroup,selectionTargetForHit,isSelectableStageObject}=api.runtime();
        const baseline=await new Function("return import('/shared-baseline.js')")();
        const parts=Array.from({length:320},(_,i)=>({class:'Part',shape:'box',name:`p${i}`,path:`Workspace.p${i}`,pos:[(i%8)*4,2,Math.floor(i/8)*128],rot:[0,.2,0],size:[2,4,2],color:[120,160,90],locked:i===0}));
        parts.push({...parts[1],name:'glass',path:'Workspace.glass',pos:[-4,2,0],transparency:.4} as any);
        const old=new THREE.Group(),next=new THREE.Group();
        baseline.addMirrorParts(old,parts); addMirrorParts(next,parts);
        const oldBatches=old.children.filter(n=>n.isInstancedMesh).length;
        const newBatches=next.children.filter(n=>n.isInstancedMesh).length;
        // Same full-detail geometry and material settings, including shadows.
        const scene=new THREE.Scene();scene.background=new THREE.Color('#334455');
        scene.add(new THREE.HemisphereLight(0xffffff,0x666666,2));
        const light=new THREE.DirectionalLight(0xffffff,3);light.position.set(-20,40,20);light.castShadow=true;
        light.shadow.camera.left=-60;light.shadow.camera.right=60;light.shadow.camera.top=60;light.shadow.camera.bottom=-60;light.shadow.camera.far=150;
        scene.add(light,light.target);
        const floor=new THREE.Mesh(new THREE.PlaneGeometry(160,160),new THREE.MeshStandardMaterial({color:0xaaaaaa}));floor.rotation.x=-Math.PI/2;floor.receiveShadow=true;scene.add(floor);
        const camera=new THREE.PerspectiveCamera(55,1,.1,160);camera.position.set(20,25,40);camera.lookAt(12,0,0);
        const renderer=new THREE.WebGLRenderer({antialias:true});renderer.setSize(256,256);renderer.shadowMap.enabled=true;
        const shot=root=>{scene.add(root);renderer.render(scene,camera);const data=renderer.domElement.toDataURL();const triangles=renderer.info.render.triangles;scene.remove(root);return {data,triangles};};
        const before=shot(old),after=shot(next);
        const ray=new THREE.Raycaster();old.updateMatrixWorld(true);next.updateMatrixWorld(true);
        const pick=(root,origin,optimized)=>{
          ray.set(new THREE.Vector3(...origin),new THREE.Vector3(0,0,-1));
          const targets=optimized?root.children.filter(n=>n.isMesh&&!n.userData.instancedProxy):root.children;
          return ray.intersectObjects(targets,!optimized).map(selectionTargetForHit).find(isSelectableStageObject)?.userData.path||null;
        };
        const origins=[[0,2,40],[4,2,40],[-4,2,40],[28,2,40],[80,2,40]];
        const picks=origins.map(origin=>[pick(old,origin,false),pick(next,origin,true)]);
        disposeGroup(old);disposeGroup(next);floor.geometry.dispose();floor.material.dispose();renderer.dispose();
        // Real snapshot flow, including an ordinary transparent mesh.
        const dump={parts,dumped:parts.length,totalParts:parts.length,coverage:'complete'};
        api.mirror(dump);await view.ready();
        let root=api.runtime().group;
        const near=root.children.find(n=>n.isInstancedMesh),far=root.children.filter(n=>n.isInstancedMesh).at(-1),glass=root.children.find(n=>n.userData.path==='Workspace.glass');
        let removedDisposals=0,retainedDisposals=0;
        near.geometry.addEventListener('dispose',()=>removedDisposals++);far.geometry.addEventListener('dispose',()=>retainedDisposals++);
        const changed=structuredClone(dump);changed.parts[0].color=[200,40,40];api.mirror(changed);await view.ready();
        root=api.runtime().group;
        const retained=root.children.includes(far)&&root.children.includes(glass);
        const replaced=!root.children.includes(near);
        const targets=root.userData.mirrorPickTargets;
        const targetCount=targets.length,proxyCount=root.children.filter(n=>n.userData.instancedProxy).length;
        const noProxyTargets=targets.every(n=>!n.userData.instancedProxy);
        const proxy=root.children.find(n=>n.userData.path==='Workspace.p1');
        view.camera.position.set(4,2,40);view.camera.lookAt(4,2,0);view.camera.updateMatrixWorld(true);view.render();
        const rect=view.renderer.domElement.getBoundingClientRect();api.runtime().selectAt(rect.left+rect.width/2,rect.top+rect.height/2);
        const clickSelected=api.selectedId()===proxy.uuid;
        api.mirror({...changed,parts:[...changed.parts,{...parts[1],meshId:'invalid',meshPreview:{version:99}}]});
        const failedUpdatePreserved=api.runtime().group===root&&root.children.includes(glass)&&root.children.includes(far)&&retainedDisposals===0;
        api.mirror({...changed,parts:[],dumped:0,totalParts:0});await view.ready();
        return {oldBatches,newBatches,pixelsEqual:before.data===after.data,trianglesBefore:before.triangles,trianglesAfter:after.triangles,picks,retained,replaced,removedDisposals,retainedDisposals,targetCount,proxyCount,noProxyTargets,clickSelected,failedUpdatePreserved};
      });
      expect(result.oldBatches).toBe(1);expect(result.newBatches).toBe(40);
      expect(result.pixelsEqual).toBe(true);expect(result.trianglesAfter).toBeLessThan(result.trianglesBefore);
      for(const [before,after] of result.picks) expect(after).toBe(before);
      expect(result.picks[1][1]).toBe('Workspace.p1');
      expect(result.retained).toBe(true);expect(result.replaced).toBe(true);
      expect(result.removedDisposals).toBe(1);expect(result.retainedDisposals).toBe(1);
      expect(result.noProxyTargets).toBe(true);expect(result.targetCount).toBeLessThan(result.proxyCount);
      expect(result.clickSelected).toBe(true);
      expect(result.failedUpdatePreserved).toBe(true);
    } finally {await page.close();}
  },60_000);

  it('retains pending and loaded avatars across unrelated syncs and disposes late removed loads', async()=>{
    const {page}=await open(true,true);
    try {
      const result=await page.evaluate(async()=>{
        const api=(window as any).__issuesTest;
        const avatar={complete:true,outfit:{id:1},partPaths:['Workspace.avatar'],rootCFrame:[0,0,0,1,0,0,0,1,0,0,0,1]};
        const parts=[{class:'Part',path:'Workspace.avatar',placeholder:true,shape:'box',pos:[0,2,0],size:[2,4,2],color:[100,100,100]}];
        const dump={parts,avatars:[avatar],dumped:1,totalParts:1};
        api.mirror(dump);
        const pending=(window as any).__avatarLoads[0],root=api.runtime().group.children.find(n=>n.userData.mirrorAvatarKey);
        api.mirror({...dump,coverage:'changed'});
        const pendingRetained=api.runtime().group.children.includes(root)&&(window as any).__avatarLoads.length===1;
        pending.resolve();await Promise.resolve();await Promise.resolve();
        api.mirror({...dump,coverage:'changed again'});
        const loadedRetained=root.children.includes(pending.object)&&pending.disposed===0&&(window as any).__avatarLoads.length===1;
        const hidden=api.runtime().group.children.find(n=>n.userData.path==='Workspace.avatar').material.visible===false;
        api.mirror({...dump,avatars:[]});
        const restored=api.runtime().group.children.find(n=>n.userData.path==='Workspace.avatar').material;
        const removedAvatarRestoresPart=restored.visible&&!restored.wireframe;
        api.mirror({...dump,avatars:[{...avatar,pose:{test:1}}]});
        const replacementProxyVisible=api.runtime().group.children.find(n=>n.userData.path==='Workspace.avatar').material.visible;
        const late=(window as any).__avatarLoads[1];
        api.mirror({parts:[],avatars:[],dumped:0,totalParts:0});
        late.resolve();await Promise.resolve();await Promise.resolve();
        return {pendingRetained,loadedRetained,hidden,removedAvatarRestoresPart,replacementProxyVisible,oldDisposed:pending.disposed,lateDisposed:late.disposed};
      });
      expect(result).toEqual({pendingRetained:true,loadedRetained:true,hidden:true,removedAvatarRestoresPart:true,replacementProxyVisible:true,oldDisposed:1,lateDisposed:1});
    } finally {await page.close();}
  },60_000);

  it('streams real terrain meshes from Options, reuses snapshots, and redraws only when needed', async () => {
    const {page,writes}=await open(true);
    const terrain={version:1,resolution:4,origin:[0,0,0],dimensions:[128,4,4],palette:[{name:'Grass',color:[70,120,45],opacity:1}],cells:[] as number[][]};
    for(let x=0;x<128;x++)for(let y=0;y<3;y++)for(let z=0;z<4;z++)terrain.cells.push([x,y,z,0,y===2?.65:1]);
    const dump={parts:[],terrain,dumped:0,totalParts:0,coverage:'complete'};
    try {
      await page.evaluate(async dump=>{(window as any).__issuesTest.mirror(dump);await (document.getElementById('stage-viewport') as any).buildkitViewport.ready();},dump);
      const initial=await page.evaluate(()=>{const v=(document.getElementById('stage-viewport') as any).buildkitViewport;return {stats:v.terrainStats()[0],ids:v.scene.getObjectByName('Captured terrain').children.map(n=>n.geometry.uuid)};});
      await page.evaluate(dump=>(window as any).__issuesTest.mirror({...dump,_buildkitMirrorRevision:100}),dump);
      expect(await page.evaluate(()=>{const v=(document.getElementById('stage-viewport') as any).buildkitViewport;return v.scene.getObjectByName('Captured terrain').children.map(n=>n.geometry.uuid);})).toEqual(initial.ids);
      await click(page,'options-button'); await click(page,'terrain-chunk-loading');
      const near=await page.evaluate(async()=>{const v=(document.getElementById('stage-viewport') as any).buildkitViewport;await v.ready();return v.terrainStats()[0];});
      expect(near.chunkLoading).toBe(true);expect(near.resident).toBeLessThan(near.total);expect(near.meshes).toBeLessThan(initial.stats.meshes);
      expect(writes.filter(write=>write.path==='/mirror/options')).toEqual([]);
      const far=await page.evaluate(async()=>{const v=(document.getElementById('stage-viewport') as any).buildkitViewport;v.controls.target.set(500,0,0);v.controls.update();await v.ready();return v.scene.getObjectByName('Captured terrain').children.map(n=>n.userData.terrainChunk);});
      expect(far).toContain('111,-1,-1');expect(far).not.toContain('-1,-1,-1');
      await click(page,'terrain-chunk-loading');
      expect(await page.evaluate(()=>{const v=(document.getElementById('stage-viewport') as any).buildkitViewport;return v.terrainStats()[0].resident;})).toBe(initial.stats.total);
      const rendering=await page.evaluate(async()=>{
        const v=(document.getElementById('stage-viewport') as any).buildkitViewport;
        await new Promise(resolve=>setTimeout(resolve,250));
        const render=v.renderer.render.bind(v.renderer);let calls=0;
        v.renderer.render=(...args)=>{calls++;return render(...args);};
        await new Promise(resolve=>setTimeout(resolve,200));const idle=calls;
        v.controls.target.x+=4;v.controls.update();await new Promise(resolve=>setTimeout(resolve,200));
        v.renderer.render=render;return {idle,moving:calls-idle};
      });
      expect(rendering.idle).toBe(0);expect(rendering.moving).toBeGreaterThan(0);
      expect(await page.$eval('#terrain-chunk-loading',node=>(node as HTMLInputElement).getAttribute('aria-describedby'))).toBe('terrain-chunk-help');
    } finally {await page.close();}
  },30_000);
  it('ranks collisions in Stage and read-only Mirror and frames the selected overlap', async () => {
    for (const mirror of [false,true]) {
      const {page,writes}=await open(mirror);
      try {
        if (mirror) await page.evaluate(()=> (window as any).__issuesTest.mirror({coverage:'complete',parts:[0,1].map(x=>({class:'Part',path:`Workspace.Box${x}`,shape:'Block',pos:[x,0,0],size:[2,2,2],canCollide:true})),collisionGroups:{Default:{Default:true}}}));
        else { await sync(page,fixture(-1)); await page.select('#issue-kind','collisions'); }
        const result=await report(page); expect(result.issues[0].rank).toBe(3);
        const selected=await inspect(page,result.issues[0].id); expect(selected.selected).toHaveLength(2);
        expect(await page.$eval('#issue-apply',node=>(node as HTMLButtonElement).disabled)).toBe(true);
        expect(writes).toEqual([]);
      } finally { await page.close(); }
    }
  });
  it('renders captured local lighting, sky and Neon bloom and resets removed effects', async () => {
    const {page}=await open(true);
    try {
      const result=await page.evaluate(async()=>{
        const view=(document.querySelector('#stage-viewport') as any).buildkitViewport;
        (window as any).__issuesTest.mirror({coverage:'complete',parts:[{class:'Part',path:'Workspace.Glow',shape:'Block',material:'Neon',color:[20,255,80],pos:[0,0,0],size:[2,2,2]}],environment:{version:1,ambient:[0,0,0],outdoorAmbient:[0,0,0],brightness:0,exposure:0,lights:[{kind:'PointLight',position:[3,4,5],color:[255,0,0],brightness:2,range:20}],bloom:{strength:1,threshold:.5},colorCorrection:{saturation:0}}});
        await (window as any).__buildkitCapture({azimuth:30,elevation:15});
        const glow=view.capture().dataUrl;
        const lightCount=view.scene.getObjectByName('Roblox lights').children.filter(n=>n.isLight).length;
        await view.setBloom({strength:0});const plain=view.capture().dataUrl;
        await view.setEnvironment(undefined);
        return {changed:glow!==plain,lightCount,remaining:view.scene.getObjectByName('Roblox lights').children.length,warnings:view.environmentWarnings};
      });
      expect(result.changed).toBe(true);expect(result.lightCount).toBe(1);expect(result.remaining).toBe(0);
    } finally { await page.close(); }
  });
  it('applies sunset sky and stars to Mirror snapshots without changing Stage lighting', async () => {
    for(const mirror of [false,true]) {
      const {page,writes}=await open(mirror);
      try {
        const result=await page.evaluate(async()=>{
          const {view}=(window as any).__issuesTest.runtime();
          const state=()=>({sky:view.scene.backgroundIntensity,background:view.scene.background?.getHex?.(),sun:view.lights.sun.intensity,ambient:view.lights.hemisphere.intensity});
          const before=state();
          (window as any).__issuesTest.mirror({parts:[],coverage:'complete',environment:{version:1,sunDirection:[0,-.1,0],moonDirection:[0,.1,0],brightness:2,specularScale:1,celestialBodiesShown:true,starCount:12}});
          await view.ready();view.render();
          return {before,after:state(),stars:view.scene.getObjectByName('Roblox stars')?.geometry.attributes.position.count||0};
        });
        if(mirror){expect(result.after.sky).toBeLessThan(.05);expect(result.stars).toBe(12);}
        else {expect(result.after).toEqual(result.before);expect(result.stars).toBe(0);}
        expect(writes).toEqual([]);
      } finally {await page.close();}
    }
  });
  it("captures actual Mirror PNGs from a pinned snapshot without requesting live scene state", async () => {
    const {page,requests,writes}=await open(true);
    const renderer=new StageRenderer({viewerUrl:'http://stage.test/stage.html',settleMs:0,launch:(async()=>({newPage:async()=>page,close:async()=>{}})) as any});
    try {
      requests.length=0;
      const snapshot={parts:[{class:'Part',path:'Workspace.Map.Bridge',name:'Bridge',shape:'Block',pos:[10,5,0],size:[4,2,4]}],coverage:'complete',totalParts:1,dumped:1};
      const images=await renderer.renderMirror(snapshot,[{azimuth:0,elevation:20},{azimuth:90,elevation:30}],{focusPath:'Workspace.Map.Bridge',width:480,height:320});
      expect(images).toHaveLength(2);
      for(const image of images) {expect(image.subarray(0,8).toString('hex')).toBe('89504e470d0a1a0a');expect(image.readUInt32BE(16)).toBe(480);expect(image.readUInt32BE(20)).toBe(320);}
      expect(requests).not.toContain('/scene.json');
      expect(requests).not.toContain('/live/events');
      expect(await page.$('#script-tools-panel')).toBeNull();
      expect(writes).toEqual([]);
      expect((await page.evaluate(()=>(window as any).__issuesTest.camera())).target).toEqual([10,5,0]);
      const cameras = [{position:[10,6,12],lookAt:[10,5,0],fov:70},{position:[18,6,0],lookAt:[10,5,0],fov:35}];
      const explicit = await renderer.renderMirror(snapshot,undefined,{cameras,width:480,height:320});
      expect(explicit).toHaveLength(2);
      expect(explicit[0].equals(explicit[1])).toBe(false);
      const pose = await page.evaluate(() => {
        const c=(window as any).__issuesTest.runtime().camera;
        return {...(window as any).__issuesTest.camera(),fov:c.fov};
      });
      pose.position.forEach((v:number,i:number)=>expect(v).toBeCloseTo(cameras[1].position[i],8));
      expect(pose.target).toEqual(cameras[1].lookAt);
      expect(pose.fov).toBe(35);
      for (const camera of [{position:[0,0,0],lookAt:[0,0,0]}, {position:[NaN,0,0],lookAt:[1,0,0]}, {...cameras[0],fov:0}]) {
        await expect(renderer.renderMirror(snapshot,undefined,{cameras:[camera]})).rejects.toThrow(/Camera/);
      }
      await expect(renderer.renderMirror(snapshot,[],{cameras})).rejects.toThrow('cannot be combined');
      await expect(renderer.renderMirror(snapshot,undefined,{cameras,focusPath:'Workspace.Map'})).rejects.toThrow('cannot be combined');
      const reset=await page.evaluate(()=>(window as any).__buildkitCapture({focusPath:'Workspace.Map.Bridge'}));
      expect(reset.fov).toBe(60);
      expect(reset.target).toEqual([10,5,0]);
      expect(writes).toEqual([]);
    } finally {await renderer.close();}
  });
  it("keeps meshes and selection through local transforms and save echoes; patches remote transforms in place", async () => {
    const {page,writes}=await open();
    try {
      await sync(page);
      const initial=await page.evaluate(()=>(window as any).__issuesTest.objects());
      await page.$eval('#build-auto', (node:any)=>{node.checked=true;});
      for (const [mode,value] of [['translate',[3,1,-2]],['scale',1.5],['scale',2],['rotate',Math.PI/4]] as const) {
        await page.evaluate(([mode,value])=>(window as any).__issuesTest.transform(mode,value),[mode,value]);
        await page.waitForFunction(()=>!(window as any).__issuesTest.busyNow());
        const ops=await page.evaluate(()=>(window as any).__issuesTest.ops());
        await sync(page,ops);
        const objects=await page.evaluate(()=>(window as any).__issuesTest.objects());
        expect(objects.map((o:any)=>o.id)).toEqual(initial.map((o:any)=>o.id));
        expect(objects.map((o:any)=>o.geometry)).toEqual(initial.map((o:any)=>o.geometry));
        expect(objects.every((o:any)=>o.visible)).toBe(true);
        expect(await page.evaluate(()=>(window as any).__issuesTest.selectedId())).toBe(initial[0].id);
      }
      expect(writes.filter(w=>w.path==='/stage/patch')).toHaveLength(4);
      const remote=await page.evaluate(()=>(window as any).__issuesTest.ops());
      expect(remote[0].args.parts[0].size).toEqual([6,6,6]);
      remote[0].args.parts[0].size=[1,2,3]; remote[0].args.parts[0].pos=[9,8,7];
      await sync(page,remote);
      const after=await page.evaluate(()=>(window as any).__issuesTest.objects());
      expect(after[0].id).toBe(initial[0].id);
      expect(after[0].geometry).not.toBe(initial[0].geometry);
      expect(after[0].scale).toEqual([1,1,1]);
      expect(after[0].pos).toEqual([109,28,-63]);
      expect(after[1].geometry).toBe(initial[1].geometry);
    } finally {await page.close();}
  });

  it("rebuilds only the changed op for material edits and keeps other props alive", async () => {
    const {page}=await open();
    try {
      const ops=fixture(); const other=structuredClone(ops[0]); other.args.center=[0,0,0];
      await sync(page,[...ops,other]);
      const before=await page.evaluate(()=>(window as any).__issuesTest.objects());
      ops[0].args.parts[0].material='Metal';
      await sync(page,[...ops,other]);
      const after=await page.evaluate(()=>(window as any).__issuesTest.objects());
      expect(after.filter((o:any)=>o.op===0).map((o:any)=>o.id)).not.toEqual(before.filter((o:any)=>o.op===0).map((o:any)=>o.id));
      expect(after.filter((o:any)=>o.op===1)).toEqual(before.filter((o:any)=>o.op===1));
    } finally {await page.close();}
  });

  it("coalesces heavy external snapshots to the latest revision without delaying transform updates", async () => {
    const {page}=await open();
    try {
      await sync(page);
      const initial=await page.evaluate(()=>(window as any).__issuesTest.objects());
      const first=fixture(), last=fixture();
      first[0].args.parts[0].material='Metal'; last[0].args.parts[0].material='Glass';
      await page.evaluate(({first,last})=>{const t=(window as any).__issuesTest;t.event({ops:first,instance:'coalesce',revision:10});t.event({ops:last,instance:'coalesce',revision:11});}, {first,last});
      expect(await page.evaluate(()=>(window as any).__issuesTest.objects())).toEqual(initial);
      await page.waitForFunction(()=>(window as any).__issuesTest.revision()===11);
      expect(await page.evaluate(()=>(window as any).__issuesTest.ops())).toEqual(last);
      last[0].args.parts[0].pos=[7,8,9];
      const revision=await page.evaluate(ops=>{const t=(window as any).__issuesTest;t.event({ops,instance:'coalesce',revision:12});return t.revision();},last);
      expect(revision).toBe(12);
    } finally {await page.close();}
  });

  it("omits legacy Terrain bounds, warns about coverage, and frames exact Mirror paths without copying Terrain", async () => {
    const {page}=await open(true);
    try {
      const terrain={class:'Terrain',name:'Terrain',path:'Workspace.Terrain',shape:'Block',pos:[0,0,0],size:[2044,252,2044]};
      const part={class:'Part',name:'Bridge',path:'Workspace.Map.Bridge',shape:'Block',pos:[10,5,0],size:[4,2,4]};
      await page.evaluate(dump=>(window as any).__issuesTest.mirror(dump),{parts:[terrain,part],coverage:'complete',totalParts:2,dumped:2});
      expect(await page.evaluate(()=>(window as any).__issuesTest.bounds())).toEqual({min:[8,4,-2],max:[12,6,2]});
      expect(await page.$eval('#hudtext',node=>node.textContent)).toBe('2/2 parts');
      expect(await page.$eval('#hudtext',node=>node.title)).toContain('terrain not rendered');
      await page.evaluate(()=>(window as any).__buildkitCapture({focusPath:'Workspace.Map'}));
      expect((await page.evaluate(()=>(window as any).__issuesTest.camera())).target).toEqual([10,5,0]);
      await expect(page.evaluate(()=>(window as any).__buildkitCapture({focusPath:'Workspace.Terrain'}))).rejects.toThrow('no rendered geometry');
      await expect(page.evaluate(terrain=>(window as any).__issuesTest.copy([terrain]),terrain)).rejects.toThrow('Terrain');
    } finally {await page.close();}
  });

  it("refreshes agent updates, defers during editing, and accepts a restarted server", async () => {
    const {page}=await open();
    try {
      const first=fixture(), second=fixture(0);
      await page.evaluate(ops => (window as any).__issuesTest.event({ops,instance:'server-a',revision:50}),first);
      await page.waitForFunction(()=>(window as any).__issuesTest.revision()===50);
      const view=await page.evaluate(()=>(window as any).__issuesTest.camera());
      await page.evaluate(ops => { const t=(window as any).__issuesTest;t.busy(true);t.event({ops,instance:'server-a',revision:51}); },second);
      expect(await page.evaluate(()=>(window as any).__issuesTest.ops())).toEqual(first);
      await page.evaluate(()=>(window as any).__issuesTest.busy(false));
      await page.waitForFunction(()=>(window as any).__issuesTest.revision()===51);
      expect(await page.evaluate(()=>(window as any).__issuesTest.ops())).toEqual(second);
      expect(await page.evaluate(()=>(window as any).__issuesTest.camera())).toEqual(view);
      await page.evaluate(ops => (window as any).__issuesTest.event({ops,instance:'server-b',revision:1}),first);
      await page.waitForFunction(()=>(window as any).__issuesTest.revision()===1);
      expect(await page.evaluate(()=>(window as any).__issuesTest.ops())).toEqual(first);
      expect(await page.evaluate(()=>(window as any).__buildkitStageReady.revision)).toBe(1);
      await page.evaluate(()=>(window as any).__issuesTest.event({ops:[],instance:'server-b',revision:0}));
      expect(await page.evaluate(()=>(window as any).__issuesTest.ops())).toEqual(first);
      await page.evaluate(()=>(window as any).__issuesTest.event({ops:[],instance:'server-b',revision:2}));
      await page.waitForFunction(()=>(window as any).__issuesTest.revision()===2);
      expect(await page.evaluate(()=>(window as any).__issuesTest.ops())).toEqual([]);
    } finally {await page.close();}
  });

  it("does not apply Stage events to Mirror", async () => {
    const {page}=await open(true);
    try {
      expect(await page.$$eval(".mode-actions a", (links) => links.map((link) => ({ id: link.id, text: link.textContent, active: link.classList.contains("active"), current: link.getAttribute("aria-current") })))).toEqual([{ id: "mode-stage", text: "Stage", active: false, current: null }, { id: "mode-mirror", text: "Mirror", active: true, current: "page" }, { id: "mode-avatar", text: "Avatar", active: false, current: null }, { id: "mode-director", text: "Director", active: false, current: null }, { id: "mode-vfx", text: "VFX creator", active: false, current: null }, { id: "mode-animation", text: "Animator", active: false, current: null }, { id: "mode-mesh-studio", text: "Mesh Studio", active: false, current: null }, { id: "mode-connections", text: "Connections", active: false, current: null }, { id: "mode-ui", text: "Positioning", active: false, current: null }, { id: "mode-react", text: "React stories", active: false, current: null }, { id: "mode-forge", text: "Forge", active: false, current: null }, { id: "mode-analytics", text: "Test-session analytics", active: false, current: null }]);
      await page.evaluate(ops => (window as any).__issuesTest.event({ops,instance:'server',revision:1}),fixture());
      expect(await page.evaluate(()=>(window as any).__issuesTest.ops())).toEqual([]);
    }finally{await page.close();}
  });

  it("frames one operation without hiding neighboring geometry", async () => {
    const {page}=await open();
    try {
      const ops=fixture();const other=structuredClone(ops[0]);other.args.center=[-300,20,-70];
      await sync(page,[...ops,other]);
      await page.evaluate(()=>(window as any).__buildkitCapture({opIndex:0,azimuth:35,elevation:20}));
      const view=await page.evaluate(()=>(window as any).__issuesTest.camera());
      expect(view.target[0]).toBeGreaterThan(100);
      await expect(page.evaluate(()=>(window as any).__buildkitCapture({opIndex:50}))).rejects.toThrow('out of range');
    }finally{await page.close();}
  });
  it("inspects refs, previews without writes, preserves the full part on explicit Apply, then rescans", async () => {
    const { page, writes } = await open();
    try {
      const ops = fixture();
      await sync(page, ops);
      const issue = (await report(page)).issues[0];
      expect(issue.fix).toBeTruthy();
      await openIssues(page);
      await page.click("#issues-list button");
      expect((await inspect(page, issue.id)).selected).toEqual([issue.a, issue.b]);
      const seamTarget = await page.evaluate(() => (window as any).__issuesTest.camera().target);
      expect(seamTarget[0]).toBeCloseTo((issue.pointA[0] + issue.pointB[0]) / 2);
      await page.click("#issue-preview");
      expect(await page.$eval("#issue-apply", el => (el as HTMLButtonElement).disabled)).toBe(false);
      expect(await page.evaluate(() => (window as any).__issuesTest.ops())).toEqual(ops);
      expect(await page.evaluate(() => (window as any).__issuesTest.overlays().map((n: any) => n.color))).toEqual([0xff3333, 0xff3333, 0x44ddff, 0x44ddff]);
      expect(writes).toEqual([]);
      await page.click("#issue-apply");
      await page.waitForFunction(() => (document.getElementById("status")?.textContent || "").includes("repair seam accepted"));
      expect(writes).toEqual([{ path: "/stage/patches", body: { patches: [issue.fix], expectedRevision: 0 } }]);
      expect(writes[0].body.patches[0].patch.customMetadata).toBe("preserve");
      expect(await page.evaluate(() => (window as any).__issuesTest.ops())).toEqual(ops);
      ops[issue.fix.index].args.parts[issue.fix.partIndex] = issue.fix.patch;
      await sync(page, ops);
      expect((await report(page)).issues).toEqual([]);
    } finally { await page.close(); }
  }, 60_000);

  it("expires intentional geometry fingerprints, blocks stale Apply, and handles missing endpoints", async () => {
    const { page, writes } = await open();
    try {
      await sync(page);
      const issue = (await report(page)).issues[0];
      await inspect(page, issue.id);
      await click(page, "issue-intentional");
      await page.reload();
      await page.waitForFunction(() => Boolean((window as any).__issuesTest));
      await sync(page);
      expect(await page.$eval("#issues-summary", el => el.textContent)).toContain("1 shown intentional");
      await sync(page, fixture(0.4));
      expect(await page.$eval("#issues-summary", el => el.textContent)).toContain("0 shown intentional");
      const changed = (await report(page)).issues[0];
      await inspect(page, changed.id, true);
      await page.evaluate(ops => (window as any).__issuesTest.mutate(ops), fixture(0.5));
      await click(page, "issue-apply");
      expect(writes).toEqual([]);
      expect((await report(page)).issues[0].id).not.toBe(changed.id);
      const refreshed = (await report(page)).issues[0];
      await inspect(page, refreshed.id, true);
      await page.evaluate(() => (window as any).__issuesTest.advanceRevision());
      await click(page, "issue-apply");
      expect(writes).toEqual([]);
      expect(await page.$eval("#status", el => el.textContent)).toContain("Stage revision changed");
      const invalid: any = fixture();
      invalid[0].args.connections = [{ id: "broken", type: "endpoint", a: { part: "absent", point: [0,0,0] }, b: { part: "right", point: [0,0,0] } }];
      await sync(page, invalid);
      const missing = (await report(page)).issues.find((i: any) => i.type === "invalid-connection");
      expect(await inspect(page, missing.id, true)).toMatchObject({ id: missing.id, preview: false });
      expect(await page.$eval("#issue-apply", el => (el as HTMLButtonElement).disabled)).toBe(true);
      expect(await page.$eval("#issue-detail", el => el.textContent)).not.toContain("undefined");
    } finally { await page.close(); }
  }, 60_000);

  it("shows total versus sampled counts and unchecked scope; failed repairs never change geometry", async () => {
    const { page, writes, rejectRepair } = await open();
    try {
      await sync(page);
      const initial = await report(page), issue = initial.issues[0];
      initial.counts = { total: 40, shown: 1, errors: 10, warnings: 30 };
      initial.coverage.status = "partial";
      await page.evaluate(r => (window as any).__issuesTest.reportOverride(r), initial);
      const text = await page.$eval("#issues-summary", el => el.textContent);
      expect(text).toContain("40 total (10 errors, 30 warnings) · 1 shown");
      expect(text).toContain(initial.coverage.unchecked);
      await inspect(page, issue.id, true);
      rejectRepair();
      await click(page, "issue-apply");
      await page.waitForFunction(() => document.getElementById("status")?.textContent?.includes("Repair failed"));
      expect(writes).toHaveLength(1);
      expect(await page.evaluate(() => (window as any).__issuesTest.ops())).toEqual(fixture());
      const unsafe = structuredClone(initial);
      unsafe.issues[0].fix.patch.pos[0] += 5;
      await page.evaluate(r => (window as any).__issuesTest.reportOverride(r), unsafe);
      expect((await inspect(page, issue.id, true)).preview).toBe(false);
    } finally { await page.close(); }
  }, 60_000);

  it("rejects a seam repair that would break an existing authored neighbor joint", async () => {
    const { page, writes } = await open();
    try {
      const ops: any = fixture();
      ops[0].args.parts.push({ id: "neighbor", size: [2, 2, 2], pos: [4.25, 0, 0] });
      ops[0].args.connections = [{ id: "attached", type: "endpoint", a: { part: "right", point: [1,0,0] }, b: { part: "neighbor", point: [-1,0,0] } }];
      await sync(page, ops);
      for (const swapFailure of [false, true]) {
        if (swapFailure) {
          ops[0].args.parts.push({ id: "duplicate-left", size: [2, 2, 2], pos: [0, 0, 0] });
          ops[0].args.connections.push({ id: "already-broken", type: "endpoint", a: { part: "left", point: [1,0,0] }, b: { part: "right", point: [-1,0,0] } });
          await sync(page, ops);
        }
        const issue = (await report(page)).issues.find((i: any) => i.type === "face-gap");
        const result = await inspect(page, issue.id, true);
        if (issue.fix) {
          await click(page, "issue-apply");
          expect(await page.$eval("#status", el => el.textContent)).toContain("authored-joint failures");
        } else expect(result.preview).toBe(false);
        expect(writes).toEqual([]);
        expect(await page.evaluate(() => (window as any).__issuesTest.ops())).toEqual(ops);
      }
    } finally { await page.close(); }
  }, 60_000);

  it("fits actual offset geometry at requested angles and aspect, hides docks for capture, and keeps Mirror issues read-only", async () => {
    const { page } = await open();
    try {
      const ops = fixture();
      ops[0].args.parts[0].size = [90, 60, 30];
      await sync(page, ops);
      for (const [width, height, azimuth, elevation] of [[1200, 600, 90, 0], [360, 800, -135, 65], [700, 500, 0, -40]]) {
        await page.setViewport({ width, height });
        const view = await page.evaluate(angle => (window as any).__buildkitCapture(angle), { azimuth, elevation });
        expect(view.aspect).toBeCloseTo(width / height);
        const delta = view.position.map((v: number, i: number) => v - view.target[i]);
        expect(Math.atan2(delta[0], delta[2]) * 180 / Math.PI).toBeCloseTo(azimuth);
        expect(Math.atan2(delta[1], Math.hypot(delta[0], delta[2])) * 180 / Math.PI).toBeCloseTo(elevation);
        const projected = await page.evaluate(() => (window as any).__issuesTest.projected());
        expect(projected.flat().every((n: number) => Number.isFinite(n) && Math.abs(n) <= 1)).toBe(true);
        const bounds = await page.$eval("#stage-viewport", el => ({ width: el.getBoundingClientRect().width, height: el.getBoundingClientRect().height }));
        expect(bounds).toEqual({ width, height });
        expect(await page.$eval("#toolbar", el => getComputedStyle(el).display)).toBe("none");
        expect(await page.$$eval(".dock-stack", els => els.every(el => getComputedStyle(el).display === "none"))).toBe(true);
      }
      await sync(page, []);
      const empty = await page.evaluate(() => (window as any).__buildkitCapture({ azimuth: 0, elevation: 0 }));
      expect(empty.position.every(Number.isFinite)).toBe(true);
      await page.goto("http://stage.test/stage.html?mirror=1");
      await page.waitForFunction(() => Boolean((window as any).__issuesTest));
      expect(await page.evaluate(() => (window as any).__issuesTest.panels())).toEqual(["explorer", "issues"]);
      expect(await page.$eval("#issue-apply", el => getComputedStyle(el).display)).toBe("none");
      expect(pageErrors).toEqual([]);
    } finally { await page.close(); }
  }, 60_000);

  it("keeps the floating Issues actions reachable in a small viewport", async () => {
    const { page } = await open();
    try {
      await page.setViewport({ width: 620, height: 480 });
      await page.evaluate(() => {
        localStorage.setItem("buildkit-layout.compact", JSON.stringify({ panels: {
          explorer: { open: false }, properties: { open: false }, history: { open: false }, generations: { open: false },
          issues: { left: 8, top: 80, width: 270, height: 300, open: true },
        } }));
      });
      await page.reload();
      await page.waitForFunction(() => Boolean((window as any).__issuesTest));
      await sync(page);
      await page.click("#issues-list button");
      await page.click("#issue-preview");
      const visible = await page.$eval("#issue-apply", el => {
        const r = el.getBoundingClientRect();
        return document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2) === el;
      });
      expect(visible).toBe(true);
    } finally { await page.close(); }
  }, 60_000);

  it("keeps toolbar controls contained, docks into a real slot, restores stacked tabs, and keeps capture chrome-free", async () => {
    const { page } = await open();
    try {
      await page.evaluate(() => localStorage.removeItem("buildkit-layout"));
      await page.reload();
      await page.waitForFunction(() => Boolean((window as any).__issuesTest));
      for (const [width, height] of [[900, 700], [390, 700]]) {
        await page.setViewport({ width, height });
        const bounds = await page.$$eval("#toolbar a, #toolbar button, #toolbar input, #toolbar select", (controls) => controls.filter((control) => getComputedStyle(control).display !== "none").map((control) => {
          const r = control.getBoundingClientRect();
          return { left: r.left, top: r.top, right: r.right, bottom: r.bottom };
        }));
        expect(bounds.every((r) => r.left >= 0 && r.top >= 0 && r.right <= width && r.bottom <= height)).toBe(true);
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      }
      await page.setViewport({ width: 1200, height: 800 });
      await page.screenshot({ path: join(tmpdir(), "buildkit-stage-workbench.png") });
      console.log("Stage workbench screenshot", join(tmpdir(), "buildkit-stage-workbench.png"));
      const drag = async (panelId: string, slotName: string) => {
        const point = await page.$eval(`#${panelId} .panel-title`, (element) => { const r = element.getBoundingClientRect(); return { x: r.right - 48, y: r.top + r.height / 2 }; });
        await page.mouse.move(point.x, point.y); await page.mouse.down();
        const target = await page.$eval(`.dock-slot[data-slot="${slotName}"]`, (element) => { const r = element.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2, active: element.closest(".dock-slots")?.classList.contains("active") }; });
        if (!target.active) throw new Error(`drag did not activate dock slots for ${panelId} at ${point.x},${point.y}`);
        await page.mouse.move(target.x, target.y, { steps: 8 });
        const hovered = await page.$eval(`.dock-slot[data-slot="${slotName}"]`, (element) => element.classList.contains("active"));
        if (!hovered) throw new Error(`drag did not hit ${slotName} for ${panelId}`);
        await page.mouse.up();
      };
      await drag("history", "bottom");
      await drag("generations", "bottom");
      expect(await page.$$eval('.dock-stack[data-slot="bottom"] .dock-tab', (tabs) => tabs.map((tab) => tab.textContent))).toEqual(["Library", "History"]);
      await page.click('.dock-stack[data-slot="bottom"] .dock-tab:first-child');
      expect(await page.$eval('.dock-stack[data-slot="bottom"] #generations', (panel) => !(panel as HTMLElement).hidden)).toBe(true);
      await page.reload();
      await page.waitForFunction(() => Boolean((window as any).__issuesTest));
      expect(await page.$$eval('.dock-stack[data-slot="bottom"] .dock-tab', (tabs) => tabs.map((tab) => tab.textContent))).toEqual(["Library", "History"]);
      expect(await page.$eval('.dock-stack[data-slot="bottom"] #generations', (panel) => !(panel as HTMLElement).hidden)).toBe(true);

      await page.goto("http://stage.test/stage.html?capture=1&session=capture-test");
      await page.waitForFunction(() => Boolean((window as any).__issuesTest));
      expect(await page.evaluate(() => document.documentElement.classList.contains("capture-mode") && document.body.classList.contains("capture-mode"))).toBe(true);
      expect(await page.$eval("#toolbar", (element) => getComputedStyle(element).display)).toBe("none");
      expect(await page.$$eval(".dock-stack", (stacks) => stacks.length)).toBe(0);
      expect(await page.$eval("#stage-viewport", (element) => ({ width: element.getBoundingClientRect().width, height: element.getBoundingClientRect().height }))).toEqual({ width: 1200, height: 800 });
    } finally { await page.close(); }
  }, 60_000);
});
