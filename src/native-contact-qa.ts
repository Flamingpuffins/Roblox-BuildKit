import { z } from "zod";

const pointSchema = z.tuple([z.number().finite(), z.number().finite(), z.number().finite()]);
const referenceSchema = z.string().min(1).max(2048);
const endpointSchema = z.object({ part: referenceSchema, point: pointSchema }).strict();

/** Paths identify exact native instances; assembly IDs occupy a separate namespace. */
export const nativeContactOptionsSchema = z.object({
  tolerance: z.number().finite().min(0).max(0.5).default(0.01),
  maxPairs: z.number().int().min(1).max(250_000).default(50_000),
  assemblies: z.array(z.object({
    id: referenceSchema,
    parts: z.array(referenceSchema).max(1200).default([]),
    includes: z.array(referenceSchema).max(128).default([]),
  }).strict().refine(a => a.parts.length + a.includes.length > 0, "An assembly needs parts or included assemblies"))
    .max(128).default([]),
  attachments: z.array(z.object({
    id: referenceSchema,
    a: endpointSchema,
    b: endpointSchema,
    tolerance: z.number().finite().min(0).max(0.5).optional(),
  }).strict()).max(256).default([]),
}).strict().superRefine((options, ctx) => {
  if (options.assemblies.length + options.attachments.length === 0) {
    ctx.addIssue({ code: "custom", message: "Declare at least one assembly or required attachment" });
  }
  for (const field of ["assemblies", "attachments"] as const) {
    const seen = new Set<string>();
    for (const [i, item] of options[field].entries()) {
      if (seen.has(item.id)) ctx.addIssue({ code: "custom", path: [field, i, "id"], message: "Duplicate declaration ID" });
      seen.add(item.id);
    }
  }
});

type Vec3 = [number, number, number];
type NativePart = {
  path?: unknown; fullPath?: unknown; class?: unknown; shape?: unknown;
  cframe?: unknown; exactSize?: unknown; assets?: unknown; meshId?: unknown;
  csgPartsJson?: unknown; canQuery?: unknown; canCollide?: unknown; inWorkspace?: unknown; hasGeometryOverride?: unknown;
};
export type NativeContactDump = {
  parts?: unknown; coverage?: unknown; truncated?: unknown; totalParts?: unknown;
  dumped?: unknown; scope?: unknown; capturedAt?: unknown; omittedTerrain?: unknown;
};
type Box = { path: string; center: Vec3; half: Vec3; axes: [Vec3, Vec3, Vec3] };
type Status = "passed" | "failed" | "unverified";
type AssemblyResult = { id: string; status: Status; parts: string[]; components?: string[][]; reasons: string[] };
type AttachmentResult = {
  id: string; status: Status; a: string; b: string; tolerance: number;
  distance?: number; pointA?: Vec3; pointB?: Vec3; reasons: string[];
};

const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const mul = (a: Vec3, s: number): Vec3 => [a[0] * s, a[1] * s, a[2] * s];
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const length = (a: Vec3) => Math.hypot(...a);
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const clamp = (v: number, min: number, max: number) => Math.max(min, Math.min(v, max));
const isVector = (value: unknown): value is Vec3 => Array.isArray(value) && value.length === 3 && value.every(Number.isFinite);
const worldPoint = (box: Box, point: Vec3) => point.reduce<Vec3>((sum, v, i) => add(sum, mul(box.axes[i], v)), box.center);

function readBox(part: NativePart, path: string): Box | string {
  if (part.class !== "Part" || part.shape !== "Block" || part.meshId || part.csgPartsJson || part.hasGeometryOverride === true ||
      (Array.isArray(part.assets) && part.assets.some(asset => asset?.kind === "SpecialMesh"))) {
    return "Unsupported native surface: only unmeshed Part/Block geometry is certified";
  }
  if (part.hasGeometryOverride !== false) return "Missing precise geometry-override readback; refresh the native snapshot with the updated plugin";
  const c = part.cframe, size = part.exactSize;
  if (!Array.isArray(c) || c.length !== 12 || !c.every(Number.isFinite) || !isVector(size) || size.some(v => v <= 0)) {
    return "Missing or invalid precise CFrame/exactSize readback";
  }
  const axes: Box["axes"] = [[c[3], c[6], c[9]], [c[4], c[7], c[10]], [c[5], c[8], c[11]]];
  if (axes.some(axis => Math.abs(length(axis) - 1) > 1e-5) ||
      Math.abs(dot(axes[0], axes[1])) > 1e-5 || Math.abs(dot(axes[0], axes[2])) > 1e-5 ||
      Math.abs(dot(axes[1], axes[2])) > 1e-5 || dot(cross(axes[0], axes[1]), axes[2]) < 1 - 1e-5) {
    return "Invalid native rotation matrix";
  }
  return { path, center: [c[0], c[1], c[2]], axes, half: size.map(v => v / 2) as Vec3 };
}

