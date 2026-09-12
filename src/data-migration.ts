import { cp, lstat, mkdir, rename, rm, rmdir, stat } from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { CONFIG_DIR } from "./config.js";
import { DATA_DIR } from "./data-paths.js";
import { writeAtomicFile } from "./atomic-file.js";

// Copy only known generated stores. Never traverse the whole credentials folder.
const STORES = ["avatar-library.json", "stage-visibility.json", "mesh-imports.json", "vfx-library.json", "director", "ui-workbench", "perf"];
const PRIVATE_NAME = /^(?:config\.json|credentials\.json|secrets\.json|\.env(?:\..*)?)$|\.(?:key|pem)$/i;

export async function migrateLegacyData(source = CONFIG_DIR, destination = DATA_DIR) {
  if (path.resolve(source) === path.resolve(destination)) throw new Error("BuildKit data and private config must use separate directories");
  await mkdir(destination, { recursive: true });
  const lock = path.join(destination, ".migration-lock");
  for (let attempt = 0; ; attempt++) {
    try { await mkdir(lock); break; }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      if (attempt >= 100) throw new Error(`BuildKit data migration is locked at ${lock}; check for another running migration`);
      await new Promise(resolve => setTimeout(resolve, 100));
    }
  }
  try { return await copyLegacyData(source, destination); }
  finally { await rmdir(lock); }
}

async function copyLegacyData(source: string, destination: string) {
  const copied: string[] = [], existing: string[] = [];
  if (path.resolve(source) === path.resolve(destination)) throw new Error("BuildKit data and private config must use separate directories");
  const marker = path.join(destination, ".migration-v1.json");
  if (await stat(marker).then(() => true, error => { if (error.code === "ENOENT") return false; throw error; })) return { copied, existing };
  await mkdir(destination, { recursive: true });
  for (const name of STORES) {
    const from = path.join(source, name), to = path.join(destination, name);
    const sourceStat = await lstat(from).catch(error => { if (error.code === "ENOENT") return null; throw error; });
    if (!sourceStat || sourceStat.isSymbolicLink()) continue;
    if (await lstat(to).then(() => true, error => { if (error.code === "ENOENT") return false; throw error; })) { existing.push(name); continue; }
    const temporary = path.join(destination, `.migrate-${randomUUID()}`);
    try {
      await cp(from, temporary, { recursive: true, force: false, errorOnExist: true,
        filter: async file => !PRIVATE_NAME.test(path.basename(file)) && !(await lstat(file)).isSymbolicLink() });
      await rename(temporary, to);
      copied.push(name);
    } finally { await rm(temporary, { recursive: true, force: true }); }
  }
  await writeAtomicFile(marker, JSON.stringify({ copied, existing, originalDataPreserved: true }, null, 2));
  return { copied, existing };
}
