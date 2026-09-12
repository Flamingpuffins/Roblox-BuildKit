import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import puppeteer from 'puppeteer';
import { expect, it } from 'vitest';

it('confirms session deletion, preserves cancellation, retries errors and clears the last session', async () => {
  const browser = await puppeteer.launch({headless:true});
  try {
    const page = await browser.newPage(), errors: string[] = [], deleted: string[] = [];
    let sessions = ['fixture-one', 'fixture-two'], fail = false, failId = '';
    page.on('pageerror', error => errors.push(String(error)));
    await page.setViewport({width:1280, height:800});
    await page.setRequestInterception(true);
    page.on('request', request => { void (async () => {
      const url = new URL(request.url()), route = url.pathname;
      if (url.hostname !== 'analytics.test') { await request.abort(); return; }
      let body: unknown;
      if (route === '/analytics/sessions') body = {sessions:sessions.map(sessionId => ({sessionId, updatedAt:'2026-09-09T12:00:00Z'}))};
      else if (route === '/analytics/settings') body = {enabled:false, intervalSeconds:2};
      else if (route.startsWith('/analytics/session/')) {
        const id = decodeURIComponent(route.split('/').pop()!);
        if (request.method() === 'DELETE') {
          deleted.push(id);
          if (fail || failId === id) { await request.respond({status:500, contentType:'application/json', body:JSON.stringify({ok:false,error:'Fixture delete failure'})}); return; }
          sessions = sessions.filter(s => s !== id); body = {ok:true};
        } else body = {sessionId:id, stats:{}, samples:2, events:1, eventCounts:{}, records:[
          {kind:'perf', ts:'2026-09-09T12:00:00Z', stats:{FrameTime:.01, totalMemoryMb:100, DataReceiveKbps:12}, timings:{Inventory:2}},
          {kind:'event', ts:'2026-09-09T12:00:01Z', name:'InventoryOpen'},
          {kind:'perf', ts:'2026-09-09T12:00:03Z', stats:{FrameTime:.02, totalMemoryMb:120, DataReceiveKbps:24}, memoryCategories:{LuaHeap:4}},
        ]};
      } else {
        try { await request.respond({status:200, contentType:route.endsWith('.js') ? 'text/javascript' : route.endsWith('.css') ? 'text/css' : 'text/html', body:readFileSync(new URL(`../viewer${route}`, import.meta.url))}); }
        catch { await request.respond({status:404, body:''}); }
        return;
      }
      await request.respond({status:200, contentType:'application/json', body:JSON.stringify(body)});
    })().catch(error => errors.push(String(error))); });
    await page.goto('http://analytics.test/analytics.html');
    await page.waitForFunction(() => document.getElementById('status')?.textContent === 'Ready');
    await page.select('#timeline-metric', 'DataReceiveKbps');
    await page.$eval('#timeline-cursor', el => { (el as HTMLInputElement).value='1'; el.dispatchEvent(new Event('input')); });
    expect(await page.$eval('#timeline-sample', el => el.textContent)).toContain('24.000 Kbps');
    const evidence = await page.$eval('#timeline-evidence', el => JSON.parse(el.textContent!));
    expect(evidence.memoryCategories).toEqual({LuaHeap:4});
    expect(evidence.eventsSincePreviousSample[0].name).toBe('InventoryOpen');
    expect(evidence.attribution).toContain('not proof of script causality');
    await page.click('[data-id="fixture-two"] .session-delete');
    expect(deleted).toEqual([]);
    expect(await page.$eval('#delete-session-name', n => n.textContent)).toBe('fixture-two');
    expect(await page.$eval('#session-label', n => n.textContent)).toContain('fixture-one');
    await page.screenshot({path:join(tmpdir(), 'buildkit-delete-session-desktop.png')});
    await page.keyboard.press('Escape');
    expect(deleted).toEqual([]);
    await page.click('[data-id="fixture-two"] .session-delete');
    await page.click('#delete-session-cancel');
    expect(deleted).toEqual([]);
    await page.click('[data-id="fixture-two"] .session-delete');
    fail = true;
    await page.click('#delete-session-confirm');
    await page.waitForFunction(() => document.getElementById('delete-session-error')?.textContent?.includes('Fixture delete failure'));
    expect(await page.$eval('#delete-session-dialog', n => (n as HTMLDialogElement).open)).toBe(true);
    fail = false;
    await page.click('#delete-session-confirm');
    await page.waitForFunction(() => document.querySelectorAll('.session-row').length === 1);
    expect(await page.$eval('#session-label', n => n.textContent)).toContain('fixture-one');
    await page.click('.session-delete');
    await page.setViewport({width:390, height:700});
    const contained = await page.$eval('#delete-session-dialog', n => {const b = n.getBoundingClientRect(); return b.left >= 0 && b.right <= innerWidth && b.top >= 0 && b.bottom <= innerHeight;});
    expect(contained).toBe(true);
    await page.screenshot({path:join(tmpdir(), 'buildkit-delete-session-narrow.png')});
    await page.click('#delete-session-confirm');
    await page.waitForFunction(() => document.querySelectorAll('.session-row').length === 0);
    expect(await page.$eval('#session-label', n => n.textContent)).toBe('No session selected.');
    expect(await page.$eval('#cards', n => n.textContent)).toContain('Samples0');
    expect(deleted).toEqual(['fixture-two', 'fixture-two', 'fixture-one']);
    sessions = ['bulk-one', 'bulk-two', 'bulk-three'];
    await page.setViewport({width:1280, height:800});
    await page.waitForFunction(() => document.querySelectorAll('.session-row').length === 3);
    await page.click('#select-sessions'); await page.click('#delete-selected');
    await page.click('#delete-session-cancel'); expect(deleted).toHaveLength(3);
    await page.click('#delete-selected'); failId = 'bulk-two'; await page.click('#delete-session-confirm');
    await page.waitForFunction(() => document.getElementById('delete-session-error')?.textContent?.includes('bulk-two'));
    expect(deleted.slice(3)).toEqual(['bulk-one', 'bulk-two']);
    expect(await page.$eval('#delete-session-name', el => el.textContent)).toBe('bulk-two, bulk-three');
    failId = ''; await page.click('#delete-session-confirm');
    await page.waitForFunction(() => document.querySelectorAll('.session-row').length === 0);
    expect(deleted.slice(3)).toEqual(['bulk-one', 'bulk-two', 'bulk-two', 'bulk-three']);
    expect(errors).toEqual([]);
  } finally { await browser.close(); }
}, 30_000);