function vertices(box: Box): Vec3[] {
  return Array.from({ length: 8 }, (_, bits) => worldPoint(box, box.half.map((v, i) => v * ((bits >> i) & 1 ? 1 : -1)) as Vec3));
}

function pointBoxDistance(point: Vec3, box: Box) {
  const offset = sub(point, box.center);
  return Math.hypot(...box.axes.map((axis, i) => Math.max(0, Math.abs(dot(offset, axis)) - box.half[i])));
}

// Closest points on finite segments, including parallel and degenerate segments.
function segmentDistance(p: Vec3, q: Vec3, a: Vec3, b: Vec3) {
  const d1 = sub(q, p), d2 = sub(b, a), r = sub(p, a);
  const aa = dot(d1, d1), ee = dot(d2, d2), ff = dot(d2, r);
  let s = 0, t = 0;
  if (aa <= 1e-20 && ee <= 1e-20) return length(r);
  if (aa <= 1e-20) t = clamp(ff / ee, 0, 1);
  else {
    const cc = dot(d1, r);
    if (ee <= 1e-20) s = clamp(-cc / aa, 0, 1);
    else {
      const bb = dot(d1, d2), denominator = aa * ee - bb * bb;
      s = denominator > 1e-20 ? clamp((bb * ff - cc * ee) / denominator, 0, 1) : 0;
      t = (bb * s + ff) / ee;
      if (t < 0) { t = 0; s = clamp(-cc / aa, 0, 1); }
      else if (t > 1) { t = 1; s = clamp((bb - cc) / aa, 0, 1); }
    }
  }
  return length(sub(add(p, mul(d1, s)), add(a, mul(d2, t))));
}

/** Exact convex-box distance: SAT handles intersection, then vertex/face and edge pairs. */
export function nativeBoxDistance(a: Box, b: Box): number {
  const delta = sub(b.center, a.center);
  const axes = [...a.axes, ...b.axes, ...a.axes.flatMap(u => b.axes.map(v => cross(u, v)))];
  let separated = false;
  for (const axis of axes) {
    if (length(axis) < 1e-10) continue;
    const radius = (box: Box) => box.axes.reduce((sum, v, i) => sum + Math.abs(dot(v, axis)) * box.half[i], 0);
    if (Math.abs(dot(delta, axis)) > radius(a) + radius(b) + 1e-10 * length(axis)) { separated = true; break; }
  }
  if (!separated) return 0;
  const av = vertices(a), bv = vertices(b);
  let distance = Math.min(...av.map(v => pointBoxDistance(v, b)), ...bv.map(v => pointBoxDistance(v, a)));
  const edges = (points: Vec3[]) => points.flatMap((p, i) => [0, 1, 2].filter(axis => (i & (1 << axis)) === 0).map(axis => [p, points[i | (1 << axis)]] as const));
  for (const [p, q] of edges(av)) for (const [r, s] of edges(bv)) distance = Math.min(distance, segmentDistance(p, q, r, s));
  return distance;
}

function onSurface(box: Box, point: Vec3, tolerance: number) {
  const offsets = point.map((value, i) => Math.abs(value) - box.half[i]);
  const outside = Math.hypot(...offsets.map(value => Math.max(0, value)));
  const inside = offsets.every(value => value <= 0) ? Math.min(...offsets.map(value => -value)) : 0;
  return outside + inside <= tolerance + 1e-9;
}

