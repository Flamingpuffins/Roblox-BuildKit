import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { compareInstalled, installSkills, validateSkills } from "./skill-package.mjs";

const source = fileURLToPath(new URL("../skills", import.meta.url));
let temporary = null;
try {
  const args = process.argv.slice(2);
  let installed, requested;
  for (let i = 0; i < args.length; i += 2) {
    if (!["--installed", "--skills"].includes(args[i]) || !args[i + 1] || args[i + 1].startsWith("--")) throw new Error("Usage: node scripts/check-skills.mjs [--installed <skills-directory>] [--skills <comma-separated-names>]");
    if (args[i] === "--installed") installed = path.resolve(args[i + 1]);
    else requested = args[i + 1].split(",").filter(Boolean);
  }
  if (requested?.length === 0) throw new Error("--skills needs at least one skill name");
  const { names } = validateSkills(source, requested);
  const destination = installed ?? mkdtempSync(path.join(os.tmpdir(), "buildkit-skills-check-"));
  if (!installed) { temporary = destination; installSkills(source, destination, names); }
  const errors = compareInstalled(source, destination, names);
  if (errors.length) throw new Error(errors.join("\n"));
  console.log(`[check-skills] ${names.length} skills: links, companion closure, and installed/source contents match`);
} catch (error) {
  console.error(`[check-skills] ${error.message}`);
  process.exitCode = 1;
} finally {
  if (temporary && path.dirname(temporary) === path.resolve(os.tmpdir()) && path.basename(temporary).startsWith("buildkit-skills-check-")) rmSync(temporary, { recursive: true, force: true });
}
