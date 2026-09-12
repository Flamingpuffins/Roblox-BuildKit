// Build-time provenance only. Runtime status must never mistake today's checkout
// HEAD or the installed plugin file for the code already loaded by a process.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";

export function sourceProvenance(root, now = new Date()) {
  let gitCommit = null;
  let gitDirty = null;
  try {
    gitCommit = execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
    // The plugin is a tracked generated artifact containing a fresh timestamp.
    // Exclude it so an otherwise clean build does not mark its own sources dirty.
    gitDirty = execFileSync("git", ["status", "--porcelain", "--untracked-files=normal", "--", ".", ":(exclude)plugin/BuildKitPlugin.rbxmx"], { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim().length > 0;
  } catch { /* source archives have no Git checkout; report unknown */ }
  return { packageVersion: JSON.parse(readFileSync(path.join(root, "package.json"), "utf8")).version, gitCommit, gitDirty, builtAt: now.toISOString() };
}

export function pluginRevision(entrySource, sources) {
  return createHash("sha256").update(JSON.stringify({ entrySource, sources })).digest("hex");
}

export function pluginBuildInfo(root, entrySource, sources) {
  return { schemaVersion: 1, ...sourceProvenance(root), revision: pluginRevision(entrySource, sources) };
}

export function validatePluginBuildInfo(value) {
  const fields = ["schemaVersion", "packageVersion", "gitCommit", "gitDirty", "builtAt", "revision"];
  if (!value || typeof value !== "object" || Array.isArray(value)
      || Object.keys(value).length !== fields.length || fields.some(key => !Object.hasOwn(value, key))
      || value.schemaVersion !== 1 || typeof value.packageVersion !== "string" || !value.packageVersion
      || !(value.gitCommit === null || (typeof value.gitCommit === "string" && /^[a-f0-9]{40,64}$/.test(value.gitCommit)))
      || !(value.gitDirty === null || typeof value.gitDirty === "boolean")
      || typeof value.builtAt !== "string" || !Number.isFinite(Date.parse(value.builtAt))
      || new Date(value.builtAt).toISOString() !== value.builtAt
      || typeof value.revision !== "string" || !/^[a-f0-9]{64}$/.test(value.revision)) {
    throw new Error("Plugin artifact has invalid embedded build metadata; regenerate it");
  }
  return value;
}

export function compiledRevision(directory) {
  const hash = createHash("sha256");
  function visit(relative) {
    for (const entry of readdirSync(path.join(directory, relative), { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name, "en"))) {
      const file = path.join(relative, entry.name);
      if (entry.isDirectory()) visit(file);
      else if (entry.isFile() && entry.name.endsWith(".js")) {
        hash.update(file.replaceAll(path.sep, "/") + "\0");
        hash.update(readFileSync(path.join(directory, file)));
        hash.update("\0");
      }
    }
  }
  visit("");
  return hash.digest("hex");
}
