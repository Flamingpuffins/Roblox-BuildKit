import { cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import os from "node:os";
import { fileURLToPath } from "node:url";
import { afterEach, expect, it } from "vitest";
import { compareInstalled, installSkills, skillClosure, validateSkills } from "../scripts/skill-package.mjs";

const roots = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });
function fixture() {
  const root = mkdtempSync(path.join(os.tmpdir(), "buildkit-packaging-test-")); roots.push(root);
  const source = path.join(root, "source"), installed = path.join(root, "installed");
  mkdirSync(source);
  const manifest = { version: 1, skills: { building: ["mirror"], mirror: [] } };
  writeFileSync(path.join(source, "manifest.json"), JSON.stringify(manifest));
  for (const name of Object.keys(manifest.skills)) {
    mkdirSync(path.join(source, name));
    writeFileSync(path.join(source, name, "SKILL.md"), `---\nname: ${name}\ndescription: Test ${name}\n---\n`);
    writeFileSync(path.join(source, name, "LICENSE"), "MIT");
  }
  writeFileSync(path.join(source, "building", "SKILL.md"), "---\nname: building\ndescription: Test building\n---\n[Mirror](../mirror/SKILL.md)\n");
  return { root, source, installed, manifest };
}

it("installs the requested skill's transitive companions and all reference/license files", () => {
  const { source, installed } = fixture();
  mkdirSync(path.join(source, "mirror", "references"));
  writeFileSync(path.join(source, "mirror", "references", "camera.md"), "camera guidance");
  const { names } = validateSkills(source, ["building"]);
  expect(names).toEqual(["building", "mirror"]);
  expect(installSkills(source, installed, names).installed).toEqual(names);
  expect(readFileSync(path.join(installed, "mirror", "references", "camera.md"), "utf8")).toBe("camera guidance");
  expect(existsSync(path.join(installed, "mirror", "LICENSE"))).toBe(true);
  expect(compareInstalled(source, installed, names)).toEqual([]);
  expect(installSkills(source, installed, names)).toEqual({ installed: [], backup: null });
});

it("fails when a declared companion is absent or an existing sibling link is undeclared", () => {
  const { source, manifest } = fixture();
  manifest.skills.building = [];
  writeFileSync(path.join(source, "manifest.json"), JSON.stringify(manifest));
  expect(() => validateSkills(source)).toThrow("needs declared companion mirror");
  rmSync(path.join(source, "mirror"), { recursive: true });
  expect(() => validateSkills(source)).toThrow("Missing skill entrypoint: mirror/SKILL.md");
});

it("retains exact source-linked skills while updating companions, but rejects foreign links", () => {
  const { root, source, installed } = fixture();
  mkdirSync(installed);
  const linked = path.join(installed, "building");
  symlinkSync(path.join(source, "building"), linked, process.platform === "win32" ? "junction" : "dir");
  expect(compareInstalled(source, installed, ["building"])).toEqual([]);
  expect(installSkills(source, installed, ["building"]).installed).toEqual(["mirror"]);
  expect(lstatSync(linked).isSymbolicLink()).toBe(true);
  const foreign = path.join(root, "foreign");
  cpSync(source, foreign, { recursive: true });
  const foreignInstall = path.join(root, "foreign-install");
  mkdirSync(foreignInstall);
  symlinkSync(path.join(foreign, "building"), path.join(foreignInstall, "building"), process.platform === "win32" ? "junction" : "dir");
  expect(() => installSkills(source, foreignInstall, ["building"])).toThrow(/symlink|source link/);
  expect(readFileSync(path.join(foreign, "building", "SKILL.md"))).toEqual(readFileSync(path.join(source, "building", "SKILL.md")));
  expect(existsSync(path.join(foreignInstall, "mirror"))).toBe(false);
});

it("rejects missing/escaping relative links, including reference definitions and paths with spaces", () => {
  const { source } = fixture();
  const skill = path.join(source, "building", "SKILL.md");
  const header = readFileSync(skill, "utf8");
  for (const link of ["[broken](references/missing.md)", "[space](<references/missing camera.md>)", "[camera][ref]\n[ref]: ../mirror/no-camera.md", "[outside](../../outside.md)"]) {
    writeFileSync(skill, `${header}\n${link}`);
    expect(() => validateSkills(source)).toThrow("broken packaged relative link");
  }
  writeFileSync(skill, `${header}\n\x60\x60\x60markdown\n[example](not-a-link.md)\n\x60\x60\x60\n`);
  expect(() => validateSkills(source)).not.toThrow();
});

