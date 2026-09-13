import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { afterEach, describe, expect, it } from "vitest";
import { compiledRevision, loadRuntimeIdentity, parseBuildInfo } from "../src/runtime-info.js";
import { compiledRevision as buildRevision, pluginBuildInfo, sourceProvenance } from "../scripts/build-info.mjs";

const directories: string[] = [];
function fixture() {
  const root = mkdtempSync(path.join(os.tmpdir(), "buildkit-provenance-"));
  directories.push(root);
  writeFileSync(path.join(root, "package.json"), '{"version":"0.1.0"}');
  writeFileSync(path.join(root, "index.js"), 'console.log("build one");\n');
  mkdirSync(path.join(root, "nested"));
  writeFileSync(path.join(root, "nested", "component.js"), 'export const loaded = true;\n');
  return root;
}
afterEach(() => { for (const root of directories.splice(0)) rmSync(root, { recursive: true, force: true }); });

describe("artifact provenance", () => {
  it("uses matching build/runtime digests and retains loaded identity across disk rebuilds", () => {
    const root = fixture();
    const revision = buildRevision(root);
    expect(compiledRevision(root)).toBe(revision);
    const stamp = { schemaVersion: 1, packageVersion: "0.1.0", gitCommit: "a".repeat(40), gitDirty: true,
      builtAt: "2026-09-12T00:00:00.000Z", revision, expectedPluginRevision: "b".repeat(64) };
    writeFileSync(path.join(root, "build-info.json"), JSON.stringify(stamp));
    const loaded = loadRuntimeIdentity(root);
    expect(loaded).toMatchObject({ metadataStatus: "verified", build: stamp });
    writeFileSync(path.join(root, "index.js"), 'console.log("build two");\n');
    expect(loaded.build).toEqual(stamp);
    expect(loadRuntimeIdentity(root)).toMatchObject({ metadataStatus: "artifact-mismatch", build: { gitCommit: null, builtAt: null } });
  });

  it("reports unknown for incomplete builds and archives, without guessing from checkout HEAD", () => {
    const root = fixture();
    expect(loadRuntimeIdentity(root)).toMatchObject({ metadataStatus: "unavailable", build: { revision: null, gitCommit: null } });
    expect(sourceProvenance(root, new Date("2026-09-12T00:00:00Z"))).toEqual({ packageVersion: "0.1.0", gitCommit: null, gitDirty: null, builtAt: "2026-09-12T00:00:00.000Z" });
    writeFileSync(path.join(root, "build-info.json"), '{"schemaVersion":1}');
    expect(loadRuntimeIdentity(root).metadataStatus).toBe("unavailable");
    expect(parseBuildInfo({ schemaVersion: 1, revision: "a".repeat(64), builtAt: "invalid" })).toBeNull();
  });

  it("fingerprints loaded plugin code independently of its timestamp and packaged entry metadata", () => {
    const root = fixture();
    const sources = [{ file: "ctx.luau", name: "Ctx", source: "return {}\n" }];
    const one = pluginBuildInfo(root, "entry template", sources);
    const two = pluginBuildInfo(root, "entry template", sources);
    expect(one.revision).toBe(two.revision);
    expect(pluginBuildInfo(root, "changed template", sources).revision).not.toBe(one.revision);
    expect(pluginBuildInfo(root, "entry template", [{ ...sources[0], source: "return { changed = true }\n" }]).revision).not.toBe(one.revision);
    const poll = readFileSync(new URL("../plugin/src/110-poll.luau", import.meta.url), "utf8");
    expect(poll).toContain('HttpService:JSONEncode({ sessionId = Ctx.sessionId, build = Ctx.build }):gsub(".", function(c)');
    expect(poll).toContain('string.format("%02x", string.byte(c))');
    expect(poll).toContain('[BuildKit] Studio connection failed:');
    const ping = readFileSync(new URL("../plugin/src/100-handlers.luau", import.meta.url), "utf8");
    expect(ping).toContain("sessionId = Ctx.sessionId, build = Ctx.build");
  });

  it("does not mark clean sources dirty merely because the generated plugin was restamped", () => {
    const root = fixture();
    mkdirSync(path.join(root, "plugin"));
    writeFileSync(path.join(root, "plugin", "BuildKitPlugin.rbxmx"), "previous generated artifact");
    const git = (...args: string[]) => execFileSync("git", args, { cwd: root, stdio: "ignore" });
    git("init");
    git("add", ".");
    git("-c", "user.name=BuildKit Fixture", "-c", "user.email=fixture@example.invalid", "-c", "commit.gpgsign=false", "commit", "--no-verify", "-m", "fixture");
    expect(sourceProvenance(root).gitDirty).toBe(false);
    writeFileSync(path.join(root, "plugin", "BuildKitPlugin.rbxmx"), "new generated timestamp");
    expect(sourceProvenance(root).gitDirty).toBe(false);
    writeFileSync(path.join(root, "index.js"), "changed source");
    expect(sourceProvenance(root).gitDirty).toBe(true);
  });
});
