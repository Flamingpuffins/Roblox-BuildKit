import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { GeneratorWatcher, loadGenerators, runGeneratorSource } from "../src/generators.js";
import { beamBetween, bridgeBetween, railingPath } from "../viewer/build-primitives.js";
import { normalizeStageConnections } from "../src/stage-connections.js";

const tempDirs: string[] = [];
afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("runGeneratorSource", () => {
  it("exposes frozen VM-native buildkit helpers without imports", () => {
    const source = `export function generate(args) {
      if (!Object.isFrozen(buildkit)) throw new Error('namespace is not frozen');
      if (!(buildkit.beamBetween instanceof Function)) throw new Error('host function');
      const beam = buildkit.beamBetween({ name:'beam', from:[1,2,3], to:args.to, width:0.2, shape:'cylinder' });
      if (!(beam.pos instanceof Array)) throw new Error('host array');
      return [{ action:'build', args:{kind:'prop', center:[0,0,0], parts:[beam,
        ...buildkit.railingPath({name:'fence', points:[[0,0,0],[4,0,0]]}),
        ...buildkit.bridgeBetween({name:'bridge', from:[0,0,0], to:[20,2,0], width:3})
      ]}}];
    }`;
    const ops = runGeneratorSource(source, "helpers.js", { args: { to: [4, 6, -8] } });
    expect(ops[0].args.parts).toEqual([
      beamBetween({ name: "beam", from: [1, 2, 3], to: [4, 6, -8], width: 0.2, shape: "cylinder" }),
      ...railingPath({ name: "fence", points: [[0, 0, 0], [4, 0, 0]] }),
      ...bridgeBetween({ name: "bridge", from: [0, 0, 0], to: [20, 2, 0], width: 3 }),
    ]);
    expect(runGeneratorSource(source, "helpers.js", { args: { to: [4, 6, -8] } })).toEqual(ops);
  });

  it("keeps helper constructors in the restricted VM and rejects namespace mutation", () => {
    for (const expression of [
      `buildkit.beamBetween.constructor('return process')()`,
      `buildkit.constructor.constructor('return process')()`,
      `buildkit.beamBetween({from:[0,0,0],to:[1,0,0],width:1}).pos.constructor.constructor('return process')()`,
    ]) expect(() => runGeneratorSource(`export function generate() { return ${expression}; }`)).toThrow(/Code generation from strings disallowed/);
    expect(() => runGeneratorSource(`export function generate() { buildkit.beamBetween = null; return []; }`)).toThrow(/read only|Cannot assign/);
    // Private helper names do not leak; each run gets fresh function objects.
    runGeneratorSource(`export function generate() { buildkit.beamBetween.marker = true; return []; }`);
    expect(runGeneratorSource(`export function generate() {
      if (buildkit.beamBetween.marker || typeof EPS !== 'undefined') throw new Error('leak');
      return [];
    }`)).toEqual([]);
    expect(() => runGeneratorSource(`export function generate() {
      return buildkit.beamBetween({from:[0,0,0],to:[0,0,0],width:1});
    }`, "bad-helper.js")).toThrow(/bad-helper.js: beam length/);
  });

  it("can author connections inside the VM", () => {
    const ops = runGeneratorSource(`export function generate() {
      const connections = [];
      const parts = buildkit.bridgeBetween({name:'joined', from:[0,0,0], to:[20,2,5], width:3, connections});
      if (!connections.length || !(connections[0].a.point instanceof Array)) throw new Error('missing VM joints');
      return [{action:'build',args:{kind:'prop',center:[0,0,0],parts,connections}}];
    }`);
    const parts = ops[0].args.parts as Record<string, unknown>[];
    expect(parts.flatMap(part => part.connections ?? [])).toEqual(expect.arrayContaining([expect.objectContaining({ type: "supportedBy" })]));
    expect(ops[0].args.connections).toBeUndefined();
  });

  it("canonicalizes generated connections before a full-part snapshot replacement", () => {
    const ops = runGeneratorSource(`export function generate() {
      return [{action:'build',args:{kind:'prop',center:[0,0,0],parts:[
        {name:'a',size:[2,4,6],pos:[0,0,0]},
        {name:'b',size:[2,4,6],pos:[2,0,0]}
      ],connections:[{id:'joint',type:'touch',
        a:{part:'a',point:[1,0,0]},b:{part:'b',point:[-1,0,0]}
      }]}}];
    }`);
    const [a, b] = ops[0].args.parts as Record<string, unknown>[];
    expect(a.id).toEqual(expect.any(String));
    expect(b.id).toEqual(expect.any(String));
    expect(a.id).not.toBe(b.id);
    const canonical = [{id: 'joint', type: 'touch',
      a: {part: a.id, point: [1,0,0], size: [2,4,6]},
      b: {part: b.id, point: [-1,0,0], size: [2,4,6]},
    }];
    expect(a.connections).toEqual(canonical);
    expect(ops[0].args.connections).toBeUndefined();
    // The UI clones the initial part and replaces it wholesale after editing.
    const snapshotPart = structuredClone(a);
    const patched = normalizeStageConnections(ops);
    (patched[0].args.parts as Record<string, unknown>[])[0] = { ...snapshotPart, size: [4,8,12] };
    const [after, target] = normalizeStageConnections(patched)[0].args.parts as Record<string, unknown>[];
    expect(after.id).toBe(a.id);
    expect(target.id).toBe(b.id);
    expect(after.connections).toEqual(canonical);
  });

  it("runs a pure generator and validates its build ops", () => {
    const ops = runGeneratorSource(`export function generate(args) {
      return [{ action: "build", args: { kind: "slab", center: args.center, size: [4, 1, 4] } }];
    }`, "oak.js", { args: { center: [1, 2, 3] } });

    expect(ops).toEqual([{ action: "build", args: { kind: "slab", center: [1, 2, 3], size: [4, 1, 4] } }]);
  });

  it("does not expose process, require, or fs", () => {
    expect(() => runGeneratorSource(`module.exports = { generate() { return [{ action: "build", args: { kind: process.version } }]; } }`)).toThrow(/process is not defined|Cannot read properties/);
    expect(() => runGeneratorSource(`module.exports = { generate() { return require("fs"); } }`)).toThrow(/require is not a function|require is not defined/);
  });

  it("rejects syntax errors, throws, timeouts, and invalid ops", () => {
    expect(() => runGeneratorSource("export function generate( {", "bad.js")).toThrow(/bad.js/);
    expect(() => runGeneratorSource(`module.exports = { generate() { throw new Error("broken"); } }`, "throw.js")).toThrow(/throw.js: broken/);
    expect(() => runGeneratorSource(`module.exports = { generate() { while (true) {} } }`, "loop.js", { timeoutMs: 10 })).toThrow(/loop.js: Script execution timed out/);
    expect(() => runGeneratorSource(`module.exports = { generate() { return [{ action: "build", args: { kind: "not-a-kind", center: [0, 0, 0] } }]; } }`, "invalid.js")).toThrow(/invalid.js/);
  });
});

