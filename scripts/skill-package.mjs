import { cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync } from "node:fs";
import path from "node:path";

function inside(root, target) {
  const relative = path.relative(root, target);
  return relative === "" || (!relative.startsWith(`..${path.sep}`) && relative !== ".." && !path.isAbsolute(relative));
}

export function filesIn(directory) {
  if (lstatSync(directory).isSymbolicLink()) throw new Error(`Skill path must not be a symlink: ${directory}`);
  return readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    const file = path.join(directory, entry.name);
    if (entry.isSymbolicLink()) throw new Error(`Skill package contains a symlink: ${file}`);
    if (entry.isDirectory()) return filesIn(file);
    if (!entry.isFile()) throw new Error(`Unsupported skill package entry: ${file}`);
    return [file];
  });
}

export function readManifest(source) {
  const manifest = JSON.parse(readFileSync(path.join(source, "manifest.json"), "utf8"));
  if (manifest.version !== 1 || !manifest.skills || Array.isArray(manifest.skills)) throw new Error("Invalid skill manifest");
  for (const [name, required] of Object.entries(manifest.skills)) {
    if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name) || !Array.isArray(required) || required.some(value => typeof value !== "string")) {
      throw new Error(`Invalid skill manifest entry: ${name}`);
    }
    for (const companion of required) {
      if (!Object.hasOwn(manifest.skills, companion)) throw new Error(`${name}: unknown required companion ${companion}`);
    }
  }
  return manifest;
}

export function skillClosure(manifest, requested = Object.keys(manifest.skills)) {
  const selected = new Set();
  function visit(name) {
    if (!Object.hasOwn(manifest.skills, name)) throw new Error(`Unknown skill: ${name}`);
    if (selected.has(name)) return;
    selected.add(name);
    for (const companion of manifest.skills[name]) visit(companion);
  }
  requested.forEach(visit);
  return [...selected].sort();
}

