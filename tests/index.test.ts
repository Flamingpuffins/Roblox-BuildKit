// Tests for the tool layer in src/index.ts. Importing the module registers all tools on
// its McpServer but (thanks to the `isMain` guard at the bottom) does NOT start a bridge.
// We assert on the exported BUILD_SPEC schema and the batch build-op validation — the
// behaviors that previously reached the plugin unvalidated.
import { describe, it, expect } from "vitest";
import { BUILD_SPEC, satisfiesEvidence, validateBatchOps } from "../src/index.js";

describe("map verification evidence", () => {
  it("requires an affirmative result instead of accepting a matching failure substring", () => {
    expect(satisfiesEvidence("qa", "rbx_qa clean")).toBe(true);
    expect(satisfiesEvidence("navcheck", "navcheck reachable")).toBe(true);
    expect(satisfiesEvidence("qa", "qa failed with overlaps")).toBe(false);
    expect(satisfiesEvidence("capture", "capture missing")).toBe(false);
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
