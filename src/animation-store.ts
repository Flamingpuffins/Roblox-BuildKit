import { mkdir, readFile } from "node:fs/promises";
import path from "node:path";
import { validateAnimation, animationProjectFiles } from "./animation-project.js";
import { DATA_DIR } from "./data-paths.js";
import { writeAtomicFile } from "./atomic-file.js";
import { saveGeneratedFiles } from "./generated-files.js";

export async function loadAnimation(root = DATA_DIR) {
  try { return validateAnimation(JSON.parse(await readFile(path.join(root, "animation", "current.json"), "utf8"))); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return null; throw error; }
}

export async function saveAnimation(input: unknown, root = DATA_DIR) {
  const document = validateAnimation(input);
  const source = JSON.stringify(document, null, 2);
  const saved = await saveGeneratedFiles("animation", [{ name: "animation.json", source }], root);
  const directory = path.join(root, "animation");
  await mkdir(directory, { recursive: true });
  await writeAtomicFile(path.join(directory, "current.json"), source, { mode: 0o600 });
  return { document, ...saved };
}

export async function saveAnimationExport(input: unknown, root = DATA_DIR) {
  return saveGeneratedFiles("animation", animationProjectFiles(input), root);
}
