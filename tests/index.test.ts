// Tests for schema, batch-validation, and map evidence behavior.
import { describe, it, expect } from "vitest";
import { buildBuildingSheet, type BuildingScanResult } from "../src/building.js";
import { BUILD_SPEC as INDEX_BUILD_SPEC, evidenceIdentity, makeEvidence, prepareBuildSpecFromSheet, validateBatchOps } from "../src/index.js";
import { createEvidenceRecord } from "../src/map-plan.js";
import { BUILD_SPEC } from "../src/schemas.js";

function authorityScan(): BuildingScanResult {
  return {
    place: "ReferencePlace",
    target: "ReferenceBuilding",
    partCount: 1,
    sampled: false,
    constructionDefaults: { wallThickness: 0.5, roomSize: [24, 14, 24], confidence: { wallThickness: "high", floorHeight: "high", roomSize: "high" } },
    assemblies: [{ path: "ReferenceBuilding", name: "Building", depth: 0, bbox: [24, 14, 24], partCount: 1, childAssemblies: [] }],
    parts: [{ path: "ReferenceBuilding.Floor", name: "Floor", assembly: "ReferenceBuilding", className: "Part", shape: "Block", size: [24, 1, 24], localPosition: [0, 0, 0], localRotation: [0, 0, 0], anchored: true, canCollide: true }],
  };
}

describe("map verification evidence", () => {
  it("uses typed records instead of affirmative free-text", () => {
    const evidence = createEvidenceRecord({
      planDigest: "digest",
      stageId: "shell",
      target: "shell",
      timestamp: "2026-08-11T00:00:00.000Z",
      passed: true,
      kind: "qa",
      metrics: { clean: true },
    });
    expect(evidence).toMatchObject({ planDigest: "digest", stageId: "shell", target: "shell", passed: true, kind: "qa" });
    expect(typeof evidence).toBe("object");
  });

  it("requires a complete plan/stage/target identity and emits typed evidence", () => {
    expect(() => evidenceIdentity({ planDigest: "digest" })).toThrow(/both planDigest and stageId/);
    expect(() => evidenceIdentity({ planDigest: "digest", stageId: "shell" })).toThrow(/target\/evidenceTarget/);
    const identity = evidenceIdentity({ planDigest: "digest", stageId: "shell", evidenceTarget: "shell-qa" });
    expect(identity).toEqual({ planDigest: "digest", stageId: "shell", target: "shell-qa" });
    const evidence = makeEvidence(identity!, "qa", true, { clean: true, completeness: true });
    expect(evidence).toMatchObject({ id: expect.stringMatching(/^ev-[a-f0-9]{32}$/), planDigest: "digest", stageId: "shell", target: "shell-qa", kind: "qa", passed: true });
  });
});

describe("index build authority and public kinds", () => {
  it("accepts glazing/arcade metadata in the public schema", () => {
    for (const kind of ["glazing", "arcade"] as const) {
      expect(INDEX_BUILD_SPEC.safeParse({ kind, center: [0, 0, 0], size: [2, 2, 0.2], semanticId: "feature", role: "fixture", capacity: 2, support: "floor", joint: "trim", circulation: true }).success).toBe(true);
    }
  });

  it("fills omitted construction dimensions from the selected sheet, preserves explicit values, and fails clearly without defaults", () => {
    const sheet = buildBuildingSheet([{ scan: authorityScan() }], "authority");
    const batchSeed = validateBatchOps([{ action: "build", args: { kind: "room", center: [0, 0, 0] } }], null, "authority");
    expect(batchSeed[0].args).toMatchObject({ kind: "room", buildingSheet: "authority" });
    const filled = prepareBuildSpecFromSheet({ kind: "room", center: [0, 0, 0] }, null, "index test", sheet, "authority");
    expect(filled.spec).toMatchObject({ size: [24, 14, 24], thickness: 0.5 });
    expect(filled.spec).not.toHaveProperty("buildingSheet");

    const explicit = prepareBuildSpecFromSheet({ kind: "room", center: [0, 0, 0], size: [10, 11, 12], thickness: 0.25 }, null, "index test", sheet, "authority");
    expect(explicit.spec).toMatchObject({ size: [10, 11, 12], thickness: 0.25 });
    expect(explicit.fills).toEqual([]);

    const noDefaults = { ...sheet, constructionDefaults: {} };
    expect(() => prepareBuildSpecFromSheet({ kind: "room", center: [0, 0, 0] }, null, "index test", noDefaults, "empty")).toThrow(/size, thickness/);
  });

  it("does not require thickness for a slab when size is explicit", () => {
    const sheet = buildBuildingSheet([{ scan: authorityScan() }], "authority");
    const noDefaults = { ...sheet, constructionDefaults: {} };
    const prepared = prepareBuildSpecFromSheet({ kind: "slab", center: [0, 0, 0], size: [20, 1, 20] }, null, "slab test", noDefaults, "empty");
    expect(prepared.spec).toMatchObject({ kind: "slab", size: [20, 1, 20] });
    expect(prepared.spec).not.toHaveProperty("thickness");
  });
});

