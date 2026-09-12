import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { checkPluginArtifact, generatePlugin, MODULES } from "../scripts/gen-rbxmx.mjs";

const roots: string[] = [];
afterEach(() => { vi.useRealTimers(); for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });
function fixture() {
  const root = mkdtempSync(path.join(os.tmpdir(), "buildkit-plugin-check-"));
  roots.push(root);
  const pluginsDir = path.join(root, "installed-plugins");
  mkdirSync(pluginsDir);
  const installed = path.join(pluginsDir, "BuildKitPlugin.rbxmx");
  writeFileSync(installed, "previous loaded installation");
  writeFileSync(path.join(root, "package.json"), '{"version":"0.1.0"}');
  for (const [file, name] of MODULES) {
    const source = path.resolve(root, "plugin", "src", file);
    mkdirSync(path.dirname(source), { recursive: true });
    writeFileSync(source, `-- fixture ${name}\nreturn {}\n`);
  }
  return { root, pluginsDir, installed, log: vi.fn(), artifact: path.join(root, "plugin", "BuildKitPlugin.rbxmx") };
}
function stamp(xml: string) { return JSON.parse(xml.match(/^-- BUILDKIT_BUILD_INFO (\{[^\n]+\})$/m)![1]); }
function replaceStamp(xml: string, fields: Record<string, unknown>) {
  const old = JSON.stringify(stamp(xml));
  const next = JSON.stringify({ ...JSON.parse(old), ...fields });
  return xml.replace(`-- BUILDKIT_BUILD_INFO ${old}`, `-- BUILDKIT_BUILD_INFO ${next}`).replace(JSON.stringify(old), JSON.stringify(next));
}

describe("read-only plugin artifact source validation", () => {
  it("accepts subsequent commits and later build metadata without rewriting or installing", () => {
    const context = fixture();
    const git = (...args: string[]) => execFileSync("git", args, { cwd: context.root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
    const commit = () => git("-c", "user.name=BuildKit Fixture", "-c", "user.email=fixture@example.invalid", "-c", "commit.gpgsign=false", "commit", "--no-verify", "-m", "fixture");
    git("init"); git("add", "."); commit();
    vi.useFakeTimers(); vi.setSystemTime(new Date("2026-09-12T00:00:00.000Z"));
    generatePlugin(["--no-install"], context);
    const original = readFileSync(context.artifact, "utf8"), before = statSync(context.artifact).mtimeMs;
    git("add", "plugin/BuildKitPlugin.rbxmx"); commit();
    expect(git("rev-parse", "HEAD")).not.toBe(stamp(original).gitCommit);
    expect(generatePlugin(["--check"], context).checked).toBe(true);
    expect(readFileSync(context.artifact, "utf8")).toBe(original);
    expect(statSync(context.artifact).mtimeMs).toBe(before);
    vi.setSystemTime(new Date("2026-09-13T00:00:00.000Z"));
    generatePlugin(["--no-install"], context);
    const later = readFileSync(context.artifact, "utf8");
    expect(stamp(later).builtAt).not.toBe(stamp(original).builtAt);
    expect(stamp(later).revision).toBe(stamp(original).revision);
    expect(checkPluginArtifact(context.root).revision).toBe(stamp(original).revision);
    expect(readFileSync(context.installed, "utf8")).toBe("previous loaded installation");
  });

  it("rejects changed source, changed module payloads and changed entrypoint code", () => {
    const context = fixture();
    generatePlugin(["--no-install"], context);
    const original = readFileSync(context.artifact, "utf8");
    const source = path.join(context.root, "plugin", "src", "00-header.luau");
    const code = readFileSync(source, "utf8");
    writeFileSync(source, `${code}-- source changed\n`);
    expect(() => generatePlugin(["--check"], context)).toThrow("revision is stale");
    expect(readFileSync(context.artifact, "utf8")).toBe(original);
    writeFileSync(source, code);
    for (const damaged of [original.replace("-- fixture Core", "-- damaged Core"), original.replace("require(Modules.Core)", "require(Modules.Geometry)")]) {
      writeFileSync(context.artifact, damaged);
      expect(() => checkPluginArtifact(context.root)).toThrow("content does not match");
      expect(readFileSync(context.artifact, "utf8")).toBe(damaged);
    }
    expect(readFileSync(context.installed, "utf8")).toBe("previous loaded installation");
  });

  it("validates metadata fields, source revision, and the actual loaded metadata assignment", () => {
    const context = fixture();
    generatePlugin(["--no-install"], context);
    const original = readFileSync(context.artifact, "utf8");
    for (const fields of [{ schemaVersion: 2 }, { builtAt: "not a date" }, { gitCommit: "not a commit" }, { gitDirty: "false" }, { unexpected: true }, { revision: "bad" }]) {
      writeFileSync(context.artifact, replaceStamp(original, fields));
      expect(() => checkPluginArtifact(context.root)).toThrow("invalid embedded build metadata");
    }
    writeFileSync(context.artifact, replaceStamp(original, { revision: "0".repeat(64) }));
    expect(() => checkPluginArtifact(context.root)).toThrow("revision is stale");
    writeFileSync(context.artifact, original.replace('require(Modules.Ctx).build = game:GetService("HttpService"):JSONDecode(', 'require(Modules.Ctx).build = alternateDecoder('));
    expect(() => checkPluginArtifact(context.root)).toThrow("content does not match");
  });

  it("allows checkout newline normalization without modifying the artifact", () => {
    const context = fixture();
    generatePlugin(["--no-install"], context);
    const crlf = readFileSync(context.artifact, "utf8").replaceAll("\n", "\r\n");
    writeFileSync(context.artifact, crlf);
    expect(generatePlugin(["--check", "--no-install"], context).checked).toBe(true);
    expect(readFileSync(context.artifact, "utf8")).toBe(crlf);
  });
});
