// Style packs — the pure-TS math layer (decision 0.1: the plugin walks, the server
// does the math). Everything here is a deterministic pure function so vitest can reach
// it and `check` produces identical findings on identical input. The Luau plugin only
// ever returns tallies; every cluster/stat/conformance decision lives in this file.

// Version it from day one (§2): every reader gates on schema, a pack from an older
// BuildKit must fail loudly, not silently mis-apply.
import { z } from "zod";

/**
 * Version 2 is the first schema that makes the visual/construction boundary
 * explicit.  Geometry observations are retained as diagnostics, but they are
 * never an authority for required construction dimensions.  Readers still
 * accept the original v1 profile and migrate it in memory.
 */
export const PROFILE_SCHEMA_VERSION = 2 as const;
export const PROFILE_V1_SCHEMA_VERSION = 1 as const;

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type Confidence = "high" | "low" | "none";

// One collapsed tuple from the plugin's style_scan pass (decision 0.2): keyed on
// (color, material, shape), accumulating count/area/size-samples. paths only appear
// when collectPaths was requested (mode:'check' off-palette evidence).
export interface ScanTuple {
  color: [number, number, number];
  material: string;
  shape: string;
  count: number;
  area: number;
  sizes: [number, number, number][];
  transparency: number; // sum
  reflectance: number; // sum
  paths?: string[];
}

// A wall/floor candidate for the rectilinear-architecture heuristics.
export interface ScanSlab {
  minDim: number;
  isVertical: boolean;
  centerY: number;
  footprintArea: number;
}

export interface ScanOpening {
  name: string;
  size: [number, number, number];
}

export interface ScanAssets {
  meshes: { id: string; uses: number }[];
  textures: { id: string; studsPerTileU?: number; studsPerTileV?: number; uses: number }[];
  surfaceAppearances: { colorMap: string; uses: number }[];
}

export interface ScanResult {
  place: string;
  target: string;
  partCount: number;
  sampled: boolean;
  stride?: number;
  tuples: ScanTuple[];
  slabs: ScanSlab[];
  openings: ScanOpening[];
  assets: ScanAssets;
  environment: Record<string, unknown>;
  terrain: { materialsPainted: string[]; hasWater: boolean };
  bbox: [number, number, number];
  // Present when several independent references were blended into one style sheet.
  // The raw tuples are normalized per source before weighting so a huge city does not
  // silently drown out a small but intentional reference building.
  sources?: StyleSourceSummary[];
  // A blended scan has no meaningful single bbox. Carry the weighted mean density
  // explicitly instead of inventing a synthetic volume that looks like a measurement.
  densityOverride?: number;
  // Reads the scan could not complete (e.g. Lighting.Technology). Surfaced at extract
  // time: an environment property that silently fails to record also silently fails to
  // apply, and the agent sees a successful apply over a place that doesn't match.
  warnings?: string[];
}

export interface StyleSourceSummary {
  label: string;
  place: string;
  target: string;
  weight: number;
  partsScanned: number;
  sampled: boolean;
}

export interface WeightedStyleScan {
  scan: ScanResult;
  label?: string;
  weight?: number;
}

export interface WeightedProfile {
  profile: Profile;
  weight?: number;
  label?: string;
}

export interface PaletteEntry {
  rgb: [number, number, number];
  hex: string;
  areaPct: number;
  partPct: number;
  topMaterials: string[];
  role: "dominant" | "secondary" | "accent";
  // Area-weighted p90 member-to-centroid deltaE of the cluster (see clusterSpread).
  // `check` treats a color within paletteDeltaE of this ball as reference-covered —
  // without the spread, a wide ramp (a grey cluster spanning 25 deltaE) measured
  // against its own centroid looks off-palette and check-vs-self fires.
  spread: number;
}

export interface MaterialEntry {
  name: string;
  areaPct: number;
  partPct: number;
}

export interface SurfaceStats {
  neonAreaPct: number;
  glassAreaPct: number;
  transparentPartPct: number;
  meanReflectance: number;
}

export interface GeometryStats {
  partCount: number;
  shapeMix: Record<string, number>;
  sizeQuantiles: {
    p10: [number, number, number];
    p50: [number, number, number];
    p90: [number, number, number];
  };
  wallThickness: { modes: number[]; confidence: Confidence };
  floorToFloor: {
    // per-storey diffs in Y order (plan §2: [14,14,12]) — NOT sorted/deduped
    values: number[];
    // the most common storey height — what a builder should actually use.
    // (values[0] would be the MINIMUM, which is exactly backwards: the least
    // common height at "high confidence".)
    mode: number | null;
    confidence: Confidence;
  };
  openings: { door: [number, number][]; window: [number, number][]; confidence: Confidence };
  density: { partsPer100Studs3: number; bboxStuds: [number, number, number] };
}

export interface Tolerance {
  paletteDeltaE: number;
  minMaterialAreaPct: number;
  densityLowRatio: number;
  densityHighRatio: number;
}

export interface Profile {
  schema: 2;
  name: string;
  created: string;
  source: {
    place: string;
    target: string;
    partsScanned: number;
    sampled: boolean;
    tuples: number;
    stride?: number;
    warnings?: string[];
    sources?: StyleSourceSummary[];
  };
  palette: PaletteEntry[];
  materials: MaterialEntry[];
  surface: SurfaceStats;
  assets: ScanAssets;
  environment: Record<string, unknown>;
  terrain: { materialsPainted: string[]; hasWater: boolean };
  geometry: GeometryStats;
  tolerance: Tolerance;
}

export interface Finding {
  severity: "high" | "medium" | "low";
  code: string;
  message: string;
  evidence?: string[];
}

export interface CheckReport {
  findings: Finding[];
  skipped: string[];
}

// ---------------------------------------------------------------------------
// Color math
// ---------------------------------------------------------------------------

const D65 = { X: 0.95047, Y: 1.0, Z: 1.08883 };

// sRGB (0-255) -> CIELAB. The plan's palette clusters are k-means over LAB so
// distances match perception better than RGB euclidean (a dark grey and a black
// are genuinely close; a red and a pink are not, even at similar luminosity).
export function rgbToLab(rgb: [number, number, number]): [number, number, number] {
  const f = (c: number) => {
    const s = c / 255;
    return s > 0.04045 ? Math.pow((s + 0.055) / 1.055, 2.4) : s / 12.92;
  };
  const r = f(rgb[0]);
  const g = f(rgb[1]);
  const b = f(rgb[2]);
  const x = (r * 0.4124 + g * 0.3576 + b * 0.1805) / D65.X;
  const y = (r * 0.2126 + g * 0.7152 + b * 0.0722) / D65.Y;
  const z = (r * 0.0193 + g * 0.1192 + b * 0.9505) / D65.Z;
  const g1 = (t: number) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
  const fx = g1(x);
  const fy = g1(y);
  const fz = g1(z);
  return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)];
}

