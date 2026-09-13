import { mkdir, readFile, unlink } from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { DATA_DIR } from "./data-paths.js";
import { writeAtomicFile } from "./atomic-file.js";
import { validateStageOps } from "./stage-share.js";
// @ts-ignore shared browser contract
import { validateTerrain } from "../viewer/terrain-data.js";
// @ts-ignore shared browser contract
import { validateDirectorVfx } from "../viewer/director-vfx-model.js";

const vec3 = z.array(z.number().finite().min(-100000).max(100000)).length(3);
const light = z.object({ colour: z.string().regex(/^[0-9a-f]{6}$/i), intensity: z.number().finite().min(0).max(10), azimuth: z.number().finite().min(-360).max(360), elevation: z.number().finite().min(-90).max(90) });
const imageUrl = z.string().max(8 * 1024 * 1024).refine(value => /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(value) || /^\/asset\/[1-9][0-9]*$/.test(value) || /^\/director\/shots\/[a-z0-9-]{8,80}\/sprite\/[0-3]\.png$/.test(value) || /^\/director\/studio-props\/[a-f0-9-]{36}\/[a-zA-Z0-9_-]+\.png$/.test(value), "image must be an embedded image or local asset/Director image URL");
const backdropImage = imageUrl.max(3 * 1024 * 1024);
const camera = z.object({ position: vec3, target: vec3, fov: z.number().finite().min(10).max(120), aspect: z.enum(["16:9", "1:1", "4:3", "9:16"]) });
const authoredJointName = z.string().trim().min(1).max(80);
const authoredJoint = z.object({
	rotation: z.array(z.number().finite().min(-Math.PI * 2).max(Math.PI * 2)).length(3),
	position: z.array(z.number().finite().min(-100).max(100)).length(3).optional(),
}).strict();
const authoredPose = z.object({
	poses: z.record(authoredJointName, authoredJoint),
}).strict().superRefine((value, ctx) => {
	if (Object.keys(value.poses).length === 0) ctx.addIssue({ code: "custom", path: ["poses"], message: "pose needs at least one joint" });
	if (Object.keys(value.poses).length > 32) ctx.addIssue({ code: "custom", path: ["poses"], message: "pose exceeds 32 joints" });
});
const castPose = z.union([z.string().max(80), authoredPose]).default("idle");
const ambient = z.object({ colour: z.string().regex(/^[0-9a-f]{6}$/i), intensity: z.number().finite().min(0).max(10) });
const lighting = z.object({
  key: light.optional(),
  fill: light.optional(), rim: light.optional(),
  ambient: ambient.optional(),
  background: z.string().regex(/^[0-9a-f]{6}$/i), backdrop: backdropImage.optional(), transparent: z.boolean().default(false), ground: z.boolean().default(false), grid: z.boolean().default(false), shadows: z.boolean().default(true), exposure: z.number().finite().min(0.1).max(3).default(1),
  backgroundMode: z.enum(["solid", "gradient", "skybox", "transparent", "image"]).optional(),
  gradientTop: z.string().regex(/^[0-9a-f]{6}$/i).optional(),
  skybox: z.array(z.string().regex(/^\/asset\/[1-9][0-9]*$/)).length(6).optional(),
}).superRefine((value, ctx) => {
	if (value.backgroundMode === "image" && value.backdrop === undefined) ctx.addIssue({ code: "custom", path: ["backdrop"], message: "image background mode requires a backdrop" });
	if (value.backgroundMode === "skybox" && value.backdrop === undefined && value.skybox === undefined) ctx.addIssue({ code: "custom", path: ["backdrop"], message: "skybox requires a panorama or six skybox faces" });
});
export const directorOutfitSchema = z.object({
  assets: z.array(z.object({ id: z.number().int().positive(), typeId: z.number().int().positive(), order: z.number().int().min(0).max(100).optional(), name: z.string().max(200).optional() })).max(64),
  bodyColors: z.record(z.string(), z.string().max(20)).optional(), scales: z.record(z.string(), z.number().finite()).optional(),
  rigType: z.enum(["R15", "R6"]).default("R15"), hideHead: z.boolean().default(false), hideFace: z.boolean().default(false),
}).strict();
const cast = z.object({ outfitId: z.string().max(40).optional(), outfit: directorOutfitSchema.optional(), sprite: imageUrl.optional(), name: z.string().max(80).default("Avatar"), position: vec3, facing: z.number().finite().min(-360).max(360), pose: castPose, scale: z.number().finite().min(.1).max(3) });
const propOps = z.array(z.object({ action: z.literal("build"), args: z.record(z.string(), z.unknown()) })).min(1).max(128).transform((ops, ctx) => {
  try { return validateStageOps(ops, "Director prop"); }
  catch (error) { ctx.addIssue({ code: "custom", message: error instanceof Error ? error.message : String(error) }); return z.NEVER; }
});
const prop = z.object({ source: z.enum(["library", "asset", "sprite"]), name: z.string().max(200).optional(), presetId: z.string().max(120).optional(), assetId: z.number().int().positive().max(Number.MAX_SAFE_INTEGER).optional(), image: imageUrl.optional(), ops: propOps.optional(), position: vec3, rotation: vec3, scale: z.number().finite().min(.01).max(100).default(1), size: z.array(z.number().finite().positive().max(100000)).length(3).default([2, 2, 2]), colour: z.string().regex(/^[0-9a-f]{6}$/i).default("7aa2d8") });
export const terrainSchema = z.unknown().transform((value, ctx) => {
  try { return validateTerrain(value); }
  catch (error) { ctx.addIssue({ code: "custom", message: String(error) }); return z.NEVER; }
});
export const environmentSchema = z.object({
  version:z.literal(1), ambient:vec3.optional(), outdoorAmbient:vec3.optional(), brightness:z.number().finite().optional(), exposure:z.number().finite().optional(), globalShadows:z.boolean().optional(),
  shadowSoftness:z.number().finite().min(0).max(1).optional(),
  sunDirection:vec3.optional(), moonDirection:vec3.optional(), fogColor:vec3.optional(), fogStart:z.number().finite().optional(), fogEnd:z.number().finite().optional(), diffuseScale:z.number().finite().optional(), specularScale:z.number().finite().optional(),
  skybox:z.array(z.string().max(1024)).length(6).optional(), skyOrientation:vec3.optional(),
  bloom:z.object({strength:z.number().finite(),radius:z.number().finite(),threshold:z.number().finite()}).optional(),
  atmosphere:z.object({density:z.number().finite(),haze:z.number().finite(),color:vec3}).optional(),
  colorCorrection:z.object({brightness:z.number().finite(),contrast:z.number().finite(),saturation:z.number().finite(),tint:vec3}).optional(),
  warnings:z.array(z.string().max(300)).max(32).optional(),
  lights:z.array(z.object({kind:z.enum(['PointLight','SpotLight','SurfaceLight']),position:vec3,direction:vec3,color:vec3,brightness:z.number().finite(),range:z.number().finite(),angle:z.number().finite().optional(),shadows:z.boolean()})).max(32),
});
export const terrainRegionSchema = z.object({ min: vec3, max: vec3 }).strict().superRefine((value, ctx) => {
  const dimensions = value.max.map((n, axis) => Math.ceil(n / 4) - Math.floor(value.min[axis] / 4));
  if (value.max.some((n, axis) => n <= value.min[axis]) || dimensions.some(n => n > 256) || dimensions.reduce((a, b) => a * b, 1) > 1048576) ctx.addIssue({ code: 'custom', message: 'Terrain region must be positive and at most 1048576 grid-aligned voxels (256 per axis)' });
});
const directorVfxSchema = z.unknown().transform((value, ctx) => {
  try { return validateDirectorVfx(value); }
  catch (error) { ctx.addIssue({ code: 'custom', message: String(error) }); return z.NEVER; }
});
const postEffects = z.object({
  shadows:z.number().finite().min(-1).max(1).default(0), highlights:z.number().finite().min(-1).max(1).default(0),
  temperature:z.number().finite().min(-1).max(1).default(0), vibrance:z.number().finite().min(-1).max(1).default(0),
  vignette:z.number().finite().min(0).max(1).default(0), bloom:z.number().finite().min(0).max(3).default(0),
  bloomRadius:z.number().finite().min(0).max(1).default(.35), bloomThreshold:z.number().finite().min(0).max(4).default(1)
}).strict();
export const directorSceneSchema = z.object({ camera, lighting, cast: z.array(cast).max(4), props: z.array(prop).max(64), vfx: directorVfxSchema.optional(), terrain: terrainSchema.optional(), environment:environmentSchema.optional(), postEffects:postEffects.optional() }).strict();
export type DirectorScene = z.infer<typeof directorSceneSchema>;

