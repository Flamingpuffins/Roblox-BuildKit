import { mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { writeAtomicFile } from './atomic-file.js';
import { validateUiImage } from './ui-images.js';

const vector = z.array(z.number().finite()).length(3);
const model = z.object({
  id: z.string().min(1).max(200), name: z.string().min(1).max(200),
  pivot: z.array(z.number().finite()).length(12).optional(),
  parts: z.array(z.object({
    pos: vector, rot: vector, size: z.array(z.number().finite().positive()).length(3),
    cframe: z.array(z.number().finite()).length(12).optional(),
  }).passthrough()).min(1).max(20000),
}).strict();
export const photoboothScene = z.object({
  models: z.array(model).min(1).max(100).refine(models => new Set(models.map(model => model.id)).size === models.length, 'Duplicate model IDs')
    .refine(models => models.reduce((count, model) => count + model.parts.length, 0) <= 20000, 'Photobooth supports at most 20000 parts'),
}).strict();
const entry = z.object({ id: z.string().uuid(), name: z.string().trim().min(1).max(80), savedAt: z.string(), scene: photoboothScene, image: z.string().max(28 * 1024 * 1024).optional() });
const library = z.array(entry).max(100);

// Dedicated saved scenes, never the Stage/Mirror libraries or the Studio instances.
export class PhotoboothLibrary {
  private tail: Promise<unknown> = Promise.resolve();
  constructor(private file: string) {}
  async list() {
    await this.tail;
    return this.read();
  }
  private async read() {
    try { return library.parse(JSON.parse(await readFile(this.file, 'utf8'))); }
    catch (error: any) { if (error.code === 'ENOENT') return []; throw error; }
  }
  save(input: unknown) {
    const request = entry.pick({ name: true, scene: true, image: true }).strict().parse(input);
    if (request.image !== undefined) {
      if (!request.image.startsWith('data:image/png;base64,')) throw Error('Expected a PNG capture');
      validateUiImage({id:'capture',name:request.name,mimeType:'image/png',dataBase64:request.image.slice(22)});
    }
    const run = this.tail.then(async () => {
      const entries = await this.read();
      if (entries.length >= 100) throw new Error('Photobooth library is full (100 scenes)');
      const saved = { ...request, id: randomUUID(), savedAt: new Date().toISOString() };
      const text = JSON.stringify([saved, ...entries]);
      if (Buffer.byteLength(text) > 64 * 1024 * 1024) throw new Error('Photobooth library exceeds 64 MiB');
      await mkdir(path.dirname(this.file), { recursive: true });
      await writeAtomicFile(this.file, text, { mode: 0o600 });
      return saved;
    });
    this.tail = run.then(() => undefined, () => undefined);
    return run;
  }
  remove(id: string) {
    z.string().uuid().parse(id);
    const run = this.tail.then(async () => {
      const entries = await this.read(), kept = entries.filter(entry => entry.id !== id);
      if (kept.length === entries.length) return false;
      await writeAtomicFile(this.file, JSON.stringify(kept), {mode:0o600}); return true;
    });
    this.tail = run.then(() => undefined, () => undefined); return run;
  }
}
