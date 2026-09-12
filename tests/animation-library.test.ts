import { it, expect } from 'vitest';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { saveAnimationLibrary, listAnimationLibrary, deleteAnimationLibrary, loadAnimation, saveAnimation } from '../src/animation-store.js';
import { toAnimationProject } from '../viewer/animation-project.js';

it('persists complete named animations independently of the current project and fails closed on corruption', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'buildkit-animation-library-'));
  try {
    const document = toAnimationProject();
    document.actors[0].tracks.RightUpperArm[1].comment = 'Remember this turn';
    await saveAnimation(document, root);
    const saved = await Promise.all(['First', 'Second'].map(name => saveAnimationLibrary({name, document}, root)));
    const entries = await listAnimationLibrary(root);
    expect(entries).toHaveLength(2);
    expect(new Set(entries.map(entry => entry.id)).size).toBe(2);
    expect(entries.every(entry => JSON.stringify(entry.document) === JSON.stringify(document))).toBe(true);
    expect(await loadAnimation(root)).toEqual(document);
    expect(saved[0].name).toBe('First');
    expect(await deleteAnimationLibrary(saved[0].id, root)).toBe(true);
    expect(await listAnimationLibrary(root)).toHaveLength(1);
    expect(await deleteAnimationLibrary(saved[0].id, root)).toBe(false);
    expect(await loadAnimation(root)).toEqual(document);
    expect(() => saveAnimationLibrary({name:'', document}, root)).toThrow();
    const file = path.join(root, 'animation', 'library.json');
    await writeFile(file, 'broken');
    await expect(saveAnimationLibrary({name:'Do not overwrite', document}, root)).rejects.toThrow();
    expect(await readFile(file, 'utf8')).toBe('broken');
    expect(await loadAnimation(root)).toEqual(document);
  } finally { await rm(root, {recursive:true, force:true}); }
});
