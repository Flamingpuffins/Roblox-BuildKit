import { mkdir, readFile, readdir, rm, stat } from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { DATA_DIR } from "./data-paths.js";
import { writeAtomicFile } from "./atomic-file.js";
import { terrainRegionSchema, terrainSchema, environmentSchema } from "./director.js";

export const STUDIO_VIEWS = ["front", "side", "top", "iso"] as const;
export type StudioView = (typeof STUDIO_VIEWS)[number];
export const DIRECTOR_STUDIO_DIR = path.join(DATA_DIR, "director", "props");
const MAX_TARGETS = 4;
const MAX_VIEWS = 4;
const MAX_PNG_BYTES = 8 * 1024 * 1024;
const MAX_STORAGE_BYTES = 256 * 1024 * 1024;
const MAX_STORAGE_FILES = 512;
const MAX_STORAGE_BATCHES = 128;
const idSchema = z.string().regex(/^[a-f0-9-]{36}$/);
const pngSignature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

const finiteVec3 = z.array(z.number().finite()).length(3);
const selectionEntrySchema = z.object({
  name: z.string().min(1).max(200), class: z.string().min(1).max(80),
  path: z.string().min(1).max(512).optional(), fullPath: z.string().min(1).max(512),
  center: finiteVec3, size: finiteVec3,
}).strict().superRefine((entry, ctx) => {
  if (entry.size.some(value => value <= 0 || value > 1_000_000)) ctx.addIssue({ code: "custom", message: "selection size must be finite and in (0, 1000000]", path: ["size"] });
  if (entry.fullPath.includes("\0")) ctx.addIssue({ code: "custom", message: "selection path contains NUL", path: ["fullPath"] });
});
export type StudioSelectionEntry = z.infer<typeof selectionEntrySchema>;

const requestSchema = z.object({
  targets: z.array(z.string().min(1).max(512)).max(MAX_TARGETS).optional(),
  views: z.array(z.enum(STUDIO_VIEWS)).min(1).max(MAX_VIEWS).optional(),
}).strict();
export type StudioCaptureRequest = z.infer<typeof requestSchema>;

export type CaptureView = (input: { target: string; view: StudioView; isolate: true; restore: true }) => Promise<unknown>;
export type SendCommand = (action: string, args: Record<string, unknown>) => Promise<unknown>;
export type StudioCaptureImage = { id: string; target: string; view: StudioView; file: string; imageUrl: string; center: [number, number, number]; size: [number, number, number] };
export type StudioCaptureBatch = { id: string; capturedAt: string; images: StudioCaptureImage[] };

export class DirectorStudioCaptureError extends Error {
  constructor(message: string, public readonly errors: Array<{ target: string; view: StudioView; error: string }>, public readonly cleanupError?: string) { super(message); this.name = "DirectorStudioCaptureError"; }
}

function selectionFromResponse(value: unknown): StudioSelectionEntry[] {
  const raw = value && typeof value === "object" && !Array.isArray(value) && Array.isArray((value as any).selection) ? (value as any).selection : value;
  if (!Array.isArray(raw)) throw new Error("Studio selection response must contain selection[]");
  const seen = new Set<string>();
  const result: StudioSelectionEntry[] = [];
  for (const candidate of raw) {
    // The plugin returns all Selection instances, but only Model/BasePart entries
    // have a renderable bbox. Ignore scripts/folders instead of failing the whole refresh.
    if (!candidate || typeof candidate !== "object" || !Array.isArray((candidate as any).center) || !Array.isArray((candidate as any).size)) continue;
    const entry = selectionEntrySchema.parse(candidate);
    if (seen.has(entry.fullPath)) continue;
    seen.add(entry.fullPath); result.push(entry);
  }
  return result;
}

function decodePng(value: unknown): Buffer {
  if (typeof value !== "string" || value.length === 0 || value.length > Math.ceil(MAX_PNG_BYTES / 3) * 4 || !/^[A-Za-z0-9+/]*={0,2}$/.test(value) || value.length % 4 !== 0) throw new Error("capture is not valid base64 PNG data");
  const bytes = Buffer.from(value, "base64");
  if (bytes.length === 0 || bytes.length > MAX_PNG_BYTES || !bytes.subarray(0, 8).equals(pngSignature)) throw new Error("capture is not a PNG");
  return bytes;
}

function captureImageFromResponse(value: unknown): Buffer {
  const content = value && typeof value === "object" && Array.isArray((value as any).content) ? (value as any).content : [];
  const image = content.find((item: any) => item?.type === "image");
  if (!image || image.mimeType !== "image/png") throw new Error("capture response did not contain image/png");
  return decodePng(image.data);
}