/** Read-only geometry evidence. Does not infer physics assemblies from hierarchy or query flags. */
export function scanNativeContacts(dump: NativeContactDump, input: unknown) {
  const options = nativeContactOptionsSchema.parse(input);
  if (!Array.isArray(dump.parts)) throw new Error("Native contact QA requires a precise native part snapshot");
  const rawParts = dump.parts as NativePart[];
  const native = new Map<string, NativePart | null>();
  const invalidPaths: string[] = [];
  for (const [i, part] of rawParts.entries()) {
    if (!part || typeof part !== "object") { invalidPaths.push(`record ${i}`); continue; }
    const path = typeof part.fullPath === "string" ? part.fullPath : part.path;
    if (typeof path !== "string" || !path) { invalidPaths.push(`record ${i}`); continue; }
    native.set(path, native.has(path) ? null : part);
  }
  const boxes = new Map<string, Box>(), unsupported = new Map<string, string>();
  const resolve = (path: string): Box | undefined => {
    if (boxes.has(path)) return boxes.get(path);
    if (unsupported.has(path)) return undefined;
    const raw = native.get(path);
    const box = raw ? readBox(raw, path) : native.has(path) ? "Ambiguous native path" : "Part is outside the captured scope or missing";
    if (typeof box === "string") { unsupported.set(path, box); return undefined; }
    boxes.set(path, box); return box;
  };
  const definitions = new Map(options.assemblies.map(assembly => [assembly.id, assembly]));
  const expanded = new Map<string, { parts: Set<string>; reasons: string[] }>();
  const expand = (id: string, visiting = new Set<string>()): { parts: Set<string>; reasons: string[] } => {
    if (expanded.has(id)) return expanded.get(id)!;
    if (visiting.has(id)) return { parts: new Set(), reasons: [`Assembly cycle at ${id}`] };
    const definition = definitions.get(id);
    if (!definition) return { parts: new Set(), reasons: [`Included assembly not declared: ${id}`] };
    const result = { parts: new Set(definition.parts), reasons: [] as string[] };
    const next = new Set(visiting).add(id);
    for (const child of definition.includes) {
      const nested = expand(child, next);
      nested.parts.forEach(part => result.parts.add(part)); result.reasons.push(...nested.reasons);
    }
    expanded.set(id, result); return result;
  };
  const completeSnapshot = dump.coverage === "complete" && dump.truncated !== true &&
    (dump.totalParts === undefined || dump.totalParts === rawParts.length) &&
    (dump.dumped === undefined || dump.dumped === rawParts.length) && invalidPaths.length === 0;
  const distances = new Map<string, number>();
  let pairsChecked = 0, budgetExceeded = false;
  const distance = (a: Box, b: Box) => {
    const key = JSON.stringify([a.path, b.path].sort());
    if (distances.has(key)) return distances.get(key);
    if (pairsChecked >= options.maxPairs) { budgetExceeded = true; return undefined; }
    pairsChecked++;
    // A disjoint bounding sphere is a sufficient early rejection. Only close
    // candidates need the exact convex-box distance; no bounds become contacts.
    const lowerBound = length(sub(a.center, b.center)) - length(a.half) - length(b.half);
    const result = lowerBound > options.tolerance ? lowerBound : nativeBoxDistance(a, b);
    distances.set(key, result); return result;
  };
  const assemblies: AssemblyResult[] = options.assemblies.map(definition => {
    const expandedAssembly = expand(definition.id), paths = [...expandedAssembly.parts];
    const reasons = [...expandedAssembly.reasons];
    const selected = paths.map(resolve);
    for (const path of paths) if (unsupported.has(path)) reasons.push(`${path}: ${unsupported.get(path)}`);
    if (!completeSnapshot) reasons.push("Native snapshot is incomplete; refresh or narrow the scope");
    const parents = selected.map((_, i) => i);
    const find = (n: number): number => parents[n] === n ? n : (parents[n] = find(parents[n]));
    for (let i = 0; i < selected.length; i++) for (let j = i + 1; j < selected.length; j++) {
      const a = selected[i], b = selected[j]; if (!a || !b) continue;
      const measured = distance(a, b);
      if (measured === undefined) { if (!reasons.includes("Contact pair budget exhausted")) reasons.push("Contact pair budget exhausted"); }
      else if (measured <= options.tolerance + 1e-9) parents[find(i)] = find(j);
    }
    const groups = new Map<number, string[]>();
    paths.forEach((path, i) => { const root = find(i); groups.set(root, [...(groups.get(root) ?? []), path]); });
    const components = [...groups.values()];
    const status: Status = reasons.length ? "unverified" : components.length === 1 ? "passed" : "failed";
    if (status === "failed") reasons.push(`Declared assembly has ${components.length} disconnected components`);
    return { id: definition.id, status, parts: paths, components, reasons: [...new Set(reasons)] };
  });
  const attachments: AttachmentResult[] = options.attachments.map(rule => {
    const tolerance = rule.tolerance ?? options.tolerance;
    const a = resolve(rule.a.part), b = resolve(rule.b.part), reasons: string[] = [];
    if (!a) reasons.push(`${rule.a.part}: ${unsupported.get(rule.a.part)}`);
    if (!b) reasons.push(`${rule.b.part}: ${unsupported.get(rule.b.part)}`);
    if (!completeSnapshot) reasons.push("Native snapshot is incomplete; refresh or narrow the scope");
    if (rule.a.part === rule.b.part) reasons.push("A required attachment must join two distinct native parts");
    if (reasons.length || !a || !b) return { id: rule.id, status: "unverified", a: rule.a.part, b: rule.b.part, tolerance, reasons };
    const pointA = worldPoint(a, rule.a.point), pointB = worldPoint(b, rule.b.point);
    const gap = length(sub(pointA, pointB));
    if (!onSurface(a, rule.a.point, tolerance) || !onSurface(b, rule.b.point, tolerance)) reasons.push("Declared attachment endpoint is not on its box surface");
    if (gap > tolerance + 1e-9) reasons.push("Required attachment endpoints do not meet within tolerance");
    return { id: rule.id, status: reasons.length ? "failed" : "passed", a: rule.a.part, b: rule.b.part, tolerance, distance: gap, pointA, pointB, reasons };
  });
  const results = [...assemblies, ...attachments];
  const status: Status = results.some(result => result.status === "failed") ? "failed" : results.some(result => result.status === "unverified") ? "unverified" : "passed";
  const referenced = new Set([...assemblies.flatMap(assembly => assembly.parts), ...options.attachments.flatMap(rule => [rule.a.part, rule.b.part])]);
  return {
    status, clean: status === "passed", assemblies, attachments,
    coverage: {
      status: completeSnapshot && !budgetExceeded && unsupported.size === 0 && results.every(result => result.status !== "unverified") ? "complete" : "partial",
      scope: dump.scope ?? null, capturedAt: dump.capturedAt ?? null,
      source: "precise native CFrame and size; Part/Block geometry only",
      snapshotComplete: completeSnapshot, snapshotParts: rawParts.length, referencedParts: referenced.size,
      unreferencedParts: [...native.keys()].filter(path => !referenced.has(path)).length,
      unsupported: [...unsupported].map(([path, reason]) => ({ path, reason })), invalidPaths,
      pairsChecked, maxPairs: options.maxPairs, budgetExceeded, tolerance: options.tolerance, numericalEpsilon: 1e-9,
      omittedTerrain: dump.omittedTerrain ?? null,
      unchecked: "Only declared assemblies and attachment endpoints are checked. Unreferenced parts, terrain, curved/mesh/CSG surfaces, physical constraints, structural strength and runtime behavior are not certified.",
    },
    queryFlags: {
      relevance: "Native box contact ignores CanQuery, CanCollide and Workspace membership; engine query evidence is reported separately",
      canQueryFalse: rawParts.filter(part => part?.canQuery === false).length,
      canCollideFalse: rawParts.filter(part => part?.canCollide === false).length,
      outsideWorkspace: rawParts.filter(part => part?.inWorkspace === false).length,
      unavailable: rawParts.filter(part => typeof part?.canQuery !== "boolean" || typeof part?.inWorkspace !== "boolean").length,
    },
  };
}

/** Keep legacy query diagnostics while replacing inferred leaf grouping for an explicit declaration. */
export function addNativeContactReport(result: unknown, input: unknown) {
  if (!result || typeof result !== "object" || Array.isArray(result)) throw new Error("Invalid native QA response");
  const { contactGeometry, ...legacy } = result as Record<string, unknown>;
  if (!contactGeometry || typeof contactGeometry !== "object") {
    return { ...legacy, contacts: { status: "unverified", clean: false, reason: "Loaded Studio plugin lacks precise contact readback; rebuild/reload the plugin" } };
  }
  return { ...legacy, contacts: scanNativeContacts(contactGeometry as NativeContactDump, input) };
}