const shotSchema = z.object({ id: z.string().regex(/^[a-z0-9-]{8,80}$/), name: z.string().min(1).max(80), capturedAt: z.string().max(40), image: z.string().regex(/^shots\/[a-z0-9-]{8,80}\.png$/), width: z.number().int().positive(), height: z.number().int().positive(), scene: directorSceneSchema });
export type DirectorShot = z.infer<typeof shotSchema>;
const indexSchema = z.array(shotSchema).max(200);
export const DIRECTOR_DIR = path.join(DATA_DIR, "director");
export const DIRECTOR_INDEX = path.join(DIRECTOR_DIR, "shots.json");

export const DEFAULT_DIRECTOR_SCENE: DirectorScene = {
  camera: { position: [18, 12, 18], target: [0, 4, 0], fov: 45, aspect: "16:9" },
  lighting: { key: { colour: "fff0d0", intensity: 1.8, azimuth: 40, elevation: 55 }, fill: { colour: "d8e5ff", intensity: 0.8, azimuth: -45, elevation: 25 }, rim: { colour: "ffd8b0", intensity: 1.2, azimuth: 160, elevation: 35 }, ambient: { colour: "fff1df", intensity: 0.8 }, background: "121722", transparent: false, ground: false, grid: false, shadows: true, exposure: 1 },
  cast: [{ name: "Hero", position: [0, 0, 0], facing: 180, pose: "idle", scale: 1 }], props: [],
};

