import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, test } from 'vitest';
import { ForgeLibrary, forgeScene } from '../src/forge.js';

test('migrates the previous library without losing images, settings or the original file',async()=>{
  const directory=await mkdtemp(path.join(tmpdir(),'forge-migration-'));
  try {
    const legacy=path.join(directory,'photobooth-library.json'),target=path.join(directory,'forge-library.json');
    const scene={models:[{id:'terrain',name:'Terrain',parts:[],terrain:{version:1,resolution:4,origin:[0,0,0],dimensions:[1,1,1],palette:[{name:'Grass',color:[40,120,30],opacity:1}],cells:[[0,0,0,0,1]]}}]};
    const old=new ForgeLibrary(legacy);await old.save({name:'Saved terrain',scene});const original=await readFile(legacy,'utf8');
    const store=new ForgeLibrary(target,legacy);expect(await store.list()).toEqual(await old.list());
    await store.save({name:'New Forge scene',scene});expect(await new ForgeLibrary(target,legacy).list()).toHaveLength(2);
    expect(await readFile(legacy,'utf8')).toBe(original);
    await writeFile(target,'broken');await expect(store.list()).rejects.toThrow();
  }finally{await rm(directory,{recursive:true,force:true});}
});

test('Studio exposes a separate Forge button and sends read-only selection copies', async () => {
  const source = await readFile(new URL('../plugin/src/120-toolbar.luau', import.meta.url), 'utf8');
  expect(source).toContain('toolbar:CreateButton("BuildKit.Forge", "Copy selected models into BuildKit Forge", "rbxassetid://83960267361652", "Forge")');
  expect(source).toContain('photoButton.ClickableWhenViewportHidden = true');
  expect(source.indexOf('toolbar:CreateButton("BuildKit.Connection"')).toBeLessThan(source.indexOf('toolbar:CreateButton("BuildKit.Forge"'));
  expect(source.indexOf('toolbar:CreateButton("BuildKit.Forge"')).toBeLessThan(source.indexOf('pcall(Library.mount, toolbar)'));
  const librarySource=await readFile(new URL('../plugin/src/125-library.luau',import.meta.url),'utf8');
  expect(librarySource).toContain("toolbar:CreateButton('BuildKit.Library','Browse all saved BuildKit libraries','rbxassetid://83960267361652','Library')");
  expect(source).toContain('photoButton.Click:Connect(function() photo.Enabled = not photo.Enabled end)');
  expect(source).toContain('photo:GetPropertyChangedSignal("Enabled"):Connect(function() photoButton:SetActive(photo.Enabled); refreshPhoto() end)');
  expect(source).toContain('send.Text = "Send copies to Forge"');
  const roots = source.slice(source.indexOf('local function photoRoots()'), source.indexOf('local function clearPhotoCards'));
  const capture = source.slice(source.indexOf('send.Activated:Connect(function()'), source.indexOf('-- A Library UI failure'));
  expect(roots).toContain('selection:Get()');
  expect(capture).toContain('local roots = photoRoots()');
  expect(capture).toContain('Forge.capture(roots)');
  expect(await readFile(new URL('../plugin/src/115-forge.luau',import.meta.url),'utf8')).toMatch(/Geometry\.sceneDump\(root,\s*20000,\s*nil,\s*true\)/);
  expect(capture).toContain('Url = BASE .. "/forge"');
  expect(capture).not.toMatch(/:Destroy\(|:PivotTo\(|\.Parent\s*=/);
});

test('Forge library preserves distinct models and rotations across concurrent saves and restart', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'buildkit-forge-'));
  const file = path.join(directory, 'forge-library.json');
  try {
    const scene = { models: ['one', 'two'].map((id, index) => ({ id, name: id, parts: [{ pos: [index, 2, 3], rot: [index, .1, .7], size: [1, 2, 3], color: [2, 3, 4] }] })) };
    const store = new ForgeLibrary(file);
    await Promise.all([store.save({ name: 'First', scene }), store.save({ name: 'Second', scene })]);
    const entries = await new ForgeLibrary(file).list();
    expect(entries).toHaveLength(2);
    expect(entries.map(entry => entry.scene)).toEqual([scene, scene]);
    const png='data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==';
    const image = await store.save({name:'Capture',scene,image:png});
    expect((await new ForgeLibrary(file).list())[0].image).toBe(png);
    expect(await store.remove(image.id)).toBe(true);
    expect(await store.remove(image.id)).toBe(false);
    expect((await store.list()).map(entry=>entry.scene)).toEqual([scene,scene]);
    expect(()=>store.remove('../invalid')).toThrow();
    expect(()=>store.save({name:'Invalid image',scene,image:'data:image/png;base64,bm90cG5n'})).toThrow();
    expect(() => forgeScene.parse({ models: [scene.models[0], scene.models[0]] })).toThrow();
    expect(() => store.save({ name: '../bad', scene: { models: [] } })).toThrow();
    await writeFile(file, 'corrupt fixture');
    await expect(new ForgeLibrary(file).save({ name: 'Must not overwrite', scene })).rejects.toThrow();
    expect(await readFile(file, 'utf8')).toBe('corrupt fixture');
  } finally { await rm(directory, { recursive: true, force: true }); }
});
