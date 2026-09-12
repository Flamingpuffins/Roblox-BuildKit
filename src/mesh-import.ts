import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import type { Bridge } from "./bridge.js";
import { DATA_DIR } from "./data-paths.js";
import { writeAtomicFile } from "./atomic-file.js";
import { LibraryStore } from "./library.js";
import { pollMeshUpload, uploadMeshAsset, validateFbx, type UiImageUploadOptions, type UiImageUploadResult } from "./ui-images.js";

export const MAX_MESH_TRIANGLES = 20_000;
export const MAX_MESH_PREVIEW_BYTES = 4 * 1024 * 1024;
export const MAX_MESH_IMPORT_RECORDS = 50;
export const MESH_IMPORT_STATE_PATH = path.join(DATA_DIR, "mesh-imports.json");

export type MeshPreviewMesh = { name: string; vertices: number[]; indices: number[]; transform: number[]; color?: [number, number, number] };
export type MeshBounds = { min: [number, number, number]; max: [number, number, number]; center: [number, number, number]; size: [number, number, number] };
export type MeshPreview = { version: 1; triangles: number; meshes: MeshPreviewMesh[]; bounds: MeshBounds; pivot: [number, number, number] };
export type MeshImportResult = Omit<UiImageUploadResult, "status"> & { status: UiImageUploadResult["status"] | "approved"; hash: string; libraryFile?: string; ops?: Array<{ action: "build"; args: Record<string, unknown> }> };

type MeshImportRecord = MeshImportResult & { name: string; preview: MeshPreview; updated: string };
type UploadApi = {
  upload: typeof uploadMeshAsset;
  poll: typeof pollMeshUpload;
};

function isRecord(value: unknown): value is Record<string, unknown> { return !!value && typeof value === "object" && !Array.isArray(value); }
function finite(value: unknown, label: string): number { const number = Number(value); if (!Number.isFinite(number)) throw new Error(`${label} must be finite`); return number; }
function boundedInt(value: unknown, label: string, max: number): number { const number = finite(value, label); if (!Number.isInteger(number) || number < 0 || number > max) throw new Error(`${label} is out of bounds`); return number; }

