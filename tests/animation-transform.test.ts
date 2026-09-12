import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import puppeteer from "puppeteer";
import { expect, it } from "vitest";

it("Animation renderer edits a joint subtree, preserves camera mode, and detaches during playback", async () => {
  const root = fileURLToPath(new URL("../", import.meta.url));
  const server = createServer(async (req, res) => {
    const url = new URL(req.url!, "http://localhost");
    if (url.pathname === "/") {
      res.setHeader("content-type", "text/html");
      res.end('<canvas width="640" height="480"></canvas><input id="draft"><script type="importmap">{"imports":{"three":"/node_modules/three/build/three.module.js","three/addons/":"/node_modules/three/examples/jsm/"}}</script>'); return;
    }
    const file = path.resolve(root, "." + url.pathname);
    if (path.relative(root, file).startsWith("..")) { res.writeHead(403); res.end(); return; }
    try { res.setHeader("content-type", "text/javascript"); res.end(await readFile(file)); }
    catch { res.writeHead(404); res.end(); }
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const browser = await puppeteer.launch({headless:true});
  try {
    const page = await browser.newPage();
    await page.goto(`http://127.0.0.1:${(server.address() as any).port}`);
    const result = await page.evaluate(async () => {
      const THREE = await globalThis.eval('import("three")');
      const { setupAnimationTransform } = await globalThis.eval('import("/viewer/animation-transform.js")');
      const scene = new THREE.Scene(), root = new THREE.Group(), camera = new THREE.PerspectiveCamera(60, 4/3, .1, 100);
      scene.add(root); camera.position.set(0, 3, 10); camera.lookAt(0, 1, 0);
      const identity = [0,0,0,1,0,0,0,1,0,0,0,1];
      const joints = [{name:'Shoulder',part0:'Torso',part1:'Arm',basis:identity,transform:identity},{name:'Elbow',part0:'Arm',part1:'Hand',basis:identity,transform:identity}];
      const parts = ['Torso','Arm','Hand'].map(name => { const mesh = new THREE.Mesh(new THREE.BoxGeometry(),new THREE.MeshBasicMaterial()); mesh.userData.avatarPartName=name; root.add(mesh); return mesh; });
      const controls = {enabled:false}, poses: any[] = [], errors: string[] = [];
      let enabled = true;
      const editing = setupAnimationTransform({scene,camera,controls,canvas:document.querySelector('canvas'),getSelection:()=>({model:{object:root,joints,getJointFrames:()=>joints},part:'Arm',enabled}),onPose:(pose:any)=>poses.push(pose),onError:(error:Error)=>errors.push(error.message)});
      editing.sync(); const attached = Boolean(editing.transform.object);
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', bubbles: true }));
      const transform = editing.transform;
      transform.dragging=true; transform.object.position.x+=.4; transform.dispatchEvent({type:'objectChange'}); transform.dragging=false;
      const moved = parts.map(part=>part.position.x), modeRestored = !controls.enabled;
      enabled=false; editing.sync(); const detached = !transform.object;
      enabled=true; editing.sync(); (window as any).__editing=editing;
      return {attached,moved,modeRestored,detached,poses,errors};
    });
    expect(result).toMatchObject({attached:true,moved:[0,.4,.4],modeRestored:true,detached:true,errors:[]});
    expect(result.poses[0].position[0]).toBeCloseTo(.4);
    await page.focus('#draft'); await page.keyboard.press('r');
    expect(await page.evaluate(()=>(window as any).__editing.transform.mode)).toBe('translate');
    await page.click('canvas'); await page.keyboard.press('r');
    expect(await page.evaluate(()=>(window as any).__editing.transform.mode)).toBe('rotate');
    await page.evaluate(()=>(window as any).__editing.dispose());
  } finally { await browser.close(); await new Promise<void>(resolve=>server.close(()=>resolve())); }
}, 20_000);
