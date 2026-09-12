import { mkdir, readFile, readdir } from "node:fs/promises";
import { readFileSync } from "node:fs";
import path from "node:path";
import os from "node:os";
import { DATA_DIR } from "./data-paths.js";
import { writeAtomicFile } from "./atomic-file.js";
import { saveGeneratedFiles } from "./generated-files.js";
import { normalizeEffect, toVfxProject, validateVfxProject, energySequencePreset, compositionPreset, type VfxProject, type VfxEffect as CompositionEffect } from "../viewer/vfx-model.js";
// @ts-expect-error shared browser/server ESM module has no generated declaration file.
import { normalizeCurve, sampleCurve } from "../viewer/vfx-curves.js";

export type VfxColor = [number, number, number];
export type VfxPoint = [number, number, number];
export type VfxNumberKey = { time: number; value: number };
export type VfxColorKey = { time: number; color: VfxColor };

export type VfxEffect = {
  kind: "emitter" | "beam" | "trail";
  name: string;
  rate: number;
  lifetime: [number, number];
  speed: [number, number];
  size: VfxNumberKey[];
  transparency: VfxNumberKey[];
  colors: VfxColorKey[];
  texture: string;
  width: number;
  attachment0: VfxPoint;
  attachment1: VfxPoint;
};

export type VfxPreset = { id: string; name: string; updated: string; effect: CompositionEffect | VfxProject };

const MAX_PRESETS = 100;
const MAX_BYTES = 8 * 1024 * 1024;
export const VFX_LIBRARY_PATH = path.join(DATA_DIR, "vfx-library.json");
const builtinTextures = new Map<string, string>();
async function builtinTexture(name: string) {
  if (!["sparkles", "smoke", "fire"].includes(name)) throw new Error("Unknown built-in particle texture");
  if (builtinTextures.has(name)) return builtinTextures.get(name)!;
  const versions = path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local"), "Roblox", "Versions");
  for (const version of await readdir(versions, { withFileTypes: true })) {
    if (!version.isDirectory() || !/^version-[a-f0-9]+$/.test(version.name)) continue;
    try {
      const bytes = await readFile(path.join(versions, version.name, "content", "textures", "particles", `${name}_main.dds`));
      if (bytes.length > 256 * 1024 || bytes.toString("ascii", 0, 4) !== "DDS ") throw new Error("Invalid built-in DDS texture");
      const data = bytes.toString("base64"); builtinTextures.set(name, data); return data;
    } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
  }
  throw new Error("Built-in texture requires a local Roblox installation");
}

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));
const point = (value: unknown, fallback: VfxPoint): VfxPoint => Array.isArray(value) && value.length === 3 && value.every((item) => Number.isFinite(Number(item)))
  ? value.map(Number) as VfxPoint : [...fallback];
const color = (value: unknown, fallback: VfxColor): VfxColor => Array.isArray(value) && value.length === 3 && value.every((item) => Number.isFinite(Number(item)))
  ? value.map((item) => clamp(Number(item), 0, 255)) as VfxColor : [...fallback];

export const VFX_PRESETS: Record<string, Omit<VfxEffect, "name">> = {
  fire: { kind: "emitter", rate: 28, lifetime: [0.45, 0.9], speed: [1.5, 3.2], size: [{ time: 0, value: 0.35 }, { time: 1, value: 0.08 }], transparency: [{ time: 0, value: 0.05 }, { time: 0.8, value: 0.35 }, { time: 1, value: 1 }], colors: [{ time: 0, color: [255, 238, 130] }, { time: 0.55, color: [255, 104, 24] }, { time: 1, color: [110, 24, 8] }], texture: "", width: 0.2, attachment0: [0, 0, 0], attachment1: [0, 2, 0] },
  smoke: { kind: "emitter", rate: 12, lifetime: [1.2, 2.4], speed: [0.2, 0.8], size: [{ time: 0, value: 0.25 }, { time: 1, value: 1.2 }], transparency: [{ time: 0, value: 0.35 }, { time: 0.7, value: 0.55 }, { time: 1, value: 1 }], colors: [{ time: 0, color: [95, 100, 110] }, { time: 1, color: [35, 38, 48] }], texture: "", width: 0.35, attachment0: [0, 0, 0], attachment1: [0, 1, 0] },
  magic: { kind: "emitter", rate: 22, lifetime: [0.7, 1.5], speed: [0.3, 1.4], size: [{ time: 0, value: 0.12 }, { time: 0.5, value: 0.32 }, { time: 1, value: 0 }], transparency: [{ time: 0, value: 0.15 }, { time: 1, value: 1 }], colors: [{ time: 0, color: [140, 90, 255] }, { time: 1, color: [45, 210, 255] }], texture: "", width: 0.18, attachment0: [-0.8, 0, 0], attachment1: [0.8, 0, 0] },
};

