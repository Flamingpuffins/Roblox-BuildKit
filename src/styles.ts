// Style pack store I/O — mirrors config.ts: the durable store is ~/.buildkit
// (decision 0.6). Packs live in ~/.buildkit/styles/<slug>/, NOT in the repo — they
// contain PNGs of the user's own places and are large. BUILDKIT_STYLES_DIR overrides.
// No secrets here, so no chmod dance unlike config.ts.
import { mkdir, readFile, writeFile, readdir, stat } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import os from "node:os";
import path from "node:path";
import { parseProfile, type Profile } from "./style.js";
import { atomicWriteFile } from "./atomic-file.js";

export const STYLES_DIR = process.env.BUILDKIT_STYLES_DIR ?? path.join(os.homedir(), ".buildkit", "styles");

export interface PackManifestEntry {
  file: string;
  label: string;
  kind: string;
  source: "capture" | "import";
}

export interface Pack {
  name: string;
  dir: string;
  profile: Profile | null; // nullable — shots-only packs are valid and useful (0.7)
  brief: string | null;
  manifest: PackManifestEntry[];
}

export interface PackSummary {
  name: string;
  created: string;
  hasProfile: boolean;
  hasBrief: boolean;
  shotCount: number;
}

// Slugify pack names to [a-z0-9-] (lowercase, spaces/dots -> dashes). Names with path
// separators or ".." are REJECTED, not silently rewritten — a traversal that becomes a
// legit-looking dir is worse than an error.
export function slugify(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

export function packDir(name: string): string {
  if (typeof name !== "string" || name === "" || name === "." || name === ".." || name.includes("..") || /[\\/]/.test(name)) {
    throw new Error(`invalid pack name: "${String(name)}" (no path separators or traversal)`);
  }
  const slug = slugify(name);
  if (!slug) throw new Error(`invalid pack name: "${name}"`);
  return path.join(STYLES_DIR, slug);
}

async function readIfExists(file: string): Promise<string | null> {
  try {
    return await readFile(file, "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw e;
  }
}

// A pack whose profile.json is corrupt or from a newer schema fails loudly here —
// never silently mis-applied (schema versioning, §2).
export async function loadPack(name: string): Promise<Pack> {
  const dir = packDir(name);
  const pack: Pack = { name: slugify(name), dir, profile: null, brief: null, manifest: [] };
  const prof = await readIfExists(path.join(dir, "profile.json"));
  if (prof !== null) pack.profile = parseProfile(JSON.parse(prof));
  pack.brief = await readIfExists(path.join(dir, "brief.md"));
  const manifest = await readIfExists(path.join(dir, "shots", "manifest.json"));
  if (manifest !== null) {
    const parsed = JSON.parse(manifest);
    pack.manifest = Array.isArray(parsed) ? parsed : [];
  }
  return pack;
}

export async function savePack(name: string, data: { profile?: Profile | unknown; brief?: string }): Promise<string> {
  const dir = packDir(name);
  await mkdir(dir, { recursive: true });
  if (data.profile) {
    // Parse before writing so legacy v1 profiles are migrated in memory and all
    // newly persisted artifacts are canonical V2.  This also prevents a corrupt
    // profile from being made durable by a convenience store API.
    const profile = parseProfile(data.profile);
    await atomicWriteFile(path.join(dir, "profile.json"), JSON.stringify(profile, null, 2));
  }
  if (data.brief !== undefined) {
    await atomicWriteFile(path.join(dir, "brief.md"), data.brief);
  }
  return dir;
}

export async function saveBrief(name: string, text: string): Promise<string> {
  const dir = packDir(name);
  await mkdir(dir, { recursive: true });
  const p = path.join(dir, "brief.md");
  await atomicWriteFile(p, text);
  return p;
}

async function loadManifest(name: string): Promise<PackManifestEntry[]> {
  const m = await readIfExists(path.join(packDir(name), "shots", "manifest.json"));
  if (m === null) return [];
  const parsed = JSON.parse(m);
  return Array.isArray(parsed) ? parsed : [];
}

async function writeManifest(name: string, manifest: PackManifestEntry[]): Promise<void> {
  await atomicWriteFile(path.join(packDir(name), "shots", "manifest.json"), JSON.stringify(manifest, null, 2));
}

// Atomic file replacement protects readers from partial JSON, but a read-modify-write
// still needs serialization or concurrent appends can both persist the same old base.
const manifestQueues = new Map<string, Promise<void>>();

async function withManifestLock<T>(name: string, action: () => Promise<T>): Promise<T> {
  const key = slugify(name);
  const prior = manifestQueues.get(key) ?? Promise.resolve();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const tail = prior.then(() => gate);
  manifestQueues.set(key, tail);
  await prior;
  try {
    return await action();
  } finally {
    release();
    if (manifestQueues.get(key) === tail) manifestQueues.delete(key);
  }
}

// Record a shot (already on disk or not) into the pack's manifest. Returns the manifest.
// The shot BYTES always land on disk via captureWindow's keepAt (or addShots/imports) —
// there is exactly ONE write path, and it isn't base64. This only appends the entry.
export async function recordShot(name: string, file: string, label: string, kind: string, source: "capture" | "import"): Promise<PackManifestEntry[]> {
  const dir = packDir(name);
  await mkdir(path.join(dir, "shots"), { recursive: true });
  return withManifestLock(name, async () => {
    const manifest = await loadManifest(name);
    manifest.push({ file, label, kind, source });
    await writeManifest(name, manifest);
    return manifest;
  });
}

// Absolute path of a shot inside a pack (for reading its bytes).
export function shotPath(name: string, file: string): string {
  return path.join(packDir(name), "shots", file);
}

// PNG / JPEG / GIF magic bytes — validate by content, not extension.
const IMAGE_MAGIC: { magic: number[]; ext: string; mime: string }[] = [
  { magic: [0x89, 0x50, 0x4e, 0x47], ext: ".png", mime: "image/png" },
  { magic: [0xff, 0xd8, 0xff], ext: ".jpg", mime: "image/jpeg" },
  { magic: [0x47, 0x49, 0x46, 0x38], ext: ".gif", mime: "image/gif" },
];
function sniffImage(buf: Buffer): string | null {
  for (const { magic, ext } of IMAGE_MAGIC) {
    if (buf.length >= magic.length && magic.every((b, i) => buf[i] === b)) return ext;
  }
  return null;
}

export function imageMime(buf: Buffer): string | null {
  for (const { magic, mime } of IMAGE_MAGIC) {
    if (buf.length >= magic.length && magic.every((byte, index) => buf[index] === byte)) return mime;
  }
  return null;
}

async function writeUniqueImportedShot(shotsDir: string, slug: string, ext: string, buf: Buffer): Promise<string> {
  for (let attempt = 0; attempt < 8; attempt++) {
    const file = `${slug}-${Date.now()}-${randomUUID().slice(0, 12)}${ext}`;
    try {
      // Exclusive creation makes the no-overwrite guarantee hold even across
      // processes; the UUID makes the retry path vanishingly rare.
      await writeFile(path.join(shotsDir, file), buf, { flag: "wx" });
      return file;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
  }
  throw new Error(`could not allocate a unique shot filename for "${slug}"`);
}

// B.4 — import arbitrary user screenshots into a pack (creates the pack if absent;
// this is how a shots-only pack is born). The pack has no profile and that's fine.
export async function addShots(name: string, files: { path: string; label: string; kind?: string }[]): Promise<PackManifestEntry[]> {
  if (files.length === 0) throw new Error("addShots: no files given");
  const dir = packDir(name);
  const shotsDir = path.join(dir, "shots");
  await mkdir(shotsDir, { recursive: true });
  for (const f of files) {
    const buf = await readFile(f.path); // missing file throws a real ENOENT
    const ext = sniffImage(buf);
    if (!ext) throw new Error(`not an image (magic bytes): ${f.path}`);
    const slug = slugify(f.label) || slugify(path.basename(f.path, path.extname(f.path))) || "shot";
    const file = await writeUniqueImportedShot(shotsDir, slug, ext, buf);
    await recordShot(name, file, f.label, f.kind ?? "user", "import");
  }
  return loadManifest(name);
}

export async function listPacks(): Promise<PackSummary[]> {
  let entries;
  try {
    entries = await readdir(STYLES_DIR, { withFileTypes: true });
  } catch {
    return []; // styles dir doesn't exist yet — that's a valid empty list
  }
  const out: PackSummary[] = [];
  for (const e of entries) {
    if (!e.isDirectory()) continue;
    const dir = path.join(STYLES_DIR, e.name);
    let created = "";
    let hasProfile = false;
    let hasBrief = false;
    let shotCount = 0;
    const prof = await readIfExists(path.join(dir, "profile.json"));
    if (prof !== null) {
      hasProfile = true;
      try {
        const p = JSON.parse(prof);
        if (typeof p?.created === "string") created = p.created;
      } catch {
        /* corrupt profile — list it anyway, loadPack will fail loudly */
      }
    }
    if ((await readIfExists(path.join(dir, "brief.md"))) !== null) hasBrief = true;
    const m = await readIfExists(path.join(dir, "shots", "manifest.json"));
    if (m !== null) {
      try {
        const parsed = JSON.parse(m);
        if (Array.isArray(parsed)) shotCount = parsed.length;
      } catch {
        /* ignore */
      }
    }
    if (!created) {
      try {
        const st = await stat(dir);
        created = st.mtime.toISOString();
      } catch {
        created = "unknown";
      }
    }
    out.push({ name: e.name, created, hasProfile, hasBrief, shotCount });
  }
  out.sort((a, b) => (a.created < b.created ? 1 : -1));
  return out;
}