describe("BUILD_SPEC (shared by rbx_build and rbx_batch)", () => {
  it("accepts a valid chair spec", () => {
    const r = BUILD_SPEC.safeParse({ kind: "chair", center: [0, 0, 0], size: [1, 2, 3], seats: 3 });
    expect(r.success).toBe(true);
  });

  it("accepts a prop preset spec without size (per-part sizes instead)", () => {
    const r = BUILD_SPEC.safeParse({ kind: "prop", prop: "mug", center: [5, 5, 5] });
    expect(r.success).toBe(true);
  });

  it("rejects a build op missing kind", () => {
    const r = BUILD_SPEC.safeParse({ center: [0, 0, 0] });
    expect(r.success).toBe(false);
  });

  it("rejects an unknown kind", () => {
    const r = BUILD_SPEC.safeParse({ kind: "spaceship", center: [0, 0, 0] });
    expect(r.success).toBe(false);
  });

  it("rejects a malformed size (not length-3)", () => {
    const r = BUILD_SPEC.safeParse({ kind: "slab", center: [0, 0, 0], size: [1, 2] });
    expect(r.success).toBe(false);
  });

  it("accepts furniture without size (plugin auto-sizes; docs say size is optional for those)", () => {
    const r = BUILD_SPEC.safeParse({ kind: "chair", center: [0, 0, 0] });
    expect(r.success).toBe(true);
  });

  it("accepts the style-pack accent flag", () => {
    const r = BUILD_SPEC.safeParse({ kind: "slab", center: [0, 0, 0], size: [1, 2, 3], accent: true });
    expect(r.success).toBe(true);
  });

  it("rejects a missing center", () => {
    const r = BUILD_SPEC.safeParse({ kind: "slab", size: [1, 2, 3] });
    expect(r.success).toBe(false);
  });

  it("rejects a bad part shape name inside a prop", () => {
    const r = BUILD_SPEC.safeParse({
      kind: "prop",
      center: [0, 0, 0],
      parts: [{ shape: "dodecahedron", size: [1, 1, 1] }],
    });
    expect(r.success).toBe(false);
  });

  it.each([
    { kind: "slab", center: [0, 0, 0], size: [10, 0, 10] },
    { kind: "prop", center: [0, 0, 0], parts: [{ size: [1, -1, 1] }] },
    { kind: "prop", center: [0, 0, 0], parts: [{ size: [1, 1, 1], transparency: -0.1 }] },
    { kind: "prop", center: [0, 0, 0], scale: 0 },
    { kind: "sofa", center: [0, 0, 0], seats: 0 },
    { kind: "stairs", center: [0, 0, 0], size: [10, 5, 10], steps: -2 },
    { kind: "slab", center: [0, 0, 0], size: [10, 1, 10], thickness: 0 },
    { kind: "chair", center: [0, 0, 0], color: [300, 0, 0] },
  ])("rejects invalid dimensions, counts, ranges, and colors: %j", (spec) => {
    expect(BUILD_SPEC.safeParse(spec).success).toBe(false);
  });

  it("keeps legitimate negative offsets and rotations legal", () => {
    expect(BUILD_SPEC.safeParse({
      kind: "prop", center: [-10, 0, 5],
      parts: [{ size: [1, 2, 3], pos: [-4, 0, 2], rot: [-90, 45, 0] }],
    }).success).toBe(true);
  });
});