export function defaultVfxEffect(preset = "fire", kind: VfxEffect["kind"] = "emitter"): VfxEffect {
  const base = VFX_PRESETS[preset] ?? VFX_PRESETS.fire;
  return validateVfxEffect({ ...base, kind, name: preset });
}

export function validateVfxEffect(input: unknown): VfxEffect {
  if (!input || typeof input !== "object") throw new Error("VFX effect must be an object");
  const raw = input as Record<string, unknown>;
  const kind = raw.kind === "beam" || raw.kind === "trail" ? raw.kind : "emitter";
  const range = (value: unknown, fallback: [number, number], max: number): [number, number] => {
    if (!Array.isArray(value) || value.length !== 2) return [...fallback];
    const numbers = value.map(Number);
    if (!numbers.every(Number.isFinite)) throw new Error("VFX ranges must be finite");
    return [clamp(Math.min(...numbers), 0, max), clamp(Math.max(...numbers), 0, max)];
  };
  const name = typeof raw.name === "string" && raw.name.trim() ? raw.name.trim().slice(0, 80) : "VFX Effect";
  return {
    kind, name, rate: clamp(Number.isFinite(Number(raw.rate)) ? Number(raw.rate) : 28, 0, 10000),
    lifetime: range(raw.lifetime, [0.5, 1], 60), speed: range(raw.speed, [0, 1], 500),
    size: normalizeCurve(raw.size ?? [{ time: 0, value: 0.25 }, { time: 1, value: 0 }], "size") as VfxNumberKey[],
    transparency: normalizeCurve(raw.transparency ?? [{ time: 0, value: 0 }, { time: 1, value: 1 }], "transparency") as VfxNumberKey[],
    colors: normalizeCurve(raw.colors ?? [{ time: 0, color: [255, 255, 255] }, { time: 1, color: [255, 255, 255] }], "colors", { color: true }) as VfxColorKey[],
    texture: typeof raw.texture === "string" ? raw.texture.slice(0, 512) : "",
    width: clamp(Number.isFinite(Number(raw.width)) ? Number(raw.width) : 0.2, 0.001, 100),
    attachment0: point(raw.attachment0, [0, 0, 0]), attachment1: point(raw.attachment1, [0, 2, 0]),
  };
}

export function validateVfxDocument(input: unknown): CompositionEffect | VfxProject {
  return input && typeof input === "object" && "version" in input && input.version === 2 ? validateVfxProject(input) : normalizeEffect(input);
}

export function sampleKeys<T extends VfxNumberKey | VfxColorKey>(keys: T[], time: number): T {
  return sampleCurve(keys, time) as T;
}

export function sampleVfx(effectInput: unknown, count = 32, seed = 7) {
  const effect = validateVfxEffect(effectInput);
  let state = seed >>> 0;
  const random = () => { state = (1664525 * state + 1013904223) >>> 0; return state / 0x100000000; };
  return Array.from({ length: Math.min(256, Math.max(1, Math.floor(count))) }, () => {
    const age = random();
    const velocity = effect.speed[0] + random() * (effect.speed[1] - effect.speed[0]);
    const angle = random() * Math.PI * 2;
    const height = velocity * age;
    return { position: [Math.cos(angle) * velocity * 0.18 * age, height, Math.sin(angle) * velocity * 0.18 * age] as VfxPoint, size: (sampleKeys(effect.size, age) as VfxNumberKey).value, transparency: (sampleKeys(effect.transparency, age) as VfxNumberKey).value, color: (sampleKeys(effect.colors, age) as VfxColorKey).color };
  });
}

export type RobloxVfxInsert = { version: 1 | 2; name: string; parent?: string; project?: VfxProject; effects: Array<{ className: "ParticleEmitter" | "Beam" | "Trail"; properties: Record<string, unknown>; attachments?: { a0: VfxPoint; a1: VfxPoint } }> };
export function toRobloxInsert(effectInput: unknown, parent?: string): RobloxVfxInsert {
  if (effectInput && typeof effectInput === "object" && "version" in effectInput && effectInput.version === 2) {
    const project = validateVfxProject(effectInput);
    validateNativeTextures(project);
    return { version: 2, name: project.name, ...(parent ? { parent } : {}), project, effects: [] };
  }
  const effect = validateVfxEffect(effectInput);
  const className = effect.kind === "emitter" ? "ParticleEmitter" : effect.kind === "beam" ? "Beam" : "Trail";
  const properties: Record<string, unknown> = className === "ParticleEmitter"
    ? { Rate: effect.rate, Lifetime: effect.lifetime, Speed: effect.speed, Texture: effect.texture, Size: effect.size, Transparency: effect.transparency, Color: effect.colors }
    : className === "Beam"
      ? { Texture: effect.texture, Width0: effect.width, Width1: effect.width, Transparency: effect.transparency, Color: effect.colors }
      : { Texture: effect.texture, WidthScale: [{ time: 0, value: effect.width }, { time: 1, value: effect.width }], Lifetime: effect.lifetime[1], Transparency: effect.transparency, Color: effect.colors };
  return { version: 1, name: effect.name, ...(parent ? { parent } : {}), effects: [{ className, properties, attachments: { a0: effect.attachment0, a1: effect.attachment1 } }] };
}

