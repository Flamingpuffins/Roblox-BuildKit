import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { expect, it, vi } from 'vitest';

it('reset clears the scene, preserves cancelled edits, and needs no library requests', () => {
  const source = readFileSync(new URL('../viewer/forge.js', import.meta.url), 'utf8');
  const controls: Record<string, any> = { 'photo-reset': {}, 'photo-reset-keep': { checked: true }, 'photo-bulk': { checked: true } };
  const original = [{ id: 'model' }];
  const context: any = { models: original, selectedId: 'model', dirty: true,
    $: (id: string) => controls[id], confirm: vi.fn(() => false), structuredClone, render: vi.fn(), status: vi.fn() };
  runInNewContext(source.slice(source.indexOf('function load(scene)'), source.indexOf('function art(patch)')), context);
  controls['photo-reset'].onclick();
  expect(context.models).toBe(original);
  expect(context.render).not.toHaveBeenCalled();
  context.confirm.mockReturnValue(true);
  controls['photo-reset'].onclick();
  expect(context.models).toEqual([]);
  expect(context.selectedId).toBe('');
  expect(context.dirty).toBe(false);
  expect(controls['photo-bulk'].checked).toBe(false);
  expect(context.render).toHaveBeenCalledWith(true);
  context.resetPhotoSettings = vi.fn();
  controls['photo-reset-keep'].checked = false;
  controls['photo-reset'].onclick();
  expect(context.resetPhotoSettings).toHaveBeenCalledOnce();
  expect(readFileSync(new URL('../viewer/forge.html', import.meta.url), 'utf8')).toContain('id="photo-reset"');
});

it('full reset restores camera, capture controls and calls the existing effects reset', () => {
  const source = readFileSync(new URL('../viewer/forge.js', import.meta.url), 'utf8');
  const controls: Record<string, any> = {};
  const $ = (id: string) => controls[id] ??= {};
  $('photo-effects-reset').onclick = vi.fn();
  const context: any = { $, view: { camera: { position: { set: vi.fn() }, updateProjectionMatrix: vi.fn() }, controls: { target: { set: vi.fn() }, update: vi.fn() } }, background: vi.fn(), selection: vi.fn() };
  context.imageEffects = {set:vi.fn()};
  context.crop = vi.fn();
  runInNewContext(source.slice(source.indexOf('function resetPhotoSettings()'), source.indexOf("$('photo-reset').onclick")), context);
  context.resetPhotoSettings();
  expect($('photo-effects-reset').onclick).toHaveBeenCalledOnce();
  expect($('photo-transparent').checked).toBe(true);
  expect($('photo-resolution').value).toBe('1024');
  expect(context.view.camera.position.set).toHaveBeenCalledWith(10, 7, -15);
  expect(context.view.controls.target.set).toHaveBeenCalledWith(0, 0, 0);
  expect(context.background).toHaveBeenCalledOnce();
});

it('keeps scene and image library controls inside the same Library panel', () => {
  const html = readFileSync(new URL('../viewer/forge.html', import.meta.url), 'utf8');
  const panel = html.slice(html.indexOf('<aside id="photo-images-panel"'), html.lastIndexOf('</aside>'));
  for (const id of ['photo-library', 'photo-save', 'photo-image-library', 'photo-save-image', 'photo-image-bulk']) {
    expect(panel).toContain(`id="${id}"`);
    expect(html.split(`id="${id}"`)).toHaveLength(2);
  }
});