export type DirectorCaptureResult = { png: Buffer; sprites?: Buffer[] };
export type DirectorCapture = (scene: DirectorScene, options: { width: number; height: number; id: string }) => Promise<Buffer | DirectorCaptureResult>;
export class DirectorStore {
  private entries: DirectorShot[] | null = null;
  private tail: Promise<unknown> = Promise.resolve();
  constructor(private readonly directory = DIRECTOR_DIR, private readonly index = path.join(directory, "shots.json"), private readonly writeFile = writeAtomicFile) {}
  private async load() {
    if (this.entries) return this.entries;
    try {
      const parsed = indexSchema.safeParse(JSON.parse(await readFile(this.index, "utf8")));
      if (!parsed.success) throw new Error("director shots index has invalid data");
      this.entries = parsed.data;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") this.entries = [];
      else throw error;
    }
    return this.entries;
  }
  private write<T>(work: (entries: DirectorShot[]) => Promise<T> | T) {
    const run = async () => { const current = await this.load(); const entries = structuredClone(current); const result = await work(entries); await mkdir(this.directory, { recursive: true }); await this.writeFile(this.index, JSON.stringify(entries, null, 2), { mode: 0o600 }); this.entries = entries; return result; };
    const queued = this.tail.then(run, run); this.tail = queued.then(() => undefined, () => undefined); return queued;
  }
  async list() { return [...(await this.load())].sort((a, b) => b.capturedAt.localeCompare(a.capturedAt)); }
  async get(id: string) { return (await this.load()).find((entry) => entry.id === id) ?? null; }
  async add(name: unknown, scene: unknown, capture: DirectorCapture, width = 1920, height = 1080) {
    const safeName = z.string().trim().min(1).max(80).parse(name);
    const parsed = directorSceneSchema.parse(scene);
    const dimensions = directorDimensions(parsed.camera.aspect, width, height);
    return this.write(async (entries) => {
      const id = `${Date.now().toString(36)}-${randomUUID().slice(0, 8)}`;
      const image = `${id}.png`;
      if (entries.length >= 200) throw new Error("director shot limit reached; delete a shot before capturing another");
      const captured = await capture(parsed, { width: dimensions.width, height: dimensions.height, id });
      const bytes = Buffer.isBuffer(captured) ? captured : captured.png;
      const sprites = Buffer.isBuffer(captured) ? [] : (captured.sprites ?? []);
      if (bytes.byteLength > 32 * 1024 * 1024) throw new Error("director capture exceeds 32 MiB");
      await mkdir(path.join(this.directory, "shots"), { recursive: true });
      await this.writeFile(path.join(this.directory, "shots", image), bytes);
      const savedScene = structuredClone(parsed);
      if (sprites.length) {
        await mkdir(path.join(this.directory, "sprites"), { recursive: true });
        for (const [index, sprite] of sprites.entries()) {
          if (sprite.byteLength > 8 * 1024 * 1024) throw new Error("director avatar sprite exceeds 8 MiB");
          await this.writeFile(path.join(this.directory, "sprites", `${id}-${index}.png`), sprite);
          if (savedScene.cast[index]) savedScene.cast[index].sprite = `/director/shots/${id}/sprite/${index}.png`;
        }
      }
      const entry: DirectorShot = { id, name: safeName, capturedAt: new Date().toISOString(), image: `shots/${image}`, width: dimensions.width, height: dimensions.height, scene: savedScene };
      entries.unshift(entry); return entry;
    });
  }
  async remove(id: string) {
    const entry = await this.write((entries) => {
      const index = entries.findIndex((entry) => entry.id === id); return index < 0 ? null : entries.splice(index, 1)[0];
    });
    if (!entry) return false;
    // Commit the index first: a failed index write must not erase the still-listed image.
    await Promise.all([path.join(this.directory, entry.image), ...entry.scene.cast.map((_, index) => path.join(this.directory, "sprites", `${entry.id}-${index}.png`))].map(file => unlink(file).catch((error: NodeJS.ErrnoException) => { if (error.code !== "ENOENT") throw error; })));
    return true;
  }
  imagePath(entry: DirectorShot) { return path.join(this.directory, entry.image); }
  spritePath(entry: DirectorShot, index: number) { return path.join(this.directory, "sprites", `${entry.id}-${index}.png`); }
}