function validateNativeTextures(project: VfxProject) {
  for (const layer of project.layers) {
    const texture = layer.effect.texture;
    if (texture && !/^rbxassetid:\/\/\d+$/.test(texture) && !/^rbxasset:\/\/textures\/particles\/(sparkles|smoke|fire)_main\.dds$/.test(texture)) throw new Error(`${layer.effect.name}: native export requires a Roblox asset texture; HTTPS textures are preview-only`);
  }
}

export function vfxRuntimeSource(input: unknown): string {
  const project = toVfxProject(input); validateNativeTextures(project);
  const runtime = readFileSync(new URL("../viewer/vfx-runtime.luau", import.meta.url), "utf8");
  const json = JSON.stringify(project); let equals = "="; while (json.includes(`]${equals}]`)) equals += "=";
  return `-- Generated by BuildKit VFX Studio. Client visual effects only.\nlocal Runtime = (function()\n${runtime}\nend)()\nlocal project = game:GetService("HttpService"):JSONDecode([${equals}[${json}]${equals}])\nreturn { project = project, play = function(parent, origin, options) return Runtime.play(project, parent, origin, options) end }\n`;
}

export async function saveVfxExport(input: unknown, parent?: string) {
  const effect = validateVfxDocument(input), request = toRobloxInsert(effect, parent);
  const saved = await saveGeneratedFiles("vfx", [{ name: "effect.json", source: JSON.stringify(effect, null, 2) }, { name: "roblox-insert.json", source: JSON.stringify(request, null, 2) }, { name: "VfxPlayer.luau", source: await vfxRuntimeSource(effect) }, { name: "README.txt", source: "Create a client ModuleScript from VfxPlayer.luau. Call require(module).play(workspace, CFrame.new(...)) and retain the returned handle; handle.stop() cancels and cleans up all owned effects. options.looping overrides the authored loop. Never use visual particles for authoritative hit detection. Shape geometry and particle simulation are browser approximations; verify native appearance and permitted textures in Studio. No assets were uploaded. Export preserves all layer timing, curves and motion. Screen effects and glow affect only the local camera. Avoid flashing effects for photosensitive audiences." }]);
  return { request, saved };
}

