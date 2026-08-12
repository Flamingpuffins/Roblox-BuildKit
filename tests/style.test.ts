// Style-pack math layer tests (§8). The whole numeric layer is pure TS so it gets
// covered here without Studio. The fixture is a real style_scan payload (trimmed)
// driving the realistic-profile assertions; the rest are purpose-built scans.
import { describe, it, expect } from "vitest";
import {
  buildProfile,
  checkProfile,
  clusterPalette,
  combineStyleScans,
  blendProfiles,
  fillSpecFromProfile,
  floorToFloor,
  labToRgb,
  materialHistogram,
  parseProfile,
  rgbToHex,
  rgbToLab,
  wallThickness,
  type Profile,
  type ScanResult,
  type ScanTuple,
  type ScanSlab,
} from "../src/style.js";
import fixture from "./fixtures/scan-noir.json";

describe("multi-source style sheets", () => {
  it("normalizes each source before weighting so a huge input cannot drown out a small one", () => {
    const huge = mkScan({ partCount: 10000, bbox: [100, 10, 100], tuples: [{ color: [10, 10, 10], material: "Concrete", shape: "Block", count: 10000, area: 1000000, sizes: [[10, 10, 10]], transparency: 0, reflectance: 0 }] });
    const small = mkScan({ partCount: 10, bbox: [10, 10, 10], tuples: [{ color: [220, 30, 30], material: "Brick", shape: "Block", count: 10, area: 100, sizes: [[1, 1, 1]], transparency: 0, reflectance: 0 }] });
    const combined = combineStyleScans([{ scan: huge, label: "city" }, { scan: small, label: "hero" }]);
    const profile = buildProfile(combined, { name: "broad" });
    expect(profile.source.sources).toHaveLength(2);
    expect(profile.palette.length).toBe(2);
    expect(profile.palette.map((entry) => entry.areaPct).sort((a, b) => b - a)).toEqual([50, 50]);
  });

  it("blends persisted profiles and uses the highest-weight environment", () => {
    const a = buildProfile(mkScan({ environment: { lighting: { ClockTime: 2 } }, tuples: [{ color: [20, 20, 20], material: "Concrete", shape: "Block", count: 1, area: 1, sizes: [[1, 1, 1]], transparency: 0, reflectance: 0 }] }), { name: "a" });
    const b = buildProfile(mkScan({ environment: { lighting: { ClockTime: 14 } }, tuples: [{ color: [220, 220, 220], material: "Wood", shape: "Block", count: 1, area: 1, sizes: [[1, 1, 1]], transparency: 0, reflectance: 0 }] }), { name: "b" });
    const blended = blendProfiles([{ profile: a, weight: 3 }, { profile: b, weight: 1 }], "mix");
    expect(blended.name).toBe("mix");
    expect(blended.environment).toEqual(a.environment);
    expect(blended.source.sources).toHaveLength(2);
    expect(blended.palette.length).toBeGreaterThan(1);
  });
});

// --- helpers ---------------------------------------------------------------

function mkScan(over: Partial<ScanResult> = {}): ScanResult {
  return {
    place: "TestPlace",
    target: "workspace",
    partCount: 100,
    sampled: false,
    tuples: [],
    slabs: [],
    openings: [],
    assets: { meshes: [], textures: [], surfaceAppearances: [] },
    environment: {
      technology: "Future",
      lighting: { ClockTime: 2.5, Brightness: 1, Ambient: [12, 12, 18] },
      atmosphere: { Density: 0.42, Offset: 0.1 },
      sky: {},
      effects: [],
    },
    terrain: { materialsPainted: [], hasWater: false },
    bbox: [100, 40, 100],
    ...over,
  };
}

function greyWall(count: number, area = 90_000, color: [number, number, number] = [45, 45, 50]): ScanTuple {
  return { color, material: "Concrete", shape: "Block", count, area, sizes: [[10, 10, 10]], transparency: 0, reflectance: 0 };
}

function manySlabs(minDim: number, isVertical: boolean, centerY: number, n: number, footprint = 60): ScanSlab[] {
  return Array.from({ length: n }, () => ({ minDim, isVertical, centerY, footprintArea: footprint }));
}

// A 3-storey rectilinear office: walls 1.5 thick, floors every 14 studs, some
// cylinders for the no-curves check. Reference for the per-code check tests.
function officeScan(over: Partial<ScanResult> = {}): ScanResult {
  return mkScan({
    partCount: 1000,
    bbox: [100, 40, 100],
    tuples: [
      greyWall(900),
      { color: [60, 60, 66], material: "Concrete", shape: "Cylinder", count: 100, area: 30_000, sizes: [[2, 8, 2]], transparency: 0, reflectance: 0 },
    ],
    slabs: [
      ...manySlabs(1.5, true, 10, 40),
      ...manySlabs(0.5, false, 10, 12, 1000),
      ...manySlabs(0.5, false, 24, 12, 1000),
      ...manySlabs(0.5, false, 38, 12, 1000),
    ],
    ...over,
  });
}

