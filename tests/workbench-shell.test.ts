import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import puppeteer from "puppeteer";
import { expect, it } from "vitest";

it("React uses the shared movable panels and all workbench menus stay usable at narrow widths", async () => {
  const root = fileURLToPath(new URL("../viewer/", import.meta.url));
  const server = createServer(async (req, res) => {
    try {
      const pathname = new URL(req.url!, "http://localhost").pathname;
      if (pathname === "/empty.html") { res.setHeader("content-type", "text/html"); res.end('<!doctype html><body></body>'); return; }
      if (pathname === "/react/state") { res.setHeader("content-type", "application/json"); res.end('{"revision":"empty"}'); return; }
      if (pathname === "/vfx/presets") { res.setHeader("content-type", "application/json"); res.end('{"ok":true,"presets":[]}'); return; }
      const target = path.resolve(root, "." + pathname);
      if (!target.startsWith(root)) throw Error("invalid path");
      res.setHeader("content-type", target.endsWith(".js") ? "text/javascript" : target.endsWith(".css") ? "text/css" : "text/html");
      res.end(await readFile(target));
    } catch { res.writeHead(404); res.end(); }
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address() as { port: number };
  const browser = await puppeteer.launch({ headless: true, args: ['--enable-unsafe-swiftshader'] });
  try {
    const page = await browser.newPage();
    const errors: string[] = []; page.on("pageerror", error => errors.push(String(error)));
    const modules = new Map<string, Promise<string>>();
    await page.setRequestInterception(true);
    page.on('request', request => { void (async () => {
      if (new URL(request.url()).hostname !== 'unpkg.com') return request.continue();
      if (!modules.has(request.url())) modules.set(request.url(), fetch(request.url()).then(async response => {
        if (!response.ok) throw new Error(`Module fetch ${response.status}: ${request.url()}`);
        return response.text();
      }));
      await request.respond({ status: 200, contentType: 'text/javascript', headers: { 'access-control-allow-origin': '*' }, body: await modules.get(request.url()) });
    })().catch(async error => { errors.push(String(error)); await request.abort(); }); });
    await page.goto(`http://127.0.0.1:${address.port}/react.html`);
    await page.waitForSelector("#story-controls .panel-close");
    expect(await page.$eval("#story-source", el => el.getAttribute("data-dock-slot"))).toBe("left");
    expect(await page.$eval("#hud-authoring", el => el.getAttribute("data-dock-slot"))).toBe("left");
    expect(await page.$eval("#story-library", el => el.getAttribute("data-dock-slot"))).toBe("left");
    expect(await page.$eval("#story-controls", el => el.getAttribute("data-dock-slot"))).toBe("right");
    expect(await page.$eval("#story-diagnostics", el => el.getAttribute("data-dock-slot"))).toBe("right");
    await page.click("#story-controls .panel-close");
    expect(await page.$eval("#story-controls", el => (el as HTMLElement).hidden)).toBe(true);
    await page.evaluate(() => {
      const menu = document.querySelector("#panel-menu-list")!.parentElement as HTMLDetailsElement;
      menu.open = true;
    });
    await page.click('#panel-menu-list input[data-panel="story-controls"]');
    expect(await page.$eval("#story-controls", el => (el as HTMLElement).hidden)).toBe(false);
    for (const width of [1280, 390]) {
      await page.setViewport({ width, height: 800 });
      const rows = await page.$eval("#panel-menu-list", el => {
        const menu = el.closest("details")!; menu.open = true;
        const rects = [...el.querySelectorAll("label")].map(label => { const r = label.getBoundingClientRect(); return { top: r.top, bottom: r.bottom, left: r.left, right: r.right }; });
        const display = getComputedStyle(el).display; menu.open = false;
        return { display, rects };
      });
      expect(rows.display).toBe("grid"); expect(rows.rects).toHaveLength(5);
      rows.rects.forEach((rect, index) => {
        expect(rect.left).toBeGreaterThanOrEqual(0); expect(rect.right).toBeLessThanOrEqual(width);
        expect(rect.bottom - rect.top).toBeGreaterThan(15);
        if (index) expect(rect.top).toBeGreaterThanOrEqual(rows.rects[index - 1].bottom);
      });
      await page.click("#builder-menu > summary");
      await page.waitForFunction(() => (document.querySelector("#builder-menu") as HTMLDetailsElement).open);
      expect(await page.$eval("#mode-animation", el => { const r = el.getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth; })).toBe(true);
      await page.click("#insights-menu > summary");
      await page.waitForFunction(() => !(document.querySelector("#builder-menu") as HTMLDetailsElement).open);
      expect(await page.$eval("#mode-analytics", el => { const r = el.getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth; })).toBe(true);
      await page.click("#insights-menu > summary");
      const geometry = await page.evaluate(() => {
        const rect = (selector: string) => { const r = document.querySelector(selector)!.getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width }; };
        return { left: rect('.dock-stack[data-slot="left"]'), right: rect('.dock-stack[data-slot="right"]'), viewport: rect('#preview-viewport'), canvas: rect('#canvas'), panels: [...document.querySelectorAll('.workbench-panel:not([hidden])')].map(el => ({ panel: el.getBoundingClientRect().width, body: el.querySelector('.panel-body')!.getBoundingClientRect().width })) };
      });
      expect(geometry.viewport.left).toBeGreaterThanOrEqual(geometry.left.right - 1);
      expect(geometry.viewport.right).toBeLessThanOrEqual(geometry.right.left + 1);
      expect(geometry.canvas.left).toBeGreaterThanOrEqual(geometry.viewport.left - 1);
      expect(geometry.canvas.right).toBeLessThanOrEqual(geometry.viewport.right + 1);
      expect(geometry.canvas.top).toBeGreaterThanOrEqual(geometry.viewport.top - 1);
      expect(geometry.canvas.bottom).toBeLessThanOrEqual(geometry.viewport.bottom + 1);
      expect(geometry.panels.every(({ panel, body }) => body <= panel)).toBe(true);
    }
    await page.setViewport({ width: 1280, height: 800 });
    await page.waitForFunction(()=>{
      const title=document.querySelector('#story-controls .panel-title')!;const r=title.getBoundingClientRect();
      return r.left>600&&r.right<=innerWidth&&title.contains(document.elementFromPoint(r.left+35,r.top+r.height/2));
    });
    const title = await page.$eval('#story-controls .panel-title', el => { const r=el.getBoundingClientRect();return { x:r.left+35,y:r.top+r.height/2 }; });
    await page.mouse.move(title.x,title.y);await page.mouse.down();await page.mouse.move(700,780,{steps:12});await page.mouse.up();
    expect(await page.$eval('#story-controls', el=>el.getAttribute('data-dock-slot'))).toBe('bottom');
    await page.reload();await page.waitForSelector('#story-controls .panel-close');
    expect(await page.$eval('#story-controls', el=>el.getAttribute('data-dock-slot'))).toBe('bottom');
    expect(errors).toEqual([]);
    await page.goto(`http://127.0.0.1:${address.port}/empty.html`);
    for (const [file, key, label] of [['stage', 'stage', 'Stage'], ['stage', 'mirror', 'Mirror'], ['avatar', 'avatar', 'Avatar'], ['director', 'director', 'Director'], ['vfx', 'vfx', 'VFX'], ['animation', 'animation', 'Animator'], ['forge', 'forge', 'Forge'], ['ui', 'positioning', 'UI'], ['ui', 'connections', 'Connections'], ['react', 'react', 'React'], ['analytics', 'analytics', 'Analytics']]) {
      const html = (await readFile(path.join(root, `${file}.html`), 'utf8')).replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '');
      await page.setContent(html, { waitUntil: 'load' });
      await page.evaluate(`import('/workbench-nav.js').then(({applyWorkbenchNavigation}) => applyWorkbenchNavigation(document, {page:${JSON.stringify(key)}, mirrorMode:${key==='mirror'}}))`);
      expect(await page.$eval('.brand-lockup', el => (el as HTMLElement).innerText.replace(/\s+/g, ' ').trim())).toBe(`BUILDKIT ${label}`);
      expect(await page.$eval('#toolbar', el => [...el.children].slice(0,2).map(child => child.className))).toEqual(['brand-lockup', 'mode-actions']);
      expect(await page.$$eval('#toolbar nav > details', els => els.map(el => el.id))).toEqual(['builder-menu', 'hud-menu', 'insights-menu']);
      expect(await page.$$eval('#toolbar nav a[aria-current="page"]', els => els.map(el => el.id))).toEqual([`mode-${key==='positioning'?'ui':key}`]);
      for (const width of [1280, 390]) {
        await page.setViewport({ width, height:800 });
        for (const id of ['buildkit-menu', 'builder-menu', 'hud-menu', 'insights-menu']) {
          await page.click(`#${id} > summary`);
          expect(await page.$eval(`#${id} .toolbar-menu-popover`, el => { const r=el.getBoundingClientRect(); return r.width>0 && r.left>=0 && r.right<=innerWidth; }), `${file}/${key}/${width}/${id}`).toBe(true);
          await page.click(`#${id} > summary`);
        }
        await page.click('#buildkit-menu > summary');
        await page.click('#buildkit-menu button');
        expect(await page.$eval('#universal-settings', el => {
          const r=el.getBoundingClientRect();
          return el.matches(':modal') && r.left>=0 && r.right<=innerWidth && r.top>=0 && r.bottom<=innerHeight;
        }), `${file}/${key}/${width}/settings`).toBe(true);
        expect(await page.$$eval('#universal-settings label input:not([type=checkbox]),#universal-settings select', els=>els.every(el=>{
          const r=el.getBoundingClientRect(),parent=el.parentElement!.getBoundingClientRect();
          return r.width>=parent.width-2 && r.left>=parent.left-1 && r.right<=parent.right+1;
        })),`${file}/${key}/${width}/settings field width`).toBe(true);
        await page.keyboard.press('Escape');
        expect(await page.$eval('#universal-settings', el => el.matches(':modal'))).toBe(false);
      }
      // Exercise native keyboard disclosure behavior with the real page styles.
      const sections = await page.$$('details.panel-section');
      for (const section of sections) {
        await section.evaluate(el => {
          document.body.append(el); el.removeAttribute('hidden'); el.open = true;
          Object.assign(el.style, { position:'fixed', inset:'8px auto auto 8px', width:'280px', maxHeight:'780px', overflow:'auto', zIndex:'1000' });
        });
        const before = await section.$$eval('input,select,textarea', els => els.map(el => (el as HTMLInputElement).value));
        const summary = await section.$(':scope > summary');
        expect(summary, `${file}: disclosure needs a summary`).not.toBeNull();
        await summary!.focus(); await page.keyboard.press('Enter');
        expect(await section.evaluate(el => el.open)).toBe(false);
        expect(await section.$$eval('input,select,textarea', els => els.every(el => !el.checkVisibility()))).toBe(true);
        await page.keyboard.press('Space');
        expect(await section.evaluate(el => el.open)).toBe(true);
        expect(await section.$$eval('input,select,textarea', els => els.map(el => (el as HTMLInputElement).value))).toEqual(before);
        expect(await section.evaluate(el => {
          const bounds=el.getBoundingClientRect();
          return [...el.querySelectorAll('input,select,textarea')].filter(input=>input.checkVisibility()).every(input=>{const r=input.getBoundingClientRect();return r.left>=bounds.left-1&&r.right<=bounds.right+1;});
        }), `${file}: expanded controls fit a narrow panel`).toBe(true);
        await section.evaluate(el => el.remove());
      }
    }
    await page.setViewport({ width:1280, height:900 });
    await page.goto(`http://127.0.0.1:${address.port}/vfx.html`);
    await page.waitForFunction(() => (window as any).__buildkitVfx?.ready);
    const placement = '#inspector details.panel-section:first-of-type';
    expect(await page.$eval(placement, el => (el as HTMLDetailsElement).open)).toBe(false);
    await page.click(`${placement} > summary`);
    await page.$eval('#a0', el => { (el as HTMLInputElement).value='1, 2, 3'; el.dispatchEvent(new Event('change')); });
    await page.click(`${placement} > summary`); await page.click(`${placement} > summary`);
    expect(await page.$eval('#a0', el => (el as HTMLInputElement).value)).toBe('1, 2, 3');
    await page.select('#kind', 'emitter');
    expect(await page.$eval(placement, el => (el as HTMLDetailsElement).open)).toBe(true);
    expect(await page.$eval('#a0', el => (el as HTMLInputElement).value)).toBe('1, 2, 3');
    expect(await page.$$eval('#inspector details > summary', els => els.map(el=>el.textContent))).toContain('Movement');
    expect(errors).toEqual([]);
    for (const file of ["stage.html", "avatar.html", "ui.html", "react.html"]) {
      const html = await readFile(path.join(root, file), "utf8");
      expect(html).toMatch(/<header id="toolbar"/);
      expect(html).not.toContain('class="topbar"');
    }
  } finally { await browser.close(); await new Promise<void>(resolve => server.close(() => resolve())); }
}, 90_000);
