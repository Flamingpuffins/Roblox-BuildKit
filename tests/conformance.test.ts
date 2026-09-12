import { describe, expect, it } from "vitest";
import {
  createConformanceProfile,
  compareConformance,
  serializeConformanceProfile,
  validateConformanceProfile,
  type SceneDump,
} from "../src/conformance.js";

const completeDump: SceneDump = {
  coverage: "complete",
  totalParts: 2,
  parts: [
    { path: "Workspace.Tree.Trunk", class: "Part", material: "Wood", pos: [0, 1, 0], size: [2, 2, 2] },
    { path: "Workspace.Tree.Canopy", class: "MeshPart", material: "Leaves", pos: [2, 3, 0], size: [4, 1, 1] },
  ],
};

describe("conformance profiles", () => {
  it("captures stable parts, bounds, class counts, and area-weighted materials", () => {
    const profile = createConformanceProfile(completeDump);

    expect(profile.coverage).toBe("complete");
    expect(profile.incomplete).toBe(false);
    expect(profile.partCount).toBe(2);
    expect(profile.capturedPartCount).toBe(2);
    expect(profile.bounds).toEqual({
      min: [-1, 0, -1],
      max: [4, 3.5, 1],
      center: [1.5, 1.75, 0],
      size: [5, 3.5, 2],
    });
    expect(profile.classCounts).toEqual({ MeshPart: 1, Part: 1 });
    expect(profile.materialShares.Wood).toBeCloseTo(24 / 42);
    expect(profile.materialShares.Leaves).toBeCloseTo(18 / 42);
    expect(profile.surfaceArea).toBe(42);
    expect(profile.parts.map((part) => part.id)).toEqual([
      "Workspace.Tree.Canopy",
      "Workspace.Tree.Trunk",
    ]);
  });

  it("compares a profile with itself without deviations", () => {
    const profile = createConformanceProfile(completeDump);
    expect(compareConformance(profile, profile)).toEqual({
      clean: true,
      incomplete: false,
      deviations: [],
      tolerance: { partCount: 0, bounds: 0.01, materialShare: 0.01, classCount: 0, part: 0.01 },
    });
  });

  it("uses stable paths to report object and summary drift with tolerances", () => {
    const expected = createConformanceProfile(completeDump);
    const actual = createConformanceProfile({
      ...completeDump,
      parts: [
        { path: "Workspace.Tree.Trunk", class: "Part", material: "Concrete", pos: [0.5, 1, 0], size: [2, 2, 2] },
        { path: "Workspace.Tree.Canopy", class: "MeshPart", material: "Leaves", pos: [2, 3, 0], size: [4, 1, 1] },
      ],
    });
    const report = compareConformance(actual, expected, { tolerance: { bounds: 0.1, part: 0.1 } });

    expect(report.clean).toBe(false);
    expect(report.incomplete).toBe(false);
    expect(report.tolerance.part).toBe(0.1);
    expect(report.deviations).toEqual(expect.arrayContaining([
      expect.objectContaining({ metric: "part", key: "Workspace.Tree.Trunk", field: "position", delta: 0.5, tolerance: 0.1 }),
      expect.objectContaining({ metric: "part", key: "Workspace.Tree.Trunk", field: "material", actual: "Concrete", expected: "Wood" }),
      expect.objectContaining({ metric: "materialShare", key: "Concrete", tolerance: 0.01 }),
    ]));
  });

  it("marks truncated and missing captures incomplete, even when their visible data matches", () => {
    const truncated = createConformanceProfile({
      coverage: "truncated",
      truncated: true,
      totalParts: 801,
      parts: [completeDump.parts![0]],
    });
    const missing = createConformanceProfile({ coverage: "missing", parts: [] });

    expect(truncated.incomplete).toBe(true);
    expect(truncated.partCount).toBe(801);
    expect(compareConformance(truncated, truncated)).toMatchObject({ clean: false, incomplete: true, deviations: [] });
    expect(missing).toMatchObject({ coverage: "missing", incomplete: true, partCount: 0 });
    expect(compareConformance(missing, missing)).toMatchObject({ clean: false, incomplete: true, deviations: [] });
  });

  it("round-trips and validates the saved JSON contract", () => {
    const profile = createConformanceProfile(completeDump);
    const restored = validateConformanceProfile(JSON.parse(serializeConformanceProfile(profile)));
    expect(restored).toEqual(profile);
    expect(() => validateConformanceProfile({ ...profile, coverage: "truncated", incomplete: false })).toThrow(/incomplete flag/);
    expect(() => createConformanceProfile({ parts: [{ name: "duplicate" }] })).toThrow(/stable id or path/);
  });
});