function officeProfile(scan: ScanResult = officeScan()): Profile {
  return buildProfile(scan, { name: "office" });
}

// --- clusterPalette --------------------------------------------------------

describe("clusterPalette", () => {
  it("is deterministic across 100 runs on shuffled input", () => {
    const tuples: ScanTuple[] = [
      greyWall(200, 256_400),
      { color: [38, 38, 44], material: "Concrete", shape: "Block", count: 60, area: 148_200, sizes: [], transparency: 0, reflectance: 0 },
      { color: [255, 40, 60], material: "Neon", shape: "Block", count: 40, area: 2_400, sizes: [], transparency: 0, reflectance: 0 },
      { color: [180, 120, 80], material: "WoodPlanks", shape: "Block", count: 50, area: 6_000, sizes: [], transparency: 0, reflectance: 0 },
      { color: [90, 95, 110], material: "Glass", shape: "Block", count: 90, area: 22_500, sizes: [], transparency: 0, reflectance: 0 },
    ];
    let seed = 42;
    const rng = () => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed / 2147483648;
    };
    const baseline = JSON.stringify(clusterPalette(tuples));
    for (let i = 0; i < 100; i++) {
      const shuffled = [...tuples].sort(() => rng() - 0.5);
      expect(JSON.stringify(clusterPalette(shuffled))).toBe(baseline);
    }
  });

  it("weights by surface area, not part count (one big grey wall beats 300 red greebles)", () => {
    const tuples: ScanTuple[] = [
      greyWall(1, 80_000), // one wall
      { color: [200, 30, 30], material: "SmoothPlastic", shape: "Block", count: 300, area: 7_200, sizes: [], transparency: 0, reflectance: 0 },
    ];
    const palette = clusterPalette(tuples);
    expect(palette[0].role).toBe("dominant");
    // grey (not red): channels nearly equal, and near the wall's own value
    expect(Math.abs(palette[0].rgb[0] - palette[0].rgb[2])).toBeLessThan(20);
    expect(palette[0].rgb[0]).toBeLessThan(80);
    expect(palette[0].areaPct).toBeGreaterThan(80);
    expect(rgbToHex(palette[0].rgb)).toMatch(/^#[0-9a-f]{6}$/);
    const mats = materialHistogram(tuples);
    expect(mats[0].name).toBe("Concrete");
    expect(mats[0].areaPct).toBeGreaterThan(80);
  });

  it("does not alias seeds into points — dominant color sits at the true area-weighted centroid", () => {
    // Regression: seeds.push(p) aliased the points array, and Lloyd's step rewrote
    // seeds[s].lab — corrupting seed-tuples' own colors (dominant dragged toward the
    // minority member of its cluster). Deterministic, so it passed every test until
    // an exact-centroid assertion existed. Weights are 75:25 on purpose: at 99:1 the
    // corruption is smaller than RGB rounding and the bug hides again.
    const tuples: ScanTuple[] = [
      { color: [198, 37, 34], material: "Concrete", shape: "Block", count: 300, area: 30_000, sizes: [], transparency: 0, reflectance: 0 },
      { color: [200, 45, 40], material: "Concrete", shape: "Block", count: 100, area: 10_000, sizes: [], transparency: 0, reflectance: 0 },
      { color: [255, 10, 10], material: "SmoothPlastic", shape: "Block", count: 200, area: 20_000, sizes: [], transparency: 0, reflectance: 0 },
    ];
    const palette = clusterPalette(tuples);
    const labA = rgbToLab([198, 37, 34]);
    const labB = rgbToLab([200, 45, 40]);
    const total = 40_000;
    const mean: [number, number, number] = [
      (labA[0] * 30_000 + labB[0] * 10_000) / total,
      (labA[1] * 30_000 + labB[1] * 10_000) / total,
      (labA[2] * 30_000 + labB[2] * 10_000) / total,
    ];
    expect(palette[0].role).toBe("dominant");
    expect(palette[0].rgb).toEqual(labToRgb(mean));
  });
});

// --- confidence ladders (decision 0.4) -------------------------------------

describe("wallThickness", () => {
  it("yields high confidence + the wall mode on a 3-storey office", () => {
    const p = officeProfile();
    expect(p.geometry.wallThickness.confidence).toBe("high");
    expect(p.geometry.wallThickness.modes[0]).toBeGreaterThan(1.2);
  });

  it("reports the area-weighted mean minDim inside the winning bin (1.5/1.7 walls -> 1.6, not a bin center)", () => {
    const wt = wallThickness([
      { minDim: 1.5, isVertical: true, centerY: 10, footprintArea: 60 },
      { minDim: 1.7, isVertical: true, centerY: 10, footprintArea: 60 },
    ]);
    expect(wt.modes[0]).toBe(1.6);
    expect(wt.confidence).toBe("high");
  });

  it("yields none on a scattered rock field (no dominant minDim)", () => {
    const slabs: ScanSlab[] = [];
    for (let i = 0; i < 40; i++) {
      slabs.push({ minDim: 0.4 + (i % 17) * 0.4, isVertical: true, centerY: 5, footprintArea: 60 });
    }
    const wt = wallThickness(slabs);
    expect(wt.confidence).toBe("none");
    expect(wt.modes).toEqual([]);
  });
});