describe("loadGenerators", () => {
  it("loads files in stable order and keeps the last good result on a bad edit", async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), "buildkit-generators-"));
    tempDirs.push(directory);
    await writeFile(path.join(directory, "z.js"), `module.exports = { generate() { return [{ action: "build", args: { kind: "slab", center: [0, 0, 0], size: [1, 1, 1] } }]; } }`);
    await writeFile(path.join(directory, "a.js"), `module.exports = { generate() { return [{ action: "build", args: { kind: "room", center: [0, 0, 0], size: [1, 1, 1] } }]; } }`);

    const first = await loadGenerators(directory);
    expect(first.map((state) => state.name)).toEqual(["a.js", "z.js"]);
    await writeFile(path.join(directory, "a.js"), `module.exports = { generate() { return [{ action: "build", args: { kind: "broken", center: [0, 0, 0] } }]; } }`);
    const second = await loadGenerators(directory, new Map(first.map((state) => [state.name, state])));
    expect(second[0].error).toMatch(/a.js/);
    expect(second[0].ops).toEqual(first[0].ops);
  });

  it("creates a missing generator directory", async () => {
    const directory = path.join(await mkdtemp(path.join(os.tmpdir(), "buildkit-generators-")), "nested");
    tempDirs.push(path.dirname(directory));
    await mkdir(directory, { recursive: false });
    await expect(loadGenerators(directory)).resolves.toEqual([]);
  });

  it("reloads a changed file through the debounced watcher", async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), "buildkit-generators-"));
    tempDirs.push(directory);
    const source = (kind: string) => `module.exports = { generate() { return [{ action: "build", args: { kind: "${kind}", center: [0, 0, 0], size: [1, 1, 1] } }]; } }`;
    await writeFile(path.join(directory, "live.js"), source("slab"));
    const updates: string[] = [];
    const watcher = new GeneratorWatcher(directory, {
      debounceMs: 25,
      onChange: (states) => updates.push(String(states[0]?.ops[0]?.args.kind ?? "")),
    });
    try {
      await watcher.start();
      await writeFile(path.join(directory, "live.js"), source("room"));
      const deadline = Date.now() + 1_500;
      while (Date.now() < deadline && updates.at(-1) !== "room") await new Promise((resolve) => setTimeout(resolve, 20));
      expect(updates[0]).toBe("slab");
      expect(updates.at(-1)).toBe("room");
      expect(updates.length).toBeGreaterThanOrEqual(2);
    } finally {
      watcher.close();
    }
  });
});
