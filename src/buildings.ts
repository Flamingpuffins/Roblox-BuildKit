import { mkdir, readFile, readdir, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { parseBuildingSheet, type BuildingSheet } from "./building.js";
import { slugify } from "./styles.js";
import { atomicWriteFile } from "./atomic-file.js";

export const BUILDING_SHEETS_DIR = process.env.BUILDKIT_BUILDING_SHEETS_DIR ?? path.join(os.homedir(), ".buildkit", "building-sheets");

export interface StoredBuildingSheet {
  name: string;
  dir: string;
  sheet: BuildingSheet;
  brief: string | null;
}

export interface BuildingSheetSummary {
  name: string;
  created: string;
  sources: number;
  templates: number;
  hasBrief: boolean;
}

export function buildingSheetDir(name: string): string {
  if (typeof name !== "string" || !name || name === "." || name === ".." || name.includes("..") || /[\\/]/.test(name)) {
    throw new Error(`invalid building sheet name: "${String(name)}" (no path separators or traversal)`);
  }
  const slug = slugify(name);
  if (!slug) throw new Error(`invalid building sheet name: "${name}"`);
  return path.join(BUILDING_SHEETS_DIR, slug);
}

async function readOptional(file: string): Promise<string | null> {
  try {
    return await readFile(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

export async function saveBuildingSheet(name: string, sheet: BuildingSheet | unknown, brief?: string): Promise<string> {
  const dir = buildingSheetDir(name);
  await mkdir(dir, { recursive: true });
  // Validate and migrate before writing so V1 inputs remain usable but all new
  // durable artifacts are canonical V2 sheets.
  const normalized = parseBuildingSheet(sheet);
  await atomicWriteFile(path.join(dir, "sheet.json"), JSON.stringify(normalized, null, 2));
  if (brief !== undefined) await atomicWriteFile(path.join(dir, "brief.md"), brief);
  return dir;
}

export async function saveBuildingBrief(name: string, brief: string): Promise<string> {
  const dir = buildingSheetDir(name);
  await mkdir(dir, { recursive: true });
  const file = path.join(dir, "brief.md");
  await atomicWriteFile(file, brief);
  return file;
}

export async function loadBuildingSheet(name: string): Promise<StoredBuildingSheet> {
  const dir = buildingSheetDir(name);
  const raw = await readOptional(path.join(dir, "sheet.json"));
  if (raw === null) throw new Error(`building sheet "${slugify(name)}" does not exist`);
  return {
    name: slugify(name),
    dir,
    sheet: parseBuildingSheet(JSON.parse(raw)),
    brief: await readOptional(path.join(dir, "brief.md")),
  };
}

export async function listBuildingSheets(): Promise<BuildingSheetSummary[]> {
  let entries;
  try {
    entries = await readdir(BUILDING_SHEETS_DIR, { withFileTypes: true });
  } catch {
    return [];
  }
  const out: BuildingSheetSummary[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const dir = path.join(BUILDING_SHEETS_DIR, entry.name);
    const raw = await readOptional(path.join(dir, "sheet.json"));
    if (raw === null) continue;
    let created = "";
    let sources = 0;
    let templates = 0;
    try {
      const sheet = parseBuildingSheet(JSON.parse(raw));
      created = sheet.created;
      sources = sheet.sources.length;
      templates = sheet.templates.length;
    } catch {
      // Keep corrupt entries visible. loadBuildingSheet will report the real error.
    }
    if (!created) {
      try {
        created = (await stat(dir)).mtime.toISOString();
      } catch {
        created = "unknown";
      }
    }
    out.push({ name: entry.name, created, sources, templates, hasBrief: (await readOptional(path.join(dir, "brief.md"))) !== null });
  }
  return out.sort((a, b) => (a.created < b.created ? 1 : -1));
}
