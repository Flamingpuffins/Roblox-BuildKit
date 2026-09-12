import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import puppeteer from 'puppeteer';
import { expect, it } from 'vitest';

it('confirms session deletion, preserves cancellation, retries errors and clears the last session', async () => {
  const browser = await puppeteer.launch({headless:true});
  try {
    const page = await browser.newPage(), errors: string[] = [], deleted: string[] = [];
    let sessions = ['fixture-one', 'fixture-two'], fail = false;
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
          if (fail) { await request.respond({status:500, contentType:'application/json', body:JSON.stringify({ok:false,error:'Fixture delete failure'})}); return; }
          sessions = sessions.filter(s => s !== id); body = {ok:true};
        } else body = {sessionId:id, stats:{}, samples:1, events:0, eventCounts:{}, records:[]};
      } else {
        try { await request.respond({status:200, contentType:route.endsWith('.js') ? 'text/javascript' : route.endsWith('.css') ? 'text/css' : 'text/html', body:readFileSync(new URL(`../viewer${route}`, import.meta.url))}); }
        catch { await request.respond({status:404, body:''}); }
        return;
      }
      await request.respond({status:200, contentType:'application/json', body:JSON.stringify(body)});
    })().catch(error => errors.push(String(error))); });
    await page.goto('http://analytics.test/analytics.html');
    await page.waitForFunction(() => document.getElementById('status')?.textContent === 'Ready');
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
    expect(errors).toEqual([]);
  } finally { await browser.close(); }
}, 30_000);
