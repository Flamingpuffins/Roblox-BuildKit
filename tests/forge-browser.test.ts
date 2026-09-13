import { createServer } from 'node:http';
import { mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer';
import { expect, test } from 'vitest';

test('Forge preserves rotations, saves dedicated scenes and imports independent Stage / Mirror copies', async () => {
  const root = fileURLToPath(new URL('../', import.meta.url));
  const scene = { models: ['one', 'two'].map((id, i) => ({ id, name: `Model ${id}`, parts: [{ shape: 'box', pos: [i * 5, 2, 0], rot: [i * .7, .5, .3], size: [2, 3, 2], color: [200, 200, 200] }] })) };
  const entries: any[] = [], errors: string[] = [];
  const uploads: any[] = [];
  const server = createServer(async (req, res) => {
    try {
      const route = new URL(req.url!, 'http://localhost').pathname;
      res.setHeader('content-type', 'application/json');
      if (route === '/buildkit-hammer.png') {
        res.setHeader('content-type','image/png'); res.end(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==','base64')); return;
      }
      if (route === '/forge/upload') {
        if(req.method === 'GET') res.end(JSON.stringify({openCloudKeySet:true,creatorId:'123',creatorType:'group'}));
        else { let body='';for await(const chunk of req)body+=chunk;const data=JSON.parse(body);uploads.push(data);const entry=entries.find(entry=>entry.id===data.entryId);if(!entry?.image)throw Error('Missing saved image');entry.upload=entry.upload ? {status:'ready',assetId:'456'} : {status:'pending',operationPath:'operations/test-upload'};res.end(JSON.stringify({result:entry.upload})); }
        return;
      }
      if (route === '/library') { res.end(JSON.stringify({ presets: [{ name: 'Stage lamp', ops: [{ args: { center: [3,0,0], parts: [{ pos:[1,2,0], rot:[0,90,0], size:[1,3,1], color:[255,180,80] }] } }] }], sources: [{ name: 'Mirror chest', ops: [{ args: { parts: [{ pos:[0,1,0], rot:[0,0,0], size:[2,2,2], color:[180,120,40] }] } }] }] })); return; }
      if (route === '/forge/selection') { res.end(JSON.stringify({ capture: { scene } })); return; }
      if (route === '/avatar/library') { res.end('{"outfits":[]}'); return; }
      if (route === '/forge/library') {
        if (req.method === 'DELETE') { const id=new URL(req.url!,'http://localhost').searchParams.get('id');const index=entries.findIndex(entry=>entry.id===id);if(index>=0)entries.splice(index,1);res.end('{"ok":true}'); }
        else if (req.method === 'POST') { let body = ''; for await (const chunk of req) body += chunk; entries.push({...JSON.parse(body),id:crypto.randomUUID(),savedAt:new Date().toISOString()}); res.end('{"ok":true}'); }
        else res.end(JSON.stringify({ entries }));
        return;
      }
      const target = path.resolve(root, route.startsWith('/node_modules/') ? '.' + route : 'viewer/' + route.slice(1));
      if (path.relative(root, target).startsWith('..')) throw new Error('invalid path');
      let text = await readFile(target, 'utf8');
      if (route.endsWith('.html')) text = text.replace(/https:\/\/unpkg.com\/three@[^/]+\//g, '/node_modules/three/');
      res.setHeader('content-type', route.endsWith('.js') ? 'text/javascript' : route.endsWith('.css') ? 'text/css' : 'text/html');
      res.end(text);
    } catch { res.writeHead(404); res.end(); }
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const browser = await puppeteer.launch({ headless: true, args: ['--enable-unsafe-swiftshader'] });
  try {
    const page = await browser.newPage(); page.setDefaultTimeout(8000); page.on('pageerror', error => errors.push(String(error)));
    page.setDefaultNavigationTimeout(30_000);
    const pending = new Set<string>();
    page.on('request', request => pending.add(request.url()));
    page.on('requestfinished', request => pending.delete(request.url()));
    const missingTexture = (url:string) => /^\/(?:asset\/|react\/content\/|mirror\/texture\/)/.test(new URL(url).pathname);
    page.on('requestfailed', request => { pending.delete(request.url()); if(!missingTexture(request.url())) errors.push(`${request.failure()?.errorText}: ${request.url()}`); });
    await page.setRequestInterception(true);
    page.on('request', request => { void (async () => {
      if (new URL(request.url()).hostname !== 'unpkg.com') return request.continue();
      const response = await fetch(request.url());
      await request.respond({ status: response.status, contentType: 'text/javascript', headers: { 'access-control-allow-origin': '*' }, body: await response.text() });
    })().catch(async error => { errors.push(String(error)); await request.abort(); }); });
    // Texture endpoints are intentionally absent in this UI fixture; the shared renderer has a fallback.
    page.on('response', response => { if (response.status() >= 400 && !missingTexture(response.url())) errors.push(`${response.status()} ${response.url()}`); });
    // Keep real 1024px exports; a smaller live preview reduces software-GPU work on CI.
    await page.setViewport({ width: 960, height: 720 });
    await page.goto(`http://127.0.0.1:${(server.address() as any).port}/forge.html`).catch(error => { throw new Error(`${error.message}; pending: ${[...pending].join(', ')}; ${errors.join('; ')}`); });
    await page.waitForSelector('#photo-properties .panel-close').catch(error => { throw new Error(`${error.message}; ${errors.join('; ')}`); });
    await page.click('#photo-import'); await page.waitForSelector('[data-model="two"]');
    expect(await page.evaluate(async () => {
      const view = (document.querySelector('#viewport canvas') as any).buildkitViewport;
      await view.ready();
      const frames = async (count: number) => { for (let i=0;i<count;i++) await new Promise(requestAnimationFrame); };
      await frames(4);
      let renders = 0; const original = view.render;
      view.render = (...args: any[]) => { renders++; return original(...args); };
      try { await frames(12); const idle=renders; view.invalidate(); await frames(2); return {idle, updated:renders>idle}; }
      finally { view.render=original; }
    })).toEqual({idle:0,updated:true});
    expect(await page.$eval('#photo-bulk', el => (el as HTMLInputElement).checked)).toBe(false);
    await page.select('#photo-material', 'Metal');
    let result = await page.evaluate(() => (window as any).__buildkitForge.getScene());
    expect(result.models[0].parts[0].material).toBe('Metal'); expect(result.models[1]).toEqual(scene.models[1]);
    await page.click('#photo-bulk'); await page.select('#photo-material', 'Wood');
    result = await page.evaluate(() => (window as any).__buildkitForge.getScene());
    result.models.forEach((model: any, i: number) => { expect(model.parts[0].material).toBe('Wood'); expect(model.parts[0].rot).toEqual(scene.models[i].parts[0].rot); });
    await page.type('#photo-library-name', 'Wood copies'); await page.click('#photo-save');
    await page.waitForSelector('#photo-library button'); expect(entries[0].scene.models).toEqual(result.models);
    expect(entries[0].scene.settings).toMatchObject({controls:expect.any(Object),styles:[],camera:{position:expect.any(Array),target:expect.any(Array)}});
    await page.click('#photo-bulk'); await page.click('[data-model="two"]'); await page.select('#photo-material', 'Glass');
    await page.click('#photo-undo');
    expect(await page.evaluate(() => (window as any).__buildkitForge.getScene())).toEqual(result);
    page.on('dialog', dialog => void dialog.accept()); await page.click('#photo-library button');
    expect(await page.$eval('#photo-bulk', el => (el as HTMLInputElement).checked)).toBe(false);
    await mkdir(path.join(root, 'output/playwright'), { recursive: true });
    await page.click('#photo-stage-section summary');
    await page.waitForSelector('#photo-stage-library button');
    expect(await page.$$eval('#photo-stage-library button', buttons => buttons.length)).toBe(2);
    await page.type('#photo-library-search', 'lamp');
    expect(await page.$$eval('#photo-stage-library button', buttons => buttons.length)).toBe(1);
    await page.click('#photo-stage-library button');
    await page.waitForFunction(() => (window as any).__buildkitForge.getScene().models.length === 3);
    const imported = await page.evaluate(() => (window as any).__buildkitForge.getScene());
    expect(imported.models.slice(0,2)).toEqual(result.models);
    expect(imported.models[2].parts[0].pos).toEqual([4,2,0]);
    expect(imported.models[2].parts[0].rot[1]).toBeCloseTo(Math.PI/2);
    await page.select('#photo-material', 'Metal');
    expect(entries[0].scene.models).toEqual(result.models);
    await page.click('#photo-stage-library button');
    await page.waitForFunction(() => (window as any).__buildkitForge.getScene().models.length === 4);
    const copies = await page.evaluate(() => (window as any).__buildkitForge.getScene().models);
    expect(copies[3].parts[0].material).toBeUndefined();
    expect(new Set(copies.map((model: any) => model.id)).size).toBe(4);
    await page.click('#photo-focus');
    const checkCapture = () => page.evaluate(async () => {
      const view = (document.querySelector('#viewport canvas') as any).buildkitViewport;
      await view.ready();
      const capture = view.capture({width:256,height:256});
      const image = new Image(); image.src = capture.dataUrl; await image.decode();
      const canvas = document.createElement('canvas'); canvas.width=256; canvas.height=256;
      const context=canvas.getContext('2d')!; context.drawImage(image,0,0);
      const pixels=context.getImageData(0,0,256,256).data;
      let opaque=0,partial=0,border=0;
      for(let i=3;i<pixels.length;i+=4) { if(pixels[i]===255) opaque++; else if(pixels[i]>0)partial++; const p=(i-3)/4,x=p%256,y=Math.floor(p/256); if((x===0||y===0||x===255||y===255)&&pixels[i]>0)border++; }
      const groups=view.scene.children.flatMap((object: any)=>object.children).filter((object: any)=>object.userData.modelId);
      return {opaque,partial,border,visible:groups.filter((group: any)=>group.visible).length,png:capture.dataUrl};
    });
    const plain=await checkCapture();
    expect(await page.$eval('#viewport',el=>getComputedStyle(el).backgroundImage)).toContain('conic-gradient');
    expect(plain.visible).toBe(1); expect(plain.opaque).toBeGreaterThan(1000); expect(plain.opaque).toBeLessThan(60000); expect(plain.border).toBe(0);
    await page.click('#photo-effects summary');
    await page.$eval('#photo-contrast',el=>{(el as HTMLInputElement).value='0.25';el.dispatchEvent(new Event('input',{bubbles:true}));});
    const processed=await checkCapture();
    expect(processed.png).not.toBe(plain.png); expect(processed.border).toBe(0); expect(processed.partial).toBeGreaterThan(0);
    await page.click('#photo-transparent');
    expect((await checkCapture()).opaque).toBe(256*256);
    await page.click('#photo-transparent'); await page.click('#photo-isolate');
    expect((await checkCapture()).visible).toBe(4);
    await page.click('#photo-isolate');
    expect(await page.$('#photo-upload')).toBeNull();
    await page.evaluate(()=>{(window as any).downloads=[];HTMLAnchorElement.prototype.click=function(){(window as any).downloads.push(this.href);};});
    await page.click('#photo-export');expect(uploads).toHaveLength(0);
    expect(await page.$('#photo-auto-upload')).toBeNull();
    await page.type('#photo-image-name','Saved test capture');await page.click('#photo-save-image');
    await page.waitForSelector('#photo-image-library img');
    expect(entries.find(entry=>entry.image)?.image).toMatch(/^data:image\/png;base64,/);
    await page.click('#photo-save-image');
    await page.waitForFunction(()=>document.querySelectorAll('#photo-image-library img').length===2);
    expect(uploads).toHaveLength(0);
    await page.click('#photo-image-all');
    const bulkAction=async(label:string)=>{await page.click(`#photo-image-library button[data-image-action="${label}"]`);await page.waitForFunction(()=>!(document.querySelector('#photo-image-all') as HTMLButtonElement).disabled);};
    await bulkAction('Download');
    expect(await page.evaluate(()=>(window as any).downloads.length)).toBe(3);
    await bulkAction('Export to Roblox');
    expect(uploads).toHaveLength(2);expect(uploads[0]).toEqual({entryId:entries[1].id});
    await bulkAction('Export to Roblox');
    expect(uploads).toHaveLength(4);expect(uploads[2]).toEqual({entryId:entries[1].id});
    expect(await page.$$eval('#photo-image-library a',items=>items.length)).toBe(2);
    await page.screenshot({path:path.join(root,'output/playwright/forge-image-library.png')});
    await bulkAction('Delete');
    await page.waitForFunction(()=>!document.querySelector('#photo-image-library img'));
    expect(entries).toHaveLength(1);
    await page.screenshot({ path: path.join(root, 'output/playwright/forge-desktop.png') });
    await page.setViewport({ width: 390, height: 844 }); await page.reload();
    await page.waitForSelector('#photo-properties .panel-close'); await page.click('#photo-import');
    await page.waitForSelector('[data-model="two"]');
    expect(await page.$eval('#viewport', el => { const r = el.getBoundingClientRect(); return r.width > 100 && r.height > 100 && r.left >= 0 && r.right <= innerWidth; })).toBe(true);
    await page.screenshot({ path: path.join(root, 'output/playwright/forge-narrow.png') });
    expect(errors).toEqual([]);
  } finally { await browser.close(); await new Promise<void>(resolve => server.close(() => resolve())); }
}, 150_000);