describe("validateBatchOps", () => {
  it("passes through edit ops untouched", () => {
    const ops = [{ action: "edit" as const, args: { target: "Chair", op: "recolor", color: [255, 0, 0] } }];
    expect(validateBatchOps(ops)).toEqual(ops);
  });

  it("passes a valid build op through, retaining its args", () => {
    const ops = [{ action: "build" as const, args: { kind: "chair", center: [0, 0, 0], size: [1, 2, 3] } }];
    const out = validateBatchOps(ops);
    expect(out).toEqual(ops);
  });

  it("rejects a build op missing kind with the op index in the message", () => {
    const ops = [
      { action: "edit" as const, args: { target: "X", op: "recolor" } },
      { action: "build" as const, args: { center: [0, 0, 0] } },
    ];
    expect(() => validateBatchOps(ops as any)).toThrow(/op 2 \(build\)/);
  });

  it("rejects an unknown kind in a build op", () => {
    const ops = [{ action: "build" as const, args: { kind: "spaceship", center: [0, 0, 0] } }];
    expect(() => validateBatchOps(ops as any)).toThrow(/op 1 \(build\)/);
  });

  it("rejects a malformed size in a build op", () => {
    const ops = [{ action: "build" as const, args: { kind: "slab", center: [0, 0, 0], size: [1, 2] } }];
    expect(() => validateBatchOps(ops as any)).toThrow(/op 1 \(build\)/);
  });

  it("rejects a size-less room/slab/stairs op with a clear message", () => {
    const ops = [{ action: "build" as const, args: { kind: "room", center: [0, 0, 0] } }];
    expect(() => validateBatchOps(ops as any)).toThrow(/needs size/);
  });

  it("fills omitted fields from an active style profile", () => {
    const style = {
      name: "office",
      profile: {
        schema: 1,
        name: "office",
        created: "",
        source: { place: "P", target: "w", partsScanned: 1, sampled: false, tuples: 1 },
        palette: [{ rgb: [45, 45, 50], hex: "#2d2d32", areaPct: 100, partPct: 100, topMaterials: ["Concrete"], role: "dominant" as const }],
        materials: [{ name: "Concrete", areaPct: 100, partPct: 100 }],
        surface: { neonAreaPct: 0, glassAreaPct: 0, transparentPartPct: 0, meanReflectance: 0 },
        assets: { meshes: [], textures: [], surfaceAppearances: [] },
        environment: {},
        terrain: { materialsPainted: [], hasWater: false },
        geometry: {
          partCount: 1,
          shapeMix: { Block: 100 },
          sizeQuantiles: { p10: [1, 1, 1], p50: [1, 1, 1], p90: [1, 1, 1] },
          wallThickness: { modes: [1.6], confidence: "high" as const },
          floorToFloor: { values: [14], mode: 14, confidence: "high" as const },
          openings: { door: [], window: [], confidence: "none" as const },
          density: { partsPer100Studs3: 1, bboxStuds: [10, 10, 10] },
        },
        tolerance: { paletteDeltaE: 15, minMaterialAreaPct: 1, densityLowRatio: 0.5, densityHighRatio: 2 },
      },
    };
    const ops = [{ action: "build" as const, args: { kind: "slab", center: [0, 0, 0], size: [10, 1, 10] } }];
    const [out] = validateBatchOps(ops as any, style);
    expect((out.args as any).color).toEqual([45, 45, 50]);
  });
});
