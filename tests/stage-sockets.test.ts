import { mkdtemp, readFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  alignSockets,
  type AssemblySocket,
  validateSocket,
  validateSockets,
} from "../src/stage-sockets.js";
import {
  LibraryStore,
  encodeLibraryPreset,
  validateLibraryPreset,
} from "../src/library.js";

const ops = [{
  action: "build" as const,
  args: { kind: "prop", center: [0, 0, 0], parts: [{ size: [1, 1, 1] }] },
}];

function socket(name: AssemblySocket["name"], pos: [number, number, number] = [0, 0, 0], rot: [number, number, number] = [0, 0, 0]): AssemblySocket {
  return { name, pos, rot };
}

describe("assembly socket metadata", () => {
  it("validates arbitrary bounded local pos/rot names and rejects duplicates", () => {
    const input = [socket("road_north", [1, 2, 3], [10, 20, 30]), socket("roof_mount_2")];
    expect(validateSockets(input)).toEqual(input);
    expect(validateSocket(input[0])).toEqual(input[0]);
    expect(() => validateSockets([socket("road_end"), socket("road_end")])).toThrow(/duplicate/);
    expect(() => validateSockets([socket(" ")])).toThrow(/non-empty/);
    expect(() => validateSockets([socket("x".repeat(65))])).toThrow(/at most/);
    expect(() => validateSockets([{ name: "foundation", pos: [0, 0], rot: [0, 0, 0] }])).toThrow(/pos/);
    expect(() => validateSockets([{ name: "roof_mount", pos: [0, 0, Infinity], rot: [0, 0, 0] }])).toThrow(/rot|pos/);
  });

  it("aligns source sockets with a world-space pre-multiply delta", () => {
    const result = alignSockets(
      socket("road_end", [1, 0, 0]),
      socket("road_end", [10, 0, 0]),
      { sourceRoot: { position: [5, 0, 0], rotation: [0, 0, 0] } },
    );
    expect(result.root.position).toEqual([9, 0, 0]);
    expect(result.root.rotation).toEqual([0, 0, 0]);
    expect(result.translation).toEqual([4, 0, 0]);
    expect(result.rotation).toEqual([0, 0, 0]);
    expect(result.residual.position).toBeLessThan(1e-9);
    expect(result.residual.orientation).toBeLessThan(1e-9);
  });

  it("supports target-root rotation and explicit opposite-facing sockets", () => {
    const rotated = alignSockets(socket("doorway", [1, 0, 0]), socket("doorway"), {
      targetRoot: { position: [0, 0, 0], rotation: [0, 90, 0] },
    });
    expect(rotated.root.position[0]).toBeCloseTo(0);
    expect(rotated.root.position[2]).toBeCloseTo(1);
    expect(rotated.root.rotation[1]).toBeCloseTo(90);
    expect(rotated.residual.position).toBeLessThan(1e-9);
    expect(rotated.residual.orientation).toBeLessThan(1e-9);

    const opposite = alignSockets(socket("foundation"), socket("foundation"), { opposite: true });
    expect(opposite.residual.position).toBeLessThan(1e-9);
    expect(opposite.residual.orientation).toBeLessThan(1e-9);
  });

  it("keeps the combined-axis XYZ alignment case residual-free", () => {
    const result = alignSockets(
      { name: "doorway", pos: [1, 2, 3], rot: [12, -18, 29] },
      { name: "foundation", pos: [-3, 1, 4], rot: [5, 8, 12] },
      {
        sourceRoot: { position: [3, 4, 5], rotation: [20, 35, 60] },
        targetRoot: { position: [-1, 9, 6], rotation: [-15, 40, 25] },
      },
    );
    expect(result.residual.position).toBeLessThan(1e-8);
    expect(result.residual.orientation).toBeLessThan(1e-8);
  });

  it("uses Three-compatible XYZ gimbal branches at both Y poles", () => {
    const source = socket("road_north", [1, 2, 3]);
    const target = socket("road_south", [-3, 1, 4]);
    const cases = [
      { rotation: [20, 90, 40] as [number, number, number], expected: [60, 90, 0] },
      { rotation: [20, -90, 40] as [number, number, number], expected: [-20, -90, 0] },
    ];

    for (const { rotation, expected } of cases) {
      const result = alignSockets(source, target, {
        targetRoot: { position: [-1, 9, 6], rotation },
      });
      expect(result.root.rotation[0]).toBeCloseTo(expected[0], 8);
      expect(result.root.rotation[1]).toBeCloseTo(expected[1], 8);
      expect(result.root.rotation[2]).toBeCloseTo(expected[2], 8);
      expect(result.residual.position).toBeLessThan(1e-8);
      expect(result.residual.orientation).toBeLessThan(1e-8);
    }
  });
});

describe("library socket persistence", () => {
  it("round-trips sockets through encode, save, discover, import, and overwrite", async () => {
    const sourceDirectory = await mkdtemp(path.join(os.tmpdir(), "buildkit-sockets-"));
    const source = new LibraryStore(sourceDirectory);
    await source.start();
    const sockets = [socket("road_end", [4, 0, 0], [0, 180, 0]), socket("foundation", [0, -2, 0])];
    const saved = await source.save({ name: "Road", ops, sockets });
    expect(saved.sockets).toEqual(sockets);
    expect(JSON.parse(await readFile(path.join(sourceDirectory, saved.file), "utf8")).sockets).toEqual(sockets);

    const discovered = await new LibraryStore(sourceDirectory).discover();
    expect(discovered[0].sockets).toEqual(sockets);

    const importedDirectory = await mkdtemp(path.join(os.tmpdir(), "buildkit-sockets-import-"));
    const importedStore = new LibraryStore(importedDirectory);
    await importedStore.start();
    const imported = await importedStore.import({ preset: encodeLibraryPreset(saved), filename: "Imported Road" });
    expect(imported.sockets).toEqual(sockets);

    const preserved = await source.save({ name: "Road", ops });
    expect(preserved.sockets).toEqual(sockets);
    const cleared = await source.save({ name: "Road", ops, sockets: [] });
    expect(cleared.sockets).toEqual([]);
  });

  it("keeps legacy v1 presets valid without inventing sockets", () => {
    const legacy = validateLibraryPreset({
      format: "buildkit-library",
      version: 1,
      name: "Legacy",
      created: "2025-01-01",
      updated: "2025-01-01",
      ops,
    });
    expect(legacy.sockets).toBeUndefined();
  });
});