export function validateMeshPreview(value: unknown): MeshPreview {
  if (!isRecord(value) || value.version !== 1 || !Array.isArray(value.meshes) || value.meshes.length < 1 || value.meshes.length > 64) throw new Error("mesh preview is invalid");
  const rawBounds = value.bounds;
  const rawPivot = value.pivot;
  if (!isRecord(rawBounds) || !Array.isArray(rawBounds.min) || !Array.isArray(rawBounds.max) || !Array.isArray(rawBounds.center) || !Array.isArray(rawBounds.size) || !Array.isArray(rawPivot)) throw new Error("mesh preview bounds and pivot are required");
  const vector = (input: unknown, label: string): [number, number, number] => { if (!Array.isArray(input) || input.length !== 3 || input.some((entry) => !Number.isFinite(Number(entry)))) throw new Error(`${label} is invalid`); return input.map(Number) as [number, number, number]; };
  const declaredMin = vector(rawBounds.min, "mesh preview bounds.min");
  const declaredMax = vector(rawBounds.max, "mesh preview bounds.max");
  const declaredCenter = vector(rawBounds.center, "mesh preview bounds.center");
  const declaredSize = vector(rawBounds.size, "mesh preview bounds.size");
  const pivot = vector(rawPivot, "mesh preview pivot");
  if (declaredMin.some((entry, index) => entry > declaredMax[index]) || declaredSize.some((entry) => entry < 0)) throw new Error("mesh preview bounds are invalid");
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  let triangles = 0;
  const meshes = value.meshes.map((item, index) => {
    if (!isRecord(item) || typeof item.name !== "string" || item.name.length > 200 || !Array.isArray(item.vertices) || !Array.isArray(item.indices) || !Array.isArray(item.transform)) throw new Error(`mesh preview ${index} is invalid`);
    if (item.vertices.length === 0 || item.vertices.length % 3 !== 0 || item.vertices.length > 180_000) throw new Error(`mesh preview ${index} vertices are invalid`);
    if (item.indices.length === 0 || item.indices.length % 3 !== 0 || item.indices.length > 180_000) throw new Error(`mesh preview ${index} indices are invalid`);
    if (item.transform.length !== 16) throw new Error(`mesh preview ${index} transform is invalid`);
    const vertices = item.vertices.map((entry, vertexIndex) => finite(entry, `mesh preview ${index} vertex ${vertexIndex}`));
    const indices = item.indices.map((entry, indexIndex) => boundedInt(entry, `mesh preview ${index} index ${indexIndex}`, vertices.length / 3 - 1));
    const transform = item.transform.map((entry, transformIndex) => finite(entry, `mesh preview ${index} transform ${transformIndex}`));
    for (let vertexIndex = 0; vertexIndex < vertices.length; vertexIndex += 3) {
      const x = vertices[vertexIndex], y = vertices[vertexIndex + 1], z = vertices[vertexIndex + 2];
      const world = [transform[0] * x + transform[4] * y + transform[8] * z + transform[12], transform[1] * x + transform[5] * y + transform[9] * z + transform[13], transform[2] * x + transform[6] * y + transform[10] * z + transform[14]];
      for (let axis = 0; axis < 3; axis += 1) { min[axis] = Math.min(min[axis], world[axis]); max[axis] = Math.max(max[axis], world[axis]); }
    }
    const color = item.color === undefined ? undefined : item.color;
    if (color !== undefined && (!Array.isArray(color) || color.length !== 3 || color.some((entry) => !Number.isFinite(Number(entry)) || Number(entry) < 0 || Number(entry) > 255))) throw new Error(`mesh preview ${index} color is invalid`);
    triangles += indices.length / 3;
    return { name: item.name.slice(0, 200), vertices, indices, transform, ...(color ? { color: color.map(Number) as [number, number, number] } : {}) };
  });
  if (triangles < 1 || triangles > MAX_MESH_TRIANGLES) throw new Error(`mesh preview exceeds ${MAX_MESH_TRIANGLES} triangles`);
  if (value.triangles !== triangles) throw new Error("mesh preview triangle count does not match geometry");
  const calculatedBounds = { min: min as [number, number, number], max: max as [number, number, number], center: min.map((entry, index) => (entry + max[index]) / 2) as [number, number, number], size: min.map((entry, index) => max[index] - entry) as [number, number, number] };
  for (let axis = 0; axis < 3; axis += 1) if (Math.abs(calculatedBounds.min[axis] - declaredMin[axis]) > 0.001 || Math.abs(calculatedBounds.max[axis] - declaredMax[axis]) > 0.001 || Math.abs(calculatedBounds.center[axis] - declaredCenter[axis]) > 0.001 || Math.abs(calculatedBounds.size[axis] - declaredSize[axis]) > 0.001) throw new Error("mesh preview bounds do not match geometry");
  const result = { version: 1 as const, triangles, meshes, bounds: calculatedBounds, pivot };
  if (Buffer.byteLength(JSON.stringify(result), "utf8") > MAX_MESH_PREVIEW_BYTES) throw new Error(`mesh preview exceeds ${MAX_MESH_PREVIEW_BYTES} bytes`);
  return result;
}

