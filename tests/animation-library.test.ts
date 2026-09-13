import { it, expect } from 'vitest';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { saveAnimationLibrary, listAnimationLibrary, deleteAnimationLibrary, loadAnimation, saveAnimation } from '../src/animation-store.js';
import { toAnimationProject } from '../viewer/animation-project.js';

it('persists complete named animations independently of the current project and fails closed on corruption', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'buildkit-animation-library-'));
  try {
    let document = toAnimationProject();
    document.actors[0].tracks.RightUpperArm[1].comment = 'Remember this turn';
    document.actors[0].outfit = {assets:[],rigType:'R15',hideFace:true,hideHead:false};
    document.editorCamera = {position:[2,3,-10],target:[0,3,0],fov:55};
    document = toAnimationProject(document);
    await saveAnimation(document, root);
    const saved = await Promise.all(['First', 'Second'].map(name => saveAnimationLibrary({name, document}, root)));
    const entries = await listAnimationLibrary(root);
    expect(entries).toHaveLength(2);
    expect(new Set(entries.map(entry => entry.id)).size).toBe(2);
    for (const entry of entries) expect(entry.document).toEqual(document);
    expect(await loadAnimation(root)).toEqual(document);
    expect(saved[0].name).toBe('First');
    expect(await deleteAnimationLibrary(saved[0].id, root)).toBe(true);
    expect(await listAnimationLibrary(root)).toHaveLength(1);
    expect(await deleteAnimationLibrary(saved[0].id, root)).toBe(false);
    expect(await loadAnimation(root)).toEqual(document);
    expect(() => saveAnimationLibrary({name:'', document}, root)).toThrow();
    expect(() => saveAnimationLibrary({name:'Bad preview', document, preview:'data:image/png;base64,broken'}, root)).toThrow();
    const file = path.join(root, 'animation', 'library.json');
    await writeFile(file, 'broken');
    await expect(saveAnimationLibrary({name:'Do not overwrite', document}, root)).rejects.toThrow();
    expect(await readFile(file, 'utf8')).toBe('broken');
    expect(await loadAnimation(root)).toEqual(document);
  } finally { await rm(root, {recursive:true, force:true}); }
});