// CIE76 delta-E (plain euclidean in LAB). Good enough for palette work; nothing
// downstream needs the CIEDE2000 correction.
export function deltaE(a: [number, number, number], b: [number, number, number]): number {
  return Math.sqrt((a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2);
}

// LAB -> sRGB (0-255), rounded. Inverse of rgbToLab.
export function labToRgb(lab: [number, number, number]): [number, number, number] {
  const fy = (lab[0] + 16) / 116;
  const fx = fy + lab[1] / 500;
  const fz = fy - lab[2] / 200;
  const g1 = (t: number) => {
    const t3 = t ** 3;
    return t3 > 0.008856 ? t3 : (t - 16 / 116) / 7.787;
  };
  const x = g1(fx) * D65.X;
  const y = g1(fy) * D65.Y;
  const z = g1(fz) * D65.Z;
  const lin = (c: number) => (c > 0.0031308 ? 1.055 * Math.pow(c, 1 / 2.4) - 0.055 : 12.92 * c);
  const r = Math.round(lin(x * 3.2406 + y * -1.5372 + z * -0.4986) * 255);
  const g = Math.round(lin(x * -0.9689 + y * 1.8758 + z * 0.0415) * 255);
  const b = Math.round(lin(x * 0.0557 + y * -0.204 + z * 1.057) * 255);
  return [clamp(r, 0, 255), clamp(g, 0, 255), clamp(b, 0, 255)];
}

export function rgbToHex(rgb: [number, number, number]): string {
  return "#" + rgb.map((c) => clamp(Math.round(c), 0, 255).toString(16).padStart(2, "0")).join("");
}

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
const round1 = (v: number) => Math.round(v * 10) / 10;
const round2 = (v: number) => Math.round(v * 100) / 100;

// ---------------------------------------------------------------------------
// Palette clustering (deterministic weighted k-means over LAB)
// ---------------------------------------------------------------------------

const PALETTE_K = 8;
const SEED_MIN_DELTAE = 15; // greedy seeds must be this far apart
const MERGE_MIN_DELTAE = 8; // clusters closer than this get merged

interface LabPoint {
  lab: [number, number, number];
  rgb: [number, number, number];
  material: string;
  area: number;
  count: number;
}

function labOf(t: Pick<ScanTuple, "color">): [number, number, number] {
  return rgbToLab(t.color);
}

// Weighted k-means. Fixed seeding (area-desc, spread by deltaE) so identical input
// always yields identical clusters — determinism is a test requirement (a jittered
// palette would make `check` report different findings on the same map).
export function clusterPalette(tuples: ScanTuple[], k: number = PALETTE_K): PaletteEntry[] {
  const points: LabPoint[] = tuples
    .filter((t) => t.area > 0 || t.count > 0)
    .map((t) => ({ lab: labOf(t), rgb: t.color, material: t.material, area: t.area, count: t.count }));
  if (points.length === 0) return [];
  const totalArea = points.reduce((s, p) => s + p.area, 0);
  const totalCount = points.reduce((s, p) => s + p.count, 0);

  // --- deterministic seeding: largest-area first, spread by deltaE ---
  // NOTE on the two thresholds: SEED_MIN_DELTAE (15) decides which tuples get their
  // own cluster; MERGE_MIN_DELTAE (8) only rescues clusters that landed nearly on top
  // of each other. Tuples 6-15 deltaE apart can keep separate seeds and never merge —
  // a map with many near-neighbour colors can yield more entries than a person would
  // name. Not wrong, but the constants do subtler work than they suggest; revisit once
  // real maps have been extracted.
  const sorted = [...points].sort((a, b) => b.area - a.area || b.count - a.count);
  const seeds: LabPoint[] = [];
  for (const p of sorted) {
    if (seeds.length >= k) break;
    if (seeds.every((s) => deltaE(s.lab, p.lab) >= SEED_MIN_DELTAE)) {
      // Copy, don't alias: Lloyd's step rewrites seeds[s].lab below, and a seed that is
      // ALSO a point in `points` must not drag its own tuple toward the centroid —
      // aliasing corrupted the final RGB (dominant color pulled toward the minority
      // member of its cluster). Deterministic, so every test still passed; only an
      // exact-centroid assertion catches it.
      seeds.push({ ...p, lab: [...p.lab] as [number, number, number] });
    }
  }

  // --- weighted k-means ---
  const n = points.length;
  const kk = seeds.length;
  let assign = new Array<number>(n).fill(0);
  for (let iter = 0; iter < 50; iter++) {
    let changed = false;
    for (let i = 0; i < n; i++) {
      let best = 0;
      let bestD = Infinity;
      for (let s = 0; s < kk; s++) {
        const d = deltaE(points[i].lab, seeds[s].lab);
        if (d < bestD) {
          bestD = d;
          best = s;
        }
      }
      if (assign[i] !== best) {
        assign[i] = best;
        changed = true;
      }
    }
    // recompute centroids (area-weighted) — empty clusters drop out
    const acc = seeds.map(() => ({ lab: [0, 0, 0] as [number, number, number], area: 0 }));
    let alive = 0;
    for (let i = 0; i < n; i++) {
      const s = assign[i];
      acc[s].lab[0] += points[i].lab[0] * points[i].area;
      acc[s].lab[1] += points[i].lab[1] * points[i].area;
      acc[s].lab[2] += points[i].lab[2] * points[i].area;
      acc[s].area += points[i].area;
    }
    for (let s = 0; s < kk; s++) {
      if (acc[s].area > 0) {
        alive++;
        seeds[s].lab = [acc[s].lab[0] / acc[s].area, acc[s].lab[1] / acc[s].area, acc[s].lab[2] / acc[s].area];
      }
    }
    if (alive < 2 || !changed) break;
  }

  // --- merge clusters closer than MERGE_MIN_DELTAE ---
  // Greedy pairwise: merge the closest pair below threshold until none remain.
  let members = seeds.map((_, s) => points.map((p, i) => (assign[i] === s ? i : -1)).filter((i) => i >= 0));
  let mergeable = true;
  while (mergeable) {
    mergeable = false;
    let bestPair: [number, number] | null = null;
    let bestD = MERGE_MIN_DELTAE;
    for (let a = 0; a < members.length; a++) {
      for (let b = a + 1; b < members.length; b++) {
        const ca = centroid(members[a], points);
        const cb = centroid(members[b], points);
        const d = deltaE(ca, cb);
        if (d < bestD) {
          bestD = d;
          bestPair = [a, b];
        }
      }
    }
    if (bestPair) {
      const [a, b] = bestPair;
      members[a] = members[a].concat(members[b]);
      members.splice(b, 1);
      mergeable = true;
    }
  }

  // --- build entries ---
  const entries: PaletteEntry[] = members
    .map((m) => {
      const c = centroid(m, points);
      const rgb = labToRgb(c);
      const area = m.reduce((s, i) => s + points[i].area, 0);
      const count = m.reduce((s, i) => s + points[i].count, 0);
      const spread = clusterSpread(m, points, c);
      const byMat = new Map<string, number>();
      for (const i of m) byMat.set(points[i].material, (byMat.get(points[i].material) ?? 0) + points[i].area);
      const topMaterials = [...byMat.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([name]) => name);
      return {
        rgb,
        hex: rgbToHex(rgb),
        areaPct: totalArea > 0 ? (area / totalArea) * 100 : 0,
        partPct: totalCount > 0 ? (count / totalCount) * 100 : 0,
        topMaterials,
        role: "secondary" as PaletteEntry["role"],
        spread: round1(spread),
      };
    })
    .sort((a, b) => b.areaPct - a.areaPct);

  entries.forEach((e, i) => {
    if (i === 0) e.role = "dominant";
    else if (e.areaPct < 3 && e.partPct > 1) e.role = "accent";
    else e.role = "secondary";
  });
  return entries.map((e) => ({
    ...e,
    areaPct: round1(e.areaPct),
    partPct: round1(e.partPct),
  }));
}

// Cluster spread: the AREA-WEIGHTED 90th-percentile member distance from the centroid,
// NOT the max. `check` widens each palette entry's acceptance ball by this, so a max
// lets one negligible tuple set the tolerance for the whole cluster — measured, a tuple
// carrying 0.05% of the area took a tight cluster from spread 1.5 to 12.5, an 8x wider
// ball, with nothing in the profile showing why. Everything else here is area-weighted
// (decision 0.3); this is the same rule. p90 keeps the ball sized by the colors that
// actually cover surface, while still absorbing the reference's own range.
function clusterSpread(members: number[], points: LabPoint[], c: [number, number, number]): number {
  if (members.length === 0) return 0;
  const ds = members
    .map((i) => ({ d: deltaE(points[i].lab, c), w: points[i].area }))
    .sort((a, b) => a.d - b.d);
  const total = ds.reduce((s, e) => s + e.w, 0);
  if (total <= 0) return ds[ds.length - 1].d; // no area anywhere (count-only scan): fall back to max
  const target = total * 0.9;
  let acc = 0;
  for (const e of ds) {
    acc += e.w;
    if (acc >= target) return e.d;
  }
  return ds[ds.length - 1].d;
}

function centroid(members: number[], points: LabPoint[]): [number, number, number] {
  const total = members.reduce((s, i) => s + points[i].area, 0);
  if (total <= 0) {
    const p = points[members[0]];
    return [p.lab[0], p.lab[1], p.lab[2]];
  }
  let l = 0;
  let a = 0;
  let b = 0;
  for (const i of members) {
    l += points[i].lab[0] * points[i].area;
    a += points[i].lab[1] * points[i].area;
    b += points[i].lab[2] * points[i].area;
  }
  return [l / total, a / total, b / total];
}

// ---------------------------------------------------------------------------
// Material / shape / size / surface stats
// ---------------------------------------------------------------------------

export function materialHistogram(tuples: ScanTuple[]): MaterialEntry[] {
  const totalArea = tuples.reduce((s, t) => s + t.area, 0);
  const totalCount = tuples.reduce((s, t) => s + t.count, 0);
  const acc = new Map<string, { area: number; count: number }>();
  for (const t of tuples) {
    const e = acc.get(t.material) ?? { area: 0, count: 0 };
    e.area += t.area;
    e.count += t.count;
    acc.set(t.material, e);
  }
  return [...acc.entries()]
    .map(([name, e]) => ({
      name,
      areaPct: totalArea > 0 ? round1((e.area / totalArea) * 100) : 0,
      partPct: totalCount > 0 ? round1((e.count / totalCount) * 100) : 0,
    }))
    .sort((a, b) => b.areaPct - a.areaPct);
}

// Area-weighted shape mix (what the eye sees, not what the part count says).
export function shapeMix(tuples: ScanTuple[]): Record<string, number> {
  const totalArea = tuples.reduce((s, t) => s + t.area, 0);
  if (totalArea <= 0) return {};
  const acc = new Map<string, number>();
  for (const t of tuples) acc.set(t.shape, (acc.get(t.shape) ?? 0) + t.area);
  return Object.fromEntries(
    [...acc.entries()]
      .map(([shape, area]) => [shape, round1((area / totalArea) * 100)] as [string, number])
      .sort((a, b) => b[1] - a[1])
  );
}

// Weighted quantiles of part size, per axis. Each of a tuple's (up to 20) size
// samples represents count/len parts, so a tuple's samples weigh its share.
export function sizeQuantiles(tuples: ScanTuple[]): GeometryStats["sizeQuantiles"] {
  const cols: { value: number; weight: number }[][] = [[], [], []];
  for (const t of tuples) {
    if (t.sizes.length === 0) continue;
    const w = t.count / t.sizes.length;
    for (const s of t.sizes) {
      if (!Array.isArray(s) || s.length !== 3) continue;
      for (let i = 0; i < 3; i++) cols[i].push({ value: s[i], weight: w });
    }
  }
  const quantile = (col: { value: number; weight: number }[], q: number): number => {
    if (col.length === 0) return 0;
    const sorted = [...col].sort((a, b) => a.value - b.value);
    const total = sorted.reduce((s, e) => s + e.weight, 0);
    const target = total * q;
    let acc = 0;
    for (const e of sorted) {
      acc += e.weight;
      if (acc >= target) return e.value;
    }
    return sorted[sorted.length - 1].value;
  };
  const axis = (q: number): [number, number, number] => [
    round1(quantile(cols[0], q)),
    round1(quantile(cols[1], q)),
    round1(quantile(cols[2], q)),
  ];
  return { p10: axis(0.1), p50: axis(0.5), p90: axis(0.9) };
}

export function surfaceStats(tuples: ScanTuple[]): SurfaceStats {
  const totalArea = tuples.reduce((s, t) => s + t.area, 0);
  const totalCount = tuples.reduce((s, t) => s + t.count, 0);
  let neon = 0;
  let glass = 0;
  let transparentParts = 0;
  let reflectance = 0;
  for (const t of tuples) {
    if (t.material === "Neon") neon += t.area;
    if (t.material === "Glass") glass += t.area;
    if (t.count > 0 && t.transparency / t.count > 0.05) transparentParts += t.count;
    reflectance += t.reflectance;
  }
  return {
    neonAreaPct: totalArea > 0 ? round1((neon / totalArea) * 100) : 0,
    glassAreaPct: totalArea > 0 ? round1((glass / totalArea) * 100) : 0,
    transparentPartPct: totalCount > 0 ? round1((transparentParts / totalCount) * 100) : 0,
    meanReflectance: totalCount > 0 ? round2(reflectance / totalCount) : 0,
  };
}

// ---------------------------------------------------------------------------
// Rectilinear-architecture heuristics (decision 0.4: every derived number
// carries a confidence; `check` skips low-confidence fields instead of noise)
// ---------------------------------------------------------------------------

// Wall thickness: histogram minDim of VERTICAL slabs (max/min size >= 4), bin 0.25.
// Up to 2 modes, each holding >= 15% of vertical slab area. "high" when the top mode
// holds >= 40% — reliable only on rectilinear architecture; a rock field spreads its
// minDim across bins and correctly reports "none". The reported mode is the
// area-weighted MEAN of the slabs in the winning bin (not the bin center), so a wall
// of literal 1.5 studs reports 1.5, not 1.625.
export function wallThickness(slabs: ScanSlab[]): GeometryStats["wallThickness"] {
  const vertical = slabs.filter((s) => s.isVertical);
  if (vertical.length === 0) return { modes: [], confidence: "none" };
  const totalArea = vertical.reduce((s, x) => s + x.footprintArea, 0);
  if (totalArea <= 0) return { modes: [], confidence: "none" };
  const bins = new Map<number, { area: number; minSum: number }>();
  for (const s of vertical) {
    const bin = Math.max(0, Math.floor(s.minDim / 0.25));
    const e = bins.get(bin) ?? { area: 0, minSum: 0 };
    e.area += s.footprintArea;
    e.minSum += s.minDim * s.footprintArea;
    bins.set(bin, e);
  }
  const sorted = [...bins.entries()].sort((a, b) => b[1].area - a[1].area);
  const modes: number[] = [];
  for (const [, e] of sorted) {
    if (e.area / totalArea < 0.15) break;
    modes.push(round2(e.minSum / e.area));
    if (modes.length >= 2) break;
  }
  const topShare = sorted.length > 0 ? sorted[0][1].area / totalArea : 0;
  const confidence: Confidence = topShare >= 0.4 ? "high" : topShare >= 0.15 ? "low" : "none";
  return { modes, confidence };
}

// Floor-to-floor: cluster centerY of HORIZONTAL slabs (bin 0.5), keep clusters whose
// summed footprint >= 20% of the largest, diff consecutive centers. "none" for a
// single storey. Confidence ladder mirrors wallThickness, weighted by the smaller of
// the two adjacent storey footprints so a mezzanine doesn't pollute a clean 14-stud grid.
// `values` are the per-storey diffs in Y order (plan §2: [14,14,12]); `mode` is the
// most common height for builders — values[0] would be the minimum, not the mode.
export function floorToFloor(slabs: ScanSlab[]): GeometryStats["floorToFloor"] {
  const horizontal = slabs.filter((s) => !s.isVertical);
  if (horizontal.length < 2) return { values: [], mode: null, confidence: "none" };
  const clusters = new Map<number, number>();
  for (const s of horizontal) {
    const key = Math.round(s.centerY / 0.5) * 0.5;
    clusters.set(key, (clusters.get(key) ?? 0) + s.footprintArea);
  }
  const largest = Math.max(...clusters.values());
  const kept = [...clusters.entries()]
    .filter(([, area]) => area >= largest * 0.2)
    .sort((a, b) => a[0] - b[0])
    .map(([y, area]) => ({ y, area }));
  if (kept.length < 2) return { values: [], mode: null, confidence: "none" };
  const diffs: { value: number; weight: number }[] = [];
  for (let i = 1; i < kept.length; i++) {
    const d = kept[i].y - kept[i - 1].y;
    if (d <= 0) continue;
    diffs.push({ value: d, weight: Math.min(kept[i - 1].area, kept[i].area) });
  }
  if (diffs.length === 0) return { values: [], mode: null, confidence: "none" };
  const totalW = diffs.reduce((s, d) => s + d.weight, 0);
  const bins = new Map<number, number>();
  for (const d of diffs) {
    const bin = Math.max(0, Math.round(d.value / 0.5));
    bins.set(bin, (bins.get(bin) ?? 0) + d.weight);
  }
  const sorted = [...bins.entries()].sort((a, b) => b[1] - a[1]);
  const topShare = sorted[0][1] / totalW;
  const values = diffs.map((d) => Math.round(d.value * 2) / 2);
  const mode = sorted[0][0] * 0.5;
  const confidence: Confidence = topShare >= 0.4 ? "high" : topShare >= 0.15 ? "low" : "none";
  return { values, mode, confidence };
}

// Openings — v1 scope: NAMED INSTANCES ONLY. Matches door/window/frame/opening in the
// part name and records bbox W×H. Confidence is "low" unless >= 5 consistent samples.
// Real gap-detection (finding holes in wall geometry) is deliberately out of scope —
// it's a much bigger problem and the named-instance version covers most hand-built
// maps. Do not assume this is finished.
export function openings(list: ScanOpening[]): GeometryStats["openings"] {
  const door: [number, number][] = [];
  const window: [number, number][] = [];
  for (const o of list) {
    const n = o.name.toLowerCase();
    const isWindow = /window/i.test(n);
    const isDoor = /door|frame|opening/i.test(n);
    if (!isDoor && !isWindow) continue;
    if (isWindow) window.push([Math.round(o.size[0]), Math.round(o.size[1])]);
    else door.push([Math.round(o.size[0]), Math.round(o.size[1])]);
  }
  const modes = (samples: [number, number][]): [number, number][] => {
    if (samples.length === 0) return [];
    const counts = new Map<string, { pair: [number, number]; n: number }>();
    for (const s of samples) {
      const k = s.join("x");
      const e = counts.get(k) ?? { pair: s, n: 0 };
      e.n++;
      counts.set(k, e);
    }
    return [...counts.values()].sort((a, b) => b.n - a.n).slice(0, 3).map((e) => e.pair);
  };
  const dm = modes(door);
  const wm = modes(window);
  const total = door.length + window.length;
  let confidence: Confidence = "none";
  if (total > 0) {
    const best = [...(dm.length ? [{ pair: dm[0], n: door.filter((s) => s.join("x") === dm[0].join("x")).length }] : []), ...(wm.length ? [{ pair: wm[0], n: window.filter((s) => s.join("x") === wm[0].join("x")).length }] : [])].sort((a, b) => b.n - a.n)[0];
    confidence = total >= 5 && best.n / total >= 0.6 ? "high" : "low";
  }
  return { door: dm, window: wm, confidence };
}

// Parts per 100 studs^3 — "the single most useful number in the profile": the best
// available proxy for how detailed a build is, and what agents undershoot most.
export function density(partCount: number, bbox: [number, number, number]): number {
  const vol = bbox[0] * bbox[1] * bbox[2];
  if (vol <= 0) return 0;
  return round2((partCount * 100) / vol);
}

// Blend independent references into one style sheet. Each source contributes according
// to its explicit weight (default 1), not its raw part/surface count. Within a source we
// still preserve area weighting, so one large wall outweighs its own small greebles.
export function combineStyleScans(inputs: WeightedStyleScan[]): ScanResult {
  if (!Array.isArray(inputs) || inputs.length === 0) {
    throw new Error("combineStyleScans: at least one scan is required");
  }
  if (inputs.length === 1 && (inputs[0].weight === undefined || inputs[0].weight === 1) && !inputs[0].label) {
    return inputs[0].scan;
  }

  const tuples: ScanTuple[] = [];
  const slabs: ScanSlab[] = [];
  const combinedOpenings: ScanOpening[] = [];
  const warnings: string[] = [];
  const sources: StyleSourceSummary[] = [];
  const meshes = new Map<string, number>();
  const textures = new Map<string, { uses: number; studsPerTileU?: number; studsPerTileV?: number }>();
  const surfaces = new Map<string, number>();
  const terrainMaterials = new Set<string>();
  let hasWater = false;
  let totalWeight = 0;
  let weightedDensity = 0;
  let partCount = 0;
  let sampled = false;
  let maxStride = 1;
  let bbox: [number, number, number] = [0, 0, 0];
  let primary: { weight: number; scan: ScanResult } | null = null;

  for (let index = 0; index < inputs.length; index++) {
    const input = inputs[index];
    const scan = input.scan;
    if (!scan || !Array.isArray(scan.tuples)) throw new Error(`combineStyleScans: input ${index + 1} is not a style scan`);
    const weight = input.weight ?? 1;
    if (!Number.isFinite(weight) || weight <= 0) throw new Error(`combineStyleScans: input ${index + 1} weight must be > 0`);

    totalWeight += weight;
    partCount += scan.partCount;
    sampled ||= scan.sampled;
    maxStride = Math.max(maxStride, scan.stride ?? 1);
    bbox = [Math.max(bbox[0], scan.bbox?.[0] ?? 0), Math.max(bbox[1], scan.bbox?.[1] ?? 0), Math.max(bbox[2], scan.bbox?.[2] ?? 0)];
    if (!primary || weight > primary.weight) primary = { weight, scan };

    const tupleArea = scan.tuples.reduce((sum, tuple) => sum + Math.max(0, tuple.area), 0) || 1;
    const tupleCount = scan.tuples.reduce((sum, tuple) => sum + Math.max(0, tuple.count), 0) || 1;
    for (const tuple of scan.tuples) {
      const countScale = weight / tupleCount;
      tuples.push({
        ...tuple,
        sizes: tuple.sizes.map((size) => [...size] as [number, number, number]),
        count: tuple.count * countScale,
        area: (tuple.area * weight) / tupleArea,
        transparency: tuple.transparency * countScale,
        reflectance: tuple.reflectance * countScale,
        paths: tuple.paths ? [...tuple.paths] : undefined,
      });
    }

    const slabArea = (scan.slabs ?? []).reduce((sum, slab) => sum + Math.max(0, slab.footprintArea), 0) || 1;
    for (const slab of scan.slabs ?? []) slabs.push({ ...slab, footprintArea: (slab.footprintArea * weight) / slabArea });
    combinedOpenings.push(...(scan.openings ?? []).map((opening) => ({ ...opening, size: [...opening.size] as [number, number, number] })));

    for (const item of scan.assets?.meshes ?? []) meshes.set(item.id, (meshes.get(item.id) ?? 0) + item.uses * weight);
    for (const item of scan.assets?.textures ?? []) {
      const current = textures.get(item.id) ?? { uses: 0, studsPerTileU: item.studsPerTileU, studsPerTileV: item.studsPerTileV };
      current.uses += item.uses * weight;
      textures.set(item.id, current);
    }
    for (const item of scan.assets?.surfaceAppearances ?? []) surfaces.set(item.colorMap, (surfaces.get(item.colorMap) ?? 0) + item.uses * weight);
    for (const material of scan.terrain?.materialsPainted ?? []) terrainMaterials.add(material);
    hasWater ||= scan.terrain?.hasWater ?? false;
    warnings.push(...(scan.warnings ?? []).map((warning) => `${input.label ?? scan.target}: ${warning}`));
    sources.push({
      label: input.label?.trim() || `source-${index + 1}`,
      place: scan.place,
      target: scan.target,
      weight,
      partsScanned: scan.partCount,
      sampled: scan.sampled,
    });
    const sourceDensity = scan.densityOverride ?? density(scan.partCount, scan.bbox ?? [0, 0, 0]);
    weightedDensity += sourceDensity * weight;
  }

  const primaryEnvironment = primary?.scan.environment ?? {};
  if (inputs.some((input) => input.scan !== primary?.scan && JSON.stringify(input.scan.environment ?? {}) !== JSON.stringify(primaryEnvironment))) {
    warnings.push(`environment differs across inputs; using the highest-weight source (${primary?.scan.target ?? "unknown"})`);
  }

  return {
    place: sources.map((source) => source.place).join(" + "),
    target: sources.map((source) => source.target).join(" + "),
    partCount,
    sampled,
    stride: sampled ? maxStride : undefined,
    tuples,
    slabs,
    openings: combinedOpenings,
    assets: {
      meshes: [...meshes].map(([id, uses]) => ({ id, uses })),
      textures: [...textures].map(([id, value]) => ({ id, ...value })),
      surfaceAppearances: [...surfaces].map(([colorMap, uses]) => ({ colorMap, uses })),
    },
    environment: primaryEnvironment,
    terrain: { materialsPainted: [...terrainMaterials].sort(), hasWater },
    bbox,
    sources,
    densityOverride: totalWeight > 0 ? weightedDensity / totalWeight : 0,
    warnings: warnings.length ? warnings : undefined,
  };
}

// Blend already-persisted style sheets for a map plan. This mirrors multi-source
// extraction but operates on their durable summaries, allowing a map to combine several
// sheets without reopening every reference place in Studio.
export function blendProfiles(inputs: WeightedProfile[], name = "blended-style"): Profile {
  if (!inputs.length) throw new Error("blendProfiles: at least one profile is required");
  if (inputs.length === 1 && (inputs[0].weight === undefined || inputs[0].weight === 1)) return inputs[0].profile;
  const weighted = inputs.map((input, index) => {
    const weight = input.weight ?? 1;
    if (!Number.isFinite(weight) || weight <= 0) throw new Error(`blendProfiles: input ${index + 1} weight must be > 0`);
    return { ...input, weight };
  });
  const totalWeight = weighted.reduce((sum, input) => sum + input.weight, 0);
  const average = (selector: (profile: Profile) => number) => round2(weighted.reduce((sum, input) => sum + selector(input.profile) * input.weight, 0) / totalWeight);
  const paletteTuples: ScanTuple[] = [];
  for (const input of weighted) {
    for (const entry of input.profile.palette) {
      paletteTuples.push({
        color: [...entry.rgb],
        material: entry.topMaterials[0] ?? "Unknown",
        shape: "ProfileColor",
        count: (entry.partPct / 100) * input.weight,
        area: (entry.areaPct / 100) * input.weight,
        sizes: [],
        transparency: 0,
        reflectance: 0,
      });
    }
  }
  const materialNames = new Set(weighted.flatMap((input) => input.profile.materials.map((material) => material.name)));
  const materials = [...materialNames]
    .map((materialName) => ({
      name: materialName,
      areaPct: round1(weighted.reduce((sum, input) => sum + (input.profile.materials.find((material) => material.name === materialName)?.areaPct ?? 0) * input.weight, 0) / totalWeight),
      partPct: round1(weighted.reduce((sum, input) => sum + (input.profile.materials.find((material) => material.name === materialName)?.partPct ?? 0) * input.weight, 0) / totalWeight),
    }))
    .sort((a, b) => b.areaPct - a.areaPct);
  const shapes = new Set(weighted.flatMap((input) => Object.keys(input.profile.geometry.shapeMix)));
  const shapeMix = Object.fromEntries([...shapes].map((shape) => [shape, round1(weighted.reduce((sum, input) => sum + (input.profile.geometry.shapeMix[shape] ?? 0) * input.weight, 0) / totalWeight)]));
  const vectorAverage = (selector: (profile: Profile) => [number, number, number]): [number, number, number] => [0, 1, 2].map((axis) => round1(weighted.reduce((sum, input) => sum + selector(input.profile)[axis] * input.weight, 0) / totalWeight)) as [number, number, number];
  const highWallModes = weighted.flatMap((input) => input.profile.geometry.wallThickness.confidence === "high" ? input.profile.geometry.wallThickness.modes.map((mode) => ({ mode, weight: input.weight })) : []);
  const wallMode = highWallModes.length ? weightedMedian(highWallModes.map((entry) => ({ value: entry.mode, weight: entry.weight }))) : null;
  const highFloorModes = weighted.flatMap((input) => input.profile.geometry.floorToFloor.confidence === "high" && input.profile.geometry.floorToFloor.mode !== null ? [{ mode: input.profile.geometry.floorToFloor.mode, weight: input.weight }] : []);
  const floorMode = highFloorModes.length ? weightedMedian(highFloorModes.map((entry) => ({ value: entry.mode, weight: entry.weight }))) : null;
  const highWallProfiles = weighted.filter((input) => input.profile.geometry.wallThickness.confidence === "high").length;
  const highFloorProfiles = weighted.filter((input) => input.profile.geometry.floorToFloor.confidence === "high" && input.profile.geometry.floorToFloor.mode !== null).length;
  const primary = [...weighted].sort((a, b) => b.weight - a.weight)[0];
  const sources: StyleSourceSummary[] = weighted.flatMap((input, index) => input.profile.source.sources?.length
    ? input.profile.source.sources.map((source) => ({ ...source, weight: source.weight * input.weight }))
    : [{ label: input.label ?? input.profile.name ?? `style-${index + 1}`, place: input.profile.source.place, target: input.profile.source.target, weight: input.weight, partsScanned: input.profile.source.partsScanned, sampled: input.profile.source.sampled }]);

  return {
    schema: PROFILE_SCHEMA_VERSION,
    name,
    created: new Date().toISOString(),
    source: {
      place: sources.map((source) => source.place).join(" + "),
      target: sources.map((source) => source.target).join(" + "),
      partsScanned: weighted.reduce((sum, input) => sum + input.profile.source.partsScanned, 0),
      sampled: weighted.some((input) => input.profile.source.sampled),
      tuples: paletteTuples.length,
      sources,
      warnings: weighted.some((input) => JSON.stringify(input.profile.environment) !== JSON.stringify(primary.profile.environment)) ? ["environment differs across blended sheets; using the highest-weight sheet"] : undefined,
    },
    palette: clusterPalette(paletteTuples),
    materials,
    surface: {
      neonAreaPct: average((profile) => profile.surface.neonAreaPct),
      glassAreaPct: average((profile) => profile.surface.glassAreaPct),
      transparentPartPct: average((profile) => profile.surface.transparentPartPct),
      meanReflectance: average((profile) => profile.surface.meanReflectance),
    },
    assets: {
      meshes: mergeAssetUses(weighted.flatMap((input) => input.profile.assets.meshes.map((asset) => ({ key: asset.id, uses: asset.uses * input.weight })))).map((asset) => ({ id: asset.key, uses: asset.uses })),
      textures: mergeTextures(weighted),
      surfaceAppearances: mergeAssetUses(weighted.flatMap((input) => input.profile.assets.surfaceAppearances.map((asset) => ({ key: asset.colorMap, uses: asset.uses * input.weight })))).map((asset) => ({ colorMap: asset.key, uses: asset.uses })),
    },
    environment: primary.profile.environment,
    terrain: {
      materialsPainted: [...new Set(weighted.flatMap((input) => input.profile.terrain.materialsPainted))].sort(),
      hasWater: weighted.some((input) => input.profile.terrain.hasWater),
    },
    geometry: {
      partCount: weighted.reduce((sum, input) => sum + input.profile.geometry.partCount, 0),
      shapeMix,
      sizeQuantiles: {
        p10: vectorAverage((profile) => profile.geometry.sizeQuantiles.p10),
        p50: vectorAverage((profile) => profile.geometry.sizeQuantiles.p50),
        p90: vectorAverage((profile) => profile.geometry.sizeQuantiles.p90),
      },
      wallThickness: { modes: wallMode === null ? [] : [round1(wallMode)], confidence: highWallProfiles === weighted.length ? "high" : highWallProfiles ? "low" : "none" },
      floorToFloor: { values: highFloorModes.map((entry) => round1(entry.mode)), mode: floorMode === null ? null : round1(floorMode), confidence: highFloorProfiles === weighted.length ? "high" : highFloorProfiles ? "low" : "none" },
      openings: {
        door: uniquePairs(weighted.flatMap((input) => input.profile.geometry.openings.door)),
        window: uniquePairs(weighted.flatMap((input) => input.profile.geometry.openings.window)),
        confidence: weighted.every((input) => input.profile.geometry.openings.confidence === "high") ? "high" : weighted.some((input) => input.profile.geometry.openings.confidence !== "none") ? "low" : "none",
      },
      density: {
        partsPer100Studs3: average((profile) => profile.geometry.density.partsPer100Studs3),
        bboxStuds: vectorAverage((profile) => profile.geometry.density.bboxStuds),
      },
    },
    tolerance: {
      paletteDeltaE: average((profile) => profile.tolerance.paletteDeltaE),
      minMaterialAreaPct: average((profile) => profile.tolerance.minMaterialAreaPct),
      densityLowRatio: average((profile) => profile.tolerance.densityLowRatio),
      densityHighRatio: average((profile) => profile.tolerance.densityHighRatio),
    },
  };
}

function weightedMedian(items: { value: number; weight: number }[]): number {
  const sorted = [...items].sort((a, b) => a.value - b.value);
  const half = sorted.reduce((sum, item) => sum + item.weight, 0) / 2;
  let accumulated = 0;
  for (const item of sorted) {
    accumulated += item.weight;
    if (accumulated >= half) return item.value;
  }
  return sorted[sorted.length - 1]?.value ?? 0;
}

function mergeAssetUses(items: { key: string; uses: number }[]): { key: string; uses: number }[] {
  const map = new Map<string, number>();
  for (const item of items) map.set(item.key, (map.get(item.key) ?? 0) + item.uses);
  return [...map].map(([key, uses]) => ({ key, uses: round2(uses) }));
}

function mergeTextures(inputs: (WeightedProfile & { weight: number })[]): ScanAssets["textures"] {
  const map = new Map<string, { uses: number; studsPerTileU?: number; studsPerTileV?: number }>();
  for (const input of inputs) {
    for (const item of input.profile.assets.textures) {
      const current = map.get(item.id) ?? { uses: 0, studsPerTileU: item.studsPerTileU, studsPerTileV: item.studsPerTileV };
      current.uses += item.uses * input.weight;
      map.set(item.id, current);
    }
  }
  return [...map].map(([id, value]) => ({ id, ...value, uses: round2(value.uses) }));
}

function uniquePairs(values: [number, number][]): [number, number][] {
  return [...new Map(values.map((value) => [value.join("x"), value])).values()];
}

// ---------------------------------------------------------------------------
// buildProfile — compose everything into the v2 visual schema (§2)
// ---------------------------------------------------------------------------

export const DEFAULT_TOLERANCE: Tolerance = {
  paletteDeltaE: 15,
  minMaterialAreaPct: 1.0,
  densityLowRatio: 0.5,
  densityHighRatio: 2.0,
};

export interface BuildProfileOptions {
  name: string;
  tolerance?: Partial<Tolerance>;
}

export function buildProfile(scan: ScanResult, opts: BuildProfileOptions): Profile {
  if (!scan || !Array.isArray(scan.tuples)) {
    throw new Error("buildProfile: scan is missing the tuples array (not a style_scan result?)");
  }
  const tolerance = { ...DEFAULT_TOLERANCE, ...(opts.tolerance ?? {}) };
  const bbox = (scan.bbox ?? [0, 0, 0]) as [number, number, number];
  return {
    schema: PROFILE_SCHEMA_VERSION,
    name: opts.name,
    created: new Date().toISOString(),
    source: {
      place: scan.place,
      target: scan.target,
      partsScanned: scan.partCount,
      sampled: scan.sampled,
      tuples: scan.tuples.length,
      stride: scan.stride,
      warnings: scan.warnings?.length ? scan.warnings : undefined,
      sources: scan.sources?.length ? scan.sources : undefined,
    },
    palette: clusterPalette(scan.tuples),
    materials: materialHistogram(scan.tuples),
    surface: surfaceStats(scan.tuples),
    assets: scan.assets ?? { meshes: [], textures: [], surfaceAppearances: [] },
    environment: scan.environment ?? {},
    terrain: scan.terrain ?? { materialsPainted: [], hasWater: false },
    geometry: {
      partCount: scan.partCount,
      shapeMix: shapeMix(scan.tuples),
      sizeQuantiles: sizeQuantiles(scan.tuples),
      wallThickness: wallThickness(scan.slabs ?? []),
      floorToFloor: floorToFloor(scan.slabs ?? []),
      openings: openings(scan.openings ?? []),
      density: { partsPer100Studs3: scan.densityOverride ?? density(scan.partCount, bbox), bboxStuds: bbox },
    },
    tolerance,
  };
}

// ---------------------------------------------------------------------------
// Schema guards and migration.  V1 is intentionally parsed with a separate
// schema so a malformed legacy artifact still fails at the persistence
// boundary.  The migrated value is always V2 and therefore every save path can
// write one canonical representation.
// ---------------------------------------------------------------------------

const persistenceFinite = z.number().finite();
const persistenceNonNegative = persistenceFinite.nonnegative();
const persistencePercentage = persistenceFinite.min(0).max(100);
const persistenceVec3 = z.tuple([persistenceFinite, persistenceFinite, persistenceFinite]);
const persistenceNonNegativeVec3 = z.tuple([persistenceNonNegative, persistenceNonNegative, persistenceNonNegative]);
const persistencePositiveVec3 = z.tuple([persistenceFinite.positive(), persistenceFinite.positive(), persistenceFinite.positive()]);
const persistenceConfidence = z.enum(["high", "low", "none"]);
const styleSourceSummarySchema = z.object({
  label: z.string(), place: z.string(), target: z.string(), weight: persistenceFinite.positive(),
  partsScanned: z.number().int().nonnegative(), sampled: z.boolean(),
}).strict();
const scanAssetsSchema = z.object({
  // Multi-source extraction/blending weights these counts, so persisted uses can
  // legitimately be fractional even though a raw Studio scan emits integers.
  meshes: z.array(z.object({ id: z.string(), uses: persistenceNonNegative }).strict()),
  textures: z.array(z.object({
    id: z.string(), studsPerTileU: persistenceFinite.positive().optional(), studsPerTileV: persistenceFinite.positive().optional(), uses: persistenceNonNegative,
  }).strict()),
  surfaceAppearances: z.array(z.object({ colorMap: z.string(), uses: persistenceNonNegative }).strict()),
}).strict();

export const PROFILE_PERSISTENCE_SCHEMA = z.object({
  schema: z.literal(PROFILE_SCHEMA_VERSION), name: z.string().min(1), created: z.string().min(1),
  source: z.object({
    place: z.string(), target: z.string(), partsScanned: z.number().int().nonnegative(), sampled: z.boolean(),
    tuples: z.number().int().nonnegative(), stride: z.number().int().positive().optional(),
    warnings: z.array(z.string()).optional(), sources: z.array(styleSourceSummarySchema).optional(),
  }).strict(),
  palette: z.array(z.object({
    rgb: z.tuple([z.number().int().min(0).max(255), z.number().int().min(0).max(255), z.number().int().min(0).max(255)]),
    hex: z.string().regex(/^#[0-9a-f]{6}$/i), areaPct: persistencePercentage, partPct: persistencePercentage,
    topMaterials: z.array(z.string()), role: z.enum(["dominant", "secondary", "accent"]), spread: persistenceNonNegative,
  }).strict()),
  materials: z.array(z.object({ name: z.string(), areaPct: persistencePercentage, partPct: persistencePercentage }).strict()),
  surface: z.object({ neonAreaPct: persistencePercentage, glassAreaPct: persistencePercentage, transparentPartPct: persistencePercentage, meanReflectance: persistenceFinite.min(0).max(1) }).strict(),
  assets: scanAssetsSchema,
  environment: z.record(z.unknown()),
  terrain: z.object({ materialsPainted: z.array(z.string()), hasWater: z.boolean() }).strict(),
  geometry: z.object({
    partCount: z.number().int().nonnegative(), shapeMix: z.record(persistencePercentage),
    sizeQuantiles: z.object({ p10: persistenceVec3, p50: persistenceVec3, p90: persistenceVec3 }).strict(),
    wallThickness: z.object({ modes: z.array(persistenceFinite.positive()), confidence: persistenceConfidence }).strict(),
    floorToFloor: z.object({ values: z.array(persistenceFinite.positive()), mode: persistenceFinite.positive().nullable(), confidence: persistenceConfidence }).strict(),
    openings: z.object({
      door: z.array(z.tuple([persistenceFinite.positive(), persistenceFinite.positive()])),
      window: z.array(z.tuple([persistenceFinite.positive(), persistenceFinite.positive()])), confidence: persistenceConfidence,
    }).strict(),
    // Empty scans are valid and are emitted with a zero bounding box.
    density: z.object({ partsPer100Studs3: persistenceNonNegative, bboxStuds: persistenceNonNegativeVec3 }).strict(),
  }).strict(),
  tolerance: z.object({
    paletteDeltaE: persistenceFinite.positive(), minMaterialAreaPct: persistencePercentage,
    densityLowRatio: persistenceFinite.positive(), densityHighRatio: persistenceFinite.positive(),
  }).strict(),
}).strict();

// V1 had the same durable fields as V2, but construction geometry was often
// consumed as if it were a build default.  Keep a strict legacy validator for
// reads; `parseProfile` below strips no evidence, it simply upgrades the
// version marker and the public contract takes care of the authority split.
const PROFILE_V1_PERSISTENCE_SCHEMA = PROFILE_PERSISTENCE_SCHEMA.extend({
  schema: z.literal(PROFILE_V1_SCHEMA_VERSION),
});

function profileMigrationError(version: unknown, details: string): Error {
  return new Error(`style profile v${String(version)}: malformed (${details})`);
}

/** Convert a validated v1 profile to the canonical v2 in-memory form. */
export function migrateProfileV1(value: unknown): Profile {
  const parsed = PROFILE_V1_PERSISTENCE_SCHEMA.safeParse(value);
  if (!parsed.success) {
    const details = parsed.error.issues.slice(0, 4)
      .map((issue) => `${issue.path.join(".") || "value"}: ${issue.message}`)
      .join("; ");
    throw profileMigrationError(PROFILE_V1_SCHEMA_VERSION, details);
  }
  return { ...parsed.data, schema: PROFILE_SCHEMA_VERSION } as Profile;
}

export const migrateStyleProfile = migrateProfileV1;

export function parseProfile(json: unknown): Profile {
  if (!json || typeof json !== "object") throw new Error("style profile: not an object");
  const p = json as Record<string, unknown>;
  if (p.schema === PROFILE_V1_SCHEMA_VERSION) return migrateProfileV1(json);
  if (p.schema !== PROFILE_SCHEMA_VERSION) {
    throw new Error(`style profile schema v${String(p.schema)} is not supported (this BuildKit reads v${PROFILE_SCHEMA_VERSION}; v1 is migrated on read); re-extract the pack`);
  }
  const parsed = PROFILE_PERSISTENCE_SCHEMA.safeParse(json);
  if (!parsed.success) {
    const details = parsed.error.issues.slice(0, 4).map((issue) => `${issue.path.join(".") || "value"}: ${issue.message}`).join("; ");
    throw new Error(`style profile: malformed (${details})`);
  }
  return parsed.data as Profile;
}

// ---------------------------------------------------------------------------
// Visual defaults: fill ONLY visual fields from an active style profile.
// Explicit user values always win; the style fills blanks and never overrides.
// Geometry observations below remain useful diagnostics, but V2 deliberately
// does not turn them into wall thickness, room size, floor height, or any other
// required construction dimension.  Those values belong to a BuildingSheet.
// ---------------------------------------------------------------------------

// Material classes: a kind gets the highest-area profile material whose CLASS fits —
// a `bed` never gets Concrete just because the map is concrete (C.2).
const MATERIAL_CLASSES: Record<string, string[]> = {
  wood: ["Wood", "WoodPlanks", "Bamboo", "Pine", "Birch", "Oak", "Walnut"],
  fabric: ["Fabric", "Foil"],
  masonry: ["Concrete", "Brick", "Slate", "Rock", "Granite", "Pavement", "CrackedLava"],
  plastic: ["SmoothPlastic", "Plastic", "Glass"],
  metal: ["Metal", "CorrodedMetal", "DiamondPlate", "Aluminum", "Lead", "Iron"],
};
const KIND_CLASSES: Record<string, string[]> = {
  bed: ["fabric", "wood"],
  sofa: ["fabric", "wood"],
  armchair: ["fabric", "wood"],
  chair: ["wood", "fabric", "metal"],
  cabinet: ["wood", "plastic"],
  table: ["wood", "metal", "masonry"],
  shelf: ["wood", "metal"],
  desk: ["wood", "metal"],
  nightstand: ["wood"],
  dresser: ["wood"],
  wardrobe: ["wood"],
  fridge: ["metal", "plastic"],
  stove: ["metal"],
  toilet: ["plastic", "masonry"],
  bathtub: ["plastic", "masonry"],
  room: ["masonry", "wood", "plastic"],
  slab: ["masonry", "wood", "plastic"],
  stairs: ["masonry", "wood", "plastic"],
  prop: [],
};

// A class must cover at least this much area to outrank a later class. Below it,
// the material is present but incidental — not what the map is "made of".
const MIN_CLASS_AREA_PCT = 5;

export function bestMaterialFor(profile: Profile, kind: string): string | undefined {
  const classes = KIND_CLASSES[kind];
  if (!classes || classes.length === 0) return undefined;
  // Class order is a PREFERENCE gated on materiality, because both pure strategies
  // are wrong. Pure class-first-hit picked 0.4% Slate over dominant Plastic for
  // walls. Pure highest-area ignores the class list entirely, which puts Concrete
  // on a toilet in any concrete-heavy map. So: take the highest-area material in
  // the first class that actually covers meaningful surface, and only fall through
  // when it doesn't. materials[] is area-sorted, so the first match within a class
  // IS that class's max-area material.
  for (const cls of classes) {
    const names = new Set(MATERIAL_CLASSES[cls]);
    const hit = profile.materials.find((m) => m.areaPct > 0 && names.has(m.name));
    if (hit && hit.areaPct >= MIN_CLASS_AREA_PCT) return hit.name;
  }
  // No listed class covers meaningful surface — take the highest-area compatible
  // material of any of them rather than committing to the first class's scraps.
  const allowed = new Set(classes.flatMap((cls) => MATERIAL_CLASSES[cls] ?? []));
  return profile.materials.find((m) => m.areaPct > 0 && allowed.has(m.name))?.name;
}

export interface SpecFill {
  spec: Record<string, unknown>;
  fills: string[];
}

export function fillSpecFromProfile(spec: Record<string, unknown>, profile: Profile): SpecFill {
  const fills: string[] = [];
  const out = { ...spec };
  const kind = String(spec.kind ?? "");

  if (spec.color === undefined && profile.palette.length > 0) {
    const wantAccent = spec.accent === true;
    const entry = wantAccent
      ? profile.palette.find((p) => p.role === "accent") ?? profile.palette[profile.palette.length - 1]
      : profile.palette[0];
    if (entry) {
      out.color = entry.rgb;
      fills.push(`color ${entry.hex} (${entry.role})`);
    }
  }
  if (spec.material === undefined) {
    const m = bestMaterialFor(profile, kind);
    if (m) {
      out.material = m;
      fills.push(`material ${m}`);
    }
  }
  return { spec: out, fills };
}

/** Explicit name for callers that want to make the authority boundary clear. */
export const fillVisualSpecFromProfile = fillSpecFromProfile;

// ---------------------------------------------------------------------------
// checkProfile — diff a candidate build against a reference pack (mode:'check')
// ---------------------------------------------------------------------------

const SEVERITY: Record<string, Finding["severity"]> = {
  "off-palette": "high",
  "foreign-material": "medium",
  "missing-material": "medium",
  "under-detailed": "high",
  "over-detailed": "medium",
  "no-curves": "medium",
  "wall-thickness": "low",
  "env-drift": "medium",
};

function finding(code: string, message: string, evidence?: string[]): Finding {
  return { severity: SEVERITY[code] ?? "low", code, message, evidence };
}

// Numbers in the environment snapshot are compared with a small epsilon; color
// channels get a looser per-channel epsilon (they round-trip through 0-255 ints).
function envDrifts(candidate: unknown, reference: unknown, path: string, out: string[], suppressed: string[] = [], warnings: string[] = []): void {
  if (out.length >= 6) return;
  if (candidate === undefined) {
    const property = path.split(".").at(-1)!.toLowerCase();
    const warning = warnings.find((item) => item.toLowerCase().includes(property) && /could not be read|failed to read|unreadable/.test(item.toLowerCase()));
    if (warning) suppressed.push(`${path} (scan warning: ${warning})`);
    else out.push(`${path}: missing from build scan`);
    return;
  }
  if (typeof reference === "number") {
    if (typeof candidate !== "number" || Math.abs(candidate - reference) > 0.02) {
      out.push(`${path}: ${candidate} vs ${reference}`);
    }
    return;
  }
  if (Array.isArray(reference)) {
    if (!Array.isArray(candidate)) {
      out.push(`${path}: missing or not an array`);
    } else if (reference.every((v) => typeof v === "number")) {
      if (candidate.length !== reference.length) out.push(`${path}: ${candidate.length} values vs ${reference.length}`);
      for (let i = 0; i < reference.length; i++) {
        if (typeof candidate[i] !== "number" || Math.abs((candidate[i] as number) - (reference[i] as number)) > 2) {
          out.push(`${path}[${i}]: ${candidate[i]} vs ${reference[i]}`);
          break;
        }
      }
    } else if (reference.every((value) => value && typeof value === "object" && typeof (value as Record<string, unknown>).class === "string")) {
      const candidateEffects = candidate.filter((value): value is Record<string, unknown> => Boolean(value && typeof value === "object" && typeof (value as Record<string, unknown>).class === "string"));
      const used = new Set<number>();
      for (const effect of reference as Record<string, unknown>[]) {
        if (out.length >= 6) break;
        const className = effect.class as string;
        const matchIndex = candidateEffects.findIndex((value, index) => !used.has(index) && value.class === className);
        if (matchIndex < 0) {
          out.push(`${path}[class=${className}]: missing effect`);
        } else {
          used.add(matchIndex);
          envDrifts(candidateEffects[matchIndex], effect, `${path}[class=${className}]`, out, suppressed, warnings);
        }
      }
      for (let index = 0; index < candidateEffects.length && out.length < 6; index++) {
        if (!used.has(index)) out.push(`${path}[class=${String(candidateEffects[index].class)}]: extra effect in build`);
      }
    } else if (JSON.stringify(candidate) !== JSON.stringify(reference)) {
      out.push(`${path}: array differs`);
    }
    return;
  }
  if (reference && typeof reference === "object") {
    for (const [k, v] of Object.entries(reference as Record<string, unknown>)) {
      if (v === null || v === undefined) continue;
      const c = (candidate as Record<string, unknown> | null | undefined)?.[k];
      if (c === undefined) {
        envDrifts(c, v, `${path}.${k}`, out, suppressed, warnings);
        continue;
      }
      envDrifts(c, v, `${path}.${k}`, out, suppressed, warnings);
    }
    return;
  }
  if (candidate !== reference) out.push(`${path}: ${String(candidate)} vs ${String(reference)}`);
}

export function checkProfile(candidate: Profile, reference: Profile, scan?: ScanResult): CheckReport {
  const findings: Finding[] = [];
  const skipped: string[] = [];
  const refLabs = reference.palette.map((p) => rgbToLab(p.rgb));
  const tol = reference.tolerance ?? DEFAULT_TOLERANCE;

  // --- off-palette: candidate area whose nearest reference palette entry is too far.
  // With a scan we report the worst offenders WITH instance paths — a finding you
  // can't act on is noise. Paths are optional: gate on drifted AREA, not on having
  // paths (a scan without collectPaths still drifted, and "check says clean" is the
  // worst failure mode this tool has). Without a scan we degrade to palette clusters.
  // Per-entry coverage: an entry covers a ball of its cluster spread around its
  // centroid — the reference's own color range. A tuple is off-palette when it sits
  // beyond the base tolerance OUTSIDE that ball: min over entries of (deltaE - spread)
  // > paletteDeltaE. Every reference color lies inside its own cluster's ball (spread
  // is the max member distance), so check-vs-self fires nothing BY CONSTRUCTION —
  // a flat centroid threshold would flag a wide ramp against its own centroid.
  const refEntries = reference.palette.map((p) => ({ lab: rgbToLab(p.rgb), spread: p.spread ?? 0 }));
  let offAreaPct = 0;
  let offFinding: Finding | null = null;
  if (scan) {
    let total = 0;
    const offenders: { path: string; hex: string; dE: number; area: number }[] = [];
    for (const t of scan.tuples) {
      total += t.area;
      const lab = labOf(t);
      let beyond = Infinity;
      for (const r of refEntries) {
        beyond = Math.min(beyond, deltaE(lab, r.lab) - r.spread);
      }
      if (beyond > tol.paletteDeltaE) {
        offAreaPct += t.area;
        const firstPath = t.paths?.[0];
        if (firstPath) offenders.push({ path: firstPath, hex: rgbToHex(t.color), dE: beyond, area: t.area });
      }
    }
    const pct = total > 0 ? (offAreaPct / total) * 100 : 0;
    if (pct > 0) {
      offenders.sort((a, b) => b.area - a.area);
      offFinding = finding(
        "off-palette",
        offenders.length > 0
          ? `${round1(pct)}% of surface area (${offenders.length} tuples) is off-palette (nearest reference color cluster is > ${tol.paletteDeltaE} deltaE beyond its spread). Worst offenders:`
          : `${round1(pct)}% of surface area is off-palette (nearest reference color cluster is > ${tol.paletteDeltaE} deltaE beyond its spread) — re-scan with collectPaths for instance paths`,
        offenders.length ? offenders.slice(0, 5).map((o) => `${o.path} — ${o.hex} (deltaE ${round1(o.dE)} beyond spread)`) : undefined
      );
      offFinding.severity = pct > 10 ? "high" : pct > 3 ? "medium" : "low";
      findings.push(offFinding);
    }
  } else {
    for (const e of candidate.palette) {
      const dE = Math.min(...refLabs.map((r) => deltaE(rgbToLab(e.rgb), r)));
      if (dE > tol.paletteDeltaE) {
        offFinding = finding("off-palette", `palette entry ${e.hex} (${e.areaPct}% of area) is ${round1(dE)} deltaE from the reference palette`);
        findings.push(offFinding);
      }
    }
  }

  // --- foreign-material: >= 1% area in candidate, absent (or < 0.5%) in reference
  // (`?? 0 >= 0.5` would parse as `?? (0 >= 0.5)` — nullish coalescing binds looser
  // than relational — so the "< 0.5%" leg was dead: a reference material at 0.2%
  // never flagged. The parens matter.)
  const refMats = new Map(reference.materials.map((m) => [m.name, m]));
  const foreign = candidate.materials.filter((m) => {
    const ref = refMats.get(m.name);
    return m.areaPct >= tol.minMaterialAreaPct && (ref === undefined || ref.areaPct < 0.5);
  });
  if (foreign.length > 0) {
    findings.push(finding("foreign-material", `materials in the build that the reference barely uses: ${foreign.map((m) => `${m.name} (${m.areaPct}%)`).join(", ")}`));
  }

  // --- missing-material: reference material >= 10% area, absent in candidate
  const candMats = new Set(candidate.materials.map((m) => m.name));
  const missing = reference.materials.filter((m) => m.areaPct >= 10 && !candMats.has(m.name));
  if (missing.length > 0) {
    findings.push(finding("missing-material", `materials the reference leans on but the build lacks: ${missing.map((m) => `${m.name} (${m.areaPct}% of reference)`).join(", ")}`));
  }

  // --- density: the most common real defect is UNDER-detail.
  // SCOPE GUARD: density is bbox-volume-based, so comparing one house against a
  // whole-city pack fires under-detailed every time — the city's bbox is mostly air
  // and the house's isn't. The ratio is consistent only at similar scope; when the
  // two bbox volumes differ >5x, skip and say why instead of firing the highest-
  // severity finding in the system as noise.
  const dR = reference.geometry.density.partsPer100Studs3;
  const dC = candidate.geometry.density.partsPer100Studs3;
  const volOf = (bbox: [number, number, number]) => bbox[0] * bbox[1] * bbox[2];
  const volR = volOf(reference.geometry.density.bboxStuds);
  const volC = volOf(candidate.geometry.density.bboxStuds);
  if (volR > 0 && volC > 0) {
    const scopeRatio = Math.max(volR, volC) / Math.min(volR, volC);
    if (scopeRatio > 5) {
      skipped.push(
        `density (bbox volume differs ${round1(scopeRatio)}x between build and reference — ${scopeRatio > 50 ? "likely a single building vs a whole-map pack" : "scopes too far apart"}; density only fires at similar scope)`
      );
    } else if (dR > 0 && dC < dR * tol.densityLowRatio) {
      findings.push(finding("under-detailed", `density ${dC}/100studs3 vs reference ${dR} (ratio ${round2(dC / dR)} < ${tol.densityLowRatio}) — the build reads sparser than the reference; add detail`));
    } else if (dR > 0 && dC > dR * tol.densityHighRatio) {
      findings.push(finding("over-detailed", `density ${dC}/100studs3 vs reference ${dR} (ratio ${round2(dC / dR)} > ${tol.densityHighRatio}) — part-budget risk; simplify`));
    }
  }

  // --- no-curves: reference non-Block >= 15%, candidate < 5% — "everything is boxes"
  const nonBlock = (m: Record<string, number>) => 100 - (m.Block ?? 0);
  if (nonBlock(reference.geometry.shapeMix) >= 15 && nonBlock(candidate.geometry.shapeMix) < 5) {
    findings.push(finding("no-curves", `reference is ${round1(nonBlock(reference.geometry.shapeMix))}% non-block geometry but the build is ${round1(nonBlock(candidate.geometry.shapeMix))}% — everything reads as boxes`));
  }

  // --- wall-thickness: only meaningful when BOTH sides are high-confidence
  const wtR = reference.geometry.wallThickness;
  const wtC = candidate.geometry.wallThickness;
  if (wtR.confidence !== "high" || wtC.confidence !== "high") {
    skipped.push(`wall-thickness (reference=${wtR.confidence}, build=${wtC.confidence} — needs both high)`);
  } else if (wtR.modes[0] !== undefined && wtC.modes[0] !== undefined && Math.abs(wtC.modes[0] - wtR.modes[0]) > 0.5) {
    findings.push(finding("wall-thickness", `wall thickness ${wtC.modes[0]} studs vs reference ${wtR.modes[0]}`, [`build ${wtC.modes[0]} (high confidence) vs reference ${wtR.modes[0]}`]));
  }

  // --- env-drift: live Lighting differs from the reference environment snapshot
  const drifts: string[] = [];
  const suppressedEnvironment: string[] = [];
  const candidateEnvironment = candidate.environment as Record<string, unknown>;
  const referenceEnvironment = reference.environment as Record<string, unknown>;
  for (const singleton of ["atmosphere", "sky"] as const) {
    if (referenceEnvironment[singleton] === undefined && candidateEnvironment[singleton] !== undefined) {
      const warning = reference.source.warnings?.find((item) => item.toLowerCase().includes(singleton));
      if (warning) suppressedEnvironment.push(`environment.${singleton} (reference scan warning: ${warning})`);
      else drifts.push(`environment.${singleton}: extra in build`);
    }
  }
  envDrifts(candidate.environment, reference.environment, "environment", drifts, suppressedEnvironment, scan?.warnings ?? []);
  skipped.push(...suppressedEnvironment.map((item) => `environment drift check suppressed: ${item}`));
  if (drifts.length > 0) {
    findings.push(finding("env-drift", `lighting/environment drifts from the reference (${drifts.length} differences)`, drifts));
  }

  return { findings, skipped };
}
