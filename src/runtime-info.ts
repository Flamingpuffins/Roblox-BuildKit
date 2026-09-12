import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export type BuildInfo = {
  schemaVersion: 1;
  packageVersion: string | null;
  gitCommit: string | null;
  gitDirty: boolean | null;
  builtAt: string | null;
  revision: string | null;
  expectedPluginRevision?: string | null;
};
export type RuntimeIdentity = { pid: number; startedAt: string; artifactDirectory: string; build: BuildInfo; metadataStatus: "verified" | "unavailable" | "artifact-mismatch" };
export type PluginIdentity = { sessionId: string | null; place: string; context: string; lastSeenAt: string; build: BuildInfo | null };

export function parseBuildInfo(value: unknown): BuildInfo | null {
  if (!value || typeof value !== "object") return null;
  const v = value as Record<string, unknown>;
  if (v.schemaVersion !== 1 || typeof v.revision !== "string" || !/^[a-f0-9]{64}$/.test(v.revision)
      || typeof v.builtAt !== "string" || !Number.isFinite(Date.parse(v.builtAt))) return null;
  return {
    schemaVersion: 1, revision: v.revision, builtAt: v.builtAt,
    packageVersion: typeof v.packageVersion === "string" ? v.packageVersion : null,
    gitCommit: typeof v.gitCommit === "string" && /^[a-f0-9]{40,64}$/.test(v.gitCommit) ? v.gitCommit : null,
    gitDirty: typeof v.gitDirty === "boolean" ? v.gitDirty : null,
    ...(typeof v.expectedPluginRevision === "string" && /^[a-f0-9]{64}$/.test(v.expectedPluginRevision) ? { expectedPluginRevision: v.expectedPluginRevision } : {}),
  };
}

// Keep this byte-level algorithm aligned with scripts/build-info.mjs. Checking at
// startup catches bare `tsc` overwriting dist without updating its build stamp.
export function compiledRevision(directory: string): string {
  const hash = createHash("sha256");
  function visit(relative: string) {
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

export function loadRuntimeIdentity(directory: string, now = new Date()): RuntimeIdentity {
  const identity: RuntimeIdentity = {
    pid: process.pid, startedAt: now.toISOString(), artifactDirectory: directory,
    metadataStatus: "unavailable",
    build: { schemaVersion: 1, packageVersion: null, gitCommit: null, gitDirty: null, builtAt: null, revision: null, expectedPluginRevision: null },
  };
  try {
    const build = parseBuildInfo(JSON.parse(readFileSync(path.join(directory, "build-info.json"), "utf8")));
    if (build) {
      if (compiledRevision(directory) === build.revision) {
        identity.build = build;
        identity.metadataStatus = "verified";
      } else identity.metadataStatus = "artifact-mismatch";
    }
  } catch { /* development imports or incomplete build: never infer provenance */ }
  return identity;
}

// Snapshot once: a rebuild on disk cannot change what this process says it loaded.
export const RUNTIME_IDENTITY = loadRuntimeIdentity(path.dirname(fileURLToPath(import.meta.url)));