function safeStem(name: string): string { return name.replace(/\.fbx$/i, "").replace(/[^a-zA-Z0-9_-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 80) || "mesh"; }
function hashBytes(bytes: Uint8Array): string { return createHash("sha256").update(bytes).digest("hex"); }
export { validateMeshImportSpec } from "./mesh-import-spec.js";
function meshOps(name: string, assetId: string, preview: MeshPreview) {
  return [{ action: "build" as const, args: {
    kind: "prop", name, center: preview.bounds.center, parts: [{ id: "mesh-bounds", shape: "box", pos: [0, 0, 0], size: preview.bounds.size.map((entry) => Math.max(entry, 0.001)), color: [180, 180, 180] }],
    assetId, meshImport: { version: 1, assetId, originalBounds: preview.bounds, pivot: preview.pivot, center: preview.bounds.center, size: preview.bounds.size, rotation: [0, 0, 0] }, meshPreview: preview,
  } }];
}

export class MeshImportService {
  private records: MeshImportRecord[] | null = null;
  private tail: Promise<unknown> = Promise.resolve();
  private readonly api: UploadApi;
  constructor(private readonly bridge: Pick<Bridge, "getConfig">, private readonly library: LibraryStore, private readonly stateFile = MESH_IMPORT_STATE_PATH, api: Partial<UploadApi> = {}) {
    this.api = { upload: uploadMeshAsset, poll: pollMeshUpload, ...api };
  }

  async list(): Promise<MeshImportRecord[]> { return [...(await this.load())].map((record) => ({ ...record })).sort((a, b) => b.updated.localeCompare(a.updated)); }
  async import(input: { name: string; bytes: Uint8Array; preview: unknown; options?: UiImageUploadOptions }): Promise<MeshImportResult> {
    validateFbx(input.name, input.bytes);
    const preview = validateMeshPreview(input.preview);
    const hash = hashBytes(input.bytes);
    const existing = (await this.load()).find((record) => record.hash === hash);
    if (existing?.status === "approved" || existing?.status === "ready") return existing;
    if (existing?.status === "pending" && existing.operationPath) return this.finish(await this.api.poll(this.bridge, existing.operationPath, input.options), existing, input.options);
    if (existing) await this.remove(hash);
    const uploaded = await this.api.upload(this.bridge, input.name, input.bytes, input.options);
    const record: MeshImportRecord = { ...uploaded, hash, name: input.name, preview, updated: new Date().toISOString() };
    if (uploaded.status === "ready") return this.finish(uploaded, record, input.options);
    await this.put(record);
    return record;
  }
  async resume(hash: string, options?: UiImageUploadOptions): Promise<MeshImportResult> {
    const record = (await this.load()).find((entry) => entry.hash === hash);
    if (!record) throw new Error("mesh import record was not found");
    if (record.status !== "pending" || !record.operationPath) return record;
    return this.finish(await this.api.poll(this.bridge, record.operationPath, options), record, options);
  }
  async clearRetry(hash: string): Promise<boolean> { return this.remove(hash); }

  private async finish(uploaded: UiImageUploadResult, prior: MeshImportRecord, _options?: UiImageUploadOptions): Promise<MeshImportResult> {
    const next: MeshImportRecord = { ...prior, ...uploaded, updated: new Date().toISOString() };
    if (uploaded.status === "ready") {
      if (!uploaded.assetId) throw new Error("approved mesh upload did not return an asset ID");
      const ops = meshOps(safeStem(prior.name), uploaded.assetId, prior.preview);
      const entry = await this.library.save({ name: `${safeStem(prior.name)}-${prior.hash.slice(0, 12)}`, filename: `${safeStem(prior.name)}-${prior.hash.slice(0, 12)}`, ops, origin: "user", kind: "saved", category: null });
      next.status = "approved";
      next.libraryFile = entry.file;
      next.ops = ops;
    }
    await this.put(next);
    return next;
  }
  private async load(): Promise<MeshImportRecord[]> {
    if (this.records) return this.records;
    let text: string;
    try { text = await readFile(this.stateFile, "utf8"); } catch (error: any) { if (error?.code === "ENOENT") { this.records = []; return this.records; } throw error; }
    const parsed = JSON.parse(text);
    if (!Array.isArray(parsed) || parsed.length > MAX_MESH_IMPORT_RECORDS) throw new Error("mesh import state is invalid");
    this.records = parsed.map((record) => { if (!isRecord(record) || typeof record.hash !== "string" || !isRecord(record.preview)) throw new Error("mesh import state record is invalid"); return { ...record, preview: validateMeshPreview(record.preview) } as MeshImportRecord; });
    return this.records;
  }
  private async put(record: MeshImportRecord): Promise<void> { await this.write((records) => { const index = records.findIndex((entry) => entry.hash === record.hash); if (index >= 0) records[index] = record; else records.unshift(record); if (records.length > MAX_MESH_IMPORT_RECORDS) records.length = MAX_MESH_IMPORT_RECORDS; }); }
  private async remove(hash: string): Promise<boolean> { let removed = false; await this.write((records) => { const next = records.filter((entry) => entry.hash !== hash); removed = next.length !== records.length; records.splice(0, records.length, ...next); }); return removed; }
  private async write(work: (records: MeshImportRecord[]) => void): Promise<void> { const run = async () => { const current = await this.load(); const next = current.map((record) => ({ ...record, preview: structuredClone(record.preview), ...(record.ops ? { ops: structuredClone(record.ops) } : {}) })); work(next); const encoded = JSON.stringify(next, null, 2); if (Buffer.byteLength(encoded, "utf8") > 8 * 1024 * 1024) throw new Error("mesh import state exceeds 8 MiB"); await writeAtomicFile(this.stateFile, encoded, { mode: 0o600 }); this.records = next; }; const result = this.tail.then(run, run); this.tail = result.then(() => undefined, () => undefined); await result; }
}

export { meshOps };