it("detects missing companion installations, edited files, and stale references; updates preserve prior copies", () => {
  const { source, installed } = fixture();
  const { names } = validateSkills(source);
  installSkills(source, installed, names);
  rmSync(path.join(installed, "mirror"), { recursive: true });
  expect(compareInstalled(source, installed, names)).toContain("Missing installed companion/skill: mirror");
  writeFileSync(path.join(installed, "building", "SKILL.md"), "local customization");
  writeFileSync(path.join(installed, "building", "obsolete.md"), "old copy");
  mkdirSync(path.join(installed, "unrelated"));
  writeFileSync(path.join(installed, "unrelated", "SKILL.md"), "untouched");
  expect(compareInstalled(source, installed, names)).toContain("Installed/source mismatch: building/SKILL.md");
  expect(compareInstalled(source, installed, names)).toContain("Stale installed file: building/obsolete.md");
  const result = installSkills(source, installed, names);
  expect(readFileSync(path.join(result.backup, "building", "SKILL.md"), "utf8")).toBe("local customization");
  expect(existsSync(path.join(result.backup, "building", "obsolete.md"))).toBe(true);
  expect(existsSync(path.join(installed, "building", "obsolete.md"))).toBe(false);
  expect(readFileSync(path.join(installed, "unrelated", "SKILL.md"), "utf8")).toBe("untouched");
  expect(compareInstalled(source, installed, names)).toEqual([]);
});

it("checks source packaging and the actual building-only installation for the Mirror regression", () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "buildkit-source-test-")); roots.push(root);
  const source = fileURLToPath(new URL("../skills", import.meta.url));
  const { manifest } = validateSkills(source);
  const names = skillClosure(manifest, ["roblox-building"]);
  expect(names).toContain("buildkit-mirror");
  const installed = path.join(root, "skills");
  installSkills(source, installed, names);
  expect(compareInstalled(source, installed, names)).toEqual([]);
});

it("rejects source/destination overlap before modifying packaged source", () => {
  const { source } = fixture();
  expect(() => installSkills(source, path.join(source, "installed"), ["building", "mirror"])).toThrow("must not overlap");
});

it("keeps installed skills untouched when preparing a candidate copy fails", () => {
  const { root, source, installed } = fixture();
  installSkills(source, installed, ["building"]);
  const original = readFileSync(path.join(installed, "building", "SKILL.md"));
  writeFileSync(path.join(installed, "building", "notes.md"), "user customization");
  expect(() => installSkills(source, installed, ["building"], {
    copy: () => { throw new Error("simulated disk full"); },
  })).toThrow("previous installation restored");
  expect(readFileSync(path.join(installed, "building", "SKILL.md"))).toEqual(original);
  expect(readFileSync(path.join(installed, "building", "notes.md"), "utf8")).toBe("user customization");
  expect(readdirSync(root).some(name => name.startsWith(".buildkit-skill-package-"))).toBe(false);
});

it("rolls back all skill swaps when publishing a later companion fails", () => {
  const { root, source, installed } = fixture();
  installSkills(source, installed, ["building"]);
  for (const name of ["building", "mirror"]) writeFileSync(path.join(installed, name, "local.md"), `${name} customization`);
  mkdirSync(path.join(installed, "unrelated"));
  writeFileSync(path.join(installed, "unrelated", "SKILL.md"), "untouched");
  let failed = false;
  expect(() => installSkills(source, installed, ["building"], {
    rename: (from, to) => {
      if (!failed && path.basename(from) === "mirror" && path.basename(path.dirname(from)).startsWith(".buildkit-skill-package-") && to === path.join(installed, "mirror")) {
        failed = true;
        throw new Error("simulated locked companion destination");
      }
      renameSync(from, to);
    },
  })).toThrow("previous installation restored");
  expect(failed).toBe(true);
  for (const name of ["building", "mirror"]) expect(readFileSync(path.join(installed, name, "local.md"), "utf8")).toBe(`${name} customization`);
  expect(readFileSync(path.join(installed, "unrelated", "SKILL.md"), "utf8")).toBe("untouched");
  expect(readdirSync(root).some(name => name.startsWith(".buildkit-skill-package-"))).toBe(false);
});

it("preserves recovery paths and prior files if the filesystem also refuses rollback", () => {
  const { root, source, installed } = fixture();
  installSkills(source, installed, ["building"]);
  writeFileSync(path.join(installed, "building", "local.md"), "recover me");
  let movedPrevious = false;
  expect(() => installSkills(source, installed, ["building"], {
    copy: cpSync,
    rename: (from, to) => {
      if (movedPrevious) throw new Error("simulated filesystem unavailable");
      renameSync(from, to);
      movedPrevious = true;
    },
  })).toThrow(/Rollback incomplete.*Preserved recovery files:/);
  const backups = path.join(root, ".buildkit-skill-backups");
  const backup = readdirSync(backups).find(name => existsSync(path.join(backups, name, "building", "local.md")));
  expect(readFileSync(path.join(backups, backup!, "building", "local.md"), "utf8")).toBe("recover me");
  expect(readdirSync(root).some(name => name.startsWith(".buildkit-skill-package-"))).toBe(true);
});