export function directorDimensions(aspect: DirectorScene["camera"]["aspect"], maxWidth = 1920, maxHeight = 1080) {
  const ratios = { "16:9": 16 / 9, "1:1": 1, "4:3": 4 / 3, "9:16": 9 / 16 } as const;
  const ratio = ratios[aspect];
  const width = Math.min(1920, Math.max(256, Math.floor(maxWidth)), Math.floor(Math.max(256, maxHeight) * ratio));
  const height = Math.min(1080, Math.max(256, Math.floor(maxHeight)), Math.floor(width / ratio));
  return { width, height };
}

export type DirectorHttpDeps = {
  guardUiRequest: (req: any, res: any) => boolean;
  isJsonRequest: (req: any) => boolean;
  readJson: (req: any, maxBytes: number) => Promise<unknown>;
  json: (res: any, status: number, value: unknown) => void;
  capture: DirectorCapture;
  store?: DirectorStore;
};
export async function handleDirectorRequest(req: any, res: any, deps: DirectorHttpDeps): Promise<boolean> {
  const url = new URL(req.url || "/", "http://127.0.0.1");
  if (!url.pathname.startsWith("/director/")) return false;
  if (!deps.guardUiRequest(req, res)) return true;
  const store = deps.store ?? new DirectorStore();
  try {
    if (req.method === "GET" && url.pathname === "/director/defaults") { deps.json(res, 200, { ok: true, scene: DEFAULT_DIRECTOR_SCENE }); return true; }
    if (req.method === "GET" && url.pathname === "/director/shots") { deps.json(res, 200, { ok: true, shots: await store.list() }); return true; }
    if (req.method === "GET" && /^\/director\/shots\/[a-z0-9-]{8,80}\.png$/.test(url.pathname)) {
      const id = url.pathname.slice("/director/shots/".length, -4); const entry = await store.get(id); if (!entry) { deps.json(res, 404, { ok: false, error: "shot not found" }); return true; }
      res.writeHead(200, { "content-type": "image/png", "cache-control": "private, max-age=3600", "x-content-type-options": "nosniff" }); res.end(await readFile(store.imagePath(entry))); return true;
    }
    const spriteMatch = /^\/director\/shots\/([a-z0-9-]{8,80})\/sprite\/(\d+)\.png$/.exec(url.pathname);
    if (req.method === "GET" && spriteMatch) {
      const entry = await store.get(spriteMatch[1]); const index = Number(spriteMatch[2]);
      if (!entry || !Number.isInteger(index) || index < 0 || index >= entry.scene.cast.length) { deps.json(res, 404, { ok: false, error: "sprite not found" }); return true; }
      res.writeHead(200, { "content-type": "image/png", "cache-control": "private, max-age=3600", "x-content-type-options": "nosniff" }); res.end(await readFile(store.spritePath(entry, index))); return true;
    }
    if (req.method === "DELETE" && url.pathname === "/director/shots") { const id = z.string().regex(/^[a-z0-9-]{8,80}$/).parse(url.searchParams.get("id")); const removed = await store.remove(id); deps.json(res, removed ? 200 : 404, { ok: removed, ...(removed ? {} : { error: "shot not found" }) }); return true; }
    if (req.method === "POST" && (url.pathname === "/director/shots" || url.pathname === "/director/scene")) {
      if (!deps.isJsonRequest(req)) { deps.json(res, 415, { ok: false, error: "expected application/json" }); return true; }
      const body = await deps.readJson(req, 16 * 1024 * 1024); const scene = directorSceneSchema.parse((body as any).scene ?? body);
      if (url.pathname === "/director/scene") { deps.json(res, 200, { ok: true, scene }); return true; }
      const shot = await store.add((body as any).name ?? "Director shot", scene, deps.capture); deps.json(res, 200, { ok: true, shot }); return true;
    }
    deps.json(res, 404, { ok: false, error: "unknown director route" });
  } catch (error) { deps.json(res, 400, { ok: false, error: error instanceof Error ? error.message : String(error) }); }
  return true;
}
