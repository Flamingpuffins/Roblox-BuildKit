import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, test } from 'vitest';
import { PhotoboothLibrary, photoboothScene } from '../src/photobooth.js';

test('Studio exposes a separate Photobooth button and sends read-only selection copies', async () => {
  const source = await readFile(new URL('../plugin/src/120-toolbar.luau', import.meta.url), 'utf8');
  expect(source).toContain('toolbar:CreateButton("Photobooth", "Copy selected models into BuildKit Photobooth", "", "Photobooth")');
  expect(source).toContain('photoButton.ClickableWhenViewportHidden = true');
  expect(source).toContain('photoButton.Click:Connect(function() photo.Enabled = not photo.Enabled; refreshPhoto() end)');
  expect(source).toContain('photo:GetPropertyChangedSignal("Enabled"):Connect(function() photoButton:SetActive(photo.Enabled) end)');
  expect(source).toContain('send.Text = "Send copies to Photobooth"');
  const capture = source.slice(source.indexOf('local function photoRoots()'), source.indexOf('print("[BuildKit] plugin loaded'));
  expect(capture).toContain('selection:Get()');
  expect(capture).toContain('sceneDump(item, 20000, nil, true)');
  expect(capture).toContain('Url = BASE .. "/photobooth"');
  expect(capture).not.toMatch(/:Destroy\(|:PivotTo\(|\.Parent\s*=/);
});

test('Photobooth library preserves distinct models and rotations across concurrent saves and restart', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'buildkit-photobooth-'));
  const file = path.join(directory, 'photobooth-library.json');
  try {
    const scene = { models: ['one', 'two'].map((id, index) => ({ id, name: id, parts: [{ pos: [index, 2, 3], rot: [index, .1, .7], size: [1, 2, 3], color: [2, 3, 4] }] })) };
    const store = new PhotoboothLibrary(file);
    await Promise.all([store.save({ name: 'First', scene }), store.save({ name: 'Second', scene })]);
    const entries = await new PhotoboothLibrary(file).list();
    expect(entries).toHaveLength(2);
    expect(entries.map(entry => entry.scene)).toEqual([scene, scene]);
    const png='data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==';
    const image = await store.save({name:'Capture',scene,image:png});
    expect((await new PhotoboothLibrary(file).list())[0].image).toBe(png);
    expect(await store.remove(image.id)).toBe(true);
    expect(await store.remove(image.id)).toBe(false);
    expect((await store.list()).map(entry=>entry.scene)).toEqual([scene,scene]);
    expect(()=>store.remove('../invalid')).toThrow();
    expect(()=>store.save({name:'Invalid image',scene,image:'data:image/png;base64,bm90cG5n'})).toThrow();
    expect(() => photoboothScene.parse({ models: [scene.models[0], scene.models[0]] })).toThrow();
    expect(() => store.save({ name: '../bad', scene: { models: [] } })).toThrow();
    await writeFile(file, 'corrupt fixture');
    await expect(new PhotoboothLibrary(file).save({ name: 'Must not overwrite', scene })).rejects.toThrow();
    expect(await readFile(file, 'utf8')).toBe('corrupt fixture');
  } finally { await rm(directory, { recursive: true, force: true }); }
});