describe("floorToFloor", () => {
  it("yields high confidence + 14-stud values on the office", () => {
    const p = officeProfile();
    expect(p.geometry.floorToFloor.confidence).toBe("high");
    expect(p.geometry.floorToFloor.values).toContain(14);
    expect(p.geometry.floorToFloor.mode).toBe(14);
  });

  it("keeps per-storey values in Y order (plan §2 [14,14,12]) and exposes the MODE, not the minimum", () => {
    // Regression: values were deduped + sorted ascending, so [14,14,12] became
    // [12,14] and the room-height fill used values[0] = 12 — the LEAST common
    // storey — at "high confidence". The fixture's uniform 14s hid it.
    const scan = officeScan({
      slabs: [
        ...manySlabs(0.5, false, 10, 12, 1200),
        ...manySlabs(0.5, false, 24, 12, 1200),
        ...manySlabs(0.5, false, 38, 12, 1200),
        ...manySlabs(0.5, false, 50, 12, 1200),
      ],
    });
    const p = buildProfile(scan, { name: "uneven" });
    expect(p.geometry.floorToFloor.confidence).toBe("high");
    expect(p.geometry.floorToFloor.values).toEqual([14, 14, 12]);
    expect(p.geometry.floorToFloor.mode).toBe(14);
    const { spec } = fillSpecFromProfile({ kind: "room", center: [0, 0, 0] }, p);
    // V2 keeps floor-to-floor geometry as style diagnostics only. Construction
    // dimensions are filled from a BuildingSheet instead.
    expect(spec.size).toBeUndefined();
  });

  it("returns none for a single storey", () => {
    const scan = officeScan({ slabs: manySlabs(0.5, false, 10, 12, 1000) });
    const p = buildProfile(scan, { name: "hut" });
    expect(p.geometry.floorToFloor.confidence).toBe("none");
    expect(p.geometry.floorToFloor.values).toEqual([]);
    expect(p.geometry.floorToFloor.mode).toBeNull();
  });
});

// --- fixture profile -------------------------------------------------------

describe("buildProfile on tests/fixtures/scan-noir.json", () => {
  const scan = fixture as unknown as ScanResult;
  const p = buildProfile(scan, { name: "noir-precinct" });

  it("marks schema 1 and carries the source block", () => {
    expect(p.schema).toBe(2);
    expect(p.source.partsScanned).toBe(1035);
    expect(p.source.sampled).toBe(false);
    expect(p.source.tuples).toBe(11);
  });

  it("finds a dominant dark-grey concrete palette", () => {
    expect(p.palette[0].role).toBe("dominant");
    expect(p.palette[0].areaPct).toBeGreaterThan(40);
    expect(p.palette[0].rgb[0]).toBeLessThan(80);
    expect(p.materials[0].name).toBe("Concrete");
    expect(p.materials[0].areaPct).toBeGreaterThan(60);
  });

  it("reports the surface story", () => {
    expect(p.surface.neonAreaPct).toBeGreaterThan(0.3);
    expect(p.surface.neonAreaPct).toBeLessThan(1);
    expect(p.surface.glassAreaPct).toBeGreaterThan(3);
    expect(p.surface.transparentPartPct).toBeGreaterThan(0);
  });

  it("gets the geometry right for rectilinear architecture", () => {
    expect(p.geometry.wallThickness.confidence).toBe("high");
    expect(p.geometry.wallThickness.modes[0]).toBe(1.5); // area-weighted mean, not bin center 1.625
    expect(p.geometry.floorToFloor.confidence).toBe("high");
    expect(p.geometry.floorToFloor.values).toEqual([14, 14, 14]);
    expect(p.geometry.floorToFloor.mode).toBe(14);
    expect(p.geometry.openings.door).toContainEqual([7, 10]);
    expect(p.geometry.openings.window).toContainEqual([8, 6]);
    expect(p.geometry.density.partsPer100Studs3).toBeGreaterThan(0);
  });

  it("keeps the environment verbatim for mode:'apply'", () => {
    expect((p.environment as any).technology).toBe("Future");
    expect((p.environment as any).lighting.ClockTime).toBe(2.5);
    expect((p.environment as any).effects[0].class).toBe("ColorCorrectionEffect");
  });

  it("passes the assets kit through", () => {
    expect(p.assets.meshes[0].id).toBe("rbxassetid://123");
    expect(p.assets.textures[0].studsPerTileU).toBe(4);
  });
});

// --- schema versioning -----------------------------------------------------