export type DirectorStudioStoreOptions = { directory?: string; captureView: CaptureView; sendCommand: SendCommand; writeFile?: typeof writeAtomicFile };

export class DirectorStudioStore {
  private tail: Promise<unknown> = Promise.resolve();
  private readonly writeFile: typeof writeAtomicFile;
  constructor(private readonly options: DirectorStudioStoreOptions) { this.writeFile = options.writeFile ?? writeAtomicFile; }
  private get directory() { return this.options.directory ?? DIRECTOR_STUDIO_DIR; }
  async getSelection(): Promise<StudioSelectionEntry[]> { return selectionFromResponse(await this.options.sendCommand("selection", { mode: "get" })); }
  async captureTerrain(region: unknown) {
    const terrainRegion = terrainRegionSchema.parse(region);
    const dump = await this.options.sendCommand('scene_dump', { target: 'Workspace.Terrain', terrainRegion });
    return terrainSchema.parse((dump as any)?.terrain);
  }
  async captureEnvironment() {
    const dump = await this.options.sendCommand('scene_dump', { target:'Workspace', maxParts:1, terrain:false });
    return environmentSchema.parse((dump as any)?.environment);
  }
  async deleteBatch(id: string): Promise<boolean> {
    idSchema.parse(id);
    try { const manifest = JSON.parse(await readFile(path.join(this.directory, id, "manifest.json"), "utf8")); if (manifest?.id !== id) return false; await rm(path.join(this.directory, id), { recursive: true, force: false }); return true; }
    catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return false; throw error; }
  }
  capture(request: unknown = {}): Promise<StudioCaptureBatch> {
    const run = () => this.captureNow(request);
    const queued = this.tail.then(run, run);
    this.tail = queued.then(() => undefined, () => undefined);
    return queued;
  }
  private async captureNow(request: unknown): Promise<StudioCaptureBatch> {
    const parsed = requestSchema.parse(request ?? {});
    const current = await this.getSelection();
    const targetPaths = parsed.targets === undefined ? undefined : [...new Set(parsed.targets)];
    const selected = targetPaths === undefined ? current : targetPaths.map(target => current.find(entry => entry.fullPath === target));
    if (selected.some((entry): entry is undefined => !entry)) throw new Error("capture target is not in the current Studio selection");
    const targets = selected as StudioSelectionEntry[];
    if (targets.length === 0 || targets.length > MAX_TARGETS) throw new Error(`capture requires 1-${MAX_TARGETS} selected targets`);
    const views = [...new Set(parsed.views ?? [...STUDIO_VIEWS])];
    if (views.length === 0 || views.length > MAX_VIEWS) throw new Error(`capture requires 1-${MAX_VIEWS} views`);
    await this.ensureCapacity(targets.length * views.length);
    const id = randomUUID(); const batchDirectory = path.join(this.directory, id); const images: StudioCaptureImage[] = []; const errors: Array<{ target: string; view: StudioView; error: string }> = [];
    await mkdir(batchDirectory, { recursive: true });
    try {
      for (const [targetIndex, target] of targets.entries()) for (const view of views) {
        try {
          const bytes = captureImageFromResponse(await this.options.captureView({ target: target.fullPath, view, isolate: true, restore: true }));
          const file = `${targetIndex}-${view}.png`;
          await this.writeFile(path.join(batchDirectory, file), bytes, { mode: 0o600 });
          images.push({ id, target: target.fullPath, view, file, imageUrl: `/director/studio-props/${id}/${file}`, center: target.center as [number, number, number], size: target.size as [number, number, number] });
        } catch (error) {
          errors.push({ target: target.fullPath, view, error: error instanceof Error ? error.message : String(error) });
          throw error;
        }
      }
      const result: StudioCaptureBatch = { id, capturedAt: new Date().toISOString(), images };
      await this.writeFile(path.join(batchDirectory, "manifest.json"), `${JSON.stringify(result, null, 2)}\n`, { mode: 0o600 });
      return result;
    } catch (error) {
      let cleanupError: string | undefined;
      try { await rm(batchDirectory, { recursive: true, force: true }); } catch (cleanup) { cleanupError = cleanup instanceof Error ? cleanup.message : String(cleanup); }
      if (error instanceof DirectorStudioCaptureError) throw error;
      throw new DirectorStudioCaptureError(cleanupError ? "Studio capture batch failed; partial files may remain" : "Studio capture batch failed; partial files were removed", errors, cleanupError);
    }
  }
  private async ensureCapacity(newFiles: number): Promise<void> {
    let bytes = 0; let files = 0; let batches = 0;
    try {
      for (const batch of await readdir(this.directory, { withFileTypes: true })) {
        if (!batch.isDirectory()) continue;
        batches++;
        for (const file of await readdir(path.join(this.directory, batch.name), { withFileTypes: true })) {
          if (!file.isFile()) continue;
          files++; bytes += (await stat(path.join(this.directory, batch.name, file.name))).size;
        }
      }
    } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
    if (batches >= MAX_STORAGE_BATCHES || files + newFiles > MAX_STORAGE_FILES || bytes + newFiles * MAX_PNG_BYTES > MAX_STORAGE_BYTES) throw new Error("Studio capture storage cap reached; delete an existing batch before capturing");
  }
  async readImage(id: string, file: string): Promise<Buffer> {
    idSchema.parse(id);
    if (!/^\d{1,2}-(?:front|side|top|iso)\.png$/.test(file)) throw new Error("unknown Studio capture image");
    const manifest = JSON.parse(await readFile(path.join(this.directory, id, "manifest.json"), "utf8")) as StudioCaptureBatch;
    if (manifest.id !== id || !manifest.images.some(image => image.file === file)) throw new Error("unknown Studio capture image");
    return readFile(path.join(this.directory, id, file));
  }
}

