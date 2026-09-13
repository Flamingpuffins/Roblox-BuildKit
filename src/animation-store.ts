import { mkdir, readFile } from "node:fs/promises";
import path from "node:path";
import { validateAnimation, animationProjectFiles } from "./animation-project.js";
import { DATA_DIR } from "./data-paths.js";
import { writeAtomicFile } from "./atomic-file.js";
import { saveGeneratedFiles } from "./generated-files.js";
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { validateUiImage } from './ui-images.js';

const animationEntry = z.object({ id:z.string().uuid(), name:z.string().trim().min(1).max(80), savedAt:z.string(), document:z.unknown().transform(value => validateAnimation(value)), preview:z.string().max(1024*1024).optional() });
let libraryTail: Promise<unknown> = Promise.resolve();
async function readLibrary(root: string) {
  try { return z.array(animationEntry).max(100).parse(JSON.parse(await readFile(path.join(root, 'animation', 'library.json'), 'utf8'))); }
  catch (error: any) { if (error.code === 'ENOENT') return []; throw error; }
}
export async function listAnimationLibrary(root = DATA_DIR) { await libraryTail; return readLibrary(root); }
export function deleteAnimationLibrary(id: string, root = DATA_DIR) {
  z.string().uuid().parse(id);
  const run = libraryTail.then(async () => {
    const entries = await readLibrary(root), kept = entries.filter(entry => entry.id !== id);
    if (entries.length === kept.length) return false;
    await writeAtomicFile(path.join(root, 'animation', 'library.json'), JSON.stringify(kept), {mode:0o600}); return true;
  });
  libraryTail = run.then(() => undefined, () => undefined); return run;
}
export function saveAnimationLibrary(input: unknown, root = DATA_DIR) {
  const request = animationEntry.pick({name:true, document:true, preview:true}).strict().parse(input);
  if (request.preview !== undefined) {
    if (!request.preview.startsWith('data:image/png;base64,')) throw Error('Expected a PNG preview');
    validateUiImage({id:'preview',name:request.name,mimeType:'image/png',dataBase64:request.preview.slice(22)});
  }
  const run = libraryTail.then(async () => {
    const entries = await readLibrary(root);
    if (entries.length >= 100) throw new Error('Animation library is full (100 entries)');
    const entry = { ...request, id:randomUUID(), savedAt:new Date().toISOString() };
    const source = JSON.stringify([entry, ...entries]);
    if (Buffer.byteLength(source) > 64 * 1024 * 1024) throw new Error('Animation library exceeds 64 MiB');
    await mkdir(path.join(root, 'animation'), {recursive:true});
    await writeAtomicFile(path.join(root, 'animation', 'library.json'), source, {mode:0o600});
    return entry;
  });
  libraryTail = run.then(() => undefined, () => undefined); return run;
}

export async function loadAnimation(root = DATA_DIR) {
  try { return validateAnimation(JSON.parse(await readFile(path.join(root, "animation", "current.json"), "utf8"))); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return null; throw error; }
}

export async function saveAnimation(input: unknown, root = DATA_DIR) {
  const document = validateAnimation(input);
  const source = JSON.stringify(document, null, 2);
  const saved = await saveGeneratedFiles("animation", [{ name: "animation.json", source }], root);
  const directory = path.join(root, "animation");
  await mkdir(directory, { recursive: true });
  await writeAtomicFile(path.join(directory, "current.json"), source, { mode: 0o600 });
  return { document, ...saved };
}

export async function saveAnimationExport(input: unknown, root = DATA_DIR) {
  return saveGeneratedFiles("animation", animationProjectFiles(input), root);
}
