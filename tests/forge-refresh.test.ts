import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { expect, it, vi } from 'vitest';
// @ts-ignore browser module
import { mergeForgeTransfer } from '../viewer/forge-model.js';

it('updates the counter for empty and selected scenes between the arrows', () => {
  const source = readFileSync(new URL('../viewer/forge.js', import.meta.url), 'utf8');
  const line = source.split('\n').find(line => line.includes("$('photo-scene-count').textContent"))!;
  const counter = { textContent: '' };
  for (const [models, selectedId, expected] of [[[], '', '0/0 Scenes sent'], [[{id:'a'},{id:'b'}], 'b', '2/2 Scenes sent']] as const) {
    runInNewContext(line, { $: () => counter, models, selectedId });
    expect(counter.textContent).toBe(expected);
  }
  const html = readFileSync(new URL('../viewer/forge.html', import.meta.url), 'utf8');
  expect(html.indexOf('id="photo-prev"')).toBeLessThan(html.indexOf('id="photo-scene-count"'));
  expect(html.indexOf('id="photo-scene-count"')).toBeLessThan(html.indexOf('id="photo-next"'));
});

it('loads only new auto transfers, protects edits and pending resets, and cycles models', async () => {
  const source = readFileSync(new URL('../viewer/forge.js', import.meta.url), 'utf8');
  const controls: any = { 'photo-auto-refresh': { checked: true }, 'photo-auto-fit': {checked:true} };
  const models = [{ id: 'a', name: 'A', parts: [{path:'Workspace.A',pos:[0,0,0]}] }, { id: 'b', name: 'B', parts: [{path:'Workspace.B',pos:[0,0,0]}] }];
  const context: any = { models: [], selectedId: '', dirty: false, draftReady: true, batchPanel:null, exportBusy:false, document: { hidden: false },
    $: (id: string) => controls[id] ??= {}, request: vi.fn(async () => ({ capture: { id: 'one', scene: { models } } })),
    action: (button: any, work: any) => { button.onclick = work; }, status: vi.fn(), selection: vi.fn(), focusModel: vi.fn(),
    mergeForgeTransfer, render: vi.fn(), setInterval: vi.fn(), clearInterval: vi.fn(), window: { addEventListener: vi.fn() } };
  context.load = vi.fn((scene: any) => { context.models = scene.models; context.selectedId = scene.models[0].id; return true; });
  runInNewContext(source.slice(source.indexOf('let lastStudioCapture'), source.indexOf('let images =')), context);
  await context.refreshStudioCopy(true);
  expect(context.render).toHaveBeenCalledOnce();
  await context.refreshStudioCopy(true);
  expect(context.render).toHaveBeenCalledOnce();
  controls['photo-prev'].onclick();
  expect(context.selectedId).toBe('b');
  controls['photo-next'].onclick();
  expect(context.selectedId).toBe('a');
  expect(context.focusModel).toHaveBeenCalledTimes(2);
  context.dirty = true;
  context.request.mockResolvedValue({ capture: { id: 'two', scene: { models } } });
  await context.refreshStudioCopy(true);
  expect(context.render).toHaveBeenCalledTimes(2);
  context.dirty = false;
  context.request.mockImplementation(async () => { context.models = []; return { capture: { id: 'two', scene: { models } } }; });
  await context.refreshStudioCopy(true);
  expect(context.render).toHaveBeenCalledTimes(2);
});
