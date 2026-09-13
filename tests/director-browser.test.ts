import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import puppeteer, { type Browser, type Page } from "puppeteer";
import { createServer, type Server } from "node:http";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DEFAULT_DIRECTOR_SCENE, directorSceneSchema } from "../src/director.js";

const viewer = fileURLToPath(new URL("../viewer/", import.meta.url));
const { grid: _defaultGrid, ...legacyLighting } = DEFAULT_DIRECTOR_SCENE.lighting;
const fixture = { ...DEFAULT_DIRECTOR_SCENE, cast: [], lighting: { ...legacyLighting, ground: true } };
let browser: Browser | null = null, server: Server, base: string, saved: any;
const errors: string[] = [];
const terrainFixture = { version:1, resolution:4, origin:[0,0,0], dimensions:[1,1,1], palette:[{ name:'Grass', color:[40,120,30], opacity:1 }], cells:[[0,0,0,0,1]] };
let holdDefaults = false;
let releaseDefaults: (() => void) | null = null;
const libraryOps = [{ action:'build', args:{ kind:'prop', center:[0,0,0], parts:[{shape:'box',pos:[0,0,0],size:[2,2,2],color:[122,162,216]}] } }];

beforeAll(async () => {
  server = createServer(async (req, res) => {
    const url = new URL(req.url || "/", "http://localhost");
    const json = (value: unknown, status = 200) => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(value)); };
    if (url.pathname === "/director/defaults") {
      if (holdDefaults) await new Promise<void>((resolve) => { releaseDefaults = resolve; });
      return json({ ok: true, scene: fixture });
    }
    if (url.pathname === "/avatar/library") return json({ outfits: [] });
    if (url.pathname === '/vfx/presets') return json({ ok:true, presets:[{ id:'glow',name:'Test glow',effect:{kind:'shape',shape:'sphere',texture:'',dimensions:[1,1,1]} }] });
    if (url.pathname === '/director/studio-terrain') return json({ ok:true, terrain:terrainFixture });
    if (url.pathname === "/library") return json({ ok:true, presets: [
      { name:'User crate', file:'user.json', origin:'user', kind:'saved', ops:libraryOps },
      { name:'AI crate', file:'ai.json', origin:'ai', kind:'saved', ops:libraryOps },
      { name:'Recent crate', file:'recent.json', origin:'user', kind:'recent', ops:libraryOps },
    ], sources:[{ name:'Generator crate', ops:libraryOps }] });
    if (url.pathname === '/director/shots/fixture-shot.png') {
      res.writeHead(200, { 'content-type':'image/png' });
      return res.end(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aX1sAAAAASUVORK5CYII=', 'base64'));
    }
    if (url.pathname === "/director/shots") {
      if (req.method === "POST") {
        let body = ""; for await (const chunk of req) body += chunk;
        try { saved = directorSceneSchema.parse(JSON.parse(body).scene); return json({ ok: true, shot: { scene: saved } }); }
        catch (error) { return json({ ok: false, error: String(error) }, 400); }
      }
      return json({ ok: true, shots: saved ? [{ id: "fixture-shot", name: "Saved camera", width: 640, height: 360, scene: saved }] : [] });
    }
    const file = path.resolve(viewer, `.${decodeURIComponent(url.pathname)}`);
    if (path.relative(viewer, file).startsWith("..")) { res.writeHead(403); return res.end(); }
    try { const bytes = await readFile(file); res.writeHead(200, { "content-type": file.endsWith(".html") ? "text/html" : file.endsWith(".css") ? "text/css" : "text/javascript" }); res.end(bytes); }
    catch { res.writeHead(404); res.end(); }
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${(server.address() as any).port}`;
}, 30_000);
afterAll(async () => { await new Promise<void>(resolve => server?.close(() => resolve())); });
afterEach(async () => {
  // Each test gets its own browser process (see open()) so a heavy or timed-out test
  // can't accumulate GPU-less software-rendering overhead onto the tests that follow it.
  // Closing it can itself be slow under CI load, past vitest's default 10s hook timeout.
  await browser?.close().catch(() => {});
  browser = null;
  saved = undefined;
}, 30_000);

async function open(capture = false) {
  errors.length = 0;
  // Use Chromium's explicit CPU renderer on GPU-less CI hosts, not the host's ANGLE default.
  browser = await puppeteer.launch({ headless: true, args: ["--no-sandbox", "--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
  const page = await browser.newPage();
  await page.evaluateOnNewDocument(() => { try { localStorage.removeItem('buildkit.director.panels.v4'); } catch {} });
  page.on("pageerror", error => errors.push(String(error)));
  const pending = new Set<string>();
  page.on('request', request => pending.add(request.url()));
  page.on('requestfinished', request => pending.delete(request.url()));
  page.on('requestfailed', request => { pending.delete(request.url()); errors.push(`${request.failure()?.errorText}: ${request.url()}`); });
  // Test the exact import-map versions without depending on CDN availability.
  await page.setRequestInterception(true);
  page.on('request', request => { void (async () => {
    const url = new URL(request.url());
    if (url.hostname !== 'unpkg.com') return request.continue();
    const match = url.pathname.match(/^\/(three@0\.169\.0|three-bvh-csg@0\.0\.17|three-mesh-bvh@0\.9\.1)\/(.+)$/);
    if (!match) throw Error(`Unpinned browser module: ${url.href}`);
    const dependency = match[1].startsWith('three@') ? 'three-viewer' : match[1].split('@')[0];
    const root = fileURLToPath(new URL(`../node_modules/${dependency}/`, import.meta.url));
    const file = path.resolve(root, match[2]);
    if (path.relative(root, file).startsWith('..')) throw Error(`Invalid module path: ${url.href}`);
    await request.respond({ status:200, contentType:'text/javascript', headers:{'access-control-allow-origin':'*'}, body:await readFile(file, 'utf8') });
  })().catch(async error => { errors.push(String(error)); await request.abort(); }); });
  await page.setViewport({ width: 1280, height: 900 });
  await page.goto(`${base}/director.html${capture ? "?capture=1" : ""}`, { waitUntil: "domcontentloaded", timeout: 60_000 });
  await page.waitForFunction(() => Boolean((window as any).__buildkitDirectorReady), { timeout: 60_000 }).catch(error => { throw Error(`${error.message}; pending: ${[...pending].join(', ')}; ${errors.join('; ')}`); });
  return page;
}
it('multisamples postprocessing at a capped budget and preserves capture resizing', async () => {
  const page = await open(true);
  const result = await page.evaluate(async () => {
    const importBrowser = new Function('url','return import(url)');
    const THREE = await importBrowser('three');
    const {createViewport} = await importBrowser('/viewport.js');
    const container=document.createElement('div');document.body.append(container);
    const view=createViewport({container,animate:false,autoResize:false,orbit:false,alpha:true});
    try {
      const gl=view.renderer.getContext(),samples:number[]=[];
      const allocate=gl.renderbufferStorageMultisample.bind(gl);
      gl.renderbufferStorageMultisample=(...args:any[])=>{samples.push(args[1]);return allocate(...args);};
      view.scene.background=new THREE.Color(0x000000);view.grid.visible=false;
      view.camera.position.set(0,0,3);view.camera.lookAt(0,0,0);
      const geometry=new THREE.BufferGeometry();geometry.setAttribute('position',new THREE.Float32BufferAttribute([-.9,-.8,0,.8,-.6,0,.1,.9,0],3));
      const mesh=new THREE.Mesh(geometry,new THREE.MeshBasicMaterial({color:0xffffff}));view.scene.add(mesh);
      view.resize({width:128,height:128});await view.setColorCorrection({contrast:0});
      const first=view.capture(),large=view.capture({width:240,height:160});
      const image=new Image();image.src=first.dataUrl;await image.decode();
      const canvas=document.createElement('canvas');canvas.width=canvas.height=128;
      const context=canvas.getContext('2d')!;context.drawImage(image,0,0);
      const pixels=context.getImageData(0,0,128,128).data;
      let softened=0;for(let i=0;i<pixels.length;i+=4)if(pixels[i]>0&&pixels[i]<255)softened++;
      const size=view.renderer.getSize(new THREE.Vector2());
      geometry.dispose();mesh.material.dispose();
      return {samples,budget:Math.min(2,view.renderer.capabilities.maxSamples),softened,error:gl.getError(),large:[large.width,large.height],restored:[size.x,size.y]};
    } finally {view.dispose();container.remove();}
  });
  expect(result.samples).toContain(result.budget);
  if(result.budget>0)expect(result.softened).toBeGreaterThan(10);
  expect(result.error).toBe(0);expect(result.large).toEqual([240,160]);expect(result.restored).toEqual([128,128]);expect(errors).toEqual([]);
},120_000);

it('imports, edits, captures and clears frozen Director VFX on legacy restore', async () => {
  const page = await open();
  await page.waitForSelector('[data-vfx-library] button');
  await page.$eval('[data-vfx-library] button', (button:any) => button.click());
  const read = () => page.evaluate(async () => { const api = (window as any).__buildkitDirectorReady; await api.vfx.ready(); return { entries:api.scene.vfx, stats:api.vfx.stats() }; });
  expect((await read()).stats[0].layers).toBe(1);
  await page.$eval('[data-vfx-field=time]', (input:any) => { input.value = '1.25'; input.dispatchEvent(new Event('change',{bubbles:true})); });
  expect((await read()).entries[0].time).toBe(1.25);
  await page.$eval('[data-vfx-field=position]', (input:any) => { input.value = '1, 3, 0'; input.dispatchEvent(new Event('change',{bubbles:true})); });
  expect((await read()).entries[0].position).toEqual([1,3,0]);
  const captures = await page.evaluate(async () => { const api = window as any; const first = await api.__buildkitDirectorCapture({width:640,height:360}); const second = await api.__buildkitDirectorCapture({width:640,height:360}); return [first.dataUrl,second.dataUrl]; });
  expect(captures[0]).toBe(captures[1]);
  await page.$eval('[data-vfx-field=enabled]', (input:any) => input.click());
  const without = await page.evaluate(async () => (await (window as any).__buildkitDirectorCapture({width:640,height:360})).dataUrl);
  expect(without).not.toBe(captures[0]);
  expect((await read()).stats).toEqual([]);
  await page.$eval('[data-vfx-field=enabled]', (input:any) => input.click());
  await page.$eval('#capture', (button:any) => button.click());
  await page.waitForFunction(() => document.querySelector('#status')?.textContent?.includes('Shot saved'));
  expect(saved.vfx[0].time).toBe(1.25);
  await setScene(page);
  expect((await read()).entries).toEqual([]);
  expect((await read()).stats).toEqual([]);
  expect(errors).toEqual([]);
  expect(await page.evaluate(async () => {
    const { viewport: view } = (window as any).__buildkitDirectorReady;
    await view.ready();
    const frames = async (count: number) => { for(let i=0;i<count;i++) await new Promise(requestAnimationFrame); };
    await frames(4);
    let renders=0; const original=view.render;
    view.render=(...args:any[])=>{renders++;return original(...args);};
    try { await frames(12); const idle=renders; view.invalidate(); await frames(2); return {idle,updated:renders>idle}; }
    finally { view.render=original; }
  })).toEqual({idle:0,updated:true});
}, 60_000);

async function setScene(page: Page, scene = fixture) {
  await page.evaluate(async (nextScene) => { await (window as any).__buildkitDirectorSetScene(nextScene); }, scene);
}
async function input(page: Page, selector: string, value: string) {
  await page.$eval(selector, (node, value) => { (node as HTMLInputElement).value = value; node.dispatchEvent(new Event("input", { bubbles: true })); }, value);
}
async function selectDockTab(page: Page, label: string) {
  await page.$$eval("button.dock-tab", (buttons, wanted) => {
    const button = buttons.find((node) => node.textContent?.toLowerCase().includes(String(wanted).toLowerCase())) as HTMLButtonElement | undefined;
    if (!button) throw new Error(`Dock tab not found: ${wanted}`);
    button.click();
  }, label);
}

describe("Director browser integration", () => {
  it('captures terrain into the shared viewport and clears it when restoring a legacy scene', { tags: ["director-capture"], timeout: 150_000 }, async () => {
    const page = await open();
    try {
      await setScene(page);
      await selectDockTab(page, 'Library'); await page.click('#library-tab-props');
      await page.click('#library-props > details.panel-section > summary');
      await page.click('#terrain-capture');
      await page.waitForFunction(() => (window as any).__buildkitDirectorReady.scene.terrain?.cells.length === 1);
      expect(await page.evaluate(() => {
        const state = (window as any).__buildkitDirectorReady;
        return { terrain:state.scene.terrain, meshes:state.viewport.scene.getObjectByName('Director terrain').children[0].children.length };
      })).toEqual({ terrain:terrainFixture, meshes:1 });
      const snapshot = await page.evaluate(() => (window as any).__buildkitDirectorSources.getScene());
      expect(directorSceneSchema.parse(snapshot).terrain).toEqual(terrainFixture);
      await setScene(page);
      expect(await page.evaluate(() => (window as any).__buildkitDirectorReady.viewport.scene.getObjectByName('Director terrain').children.length)).toBe(0);
      expect(await page.$eval('#terrain-remove', node => (node as HTMLButtonElement).disabled)).toBe(true);
      expect(errors).toEqual([]);
    } finally { await page.close(); }
  });
  it('splits prop sources into accessible AI and User tabs without Studio capture or a preset dropdown', async () => {
    const page = await open();
    try {
      await setScene(page);
      await selectDockTab(page, 'Library'); await page.click('#library-tab-props');
      await page.waitForSelector('#ai-presets button');
      expect(await page.$$('#studio-tools, #prop-library, #add-library-prop')).toHaveLength(0);
      expect(await page.$$eval('#ai-presets .bk-library-title', nodes => nodes.map(node => node.textContent))).toEqual(['Generator crate','AI crate']);
      expect(await page.$$eval('#user-presets .bk-library-title', nodes => nodes.map(node => node.textContent))).toEqual(['User crate']);
      await page.click('#ai-presets button[aria-label="Add AI crate"]');
      expect(await page.evaluate(() => (window as any).__buildkitDirectorReady.scene.props[0].presetId)).toBe('ai.json');
      await page.focus('#library-tab-ai'); await page.keyboard.press('ArrowRight');
      expect(await page.$eval('#library-tab-user', node => node.getAttribute('aria-selected'))).toBe('true');
      expect(await page.$eval('#library-ai', node => (node as HTMLElement).hidden)).toBe(true);
      await page.click('#user-presets button[aria-label="Add User crate"]');
      expect(await page.evaluate(() => (window as any).__buildkitDirectorReady.scene.props.map((prop: any) => prop.name))).toEqual(['AI crate','User crate']);
      expect(await page.evaluate(() => (window as any).__buildkitDirectorReady.root.children.every((group:any) => group.children.every((mesh:any) => mesh.receiveShadow)))).toBe(true);
      await page.click('#refresh-library');
      await page.waitForFunction(() => document.querySelectorAll('#user-presets button[aria-label="Add User crate"]').length === 1);
      expect(errors).toEqual([]);
    } finally { await page.close(); }
  }, 150_000);
  it('opens shot thumbnails in a large modal, preserves the scene, and dismisses outside the photo or with Escape', { tags: ["director-capture"], timeout: 150_000 }, async () => {
    const page = await open();
    try {
      await setScene(page); await page.click('#capture');
      await page.waitForSelector('[data-preview-shot="fixture-shot"]'); await selectDockTab(page, 'Shots');
      for (const width of [1280,420]) {
        await page.setViewport({ width, height:900 });
        await page.click('[data-preview-shot="fixture-shot"]');
        await page.waitForFunction(() => (document.querySelector('#shot-preview-image') as HTMLImageElement).naturalWidth > 0);
        const layout = await page.$eval('#shot-preview', node => {
          const rect = node.getBoundingClientRect(), style = getComputedStyle(node, '::backdrop');
          return { open:(node as HTMLDialogElement).open, x:rect.x, y:rect.y, width:rect.width, height:rect.height, blur:style.backdropFilter, background:style.backgroundColor };
        });
        expect(layout.open).toBe(true); expect(layout.width).toBeGreaterThan(width * .5);
        expect(Math.abs(layout.x + layout.width/2 - width/2)).toBeLessThan(2);
        expect(Math.abs(layout.y + layout.height/2 - 450)).toBeLessThan(2);
        expect(layout.blur).toBe('blur(7px)'); expect(layout.background).toBe('rgba(0, 0, 0, 0.72)');
        await page.mouse.click(width/2,450);
        expect(await page.$eval('#shot-preview', node => (node as HTMLDialogElement).open)).toBe(true);
        await page.mouse.click(5,450);
        expect(await page.$eval('#shot-preview', node => (node as HTMLDialogElement).open)).toBe(false);
        expect(await page.evaluate(() => (document.activeElement as HTMLElement)?.dataset.previewShot)).toBe('fixture-shot');
        await page.click('[data-preview-shot="fixture-shot"]'); await page.keyboard.press('Escape');
        await page.waitForFunction(() => !(document.querySelector('#shot-preview') as HTMLDialogElement).open);
      }
      expect(await page.evaluate(() => (window as any).__buildkitDirectorReady.scene.props)).toEqual([]);
      expect(errors).toEqual([]);
    } finally { saved = undefined; await page.close(); }
  });
  it('undoes and redoes grouped lighting, camera and prop edits, supports history jumps, and preserves text undo', async () => {
    const page = await open();
    // Report the stalled browser step before the overall test deadline hides it.
    page.setDefaultTimeout(5_000);
    try {
      const ops = [{ action:'build', args:{ kind:'prop', center:[0,0,0], parts:[{shape:'box',pos:[0,0,0],size:[2,2,2],color:[122,162,216]}] } }];
      await setScene(page, { ...fixture, props:[{ source:'library', name:'History crate', position:[0,0,0], rotation:[0,0,0], scale:1, ops }] } as any);
      await page.evaluate(() => document.dispatchEvent(new Event('change')));
      const original = await page.evaluate(() => structuredClone((window as any).__buildkitDirectorReady.scene));
      const start = await page.evaluate(() => (window as any).__buildkitDirectorReady.history().index);
      await page.$eval('#exposure', node => node.dispatchEvent(new PointerEvent('pointerdown', { bubbles:true })));
      await input(page, '#exposure', '1.4');
      await new Promise(resolve => setTimeout(resolve, 450));
      await input(page, '#exposure', '1.8');
      expect(await page.evaluate(() => (window as any).__buildkitDirectorReady.history().index)).toBe(start);
      await page.evaluate(() => document.dispatchEvent(new PointerEvent('pointerup', { bubbles:true })));
      await page.waitForFunction(index => (window as any).__buildkitDirectorReady.history().index === index + 1, {}, start);
      const shortcut = async (key: string, shift = false) => {
        await page.focus('#director-viewport canvas'); await page.keyboard.down('Control');
        if (shift) await page.keyboard.down('Shift'); await page.keyboard.press(key);
        if (shift) await page.keyboard.up('Shift'); await page.keyboard.up('Control');
      };
      await shortcut('z');
      await page.waitForFunction(value => (window as any).__buildkitDirectorReady.scene.lighting.exposure === value && !(document.querySelector('#director-redo') as HTMLButtonElement).disabled, {}, original.lighting.exposure);
      await shortcut('z', true);
      await page.waitForFunction(() => (window as any).__buildkitDirectorReady.scene.lighting.exposure === 1.8 && !(document.querySelector('#director-undo') as HTMLButtonElement).disabled);
      const textIndex = await page.evaluate(() => (window as any).__buildkitDirectorReady.history().index);
      await selectDockTab(page, 'Library');
      await page.focus('#cast-name'); await page.keyboard.type('Draft'); await page.keyboard.down('Control'); await page.keyboard.press('z'); await page.keyboard.up('Control');
      expect(await page.evaluate(() => (window as any).__buildkitDirectorReady.history().index)).toBe(textIndex);
      await input(page, '#fov', '70'); await page.evaluate(() => document.dispatchEvent(new Event('change')));
      await shortcut('z');
      await page.waitForFunction(fov => (window as any).__buildkitDirectorReady.camera.fov === fov && !(document.querySelector('#director-redo') as HTMLButtonElement).disabled, {}, original.camera.fov);
      await shortcut('y'); await page.waitForFunction(() => (window as any).__buildkitDirectorReady.camera.fov === 70 && !(document.querySelector('#director-undo') as HTMLButtonElement).disabled);
      await page.$eval('#explorer button[aria-label="Remove History crate"]', node => (node as HTMLButtonElement).click());
      await shortcut('z'); await page.waitForFunction(() => (window as any).__buildkitDirectorReady.scene.props.length === 1 && !(document.querySelector('#director-redo') as HTMLButtonElement).disabled);
      await selectDockTab(page, 'History'); await page.click('#director-redo');
      await page.waitForFunction(() => (window as any).__buildkitDirectorReady.scene.props.length === 0 && !(document.querySelector('#director-undo') as HTMLButtonElement).disabled);
      await page.click(`[data-history-index="${start}"]`);
      await page.waitForFunction(() => (window as any).__buildkitDirectorReady.scene.props.length === 1 && !(document.querySelector('#director-redo') as HTMLButtonElement).disabled);
      await input(page, '#exposure', '2'); await page.evaluate(() => document.dispatchEvent(new Event('change')));
      expect(await page.evaluate(() => (window as any).__buildkitDirectorReady.history().canRedo)).toBe(false);
      expect(errors).toEqual([]);
    } finally { await page.close(); }
  }, 150_000);
  it("omits the top transform buttons while retaining keyboard shortcut guidance", async () => {
    const page = await open();
    try {
      expect(await page.$$("#toolbar [data-transform-mode]")).toHaveLength(0);
      expect(await page.$eval("#camera-help", node => node.textContent)).toContain("F Move");
      expect(errors).toEqual([]);
    } finally { await page.close(); }
  }, 150_000);
  it("captures unconfigured image and skybox modes with the selected solid color and reports the fallback", { tags: ["director-capture"], timeout: 150_000 }, async () => {
    const page = await open(true);
    try {
      const result = await page.evaluate(async fixture => {
        const scene = { ...fixture, cast: [], props: [], lighting: { ...fixture.lighting, background: '315274', backgroundMode: 'solid' } };
        await (window as any).__buildkitDirectorSetScene(scene);
        const solid = await (window as any).__buildkitDirectorCapture({width:128,height:128});
        let uploadClicks = 0;
        document.getElementById('backdrop-upload')!.addEventListener('click', event => { event.preventDefault(); uploadClicks++; });
        const results = [];
        for (const mode of ['image','skybox']) {
          const select = document.getElementById('background-mode') as HTMLSelectElement;
          select.value = mode; select.dispatchEvent(new Event('change'));
          const capture = await (window as any).__buildkitDirectorCapture({width:128,height:128});
          results.push({samePixels:capture.dataUrl===solid.dataUrl, warning:capture.backgroundFallback, status:document.getElementById('backdrop-status')!.textContent});
        }
        return {results,uploadClicks};
      }, fixture);
      expect(result.uploadClicks).toBe(0);
      for (const item of result.results) { expect(item.samePixels).toBe(true); expect(item.warning).toContain('solid-color fallback'); expect(item.status).toContain('solid-color fallback'); }
    } finally { await page.close(); }
  });
  it("wraps a saved panorama around the camera instead of stretching a flat backdrop", { tags: ["director-capture"], timeout: 150_000 }, async () => {
    const page = await open();
    try {
      const result = await page.evaluate(async fixture => {
        const panorama = document.createElement("canvas"); panorama.width = 512; panorama.height = 256;
        const context = panorama.getContext("2d")!;
        context.fillStyle = "#ff0000"; context.fillRect(0, 0, 256, 256);
        context.fillStyle = "#0000ff"; context.fillRect(256, 0, 256, 256);
        const scene = { ...fixture, cast: [], camera: { position: [0, 0, 0], target: [0, 0, -1], fov: 45, aspect: "1:1" }, lighting: { ...fixture.lighting, backgroundMode: "skybox", backdrop: panorama.toDataURL() } };
        const capturePixel = async () => {
          const capture = await (window as any).__buildkitDirectorCapture({ width: 128, height: 128 });
          const image = new Image(); image.src = capture.dataUrl; await image.decode();
          const canvas = document.createElement("canvas"); canvas.width = canvas.height = 128;
          const ctx = canvas.getContext("2d")!; ctx.drawImage(image, 0, 0); return [...ctx.getImageData(64, 64, 1, 1).data];
        };
        await (window as any).__buildkitDirectorSetScene(scene);
        const forward = await capturePixel();
        scene.camera.target = [0, 0, 1]; await (window as any).__buildkitDirectorSetScene(scene);
        const backward = await capturePixel();
        return { forward, backward, scene: (window as any).__buildkitDirectorSources.getScene(), mode: (document.getElementById("background-mode") as HTMLSelectElement).value };
      }, fixture);
      expect(result.mode).toBe("skybox");
      expect(Math.abs(result.forward[0] - result.backward[0])).toBeGreaterThan(150);
      expect(Math.abs(result.forward[2] - result.backward[2])).toBeGreaterThan(150);
      directorSceneSchema.parse(result.scene);
      await page.click("#capture");
      await page.waitForFunction(() => Boolean(document.querySelector('[data-restore-shot="fixture-shot"]')));
      expect(saved.lighting.backgroundMode).toBe("skybox");
      expect(saved.lighting.backdrop).toBe(result.scene.lighting.backdrop);
      await setScene(page);
      await page.$eval('[data-restore-shot="fixture-shot"]', (button: any) => button.click());
      await page.waitForFunction(() => (window as any).__buildkitDirectorReady.scene.lighting.backgroundMode === "skybox");
      expect(errors).toEqual([]);
    } finally { saved = undefined; await page.close(); }
  });

  it("uses Stage-style gizmos, commits drags, and excludes editor visuals from captures", { tags: ["director-capture"], timeout: 150_000 }, async () => {
    const page = await open();
    try {
      const scene = directorSceneSchema.parse({ ...fixture, camera: { ...fixture.camera, position: [8, 6, 12], target: [0, 1, 0] }, props: [{ source: "library", name: "Crate", position: [0, 1, 0], rotation: [0, 0, 0], scale: 1, size: [2, 2, 2], colour: "7aa2d8", ops: [{ action: "build", args: { kind: "prop", center: [0, 0, 0], parts: [{ shape: "box", pos: [0, 0, 0], size: [2, 2, 2], color: [122, 162, 216] }] } }] }] });
      await setScene(page, scene as any);
      const orbitBefore = await page.evaluate(() => {
        const { camera, controls } = (window as any).__buildkitDirectorReady;
        return { target: controls.target.toArray(), position: camera.position.toArray(), radius: camera.position.distanceTo(controls.target) };
      });
      const viewport = await (await page.$("#director-viewport canvas"))!.boundingBox();
      await page.mouse.move(viewport!.x + viewport!.width / 2, viewport!.y + viewport!.height / 2);
      await page.mouse.down({ button: "right" }); await page.mouse.move(viewport!.x + viewport!.width / 2 + 40, viewport!.y + viewport!.height / 2 + 15, { steps: 4 }); await page.mouse.up({ button: "right" });
      const orbitAfter = await page.evaluate(() => {
        const { camera, controls } = (window as any).__buildkitDirectorReady;
        return { target: controls.target.toArray(), position: camera.position.toArray(), radius: camera.position.distanceTo(controls.target) };
      });
      expect(orbitAfter.target).toEqual(orbitBefore.target);
      expect(orbitAfter.position).not.toEqual(orbitBefore.position);
      expect(orbitAfter.radius).toBeCloseTo(orbitBefore.radius, 8);
      await page.$eval('#explorer button[aria-label="Select Crate"]', node => (node as HTMLButtonElement).click());
      expect(await page.evaluate(() => {
        const { editing, controls, root } = (window as any).__buildkitDirectorReady;
        return { attached: editing.object === root.children[0], outline: editing.outline.visible, color: editing.outline.material.color.getHex(), orbit: controls.enabled };
      })).toEqual({ attached: true, outline: true, color: 0x3d9bff, orbit: true });
      for (const [mode, axis, key] of [["translate", "X", "f"], ["rotate", "Y", "r"], ["scale", "X", "g"]]) {
        await page.focus("#director-viewport canvas"); await page.keyboard.press(key);
        await page.waitForFunction(mode => (window as any).__buildkitDirectorReady.editing.transform.mode === mode, {}, mode);
        // Sample the actual visible handle geometry; use native pointer events to drag it.
        const points = await page.evaluate(({ mode, axis }) => {
          const { editing, camera } = (window as any).__buildkitDirectorReady;
          const gizmo = editing.helper.children.find((child: any) => child.isTransformControlsGizmo);
          editing.helper.updateMatrixWorld(true);
          const box = document.querySelector("#director-viewport canvas")!.getBoundingClientRect();
          const result: { x: number; y: number }[] = [];
          for (const handle of gizmo.gizmo[mode].children) {
            if (handle.name !== axis || !handle.visible || !handle.geometry) continue;
            const positions = handle.geometry.attributes.position;
            for (let index = 0; index < positions.count; index += Math.max(1, Math.floor(positions.count / 24))) {
              const point = camera.position.clone().fromBufferAttribute(positions, index).applyMatrix4(handle.matrixWorld).project(camera);
              result.push({ x: box.x + (point.x + 1) * box.width / 2, y: box.y + (1 - point.y) * box.height / 2 });
            }
          }
          return result;
        }, { mode, axis });
        let start: { x: number; y: number } | undefined;
        for (const point of points) {
          await page.mouse.move(point.x, point.y);
          if (await page.evaluate(axis => (window as any).__buildkitDirectorReady.editing.transform.axis === axis, axis)) { start = point; break; }
        }
        expect(start, `${mode} ${axis} handle is pickable`).toBeDefined();
        const before = await page.evaluate(() => structuredClone((window as any).__buildkitDirectorReady.scene.props[0]));
        await page.mouse.down();
        expect(await page.evaluate(() => (window as any).__buildkitDirectorReady.controls.enabled)).toBe(false);
        await page.mouse.move(start!.x + 45, start!.y - 30, { steps: 8 });
        await page.mouse.up();
        await page.waitForFunction(() => (window as any).__buildkitDirectorReady.controls.enabled);
        const after = await page.evaluate(() => structuredClone((window as any).__buildkitDirectorReady.scene.props[0]));
        const field = mode === "translate" ? "position" : mode === "rotate" ? "rotation" : "scale";
        expect(after[field], `${mode} writes shot state`).not.toEqual(before[field]);
        directorSceneSchema.parse(await page.evaluate(() => (window as any).__buildkitDirectorSources.getScene()));
      }
      const capture = await page.evaluate(async () => {
        const api = (window as any).__buildkitDirectorReady;
        const selected = await (window as any).__buildkitDirectorCapture({ width: 640, height: 360 });
        const restoredHelpers = api.editing.helper.visible && api.editing.outline.visible;
        api.editing.select(null);
        const plain = await (window as any).__buildkitDirectorCapture({ width: 640, height: 360 });
        return { identical: selected.dataUrl === plain.dataUrl, restoredHelpers };
      });
      expect(capture).toEqual({ identical: true, restoredHelpers: true });
      await page.goto("about:blank");
      expect(errors).toEqual([]);
    } finally { await page.close(); }
  });

  it("owns its canvas, applies camera changes, saves/restores them and separates grid from ground", async () => {
    const page = await open();
    try {
      await setScene(page);
      await page.waitForFunction(() => (window as any).__buildkitDirectorReady.scene.cast.length === 0);
      expect(await page.$$("#director-viewport canvas")).toHaveLength(1);
      await input(page, "#fov", "72");
      expect(await page.evaluate(() => (window as any).__buildkitDirectorReady.camera.fov)).toBe(72);
      const canvas = await page.$("#director-viewport canvas"); const box = await canvas!.boundingBox();
      await page.mouse.click(box!.x + box!.width / 2, box!.y + box!.height / 2);
      const before = await page.evaluate(() => (window as any).__buildkitDirectorReady.camera.position.toArray());
      await page.keyboard.down("w");
      try {
        await page.waitForFunction(position => (window as any).__buildkitDirectorReady.camera.position.toArray().some((value: number, axis: number) => value !== position[axis]), { timeout: 5_000 }, before);
      } finally { await page.keyboard.up("w"); }
      const after = await page.evaluate(() => (window as any).__buildkitDirectorReady.camera.position.toArray());
      expect(after).not.toEqual(before);
      expect(await page.evaluate(() => {
        const ready = (window as any).__buildkitDirectorReady;
        return { grid: ready.grid.visible, hasGround: Object.prototype.hasOwnProperty.call(ready, "ground") };
      })).toEqual({ grid: false, hasGround: false });
      await selectDockTab(page, "Lighting");
      await page.$eval("#grid", node => (node as HTMLInputElement).click());
      expect(await page.evaluate(() => (window as any).__buildkitDirectorReady.grid.visible)).toBe(true);
      const ui = await page.evaluate(() => ({
        cameraPanels: document.querySelectorAll("#camera").length,
        libraryPanels: document.querySelectorAll("#library").length,
        libraryTabs: document.querySelectorAll(".library-tab").length,
        propLibraryControls: document.querySelectorAll("#prop-library").length,
        panelIds: [...document.querySelectorAll<HTMLInputElement>("#panel-menu-list input[data-panel]")].map((node) => node.dataset.panel),
      }));
      expect(ui.cameraPanels).toBe(0);
      expect(ui.libraryPanels).toBe(1);
      expect(ui.libraryTabs).toBe(4);
      expect(ui.propLibraryControls).toBe(0);
      expect(ui.panelIds).toEqual(["explorer", "library", "inspector", "lighting", "shots", "history"]);
      for (const width of [1280, 420]) {
        await page.setViewport({ width, height: 900 });
        const rows = await page.$eval("#panel-menu-list", el => {
          const menu = el.closest("details")!; menu.open = true;
          const rects = [...el.querySelectorAll("label")].map(label => { const r = label.getBoundingClientRect(); return { top: r.top, bottom: r.bottom, left: r.left, right: r.right }; });
          menu.open = false; return rects;
        });
        expect(rows).toHaveLength(6);
        rows.forEach((rect, index) => {
          expect(rect.left).toBeGreaterThanOrEqual(0); expect(rect.right).toBeLessThanOrEqual(width);
          expect(rect.bottom - rect.top).toBeGreaterThan(15);
          if (index) expect(rect.top).toBeGreaterThanOrEqual(rows[index - 1].bottom);
        });
      }
      await page.setViewport({ width: 1280, height: 900 });
      await selectDockTab(page, "Lighting");
      const wheelCanvas = await page.$("#director-viewport canvas"); const wheelBox = await wheelCanvas!.boundingBox();
      await page.mouse.move(wheelBox!.x + wheelBox!.width / 2, wheelBox!.y + wheelBox!.height / 2);
      const forwardBefore = await page.evaluate(() => {
        const api = (window as any).__buildkitDirectorReady; const direction = api.camera.position.clone();
        api.camera.getWorldDirection(direction); return { position: api.camera.position.toArray(), direction: direction.toArray() };
      });
      await page.mouse.wheel({ deltaY: -120 });
      await page.waitForFunction(position => (window as any).__buildkitDirectorReady.camera.position.toArray().some((value: number, axis: number) => value !== position[axis]), { timeout: 5_000 }, forwardBefore.position);
      const forwardAfter = await page.evaluate(() => (window as any).__buildkitDirectorReady.camera.position.toArray());
      const moved = forwardAfter.map((value: number, axis: number) => value - forwardBefore.position[axis]);
      const forwardDot = moved.reduce((sum: number, value: number, axis: number) => sum + value * forwardBefore.direction[axis], 0);
      expect(forwardDot).toBeGreaterThan(0);
      await page.click("#capture");
      await page.waitForFunction(() => Boolean(document.querySelector("[data-restore-shot]")));
      expect(saved.camera.fov).toBe(72); saved.camera.position.forEach((value: number, axis: number) => expect(value).toBeCloseTo(forwardAfter[axis], 10)); expect(saved.lighting.grid).toBe(true);
      await input(page, "#fov", "30");
      await page.$eval("[data-restore-shot]", node => (node as HTMLButtonElement).click());
      await page.waitForFunction(() => (window as any).__buildkitDirectorReady.camera.fov === 72);
      const restored = await page.evaluate(() => (window as any).__buildkitDirectorReady.camera.position.toArray());
      restored.forEach((value: number, axis: number) => expect(value).toBeCloseTo(forwardAfter[axis], 10));
      await page.setViewport({ width: 420, height: 760 });
      const layout = await page.evaluate(() => { const box = document.querySelector("#director-viewport canvas")!.getBoundingClientRect(); return { left: box.left, right: box.right, top: box.top, bottom: box.bottom, overflow: document.documentElement.scrollWidth }; });
      expect(layout.left).toBeGreaterThanOrEqual(0); expect(layout.right).toBeLessThanOrEqual(421); expect(layout.top).toBeGreaterThanOrEqual(0); expect(layout.bottom).toBeLessThanOrEqual(761); expect(layout.overflow).toBeLessThanOrEqual(421);
    } finally { await page.close(); }
  }, 150_000);

  it("keeps a scene set before delayed defaults resolve", async () => {
    holdDefaults = true;
    const page = await open();
    try {
      const guardedScene = { ...fixture, props: [{ source: "library", name: "Guarded prop", position: [3, 1, 0], rotation: [0, 0, 0], scale: 1, size: [2, 2, 2], colour: "4aa3ff" }] };
      await setScene(page, guardedScene);
      expect(await page.evaluate(() => (window as any).__buildkitDirectorReady.scene.props[0].name)).toBe("Guarded prop");
      holdDefaults = false;
      releaseDefaults?.(); releaseDefaults = null;
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(await page.evaluate(() => (window as any).__buildkitDirectorReady.scene.props[0].name)).toBe("Guarded prop");
    } finally {
      holdDefaults = false;
      releaseDefaults?.(); releaseDefaults = null;
      await page.close();
    }
  }, 150_000);

  it("uploads an image backdrop, renders it through the actual capture path, and saves/restores it", { tags: ["director-capture"], timeout: 150_000 }, async () => {
    saved = undefined;
    const page = await open();
    try {
      await setScene(page);
      const controls = await page.evaluate(() => ({
        panelIds: [...document.querySelectorAll<HTMLInputElement>("#panel-menu-list input[data-panel]")].map((node) => node.dataset.panel),
        backgroundModes: [...(document.querySelector("#background-mode") as HTMLSelectElement).options].map((option) => option.value),
        hasUpload: Boolean(document.querySelector("#backdrop-upload")),
        hasGradientTop: Boolean(document.querySelector("#gradient-top")),
        hasExposure: Boolean(document.querySelector("#exposure")),
      }));
      expect(controls.panelIds).toEqual(["explorer", "library", "inspector", "lighting", "shots", "history"]);
      expect(controls.backgroundModes).toEqual(["solid", "gradient", "image", "transparent", "skybox"]);
      expect(controls.hasUpload).toBe(true);
      expect(controls.hasGradientTop).toBe(true);
      expect(controls.hasExposure).toBe(true);

      await page.evaluate(async () => {
        const canvas = document.createElement("canvas"); canvas.width = 4; canvas.height = 4;
        const context = canvas.getContext("2d")!; context.fillStyle = "#ff00ff"; context.fillRect(0, 0, 4, 4);
        const blob = await new Promise<Blob>((resolve) => canvas.toBlob((value) => resolve(value!), "image/png"));
        const input = document.querySelector("#backdrop-upload") as HTMLInputElement;
        const transfer = new DataTransfer(); transfer.items.add(new File([blob], "proof-backdrop.png", { type: "image/png" }));
        input.files = transfer.files; input.dispatchEvent(new Event("change", { bubbles: true }));
      });
      await page.select("#background-mode", "image");
      await page.waitForFunction(() => {
        const lighting = (window as any).__buildkitDirectorReady.scene.lighting;
        return lighting.backgroundMode === "image" && typeof lighting.backdrop === "string" && lighting.backdrop.startsWith("data:image/");
      });
      await input(page, "#exposure", "1.35");
      await page.waitForFunction(() => Math.abs((window as any).__buildkitDirectorReady.scene.lighting.exposure - 1.35) < 0.001);

      const capture = await page.evaluate(async () => {
        const api = window as any;
        const result = await api.__buildkitDirectorCapture({ width: 320, height: 180 });
        const image = new Image(); image.src = result.dataUrl; await image.decode();
        const canvas = document.createElement("canvas"); canvas.width = result.width; canvas.height = result.height;
        const context = canvas.getContext("2d")!; context.drawImage(image, 0, 0);
        const pixel = context.getImageData(Math.floor(result.width / 2), Math.floor(result.height / 2), 1, 1).data;
        return { width: result.width, height: result.height, pixel: [...pixel], dataUrl: result.dataUrl };
      });
      expect(capture.width).toBe(320); expect(capture.height).toBe(180);
      expect(capture.pixel[0]).toBeGreaterThan(180); expect(capture.pixel[1]).toBeLessThan(100); expect(capture.pixel[2]).toBeGreaterThan(180); expect(capture.pixel[3]).toBeGreaterThan(200);

      await page.click("#capture");
      await page.waitForFunction(() => Boolean(document.querySelector("[data-restore-shot]")));
      expect(saved.lighting.backgroundMode).toBe("image");
      expect(saved.lighting.backdrop).toMatch(/^data:image\//);
      expect(saved.lighting.exposure).toBeCloseTo(1.35, 3);

      await page.select("#background-mode", "solid");
      await input(page, "#exposure", "0.5");
      await page.$eval("[data-restore-shot]", node => (node as HTMLButtonElement).click());
      await page.waitForFunction(() => {
        const lighting = (window as any).__buildkitDirectorReady.scene.lighting;
        return lighting.backgroundMode === "image" && Math.abs(lighting.exposure - 1.35) < 0.001;
      });
      const restored = await page.evaluate(() => (window as any).__buildkitDirectorReady.scene.lighting);
      expect(restored.backdrop).toMatch(/^data:image\//);
    } finally { await page.close(); }
  });

  it("keeps the latest backdrop when an earlier image decode resolves last", async () => {
    const page = await open();
    try {
      await setScene(page);
      const uploads = await page.evaluate(async () => {
        const original = (window as any).createImageBitmap.bind(window);
        let calls = 0;
        let releaseFirst: (() => void) | null = null;
        let firstStarted!: () => void;
        const firstReady = new Promise<void>((resolve) => { firstStarted = resolve; });
        (window as any).__releaseDirectorFirstBackdrop = () => { releaseFirst?.(); };
        (window as any).createImageBitmap = async (source: Blob) => {
          const bitmap = await original(source);
          calls++;
          if (calls === 1) {
            firstStarted();
            await new Promise<void>((resolve) => { releaseFirst = resolve; });
          }
          return bitmap;
        };
        const makeFile = async (colour: string, name: string) => {
          const canvas = document.createElement("canvas"); canvas.width = 4; canvas.height = 4;
          const context = canvas.getContext("2d")!; context.fillStyle = colour; context.fillRect(0, 0, 4, 4);
          const data = canvas.toDataURL("image/png");
          const blob = await new Promise<Blob>((resolve) => canvas.toBlob((value) => resolve(value!), "image/png"));
          return { data, file: new File([blob], name, { type: "image/png" }) };
        };
        const first = await makeFile("#ff0000", "first.png");
        const second = await makeFile("#0000ff", "second.png");
        const input = document.querySelector("#backdrop-upload") as HTMLInputElement;
        const dispatch = (file: File) => { const transfer = new DataTransfer(); transfer.items.add(file); input.files = transfer.files; input.dispatchEvent(new Event("change", { bubbles: true })); };
        dispatch(first.file);
        await firstReady;
        dispatch(second.file);
        return { first: first.data, second: second.data };
      });
      await page.waitForFunction(expected => (window as any).__buildkitDirectorReady.scene.lighting.backdrop === expected, {}, uploads.second);
      const uploadState = await page.evaluate(() => ({ backdrop: (window as any).__buildkitDirectorReady.scene.lighting.backdrop, status: document.querySelector("#backdrop-status")?.textContent }));
      expect(uploadState.backdrop).toBe(uploads.second);
      const latest = uploadState.backdrop;
      expect(latest).toBe(uploads.second);
      await page.evaluate(() => (window as any).__releaseDirectorFirstBackdrop());
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(await page.evaluate(() => (window as any).__buildkitDirectorReady.scene.lighting.backdrop)).toBe(uploads.second);
    } finally { await page.close(); }
  }, 150_000);

  it("selects a prop from Explorer, edits its inspector fields, frames it, and deletes it", async () => {
      const page = await open();
    try {
      const propScene = await page.evaluate(async (scene) => {
        return { ...scene, cast: [], props: [{ source: "library", name: "Blue crate", ops: [{ action: "build", args: { kind: "prop", name: "Blue crate", center: [0, 0, 0], parts: [{ shape: "box", pos: [0, 1, 0], size: [2, 2, 2], color: [30, 60, 90] }] } }], position: [0, 1, 0], rotation: [0, 0, 0], scale: 1, size: [2, 2, 2], colour: "1e3c5a" }] };
      }, fixture);
      await page.evaluate(async (scene) => { await (window as any).__buildkitDirectorSetScene(scene); }, propScene);
      await page.waitForFunction(() => (window as any).__buildkitDirectorReady.scene.props.length === 1);
      await page.waitForSelector('#explorer button[aria-label="Select Blue crate"]');
      await page.click('#explorer button[aria-label="Select Blue crate"]');
      await selectDockTab(page, "Pose");
      await page.waitForSelector('#inspector input[aria-label="Name"]');
      await page.waitForSelector('#inspector input[aria-label="Position X"]');
      await page.waitForSelector('#inspector button[aria-label="Frame selected object in camera"]');

      const commit = async (selector: string, value: string) => page.$eval(selector, (node, next) => {
        const input = node as HTMLInputElement; input.value = String(next); input.dispatchEvent(new Event("input", { bubbles: true })); input.dispatchEvent(new Event("change", { bubbles: true }));
      }, value);
      await commit('#inspector input[aria-label="Name"]', "Framed crate");
      await page.waitForFunction(() => (window as any).__buildkitDirectorReady.scene.props[0].name === "Framed crate");
      await commit('#inspector input[aria-label="Position X"]', "4");
      await page.waitForFunction(() => (window as any).__buildkitDirectorReady.scene.props[0].position[0] === 4);
      await page.$eval('#inspector input[aria-label="Colour"]', (node) => {
        const input = node as HTMLInputElement; input.value = "#ff0000"; input.dispatchEvent(new Event("change", { bubbles: true }));
      });
      await page.waitForFunction(() => {
        const api = (window as any).__buildkitDirectorReady;
        const part = api.scene.props[0].ops[0].args.parts[0];
        const mesh = api.root.children[0]?.children.find((node: any) => node.isMesh);
        return JSON.stringify(part.color) === JSON.stringify([255, 0, 0]) && mesh?.material?.color?.getHexString?.() === "ff0000";
      });

      const beforeFrame = await page.evaluate(() => {
        const api = (window as any).__buildkitDirectorReady;
        return { camera: api.camera.position.toArray(), scene: [...api.scene.camera.position] };
      });
      await page.$eval('#inspector button[aria-label="Frame selected object in camera"]', (node) => (node as HTMLButtonElement).click());
      const afterFrame = await page.evaluate(() => {
        const api = (window as any).__buildkitDirectorReady;
        return { camera: api.camera.position.toArray(), scene: [...api.scene.camera.position] };
      });
      expect(afterFrame.camera).not.toEqual(beforeFrame.camera);
      expect(afterFrame.scene).not.toEqual(beforeFrame.scene);

      await page.click('#explorer button[aria-label="Remove Framed crate"]');
      await page.waitForFunction(() => (window as any).__buildkitDirectorReady.scene.props.length === 0);
      expect(await page.$('#explorer button[aria-label="Select Framed crate"]')).toBeNull();
      expect(await page.$('#inspector input[aria-label="Name"]')).toBeNull();
    } finally { await page.close(); }
  }, 150_000);

  it("renders an image prop through the renderer and returns a pixel-bearing PNG", { tags: ["director-capture"], timeout: 150_000 }, async () => {
    const page = await open(true);
    try {
      const result = await page.evaluate(async (fixture) => {
        const api = window as any;
        const canvas = document.createElement("canvas"); canvas.width = 32; canvas.height = 32;
        const context = canvas.getContext("2d")!; context.fillStyle = "#ff0000"; context.fillRect(0, 0, 32, 32); const data = canvas.toDataURL();
        await api.__buildkitDirectorSetScene({ ...fixture, camera: { position: [0, 2, 12], target: [0, 1, 0], fov: 45, aspect: "16:9" }, cast: [], props: [{ source: "asset", assetId: 1, image: data, position: [0, 1, 0], rotation: [0, 0, 0], scale: 1, size: [4, 4, 2] }] });
        const capture = await api.__buildkitDirectorCapture({ width: 640, height: 360 });
        const root = api.__buildkitDirectorReady.root, prop = root.children.find((node: any) => node.name === "Asset 1");
        const image = new Image(); image.src = capture.dataUrl; await image.decode();
        const output = document.createElement("canvas"); output.width = capture.width; output.height = capture.height;
        const outputContext = output.getContext("2d")!; outputContext.drawImage(image, 0, 0);
        const pixels = outputContext.getImageData(0, 0, output.width, output.height).data;
        let redPixels = 0; for (let index = 0; index < pixels.length; index += 4) if (pixels[index] > 200 && pixels[index + 1] < 80 && pixels[index + 2] < 80 && pixels[index + 3] > 200) redPixels++;
        return { parent: document.querySelector("#director-viewport")!.id, children: root.children.length, propVisible: prop.material.opacity, propTexture: Boolean(prop.material.map), canvas: [capture.width, capture.height], redPixels, libraryDisplay: getComputedStyle(document.querySelector("#library")!).display, panelsVisible: [...document.querySelectorAll(".panel")].filter((node: any) => getComputedStyle(node).display !== "none").length };
      }, fixture);
      expect(result.parent).toBe("director-viewport"); expect(result.children).toBe(1); expect(result.propVisible).toBe(1); expect(result.propTexture).toBe(true);
      expect(result.canvas).toEqual([640, 360]); expect(result.redPixels).toBeGreaterThan(100); expect(result.libraryDisplay).toBe("none"); expect(result.panelsVisible).toBe(0);
      expect(errors).toEqual([]);
    } finally { await page.close(); }
  });
});