export class VfxLibrary {
  private entries: VfxPreset[] | null = null;
  private tail: Promise<unknown> = Promise.resolve();
  constructor(private readonly file = VFX_LIBRARY_PATH) {}
  private async load() {
    if (this.entries) return this.entries;
    let text: string;
    try {
      text = await readFile(this.file, "utf8");
    } catch (error: any) {
      if (error?.code === "ENOENT") { this.entries = []; return this.entries; }
      throw error;
    }
    if (Buffer.byteLength(text) > MAX_BYTES) throw new Error(`VFX library exceeds ${MAX_BYTES} bytes`);
    let parsed: unknown;
    try { parsed = JSON.parse(text); } catch (error) { throw new Error(`Invalid VFX library JSON: ${error instanceof Error ? error.message : String(error)}`); }
    if (!Array.isArray(parsed) || parsed.length > MAX_PRESETS) throw new Error(`VFX library must contain at most ${MAX_PRESETS} presets`);
    this.entries = parsed.map((item, index) => {
      if (!item || typeof item !== "object") throw new Error(`VFX preset ${index} is invalid`);
      const raw = item as Record<string, unknown>;
      if (typeof raw.id !== "string" || !raw.id || typeof raw.name !== "string" || !raw.name || typeof raw.updated !== "string") throw new Error(`VFX preset ${index} metadata is invalid`);
      return { id: raw.id, name: raw.name.slice(0, 80), updated: raw.updated, effect: validateVfxDocument(raw.effect) };
    });
    return this.entries;
  }
  async list() { return [...(await this.load())].sort((a, b) => b.updated.localeCompare(a.updated)); }
  async save(input: unknown) {
    const raw = input as Record<string, unknown>;
    const effect = validateVfxDocument(raw?.effect ?? raw);
    const name = typeof raw?.name === "string" && raw.name.trim() ? raw.name.trim().slice(0, 80) : effect.name;
    return this.write((entries) => {
      const entry = { id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`, name, updated: new Date().toISOString(), effect: { ...effect, name } };
      const requestedId = typeof raw?.id === "string" ? raw.id : undefined;
      const idIndex = requestedId ? entries.findIndex((item) => item.id === requestedId) : -1;
      if (requestedId && idIndex < 0) throw new Error("VFX preset id was not found");
      const nameIndex = entries.findIndex((item) => item.name.toLowerCase() === name.toLowerCase());
      if (nameIndex >= 0 && nameIndex !== idIndex) throw new Error("VFX preset name already exists; pass its id to replace it");
      if (idIndex >= 0) {
        const saved = { ...entry, id: entries[idIndex].id };
        entries[idIndex] = saved;
        return saved;
      }
      else {
        if (entries.length >= MAX_PRESETS) throw new Error(`VFX library is full (${MAX_PRESETS} presets); replace an existing preset by id`);
        entries.unshift(entry);
      }
      return entry;
    });
  }
  async remove(id: string) { return this.write((entries) => { const before = entries.length; const next = entries.filter((item) => item.id !== id); entries.splice(0, entries.length, ...next); return before !== next.length; }); }
  private write<T>(work: (entries: VfxPreset[]) => T): Promise<T> {
    const run = async () => {
      const current = await this.load();
      const entries = structuredClone(current);
      const result = work(entries);
      const encoded = JSON.stringify(entries, null, 2);
      if (Buffer.byteLength(encoded, "utf8") > MAX_BYTES) throw new Error(`VFX library exceeds ${MAX_BYTES} bytes`);
      await mkdir(path.dirname(this.file), { recursive: true });
      await writeAtomicFile(this.file, encoded, { mode: 0o600 });
      this.entries = entries;
      return result;
    };
    const result = this.tail.then(run, run); this.tail = result.then(() => undefined, () => undefined); return result;
  }
}

export type VfxHttpContext = { method?: string; path: string; query: URLSearchParams; readJson: () => Promise<unknown>; json: (status: number, value: unknown) => void; insert?: (request: RobloxVfxInsert) => Promise<unknown> };
export function createVfxHttpHandler(library = new VfxLibrary(), insert?: (request: RobloxVfxInsert) => Promise<unknown>) {
  return async (context: VfxHttpContext): Promise<boolean> => {
    if (!context.path.startsWith("/vfx/")) return false;
    try {
      if (context.path === "/vfx/builtin-texture" && context.method === "GET") { context.json(200, { ok: true, data: await builtinTexture(context.query.get("name") || "") }); return true; }
      if (context.path === "/vfx/presets" && context.method === "GET") { context.json(200, { ok: true, presets: await library.list() }); return true; }
      if (context.path === "/vfx/defaults" && context.method === "GET") { context.json(200, { ok: true, presets: VFX_PRESETS, compositions: { energy: energySequencePreset(), impact: compositionPreset(), magic: compositionPreset("magic"), beam: compositionPreset("beam"), trail: compositionPreset("trail"), fire: compositionPreset("fire") } }); return true; }
      if (context.path === "/vfx/presets" && context.method === "POST") { context.json(200, { ok: true, preset: await library.save(await context.readJson()) }); return true; }
      if (context.path === "/vfx/presets" && context.method === "DELETE") { const removed = await library.remove(context.query.get("id") ?? ""); context.json(removed ? 200 : 404, { ok: removed }); return true; }
      if (context.path === "/vfx/export" && context.method === "POST") {
        const body = await context.readJson() as Record<string, unknown>;
        const { request, saved } = await saveVfxExport(body.effect ?? body, typeof body.parent === "string" ? body.parent : undefined);
        context.json(200, { ok: true, request, saved }); return true;
      }
      if (context.path === "/vfx/insert" && context.method === "POST") {
        const insertHandler = context.insert ?? insert;
        if (!insertHandler) { context.json(501, { ok: false, error: "VFX insert bridge is not wired" }); return true; }
        const body = await context.readJson() as Record<string, unknown>;
        const { request, saved } = await saveVfxExport(body.effect ?? body, typeof body.parent === "string" ? body.parent : undefined);
        context.json(200, { ok: true, result: await insertHandler(request), saved }); return true;
      }
      context.json(404, { ok: false, error: "Unknown VFX route" }); return true;
    } catch (error) { context.json(400, { ok: false, error: error instanceof Error ? error.message : String(error) }); return true; }
  };
}
