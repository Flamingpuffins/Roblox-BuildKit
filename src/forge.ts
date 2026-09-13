import { mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { writeAtomicFile } from './atomic-file.js';
import { validateUiImage } from './ui-images.js';
import { avatarSaveRequest } from './avatar-library.js';
import {terrainSchema} from './director.js';

const vector = z.array(z.number().finite()).length(3);
const imageStyle = z.object({
  type:z.enum(['Stroke','Outer glow','Drop shadow','Inner glow','Inner shadow','Color overlay','Gradient overlay','Bevel']),
  color:z.string().regex(/^#[\da-f]{6}$/i),color2:z.string().regex(/^#[\da-f]{6}$/i),enabled:z.boolean(),clipped:z.boolean(),
  size:z.number().min(0).max(100),falloff:z.number().min(.1).max(8),opacity:z.number().min(0).max(1),
  x:z.number().min(-200).max(200),y:z.number().min(-200).max(200),angle:z.number().min(-180).max(180),
}).strict();
const settings = z.object({
  controls:z.record(z.string().max(80),z.union([z.string().max(100),z.boolean()])).refine(value=>Object.keys(value).length<=80),
  styles:z.array(imageStyle).max(12),
  camera:z.object({position:vector,target:vector}).strict(),
}).strict();
const model = z.object({
  id: z.string().min(1).max(200), name: z.string().min(1).max(200),
  pivot: z.array(z.number().finite()).length(12).optional(),
  parts: z.array(z.object({
    pos: vector, rot: vector, size: z.array(z.number().finite().positive()).length(3),
    cframe: z.array(z.number().finite()).length(12).optional(),
  }).passthrough()).max(20000),
  outfit:avatarSaveRequest.shape.outfit.optional(),
  terrain:terrainSchema.optional(),
  particles:z.array(z.object({enabled:z.boolean(),cframe:z.array(z.number().finite()).length(12),effect:z.record(z.string(),z.unknown())}).strict()).max(8).optional(),
  particleWarnings:z.array(z.string().max(200)).max(20000).optional(),
  appearance:z.object({color:vector.optional(),transparency:z.number().min(0).max(1).optional(),reflectance:z.number().min(0).max(1).optional(),material:z.string().max(40).optional(),castShadow:z.boolean().optional()}).strict().optional(),
}).strict().refine(model=>model.parts.length>0 || model.outfit!==undefined || model.terrain!==undefined,'Model needs parts, terrain or an avatar outfit');
export const forgeScene = z.object({
  models: z.array(model).min(1).max(100).refine(models => new Set(models.map(model => model.id)).size === models.length, 'Duplicate model IDs')
    .refine(models => models.reduce((count, model) => count + model.parts.length, 0) <= 20000, 'Forge supports at most 20000 parts'),
  settings:settings.optional(),
}).strict();
const upload = z.object({status:z.enum(['ready','pending','rejected']),assetId:z.string().regex(/^[1-9]\d*$/).optional(),operationPath:z.string().regex(/^operations\/[A-Za-z0-9_-]+$/).optional(),reason:z.string().max(1000).optional()}).strict();
const entry = z.object({ id: z.string().uuid(), name: z.string().trim().min(1).max(80), savedAt: z.string(), scene: forgeScene, image: z.string().max(28 * 1024 * 1024).optional(), upload:upload.optional(),folder:z.string().trim().max(80).default('') });
const library = z.array(entry).max(100);

// Dedicated saved scenes, never the Stage/Mirror libraries or the Studio instances.
export class ForgeLibrary {
  private tail: Promise<unknown> = Promise.resolve();
  constructor(private file: string, private legacyFile?: string) {}
  async list() {
    await this.tail;
    return this.read();
  }
  private async read() {
    try { return library.parse(JSON.parse(await readFile(this.file, 'utf8'))); }
    catch (error: any) {
      if (error.code !== 'ENOENT') throw error;
      if (!this.legacyFile) return [];
      // Read-through migration: first write creates Forge's store; keep the original backup.
      try { return library.parse(JSON.parse(await readFile(this.legacyFile, 'utf8'))); }
      catch (legacy: any) { if (legacy.code === 'ENOENT') return []; throw legacy; }
    }
  }
  save(input: unknown) {
    const request = entry.pick({ name: true, scene: true, image: true,folder:true }).strict().parse(input);
    if (request.image !== undefined) {
      if (!request.image.startsWith('data:image/png;base64,')) throw Error('Expected a PNG capture');
      validateUiImage({id:'capture',name:request.name,mimeType:'image/png',dataBase64:request.image.slice(22)});
    }
    const run = this.tail.then(async () => {
      const entries = await this.read();
      if (entries.length >= 100) throw new Error('Forge library is full (100 scenes)');
      const saved = { ...request, id: randomUUID(), savedAt: new Date().toISOString() };
      const text = JSON.stringify([saved, ...entries]);
      if (Buffer.byteLength(text) > 64 * 1024 * 1024) throw new Error('Forge library exceeds 64 MiB');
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
  updateUpload(id:string, result:unknown) {
    z.string().uuid().parse(id); const state=upload.parse(result);
    const run=this.tail.then(async()=>{
      const entries=await this.read(),item=entries.find(item=>item.id===id);
      if (!item) throw Error('Saved image no longer exists');
      item.upload=state;await writeAtomicFile(this.file,JSON.stringify(entries),{mode:0o600});return state;
    });this.tail=run.then(()=>undefined,()=>undefined);return run;
  }
}