// Validate actual links, excluding fenced/inline code examples. Support inline
// destinations, angle-quoted paths with spaces, and reference link definitions.
function markdownLinks(markdown) {
  const source = markdown.replace(/^ {0,3}(`{3,}|~{3,})[^\n]*\n[\s\S]*?^ {0,3}\1\s*$/gm, "").replace(/`+[^`]*`+/g, "");
  return [
    ...source.matchAll(/\]\(\s*(?:<([^>]+)>|((?:\\.|[^\s()])+))(?:\s+["'][^\n]*?["'])?\s*\)/g),
    ...source.matchAll(/^ {0,3}\[[^\]\n]+\]:\s*(?:<([^>]+)>|(\S+))/gm),
  ].map(match => match[1] ?? match[2]);
}

export function validateSkills(source, requested) {
  const manifest = readManifest(source);
  const names = skillClosure(manifest, requested);
  const folders = readdirSync(source, { withFileTypes: true }).filter(entry => entry.isDirectory()).map(entry => entry.name);
  for (const folder of folders) if (!Object.hasOwn(manifest.skills, folder)) throw new Error(`Skill missing from manifest: ${folder}`);
  for (const name of Object.keys(manifest.skills)) {
    if (!existsSync(path.join(source, name, "SKILL.md"))) throw new Error(`Missing skill entrypoint: ${name}/SKILL.md`);
    if (!existsSync(path.join(source, name, "LICENSE"))) throw new Error(`Missing packaged license: ${name}/LICENSE`);
  }
  for (const name of names) {
    const directory = path.join(source, name);
    const frontmatter = readFileSync(path.join(directory, "SKILL.md"), "utf8").match(/^---\r?\n([\s\S]*?)\r?\n---/);
    if (!frontmatter || !new RegExp(`^name: ["']?${name}["']?\\s*$`, "m").test(frontmatter[1]) || !/^description: .+/m.test(frontmatter[1])) {
      throw new Error(`Invalid skill frontmatter: ${name}`);
    }
    const companions = new Set(skillClosure(manifest, [name]));
    for (const file of filesIn(directory).filter(file => file.endsWith(".md"))) {
      for (const link of markdownLinks(readFileSync(file, "utf8"))) {
        if (/^(?:[a-z][a-z0-9+.-]*:|#|\/\/)/i.test(link)) continue;
        let decoded;
        try { decoded = decodeURIComponent(link.split(/[?#]/)[0]).replace(/\\([ ()])/g, "$1"); }
        catch { throw new Error(`${file}: invalid relative link ${link}`); }
        const target = path.resolve(path.dirname(file), decoded);
        if (!inside(source, target) || !existsSync(target)) throw new Error(`${file}: broken packaged relative link ${link}`);
        const targetSkill = path.relative(source, target).split(path.sep)[0];
        if (!companions.has(targetSkill)) throw new Error(`${name}: relative link ${link} needs declared companion ${targetSkill}`);
      }
    }
  }
  return { manifest, names };
}

export function compareInstalled(source, destination, names) {
  const errors = [];
  for (const name of names) {
    const origin = path.join(source, name), target = path.join(destination, name);
    if (!existsSync(target)) { errors.push(`Missing installed companion/skill: ${name}`); continue; }
    const expected = new Map(filesIn(origin).map(file => [path.relative(origin, file), readFileSync(file)]));
    // A development link to this exact source is already current; never write through it.
    if (lstatSync(target).isSymbolicLink() && realpathSync(target) === realpathSync(origin)) continue;
    const actual = new Map(filesIn(target).map(file => [path.relative(target, file), readFileSync(file)]));
    for (const [file, contents] of expected) {
      if (!actual.has(file)) errors.push(`Missing installed file: ${name}/${file}`);
      else if (!contents.equals(actual.get(file))) errors.push(`Installed/source mismatch: ${name}/${file}`);
    }
    for (const file of actual.keys()) if (!expected.has(file)) errors.push(`Stale installed file: ${name}/${file}`);
  }
  return errors;
}

function assertNoSymlinkAncestors(target) {
  for (let current = path.resolve(target); ; current = path.dirname(current)) {
    if (existsSync(current) && lstatSync(current).isSymbolicLink()) throw new Error(`Install path must not use symlinks: ${current}`);
    if (path.dirname(current) === current) break;
  }
}

export function installSkills(source, destination, names, { copy = cpSync, rename = renameSync } = {}) {
  source = path.resolve(source); destination = path.resolve(destination);
  if (inside(source, destination) || inside(destination, source)) throw new Error("Skill source and installation must not overlap");
  names = validateSkills(source, names).names;
  assertNoSymlinkAncestors(destination);
  const changed = names.filter(name => compareInstalled(source, destination, [name]).length > 0);
  for (const name of changed) assertNoSymlinkAncestors(path.join(destination, name));
  if (!changed.length) return { installed: [], backup: null };
  mkdirSync(destination, { recursive: true });
  // Prepare on the destination volume, outside the skill discovery directory, so
  // publishing each verified candidate is an atomic rename rather than a copy.
  const parent = path.dirname(destination);
  const staging = mkdtempSync(path.join(parent, ".buildkit-skill-package-"));
  const journal = [];
  let backup = null;
  let retainRecovery = false;
  try {
    for (const name of changed) copy(path.join(source, name), path.join(staging, name), { recursive: true, errorOnExist: true });
    const errors = compareInstalled(source, staging, changed);
    if (errors.length) throw new Error(errors.join("\n"));
    // Keep successful updates' previous copies outside discovery, including edits.
    const backups = path.join(parent, ".buildkit-skill-backups");
    assertNoSymlinkAncestors(backups);
    for (const name of changed) {
      const target = path.join(destination, name);
      const entry = { name, previous: false, installed: false };
      journal.push(entry);
      if (existsSync(target)) {
        if (!backup) { mkdirSync(backups, { recursive: true }); backup = mkdtempSync(path.join(backups, "update-")); }
        rename(target, path.join(backup, name));
        entry.previous = true;
      }
      rename(path.join(staging, name), target);
      entry.installed = true;
    }
    const installedErrors = compareInstalled(source, destination, names);
    if (installedErrors.length) throw new Error(installedErrors.join("\n"));
    return { installed: changed, backup };
  } catch (error) {
    const rollbackErrors = [];
    for (const entry of journal.reverse()) {
      try {
        const target = path.join(destination, entry.name);
        if (entry.installed) rename(target, path.join(staging, entry.name));
        if (entry.previous) rename(path.join(backup, entry.name), target);
      } catch (rollbackError) { rollbackErrors.push(`${entry.name}: ${rollbackError.message}`); }
    }
    if (rollbackErrors.length) {
      retainRecovery = true;
      throw new Error(`Skill update failed: ${error.message}. Rollback incomplete (${rollbackErrors.join("; ")}). Preserved recovery files: ${backup ?? "no prior copies"}; ${staging}`);
    }
    throw new Error(`Skill update failed; previous installation restored: ${error.message}`);
  } finally {
    if (path.dirname(staging) !== parent || !path.basename(staging).startsWith(".buildkit-skill-package-")) throw new Error("Invalid temporary skill package path");
    if (!retainRecovery) rmSync(staging, { recursive: true, force: true });
  }
}