export type DirectorStudioHttpDeps = { store: DirectorStudioStore; guardUiRequest?: (req: any, res: any) => boolean; isJsonRequest?: (req: any) => boolean; readJson?: (req: any, maxBytes: number) => Promise<unknown>; json: (res: any, status: number, value: unknown) => void };
export async function handleDirectorStudioRequest(req: any, res: any, deps: DirectorStudioHttpDeps): Promise<boolean> {
  const url = new URL(req.url || "/", "http://127.0.0.1");
  if (!url.pathname.startsWith("/director/studio-")) return false;
  if (deps.guardUiRequest && !deps.guardUiRequest(req, res)) return true;
  try {
    if (req.method === "GET" && url.pathname === "/director/studio-selection") { deps.json(res, 200, { ok: true, selection: await deps.store.getSelection() }); return true; }
    if (req.method === 'POST' && url.pathname === '/director/studio-terrain') {
      if (!deps.isJsonRequest?.(req)) { deps.json(res, 415, { ok: false, error: 'expected application/json' }); return true; }
      const body = await deps.readJson?.(req, 4096) as any;
      deps.json(res, 200, { ok: true, terrain: await deps.store.captureTerrain(body?.region) }); return true;
    }
    if (req.method === 'POST' && url.pathname === '/director/studio-environment') {
      if (!deps.isJsonRequest?.(req)) { deps.json(res, 415, { ok:false, error:'expected application/json' }); return true; }
      deps.json(res, 200, { ok:true, environment:await deps.store.captureEnvironment() }); return true;
    }
    if (req.method === "POST" && url.pathname === "/director/studio-capture") {
      if (!deps.isJsonRequest?.(req)) { deps.json(res, 415, { ok: false, error: "expected application/json" }); return true; }
      const body = await deps.readJson?.(req, 128 * 1024) ?? {};
      deps.json(res, 200, { ok: true, batch: await deps.store.capture(body) }); return true;
    }
    const match = /^\/director\/studio-props\/([a-f0-9-]{36})\/([^/]+)$/.exec(url.pathname);
    if (req.method === "GET" && match) {
      const bytes = await deps.store.readImage(match[1], decodeURIComponent(match[2]));
      res.writeHead(200, { "content-type": "image/png", "cache-control": "private, max-age=3600", "x-content-type-options": "nosniff" }); res.end(bytes); return true;
    }
    const deleteMatch = /^\/director\/studio-props\/([a-f0-9-]{36})$/.exec(url.pathname);
    if (req.method === "DELETE" && deleteMatch) { const deleted = await deps.store.deleteBatch(deleteMatch[1]); deps.json(res, deleted ? 200 : 404, { ok: deleted }); return true; }
    deps.json(res, 404, { ok: false, error: "unknown Studio Director route" }); return true;
  } catch (error) {
    const details = error instanceof DirectorStudioCaptureError ? { errors: error.errors, ...(error.cleanupError ? { cleanupError: error.cleanupError } : {}) } : {};
    deps.json(res, 400, { ok: false, error: error instanceof Error ? error.message : String(error), ...details }); return true;
  }
}
