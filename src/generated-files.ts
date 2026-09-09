import { mkdir } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { DATA_DIR } from "./data-paths.js";
import { writeAtomicFile } from "./atomic-file.js";

// Caller supplies validated/generated content, never configuration or credentials.
export async function saveGeneratedFiles(category: string, files: Array<{ name: string; source: string | Uint8Array }>, root = DATA_DIR) {
  if (!/^[a-z][a-z0-9-]*$/.test(category) || !files.length) throw new Error("Invalid generated artifact category");
  const names = new Set<string>();
  for (const file of files) {
    if (!/^[a-z0-9][a-z0-9._-]{0,179}$/i.test(file.name) || /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i.test(file.name) || /[. ]$/.test(file.name) || names.has(file.name.toLowerCase())) throw new Error("Invalid generated artifact filename");
    names.add(file.name.toLowerCase());
  }
  const directory = path.join(root, "exports", category, randomUUID());
  await mkdir(directory, { recursive: true });
  const paths: string[] = [];
  for (const file of files) {
    const target = path.join(directory, file.name);
    await writeAtomicFile(target, file.source, { mode: 0o600 }); paths.push(target);
  }
  return { directory, paths };
}