describe("parseProfile", () => {
  it("migrates a valid V1 profile to V2 on read", () => {
    const v1 = { ...officeProfile(), schema: 1 } as unknown;
    const migrated = parseProfile(v1);
    expect(migrated.schema).toBe(2);
    expect(migrated.geometry.wallThickness.confidence).toBe("high");
    expect(parseProfile(JSON.parse(JSON.stringify(migrated)))).toEqual(migrated);
  });

  it("rejects malformed V1 profiles with a nested path", () => {
    const malformed = { ...officeProfile(), schema: 1, geometry: {} } as unknown;
    expect(() => parseProfile(malformed)).toThrow(/style profile v1: malformed \(geometry\./);
  });

  it("throws on a schema from an older BuildKit", () => {
    const p = officeProfile();
    const json = { ...p, schema: 0 };
    expect(() => parseProfile(json)).toThrow(/schema v0/);
  });

  it("accepts a current-schema profile", () => {
    const p = officeProfile();
    expect(parseProfile(p)).toEqual(p);
  });

  it("accepts weighted asset counts and an empty-scan bounding box emitted by v1 builders", () => {
    const p = officeProfile();
    p.assets.meshes = [{ id: "rbxassetid://weighted-mesh", uses: 1.25 }];
    p.assets.textures = [{ id: "rbxassetid://weighted-texture", uses: 0.5 }];
    p.geometry.density.bboxStuds = [0, 0, 0];
    expect(parseProfile(p)).toEqual(p);
  });

  it("rejects malformed nested geometry at the persistence boundary", () => {
    const malformed = { ...officeProfile(), geometry: {} };
    expect(() => parseProfile(malformed)).toThrow(/style profile: malformed \(geometry\.(partCount|shapeMix|sizeQuantiles)/);
  });

  it("reports the nested path for invalid finite and range values", () => {
    const malformed = officeProfile();
    malformed.palette[0].areaPct = Number.NaN;
    expect(() => parseProfile(malformed)).toThrow(/palette\.0\.areaPct/);
  });
});

// --- checkProfile ----------------------------------------------------------

describe("checkProfile", () => {
  it("fires nothing when candidate == reference (no false positives)", () => {
    const p = officeProfile();
    const { findings } = checkProfile(p, p);
    expect(findings).toEqual([]);
  });

  it("round trip: pack checked against its own scan fires no off-palette (self-consistency)", () => {
    // The extract->check round trip must be closed: a pack checked against the map
    // it was extracted from is being compared to itself. Real maps have wide color
    // ramps whose members sit far from their cluster CENTROID (that's what the
    // profile stores), so a flat 15-deltaE threshold flags the reference's own
    // colors as off-palette. Per-entry cluster spread must absorb the ramp.
    // Fixture = real scan payload (noir map), same data both sides.
    const p = buildProfile(fixture as unknown as ScanResult, { name: "noir" });
    const { findings } = checkProfile(p, p, fixture as unknown as ScanResult);
    expect(findings.filter((f) => f.code === "off-palette")).toEqual([]);
  });

  it("round trip: a wide grey ramp fires nothing on self-check, and spread is what prevents it", () => {
    // Deliberately noisy 60-tuple grey ramp + dark/accent pockets (deterministic
    // PRNG) — k-means spreads it into wide clusters, the exact shape that made
    // check-vs-self fire. Teeth: zeroing spread must bring the finding BACK. That
    // beats asserting `spread > N` — the old teeth were a magic number that broke
    // the moment spread went from max to area-weighted p90, without anything being
    // wrong. This asserts the mechanism does necessary work, whatever the statistic.
    let seed = 12345;
    const rnd = () => {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      return seed / 0x7fffffff;
    };
    const tuples: ScanTuple[] = [];
    for (let i = 0; i < 60; i++) {
      const g = 30 + rnd() * 75;
      tuples.push({
        color: [Math.round(g + (rnd() - 0.5) * 6), Math.round(g + (rnd() - 0.5) * 6), Math.round(g + 5 + (rnd() - 0.5) * 8)],
        material: "Concrete",
        shape: "Block",
        count: Math.round(rnd() * 80),
        area: Math.round(500 + Math.pow(rnd(), 3) * 120000),
        sizes: [[10, 10, 10]],
        transparency: 0,
        reflectance: 0,
      });
    }
    for (let i = 0; i < 20; i++) {
      tuples.push({
        color: [Math.round(10 + rnd() * 10), Math.round(12 + rnd() * 10), Math.round(14 + rnd() * 10)],
        material: "Plastic", shape: "Block", count: 20, area: 3000, sizes: [[10, 10, 10]], transparency: 0, reflectance: 0,
      });
    }
    for (let i = 0; i < 20; i++) {
      tuples.push({
        color: [Math.round(120 + rnd() * 60), Math.round(90 + rnd() * 40), Math.round(40 + rnd() * 30)],
        material: "Plastic", shape: "Block", count: 20, area: 2000, sizes: [[10, 10, 10]], transparency: 0, reflectance: 0,
      });
    }
    const scan = mkScan({ partCount: 10000, tuples });
    const prof = buildProfile(scan, { name: "self" });
    const { findings } = checkProfile(prof, prof, scan);
    expect(findings.filter((f) => f.code === "off-palette")).toEqual([]); // closure: no self-findings

    // Teeth: same profile with spread stripped must fire, or the closure above is vacuous.
    const flat = { ...prof, palette: prof.palette.map((e) => ({ ...e, spread: 0 })) };
    const { findings: flatFindings } = checkProfile(flat, flat, scan);
    expect(flatFindings.some((f) => f.code === "off-palette")).toBe(true);
  });

  it("a negligible-area outlier does not inflate a cluster's spread", () => {
    // spread is area-weighted p90, not max, so one tuple covering 0.05% of the surface
    // cannot widen the acceptance ball for the whole cluster. With max, this took a
    // tight cluster from spread 1.5 to 12.5 — an 8x wider ball that silently swallowed
    // every genuinely off-palette color in the ring, with nothing in the profile
    // showing why.
    const tight: ScanTuple[] = [
      greyWall(10, 50_000, [40, 40, 44]),
      greyWall(10, 40_000, [44, 44, 48]),
      greyWall(10, 30_000, [38, 38, 42]),
    ];
    const clean = clusterPalette(tight);
    // 14 deltaE away: under the 15 seed threshold, so it JOINS the cluster rather
    // than seeding its own — the case where an outlier can do damage.
    const withOutlier = clusterPalette([...tight, greyWall(10, 60, [70, 64, 60])]);
    expect(clean).toHaveLength(1);
    expect(withOutlier).toHaveLength(1);
    expect(withOutlier[0].spread).toBeLessThan(clean[0].spread + 1);
  });

  it("still fires off-palette against a reference with wide clusters", () => {
    // The false-negative guard for spread: absorbing the reference's own color range
    // must not absorb a genuine intruder. Without this, the self-check fix could be
    // "made to pass" by widening the ball until nothing ever fires — and "check says
    // clean" is the worst failure mode this tool has.
    const ramp: ScanTuple[] = [];
    for (let v = 20; v <= 120; v += 10) ramp.push(greyWall(10, 1000, [v, v, v + 4]));
    const ref = buildProfile(mkScan({ partCount: 110, tuples: ramp }), { name: "ref" });
    expect(ref.palette.some((e) => e.spread > 0)).toBe(true); // the clusters really are wide

    for (const rgb of [[200, 40, 40], [210, 190, 150], [60, 130, 130], [245, 245, 245]] as [number, number, number][]) {
      const intruder = mkScan({ partCount: 10, tuples: [greyWall(10, 5000, rgb)] });
      const cand = buildProfile(intruder, { name: "cand" });
      const { findings } = checkProfile(cand, ref, intruder);
      expect(findings.some((f) => f.code === "off-palette")).toBe(true);
    }
  });

  it("fires off-palette with instance paths", () => {
    const ref = officeProfile();
    const scan = officeScan({
      tuples: [
        { ...greyWall(900, 90_000, [190, 40, 30]), paths: ["workspace.Building.Wall_01", "workspace.Building.Wall_02"] },
      ],
    });
    const cand = buildProfile(scan, { name: "cand" });
    const { findings } = checkProfile(cand, ref, scan);
    const f = findings.find((x) => x.code === "off-palette");
    expect(f).toBeDefined();
    expect(f!.severity).toBe("high");
    expect(f!.evidence![0]).toContain("workspace.Building.Wall_01");
  });

  it("fires off-palette even when the scan has no paths (evidence is optional)", () => {
    // Regression: the finding was gated on offenders.length, which only filled when
    // paths existed — a scan without collectPaths reported "clean" no matter how far
    // the build drifted. The worst failure mode this tool has.
    const ref = officeProfile();
    const scan = officeScan({
      tuples: [{ ...greyWall(900, 90_000, [190, 40, 30]) }], // no paths
    });
    const cand = buildProfile(scan, { name: "cand" });
    const { findings } = checkProfile(cand, ref, scan);
    const f = findings.find((x) => x.code === "off-palette");
    expect(f).toBeDefined();
    expect(f!.evidence).toBeUndefined();
    expect(f!.message).toContain("collectPaths");
  });

  it("fires foreign-material for a material the reference barely uses", () => {
    const ref = officeProfile();
    const scan = officeScan({
      tuples: [
        greyWall(900),
        { color: [120, 86, 56], material: "WoodPlanks", shape: "Block", count: 100, area: 40_000, sizes: [], transparency: 0, reflectance: 0 },
      ],
    });
    const cand = buildProfile(scan, { name: "cand" });
    const { findings } = checkProfile(cand, ref);
    expect(findings.some((x) => x.code === "foreign-material" && x.message.includes("WoodPlanks"))).toBe(true);
  });

  it("fires foreign-material when the reference uses the material at <0.5% area (the dead-leg regression)", () => {
    // `?? 0 >= 0.5` parsed as `?? (0 >= 0.5)` — a reference at 0.2% was never flagged.
    const ref = buildProfile(
      officeScan({
        tuples: [
          greyWall(990),
          { color: [120, 86, 56], material: "WoodPlanks", shape: "Block", count: 10, area: 300, sizes: [], transparency: 0, reflectance: 0 },
        ],
      }),
      { name: "ref" }
    );
    const cand = buildProfile(
      officeScan({
        tuples: [
          greyWall(700),
          { color: [120, 86, 56], material: "WoodPlanks", shape: "Block", count: 300, area: 60_000, sizes: [], transparency: 0, reflectance: 0 },
        ],
      }),
      { name: "cand" }
    );
    const { findings } = checkProfile(cand, ref);
    const f = findings.find((x) => x.code === "foreign-material");
    expect(f).toBeDefined();
    expect(f!.message).toContain("WoodPlanks");
  });

  it("does NOT fire foreign-material when the reference uses the material at >=0.5%", () => {
    const ref = buildProfile(
      officeScan({
        tuples: [
          greyWall(990),
          { color: [120, 86, 56], material: "WoodPlanks", shape: "Block", count: 10, area: 1_200, sizes: [], transparency: 0, reflectance: 0 },
        ],
      }),
      { name: "ref" }
    );
    const cand = buildProfile(
      officeScan({
        tuples: [
          greyWall(700),
          { color: [120, 86, 56], material: "WoodPlanks", shape: "Block", count: 300, area: 60_000, sizes: [], transparency: 0, reflectance: 0 },
        ],
      }),
      { name: "cand" }
    );
    const { findings } = checkProfile(cand, ref);
    expect(findings.some((x) => x.code === "foreign-material")).toBe(false);
  });

  it("fires missing-material for a reference material the build lacks", () => {
    const ref = officeProfile();
    const scan = officeScan({
      tuples: [{ color: [90, 95, 110], material: "Glass", shape: "Block", count: 1000, area: 120_000, sizes: [], transparency: 0, reflectance: 0 }],
    });
    const cand = buildProfile(scan, { name: "cand" });
    const { findings } = checkProfile(cand, ref);
    expect(findings.some((x) => x.code === "missing-material" && x.message.includes("Concrete"))).toBe(true);
  });

  it("fires under-detailed (the most common defect) and over-detailed", () => {
    const ref = officeProfile();
    const sparse = buildProfile(officeScan({ partCount: 100 }), { name: "sparse" });
    const dense = buildProfile(officeScan({ partCount: 5000 }), { name: "dense" });
    expect(checkProfile(sparse, ref).findings.some((x) => x.code === "under-detailed")).toBe(true);
    expect(checkProfile(dense, ref).findings.some((x) => x.code === "over-detailed")).toBe(true);
  });

  it("skips the density check when bbox scopes differ >5x (one house vs a whole-map pack)", () => {
    // Without the guard this would fire under-detailed on EVERY house — the city
    // pack's bbox is mostly air and the house's isn't. Part count is deliberately
    // tiny so the raw density WOULD trip the ratio; only the scope guard stops it.
    const ref = officeProfile();
    const house = buildProfile(mkScan({ partCount: 5, bbox: [24, 14, 24] }), { name: "house" });
    const r = checkProfile(house, ref);
    expect(r.findings.some((x) => x.code === "under-detailed")).toBe(false);
    expect(r.skipped.some((s) => s.startsWith("density"))).toBe(true);
  });

  it("fires no-curves when the reference has curves and the build is all boxes", () => {
    const ref = officeProfile();
    const scan = officeScan({
      tuples: [greyWall(1000)],
    });
    const cand = buildProfile(scan, { name: "cand" });
    const { findings } = checkProfile(cand, ref);
    expect(findings.some((x) => x.code === "no-curves")).toBe(true);
  });

  it("fires wall-thickness only when both sides are high-confidence", () => {
    const ref = officeProfile();
    const thin = buildProfile(officeScan({ slabs: manySlabs(0.5, true, 10, 40) }), { name: "thin" });
    const { findings } = checkProfile(thin, ref);
    expect(findings.some((x) => x.code === "wall-thickness")).toBe(true);
    // candidate with low confidence skips, and says so
    const forest = buildProfile(officeScan({ slabs: manySlabs(2.3, true, 10, 40) }), { name: "forest" });
    const forestSlabs = manySlabs(1.5, true, 10, 40).map((s, i) => ({ ...s, minDim: 0.4 + (i % 17) * 0.4 }));
    const forest2 = buildProfile(officeScan({ slabs: forestSlabs }), { name: "forest2" });
    const r = checkProfile(forest2, ref);
    expect(r.findings.some((x) => x.code === "wall-thickness")).toBe(false);
    expect(r.skipped.some((s) => s.startsWith("wall-thickness"))).toBe(true);
  });

  it("fires env-drift when lighting differs beyond epsilon", () => {
    const ref = officeProfile();
    const env = JSON.parse(JSON.stringify(officeScan().environment)) as Record<string, unknown>;
    (env.lighting as Record<string, unknown>).ClockTime = 14;
    const scan = officeScan({ environment: env });
    const cand = buildProfile(scan, { name: "cand" });
    const { findings } = checkProfile(cand, ref);
    const f = findings.find((x) => x.code === "env-drift");
    expect(f).toBeDefined();
    expect(f!.evidence!.some((e) => e.includes("ClockTime"))).toBe(true);
  });

  it("compares environment effects by class and reports missing keys", () => {
    const refEnv = JSON.parse(JSON.stringify(officeScan().environment)) as Record<string, any>;
    refEnv.effects = [
      { class: "BloomEffect", props: { Intensity: 1, Threshold: 0.8 } },
      { class: "BloomEffect", props: { Intensity: 0.5, Threshold: 0.9 } },
    ];
    const ref = buildProfile(officeScan({ environment: refEnv }), { name: "ref" });
    const candidateEnv = JSON.parse(JSON.stringify(refEnv)) as Record<string, any>;
    candidateEnv.effects[1].props.Intensity = 0.25;
    candidateEnv.effects.push({ class: "ColorCorrectionEffect", props: { Brightness: 0.1 } });
    delete candidateEnv.lighting.Brightness;
    const scan = officeScan({ environment: candidateEnv });
    const report = checkProfile(buildProfile(scan, { name: "cand" }), ref, scan);
    const evidence = report.findings.find((finding) => finding.code === "env-drift")?.evidence ?? [];
    expect(evidence.some((item) => item.includes("BloomEffect") && item.includes("Intensity"))).toBe(true);
    expect(evidence.some((item) => item.includes("ColorCorrectionEffect") && item.includes("extra effect"))).toBe(true);
    expect(evidence.some((item) => item.includes("Brightness") && item.includes("missing"))).toBe(true);
  });

  it("reports a reference effect that is missing from the build", () => {
    const refEnv = JSON.parse(JSON.stringify(officeScan().environment)) as Record<string, any>;
    refEnv.effects = [{ class: "BloomEffect", props: { Intensity: 1 } }];
    const ref = buildProfile(officeScan({ environment: refEnv }), { name: "ref" });
    const candidateEnv = JSON.parse(JSON.stringify(refEnv)) as Record<string, any>;
    candidateEnv.effects = [];
    const scan = officeScan({ environment: candidateEnv });
    const evidence = checkProfile(buildProfile(scan, { name: "cand" }), ref, scan)
      .findings.find((finding) => finding.code === "env-drift")?.evidence ?? [];
    expect(evidence.some((item) => item.includes("BloomEffect") && item.includes("missing effect"))).toBe(true);
  });

  it("surfaces warning-suppressed missing environment properties in skipped", () => {
    const ref = officeProfile();
    const environment = JSON.parse(JSON.stringify(officeScan().environment)) as Record<string, any>;
    delete environment.lighting.Brightness;
    const scan = officeScan({ environment, warnings: ["Lighting.Brightness could not be read"] });
    const report = checkProfile(buildProfile(scan, { name: "cand" }), ref, scan);
    expect(report.findings.flatMap((finding) => finding.evidence ?? []).some((item) => item.includes("Brightness"))).toBe(false);
    expect(report.skipped.some((item) => item.includes("Brightness") && item.includes("suppressed"))).toBe(true);
  });

  it("reports singleton environment objects that are absent from the reference", () => {
    const referenceEnvironment = JSON.parse(JSON.stringify(officeScan().environment)) as Record<string, any>;
    delete referenceEnvironment.atmosphere;
    delete referenceEnvironment.sky;
    const ref = buildProfile(officeScan({ environment: referenceEnvironment }), { name: "ref" });
    const candidateEnvironment = JSON.parse(JSON.stringify(referenceEnvironment)) as Record<string, any>;
    candidateEnvironment.atmosphere = { Density: 0.2 };
    candidateEnvironment.sky = { StarCount: 1000 };
    const scan = officeScan({ environment: candidateEnvironment });
    const evidence = checkProfile(buildProfile(scan, { name: "cand" }), ref, scan)
      .findings.find((finding) => finding.code === "env-drift")?.evidence ?? [];
    expect(evidence).toContain("environment.atmosphere: extra in build");
    expect(evidence).toContain("environment.sky: extra in build");
  });
});

// --- C.2 build defaults ----------------------------------------------------

describe("fillSpecFromProfile", () => {
  it("fills omitted color from the dominant palette entry", () => {
    const p = officeProfile();
    const { spec, fills } = fillSpecFromProfile({ kind: "slab", center: [0, 0, 0] }, p);
    expect(spec.color).toEqual(p.palette[0].rgb);
    expect(fills.some((f) => f.startsWith("color"))).toBe(true);
  });

  it("accent:true picks the accent entry, not the dominant", () => {
    const scan = mkScan({
      tuples: [
        greyWall(1, 90_000),
        { color: [255, 40, 60], material: "Neon", shape: "Block", count: 300, area: 1_000, sizes: [], transparency: 0, reflectance: 0 },
      ],
    });
    const p = buildProfile(scan, { name: "neon" });
    const accent = p.palette.find((e) => e.role === "accent");
    expect(accent).toBeDefined();
    const { spec } = fillSpecFromProfile({ kind: "slab", center: [0, 0, 0], accent: true }, p);
    expect(spec.color).toEqual(accent!.rgb);
  });

  it("explicit user values always win — nothing is filled", () => {
    const p = officeProfile();
    const { spec, fills } = fillSpecFromProfile({ kind: "slab", center: [0, 0, 0], color: [1, 2, 3], material: "Glass", thickness: 0.5 }, p);
    expect(fills).toEqual([]);
    expect(spec.color).toEqual([1, 2, 3]);
    expect(spec.material).toBe("Glass");
  });

  it("a bed never gets Concrete from a concrete map (kind compatibility)", () => {
    const p = officeProfile(); // all-Concrete reference
    const { spec, fills } = fillSpecFromProfile({ kind: "bed", center: [0, 0, 0] }, p);
    expect(spec.color).toBeDefined(); // color is palette-agnostic, still fills
    expect(spec.material).toBeUndefined(); // no fabric/wood on the map — fall back to the builder's default
    expect(fills.some((f) => f.startsWith("material"))).toBe(false);
  });

  it("fills rooms with the dominant compatible material, not a rare class-first one", () => {
    // Reference: plastic world with a 0.4% Slate scrap (knifecase shape). The old
    // first-class-first-hit picker returned Slate for a room; the highest-area
    // compatible material (Plastic, the map's actual walls) must win.
    const scan = mkScan({
      tuples: [
        { color: [162, 161, 164], material: "Plastic", shape: "Block", count: 900, area: 90_000, sizes: [], transparency: 0, reflectance: 0 },
        { color: [162, 161, 164], material: "Plastic", shape: "Block", count: 300, area: 60_000, sizes: [], transparency: 0, reflectance: 0 },
        { color: [162, 161, 164], material: "Slate", shape: "Block", count: 5, area: 400, sizes: [], transparency: 0, reflectance: 0 },
        { color: [162, 161, 164], material: "Wood", shape: "Block", count: 5, area: 120, sizes: [], transparency: 0, reflectance: 0 },
      ],
    });
    const p = buildProfile(scan, { name: "plastic-world" });
    const { spec, fills } = fillSpecFromProfile({ kind: "room", center: [0, 0, 0] }, p);
    expect(spec.material).toBe("Plastic");
    expect(fills.some((f) => f === "material Plastic")).toBe(true);
  });

  it("keeps class priority when the preferred class covers meaningful area", () => {
    // The other half of the picker. Fixing "0.4% Slate beat dominant Plastic" by
    // taking pure highest-area across ALL compatible classes overshoots: it drops
    // class preference entirely, so a concrete-heavy map hands a toilet Concrete.
    // Class order is a preference GATED on materiality, not a tiebreak.
    const scan = mkScan({
      tuples: [
        { color: [120, 120, 120], material: "Concrete", shape: "Block", count: 900, area: 200_000, sizes: [], transparency: 0, reflectance: 0 },
        { color: [240, 240, 240], material: "SmoothPlastic", shape: "Block", count: 60, area: 20_000, sizes: [], transparency: 0, reflectance: 0 },
      ],
    });
    const p = buildProfile(scan, { name: "concrete-world" });
    // toilet prefers [plastic, masonry]; SmoothPlastic is ~9% area, over the gate.
    expect(fillSpecFromProfile({ kind: "toilet", center: [0, 0, 0] }, p).spec.material).toBe("SmoothPlastic");
    // room prefers [masonry, ...]; Concrete dominates, so it stays masonry.
    expect(fillSpecFromProfile({ kind: "room", center: [0, 0, 0] }, p).spec.material).toBe("Concrete");
  });

  it("never supplies construction dimensions from style geometry", () => {
    const p = officeProfile();
    const { spec, fills } = fillSpecFromProfile({ kind: "room", center: [0, 0, 0] }, p);
    expect(spec.thickness).toBeUndefined();
    expect(spec.size).toBeUndefined();
    expect(fills.some((f) => f.includes("wall thickness") || f.includes("room height"))).toBe(false);
  });

  it("skips thickness/height fills when confidence is low/none", () => {
    const scattered = manySlabs(2.3, true, 10, 40).map((s, i) => ({ ...s, minDim: 0.4 + (i % 17) * 0.4 }));
    const p = buildProfile(officeScan({ slabs: scattered }), { name: "forest" });
    const { spec, fills } = fillSpecFromProfile({ kind: "room", center: [0, 0, 0] }, p);
    expect(spec.thickness).toBeUndefined();
    expect(spec.size).toBeUndefined();
    expect(fills.some((f) => f.includes("thickness"))).toBe(false);
  });
});
