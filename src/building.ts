// Building sheets capture construction grammar: hierarchy, reusable assemblies,
// local part placement, joins, repetition, and controlled variation. They deliberately
// exclude palette/environment; those remain the responsibility of style sheets.

import { z } from "zod";

/** Canonical construction-sheet version.  V1 remains readable through the
 * migration in `parseBuildingSheet`, while every newly built/saved sheet is V2. */
export const BUILDING_SHEET_SCHEMA_VERSION = 2 as const;
export const BUILDING_SHEET_V1_SCHEMA_VERSION = 1 as const;

export type Vec3 = [number, number, number];
export type Confidence = "high" | "low" | "none";

export interface BuildingPartSample {
  path: string;
  name: string;
  assembly: string;
  className: string;
  shape: string;
  size: Vec3;
  localPosition: Vec3;
  localRotation: Vec3;
  anchored: boolean;
  canCollide?: boolean;
  canQuery?: boolean;
  canTouch?: boolean;
  transparency?: number;
  material?: string;
  /** CollectionService tags returned by the scanner, when available. */
  tags?: string[];
  collectionTags?: string[];
  collectionServiceTags?: string[];
  attributes?: Record<string, string | number | boolean>;
}

export interface BuildingAssemblySample {
  path: string;
  name: string;
  parent?: string;
  depth: number;
  bbox: Vec3;
  /** Bounding-box center expressed in the assembly pivot's local space. */
  bboxCenterLocal?: Vec3;
  partCount: number;
  childAssemblies: string[];
  primaryPart?: string;
  attributes?: Record<string, string | number | boolean>;
}

export interface BuildingScanResult {
  place: string;
  target: string;
  partCount: number;
  sampled: boolean;
  stride?: number;
  assemblies: BuildingAssemblySample[];
  parts: BuildingPartSample[];
  /** Optional authored semantic requirements from the source model. */
  semanticManifest?: SemanticManifest | Record<string, unknown>;
  /** Alias accepted from scanner implementations that call this `manifest`. */
  manifest?: SemanticManifest | Record<string, unknown>;
  /** Optional high-confidence dimensions explicitly authored by the extractor. */
  constructionDefaults?: Partial<BuildingConstructionDefaults>;
  defaults?: Partial<BuildingConstructionDefaults>;
  /** Optional usable-area/capacity facts from a domain-specific scanner. */
  usableArea?: number;
  semanticCapacity?: number;
  warnings?: string[];
}

export interface BuildingSheetSource {
  label: string;
  place: string;
  target: string;
  weight: number;
  partsScanned: number;
  sampled: boolean;
}

export interface WeightedBuildingScan {
  scan: BuildingScanResult;
  label?: string;
  weight?: number;
}

export type AssemblyCategory =
  | "building"
  | "shell"
  | "floor"
  | "room"
  | "wall"
  | "opening"
  | "glazing"
  | "roof"
  | "circulation"
  | "detail"
  | "prop"
  | "generic";

export interface PartRecipe {
  role: string;
  className: string;
  shape: string;
  sizeRatio: Vec3;
  positionRatio: Vec3;
  rotation: Vec3;
  anchored: boolean;
  canCollide?: boolean;
  canQuery?: boolean;
  canTouch?: boolean;
  transparency?: number;
  /** Generic role used for construction policy; role is the source name/id. */
  constructionRole?: string;
}

export interface AssemblyConnection {
  a: string;
  b: string;
  relation: "above" | "below" | "adjacent-x" | "adjacent-z" | "inside";
  gap: number;
}

export interface RepetitionRule {
  role: string;
  axis: "x" | "y" | "z";
  count: number;
  spacingRatio: number;
  toleranceRatio: number;
}

export interface AssemblyTemplate {
  id: string;
  name: string;
  category: AssemblyCategory;
  examples: string[];
  frequency: number;
  bbox: Vec3;
  partCount: { min: number; typical: number; max: number };
  variation: { bboxMin: Vec3; bboxMax: Vec3 };
  childCategories: AssemblyCategory[];
  recipe: PartRecipe[];
  connections: AssemblyConnection[];
  repetition: RepetitionRule[];
}

export interface AssemblyProductionRule {
  parent: AssemblyCategory;
  child: AssemblyCategory;
  count: { min: number; typical: number; max: number };
  support: number;
}

export interface SemanticRelationRule {
  aRole: string;
  bRole: string;
  relation: AssemblyConnection["relation"];
  support: number;
}

export interface BuildingGrammar {
  productions: AssemblyProductionRule[];
  relations: SemanticRelationRule[];
}

export interface ConstructionStandard {
  anchoredPartPct: number;
  collidablePartPct: number;
  hierarchyDepth: { min: number; typical: number; max: number };
  partsPerAssembly: { min: number; typical: number; max: number };
  categoryMix: Record<AssemblyCategory, number>;
}

export interface BuildingConstructionDefaults {
  /** High-confidence wall/partition thickness in studs. */
  wallThickness?: number;
  /** Typical floor-to-floor (or floor height) in studs. */
  floorHeight?: number;
  /** Typical room width/height/depth in studs. */
  roomSize?: Vec3;
  /** Optional confidence metadata for diagnostics and missing-value errors. */
  confidence?: {
    wallThickness: Confidence;
    floorHeight: Confidence;
    roomSize: Confidence;
  };
}

export type ConstructionRole =
  | "site" | "foundation" | "floor" | "wall" | "partition" | "roof"
  | "opening" | "glazing" | "door" | "window" | "circulation"
  | "room" | "fixture" | "detail" | "prop" | "generic";

export interface GlazingDefaults {
  transparency: number;
  canCollide: boolean;
  canQuery: boolean;
  canTouch: boolean;
}

/** Safe defaults for generated glazing.  Explicit part values always override. */
export const GENERATED_GLAZING_DEFAULTS: Readonly<GlazingDefaults> = Object.freeze({
  transparency: 0.35,
  canCollide: false,
  canQuery: false,
  canTouch: false,
});
export const glazingDefaults = GENERATED_GLAZING_DEFAULTS;

export function defaultsForConstructionRole(role: string | undefined): Partial<GlazingDefaults> {
  return isGlazingRole(role) ? { ...GENERATED_GLAZING_DEFAULTS } : {};
}

export interface SemanticManifestEntry {
  id: string;
  role: string;
  requiredCount?: number;
  capacity?: number;
  destinations?: string[];
  /** A route is an ordered list of semantic IDs/roles. */
  route?: string[];
  /** Mark a destination/route requirement as blocking when it is absent. */
  required?: boolean;
}

export interface SemanticRoute {
  id?: string;
  from: string;
  to: string;
  via?: string[];
  required?: boolean;
}

export interface SemanticManifest {
  schema?: number;
  capacity?: number;
  entries: SemanticManifestEntry[];
  routes?: SemanticRoute[];
}

export interface SemanticProposal {
  id: string;
  role: string;
  source: "name" | "tag" | "attribute" | "generic";
  confidence: "high" | "medium" | "low";
  path?: string;
}

export interface SemanticRuleViolation {
  code: string;
  message: string;
  rule: SemanticManifestEntry | SemanticRoute;
  blocking: true;
}

export interface SemanticValidation {
  valid: boolean;
  blocking: SemanticRuleViolation[];
  errors: SemanticRuleViolation[];
  warnings: string[];
  findings: Array<SemanticRuleViolation | { code: string; message: string; blocking: false }>;
}

export interface SemanticExtraction {
  manifest?: SemanticManifest;
  proposals: SemanticProposal[];
  /** Alias useful to callers that use "proposed" rather than "proposals". */
  proposed: SemanticProposal[];
  warnings: string[];
  validation: SemanticValidation;
}

export interface BuildingSheetMetrics {
  partCount: number;
  usableArea?: number;
  semanticCapacity?: number;
  partsPerArea?: number;
  partsPerCapacity?: number;
}

export interface BudgetMetricDifference {
  metric: keyof BuildingSheetMetrics;
  reference: number;
  candidate: number;
  absolute: number;
  normalized: number;
}

export interface BuildingBudgetComparison {
  advisory: true;
  blocking: false;
  drift: boolean;
  differences: BudgetMetricDifference[];
  normalizedDifferences: Partial<Record<keyof BuildingSheetMetrics, number>>;
  suggestedTargets: Partial<Record<keyof BuildingSheetMetrics, number>>;
  missing: Array<keyof BuildingSheetMetrics>;
  warnings: string[];
}

export interface BuildingSheet {
  schema: 2;
  name: string;
  created: string;
  sources: BuildingSheetSource[];
  standards: ConstructionStandard;
  templates: AssemblyTemplate[];
  /** Optional so schema-v1 sheets saved before graph grammar was added still load. */
  grammar?: BuildingGrammar;
  vocabulary: { assemblyNames: string[]; partRoles: string[] };
  guidance: string[];
  warnings?: string[];
  /** Construction authority: style profiles never populate these values. */
  constructionDefaults: BuildingConstructionDefaults;
  /** Optional authored/proposed generic semantic manifest. */
  semanticManifest?: SemanticManifest;
  /** Reference metrics used only for advisory budgets/comparisons. */
  metrics: BuildingSheetMetrics;
}

export interface BuildingFinding {
  severity: "high" | "medium" | "low";
  code: string;
  message: string;
  evidence?: string[];
}

export interface TemplateCompileOptions {
  center: Vec3;
  size: Vec3;
  name?: string;
  mirrorX?: boolean;
  omitRoles?: string[];
  rotation?: Vec3;
}

const round = (value: number, places = 3) => {
  const m = 10 ** places;
  return Math.round(value * m) / m;
};
const clampDiv = (value: number, divisor: number) => (Math.abs(divisor) < 1e-6 ? 0 : value / divisor);
const median = (values: number[]) => {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
};
const weightedMedian = (values: { value: number; weight: number }[]) => {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a.value - b.value);
  const target = sorted.reduce((sum, item) => sum + item.weight, 0) / 2;
  let cumulative = 0;
  for (const item of sorted) {
    cumulative += item.weight;
    if (cumulative >= target) return item.value;
  }
  return sorted.at(-1)?.value ?? 0;
};
const range = (values: number[]) => ({ min: values.length ? Math.min(...values) : 0, typical: round(median(values)), max: values.length ? Math.max(...values) : 0 });

export function categorizeAssembly(name: string): AssemblyCategory {
  const value = name.toLowerCase();
  if (/building|house|tower|shop|apartment|structure/.test(value)) return "building";
  if (/shell|envelope|generated/.test(value)) return "shell";
  if (/floor|storey|story|level/.test(value)) return "floor";
  if (/room|kitchen|bedroom|bath|living|office|lobby|unit/.test(value)) return "room";
  if (/wall|partition|facade/.test(value)) return "wall";
  if (/glaz|window|glass/.test(value)) return "glazing";
  if (/door|opening|frame|arch/.test(value)) return "opening";
  if (/roof|parapet|cornice|eave/.test(value)) return "roof";
  if (/stair|ramp|hall|corridor|walkway|landing|circulation/.test(value)) return "circulation";
  if (/detail|trim|greeble|decor|dressing|sign|pipe|vent/.test(value)) return "detail";
  if (/prop|furniture|chair|table|bed|cabinet|sofa|fixture/.test(value)) return "prop";
  return "generic";
}

export function normalizeRole(name: string): string {
  const role = name
    .toLowerCase()
    .replace(/\d+/g, "#")
    .replace(/[^a-z#]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return role || "part";
}

function signatureFor(assembly: BuildingAssemblySample, parts: BuildingPartSample[]): string {
  const category = categorizeAssembly(assembly.name);
  const dims = assembly.bbox.map((value) => (value <= 0 ? 0 : round(value / Math.max(...assembly.bbox, 1), 1))).join("x");
  const roles = parts.map((part) => `${normalizeRole(part.name)}:${part.shape}`).sort().join("|");
  return `${category}:${Math.round(assembly.partCount / 2) * 2}:${dims}:${roles}`;
}

function contains(a: PartRecipe, b: PartRecipe): boolean {
  for (let axis = 0; axis < 3; axis++) {
    if (Math.abs(b.positionRatio[axis] - a.positionRatio[axis]) + b.sizeRatio[axis] / 2 > a.sizeRatio[axis] / 2 + 0.02) return false;
  }
  return true;
}

export function inferConnections(recipe: PartRecipe[]): AssemblyConnection[] {
  const out: AssemblyConnection[] = [];
  const cap = Math.min(recipe.length, 160);
  for (let i = 0; i < cap; i++) {
    for (let j = i + 1; j < cap; j++) {
      const a = recipe[i];
      const b = recipe[j];
      if (contains(a, b)) {
        out.push({ a: a.role, b: b.role, relation: "inside", gap: 0 });
        continue;
      }
      if (contains(b, a)) {
        out.push({ a: b.role, b: a.role, relation: "inside", gap: 0 });
        continue;
      }
      const gaps = [0, 1, 2].map((axis) => Math.abs(a.positionRatio[axis] - b.positionRatio[axis]) - (a.sizeRatio[axis] + b.sizeRatio[axis]) / 2);
      const overlap = [0, 1, 2].map((axis) => gaps[axis] <= 0.025);
      if (overlap[0] && overlap[2] && gaps[1] <= 0.04) {
        const above = b.positionRatio[1] > a.positionRatio[1];
        out.push({ a: a.role, b: b.role, relation: above ? "above" : "below", gap: round(Math.max(0, gaps[1])) });
      } else if (overlap[1] && overlap[2] && gaps[0] <= 0.04) {
        out.push({ a: a.role, b: b.role, relation: "adjacent-x", gap: round(Math.max(0, gaps[0])) });
      } else if (overlap[0] && overlap[1] && gaps[2] <= 0.04) {
        out.push({ a: a.role, b: b.role, relation: "adjacent-z", gap: round(Math.max(0, gaps[2])) });
      }
    }
  }
  return out.slice(0, 400);
}

export function inferRepetition(recipe: PartRecipe[]): RepetitionRule[] {
  const byRole = new Map<string, PartRecipe[]>();
  for (const part of recipe) byRole.set(part.role, [...(byRole.get(part.role) ?? []), part]);
  const out: RepetitionRule[] = [];
  for (const [role, parts] of byRole) {
    if (parts.length < 3) continue;
    for (const [axisIndex, axis] of [[0, "x"], [1, "y"], [2, "z"]] as const) {
      const values = [...new Set(parts.map((part) => round(part.positionRatio[axisIndex], 3)))].sort((a, b) => a - b);
      if (values.length < 3) continue;
      const deltas = values.slice(1).map((value, index) => value - values[index]).filter((value) => value > 0.001);
      if (deltas.length < 2) continue;
      const typical = median(deltas);
      const tolerance = Math.max(...deltas.map((value) => Math.abs(value - typical)));
      if (typical > 0 && tolerance / typical <= 0.2) {
        out.push({ role, axis, count: values.length, spacingRatio: round(typical), toleranceRatio: round(tolerance / typical) });
      }
    }
  }
  return out;
}

function recipeFor(assembly: BuildingAssemblySample, parts: BuildingPartSample[]): PartRecipe[] {
  const bboxCenter = assembly.bboxCenterLocal ?? [0, 0, 0];
  return parts.slice(0, 240).map((part) => ({
    role: normalizeRole(part.name),
    className: part.className,
    shape: part.shape,
    sizeRatio: part.size.map((value, axis) => round(clampDiv(value, assembly.bbox[axis]))) as Vec3,
    positionRatio: part.localPosition.map((value, axis) => round(clampDiv(value - bboxCenter[axis], assembly.bbox[axis]))) as Vec3,
    rotation: [...part.localRotation] as Vec3,
    anchored: part.anchored,
    canCollide: part.canCollide,
    canQuery: part.canQuery,
    canTouch: part.canTouch,
    transparency: part.transparency,
    constructionRole: inferConstructionRole(part),
  }));
}

/** Return a generic construction role inferred from a part name/tag/attribute. */
export function inferConstructionRole(part: Pick<BuildingPartSample, "name" | "material" | "tags" | "attributes"> & { collectionTags?: string[]; collectionServiceTags?: string[] }): ConstructionRole {
  const attributes = part.attributes ?? {};
  const explicit = semanticValue(attributes, ["constructionRole", "semanticRole", "role"]);
  const tags = [...(part.tags ?? []), ...(part.collectionTags ?? []), ...(part.collectionServiceTags ?? [])];
  const tagged = tags.find((tag) => /(?:role[:=]|semantic[:=])/i.test(tag));
  const directTag = tags.find((tag) => /^(?:glaz(?:ing)?|window|glass|door|wall|partition|floor|roof|opening|stair|ramp|room|fixture|detail|prop)$/i.test(tag.trim()));
  const taggedRole = tagged?.split(/[:=]/, 2)[1] ?? directTag;
  const hint = String(typeof explicit === "string" ? explicit : taggedRole ?? part.name ?? "").toLowerCase();
  const material = String(part.material ?? attributes.Material ?? "").toLowerCase();
  if (/glaz|window|glass/.test(hint) || /glass/.test(material)) return "glazing";
  if (/door/.test(hint)) return "door";
  if (/opening|arch|frame/.test(hint)) return "opening";
  if (/wall|partition|facade|envelope/.test(hint)) return /partition/.test(hint) ? "partition" : "wall";
  if (/floor|slab|deck|level|storey|story/.test(hint)) return "floor";
  if (/roof|parapet|eave|cornice/.test(hint)) return "roof";
  if (/stair|ramp|corridor|hall|walkway|landing|circulation/.test(hint)) return "circulation";
  if (/room|kitchen|bedroom|bath|office|lobby|unit/.test(hint)) return "room";
  if (/fixture|plumb|sink|toilet|light/.test(hint)) return "fixture";
  if (/detail|trim|greeble|decor|dressing|sign|pipe|vent/.test(hint)) return "detail";
  if (/prop|furniture|chair|table|bed|cabinet|sofa/.test(hint)) return "prop";
  return "generic";
}

export function isGlazingRole(role: string | undefined): boolean {
  return /^(?:glaz(?:ing)?|window|glass|fenestration)$|glaz|window|glass/i.test(String(role ?? ""));
}

/**
 * Apply generated-part policy without mutating the input.  Glazing defaults are
 * deliberately applied only when values are omitted; explicit false/zero values
 * remain untouched.  Non-glazing parts are returned as-is.
 */
export function applyConstructionRoleDefaults<T extends Record<string, unknown>>(
  part: T,
  role: string | undefined = typeof part.role === "string" ? part.role : typeof part.constructionRole === "string" ? part.constructionRole : undefined,
): T & Partial<GlazingDefaults> {
  if (!isGlazingRole(role)) return { ...part } as T & Partial<GlazingDefaults>;
  const out = { ...part } as T & Partial<GlazingDefaults>;
  if (out.transparency === undefined) out.transparency = GENERATED_GLAZING_DEFAULTS.transparency;
  if (out.canCollide === undefined) out.canCollide = GENERATED_GLAZING_DEFAULTS.canCollide;
  if (out.canQuery === undefined) out.canQuery = GENERATED_GLAZING_DEFAULTS.canQuery;
  if (out.canTouch === undefined) out.canTouch = GENERATED_GLAZING_DEFAULTS.canTouch;
  return out;
}

export interface GlazingLintWarning {
  code: "untagged-glass";
  severity: "warning";
  path: string;
  message: string;
}

/**
 * Glass that lacks a semantic/tagged glazing role is a lint warning.  It is
 * intentionally not collision-mutated: an authored Glass part may be a solid
 * architectural block and only the runtime/plugin can make that decision.
 */
export function lintUntaggedGlass(scan: Pick<BuildingScanResult, "parts">): GlazingLintWarning[] {
  return scan.parts.flatMap((part) => {
    const material = String(part.material ?? part.attributes?.Material ?? "").toLowerCase();
    const hasGlassName = /glass/.test(String(part.name).toLowerCase());
    const tags = [...(part.tags ?? []), ...(part.collectionTags ?? []), ...(part.collectionServiceTags ?? [])];
    const hasRoleTag = tags.some((tag) => /glaz|window|role[:=].*(?:glaz|window)/i.test(tag));
    if (!/glass/.test(material) && !hasGlassName) return [];
    const explicitRole = semanticValue(part.attributes, ["constructionRole", "semanticRole", "role"]) !== undefined;
    if (hasRoleTag || explicitRole) return [];
    return [{
      code: "untagged-glass" as const,
      severity: "warning" as const,
      path: part.path,
      message: `Glass part "${part.name}" is not tagged or attributed as glazing; collision state was not changed`,
    }];
  });
}

function semanticValue(attributes: Record<string, string | number | boolean> | undefined, keys: string[]): unknown {
  if (!attributes) return undefined;
  const lowered = new Map(Object.entries(attributes).map(([key, value]) => [key.toLowerCase(), value]));
  for (const key of keys) {
    const value = lowered.get(key.toLowerCase());
    if (value !== undefined) return value;
  }
  return undefined;
}

function semanticRoleProposal(part: BuildingPartSample): SemanticProposal {
  const attributes = part.attributes ?? {};
  const explicit = semanticValue(attributes, ["semanticRole", "constructionRole", "role"]);
  const tags = [...(part.tags ?? []), ...(part.collectionTags ?? []), ...(part.collectionServiceTags ?? [])];
  const semanticTag = tags.find((tag) => /(?:role[:=]|semantic[:=])/i.test(tag));
  const directTag = tags.find((tag) => /^(?:glaz(?:ing)?|window|glass|door|wall|partition|floor|roof|opening|stair|ramp|room|fixture|detail|prop)$/i.test(tag.trim()));
  const tagRole = semanticTag?.split(/[:=]/, 2)[1] ?? directTag;
  const role = String(explicit ?? tagRole ?? "").trim();
  if (role) return { id: part.path, role: normalizeRole(role), source: explicit ? "attribute" : "tag", confidence: "high", path: part.path };
  const inferred = inferConstructionRole(part);
  if (inferred !== "generic") return { id: part.path, role: inferred, source: "name", confidence: "medium", path: part.path };
  return { id: part.path, role: normalizeRole(part.name), source: "generic", confidence: "low", path: part.path };
}

function numberValue(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : undefined;
  }
  return undefined;
}

function normalizeSemanticManifest(value: unknown): SemanticManifest | undefined {
  if (!value || typeof value !== "object") return undefined;
  const raw = value as Record<string, unknown>;
  const rawEntries = Array.isArray(raw.entries) ? raw.entries : Array.isArray(raw.items) ? raw.items : [];
  const entries: SemanticManifestEntry[] = [];
  for (const item of rawEntries) {
    if (!item || typeof item !== "object") continue;
    const row = item as Record<string, unknown>;
    const id = typeof row.id === "string" ? row.id : typeof row.semanticId === "string" ? row.semanticId : undefined;
    const role = typeof row.role === "string" ? row.role : typeof row.semanticRole === "string" ? row.semanticRole : undefined;
    if (!id || !role) continue;
    const destinationValues = row.destinations ?? row.destination;
    const destinations = Array.isArray(destinationValues)
      ? destinationValues.filter((entry): entry is string => typeof entry === "string")
      : typeof destinationValues === "string" ? [destinationValues] : undefined;
    const route = Array.isArray(row.route) ? row.route.filter((entry): entry is string => typeof entry === "string") : undefined;
    const requiredCount = numberValue(row.requiredCount ?? row.count);
    if (requiredCount !== undefined && (!Number.isInteger(requiredCount) || requiredCount < 0)) throw new Error(`semantic manifest: malformed entry "${id}" (requiredCount must be a non-negative integer)`);
    entries.push({
      id,
      role: normalizeRole(role),
      requiredCount,
      capacity: numberValue(row.capacity),
      destinations,
      route,
      required: row.required === true,
    });
  }
  const rawRoutes = Array.isArray(raw.routes) ? raw.routes : [];
  const routes: SemanticRoute[] = [];
  for (const item of rawRoutes) {
    if (!item || typeof item !== "object") continue;
    const row = item as Record<string, unknown>;
    if (typeof row.from !== "string" || typeof row.to !== "string") continue;
    routes.push({
      id: typeof row.id === "string" ? row.id : undefined,
      from: row.from,
      to: row.to,
      via: Array.isArray(row.via) ? row.via.filter((entry): entry is string => typeof entry === "string") : undefined,
      required: row.required === true,
    });
  }
  return { schema: typeof raw.schema === "number" ? raw.schema : 1, capacity: numberValue(raw.capacity), entries, routes };
}

export function parseSemanticManifest(value: unknown): SemanticManifest {
  const parsed = normalizeSemanticManifest(value);
  if (!parsed) throw new Error("semantic manifest: expected an object with entries");
  const raw = value as Record<string, unknown>;
  if (!Array.isArray(raw.entries) && !Array.isArray(raw.items)) throw new Error("semantic manifest: malformed (entries must be an array)");
  const rawEntries = Array.isArray(raw.entries) ? raw.entries : Array.isArray(raw.items) ? raw.items : [];
  if (rawEntries.length !== parsed.entries.length) throw new Error("semantic manifest: malformed entry (each entry requires string id and role)");
  return parsed;
}

function emptySemanticValidation(warnings: string[] = []): SemanticValidation {
  const findings = warnings.map((message) => ({ code: "missing-semantic-manifest", message, blocking: false as const }));
  return { valid: true, blocking: [], errors: [], warnings, findings };
}

/** Validate every authored required rule. Missing optional manifests only warn. */
export function validateSemanticManifest(scan: Pick<BuildingScanResult, "parts">, manifest?: SemanticManifest | Record<string, unknown>): SemanticValidation {
  const normalized = manifest === undefined ? undefined : parseSemanticManifest(manifest);
  if (!normalized) return emptySemanticValidation(["semantic manifest is optional and was not provided"]);
  const proposals = scan.parts.map(semanticRoleProposal);
  const byRole = new Map<string, number>();
  const byId = new Set<string>();
  for (const proposal of proposals) {
    byRole.set(proposal.role, (byRole.get(proposal.role) ?? 0) + 1);
    byId.add(proposal.id);
  }
  const blocking: SemanticRuleViolation[] = [];
  for (const entry of normalized.entries) {
    const count = byId.has(entry.id) ? 1 : byRole.get(entry.role) ?? 0;
    if (entry.requiredCount !== undefined && count < entry.requiredCount) blocking.push({ code: "missing-required-semantic-count", message: `semantic role "${entry.role}" requires ${entry.requiredCount} instance(s), found ${count}`, rule: entry, blocking: true });
    if (entry.required && count === 0) blocking.push({ code: "missing-required-semantic-id", message: `required semantic "${entry.id}" (${entry.role}) is missing`, rule: entry, blocking: true });
    if (entry.capacity !== undefined && entry.required) {
      const observedCapacity = scan.parts
        .filter((part) => part.path === entry.id || semanticRoleProposal(part).role === entry.role)
        .reduce((sum, part) => sum + (numberValue(semanticValue(part.attributes, ["capacity", "semanticCapacity", "occupancy"])) ?? 0), 0);
      if (observedCapacity < entry.capacity) blocking.push({ code: "insufficient-semantic-capacity", message: `semantic "${entry.id}" requires capacity ${entry.capacity}, observed ${observedCapacity}`, rule: entry, blocking: true });
    }
    for (const destination of entry.destinations ?? []) {
      if (!byId.has(destination) && !(byRole.get(normalizeRole(destination)) ?? 0)) blocking.push({ code: "missing-semantic-destination", message: `semantic "${entry.id}" destination "${destination}" is missing`, rule: entry, blocking: true });
    }
    for (const target of entry.route ?? []) {
      if (!byId.has(target) && !(byRole.get(normalizeRole(target)) ?? 0)) blocking.push({ code: "missing-semantic-route-node", message: `semantic "${entry.id}" route node "${target}" is missing`, rule: entry, blocking: true });
    }
  }
  for (const route of normalized.routes ?? []) {
    const routeRequired = route.required !== false;
    const hasFrom = byId.has(route.from) || (byRole.get(normalizeRole(route.from)) ?? 0) > 0;
    const hasTo = byId.has(route.to) || (byRole.get(normalizeRole(route.to)) ?? 0) > 0;
    if (routeRequired && (!hasFrom || !hasTo)) blocking.push({ code: "missing-required-route", message: `required semantic route ${route.from} -> ${route.to} is incomplete`, rule: route, blocking: true });
  }
  return { valid: blocking.length === 0, blocking, errors: blocking, warnings: [], findings: blocking };
}

/** Propose roles from names/tags/attributes and carry authored requirements through. */
export function extractSemanticManifest(scan: BuildingScanResult, authored?: SemanticManifest | Record<string, unknown>): SemanticExtraction {
  if (!scan || !Array.isArray(scan.parts)) throw new Error("extractSemanticManifest: scan is missing parts");
  const proposals = scan.parts.map(semanticRoleProposal);
  const sourceManifest = authored ?? scan.semanticManifest ?? scan.manifest;
  const manifest = sourceManifest === undefined ? undefined : parseSemanticManifest(sourceManifest);
  const warnings = manifest ? [] : ["semantic manifest is optional; role proposals are advisory until authored"];
  const validation = validateSemanticManifest(scan, manifest);
  return { manifest, proposals, proposed: proposals, warnings, validation };
}

export const proposeSemanticManifest = extractSemanticManifest;

function weightedAverage(values: Array<{ value: number; weight: number }>): number | undefined {
  if (!values.length) return undefined;
  const total = values.reduce((sum, item) => sum + item.weight, 0);
  if (!total) return undefined;
  return round(values.reduce((sum, item) => sum + item.value * item.weight, 0) / total);
}

function weightedMode(values: Array<{ value: number; weight: number }>, precision = 2): { value?: number; confidence: Confidence } {
  if (!values.length) return { confidence: "none" };
  const bins = new Map<number, number>();
  for (const item of values) {
    const key = round(item.value, precision);
    bins.set(key, (bins.get(key) ?? 0) + item.weight);
  }
  const sorted = [...bins.entries()].sort((a, b) => b[1] - a[1] || a[0] - b[0]);
  const total = values.reduce((sum, item) => sum + item.weight, 0);
  const support = (sorted[0]?.[1] ?? 0) / Math.max(total, Number.EPSILON);
  return { value: sorted[0]?.[0], confidence: support >= 0.6 && values.length >= 2 ? "high" : support >= 0.35 ? "low" : "none" };
}

function finitePositive(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value > 0;
}

function scanConstructionDefaults(scan: BuildingScanResult, weight: number): {
  wallThickness?: { value: number; confidence: Confidence };
  floorHeight?: { value: number; confidence: Confidence };
  roomSize?: { value: Vec3; confidence: Confidence };
} {
  const authored = scan.constructionDefaults ?? scan.defaults ?? {};
  const wallAuthored = authored.wallThickness;
  const floorAuthored = authored.floorHeight;
  const roomAuthored = authored.roomSize;
  const wall = finitePositive(wallAuthored)
    ? { value: wallAuthored, confidence: "high" as const }
    : (() => {
      const candidates = scan.parts
        .filter((part) => /wall|partition|facade|envelope/i.test(`${part.name} ${part.material ?? ""}`))
        .map((part) => ({ value: Math.min(...part.size), weight }));
      return weightedMode(candidates, 2).value === undefined ? { confidence: "none" as const } : weightedMode(candidates, 2) as { value: number; confidence: Confidence };
    })();
  const floor = finitePositive(floorAuthored)
    ? { value: floorAuthored, confidence: "high" as const }
    : (() => {
      const candidates = scan.assemblies
        .filter((assembly) => /floor|storey|story|level/i.test(assembly.name) && finitePositive(assembly.bbox[1]))
        .map((assembly) => ({ value: assembly.bbox[1], weight }));
      // A single floor is useful evidence, but not a high-confidence repeated
      // floor-to-floor default.  Explicit scanner values above are authoritative.
      const result = weightedMode(candidates, 2);
      return result.value === undefined ? { confidence: "none" as const } : { ...result, confidence: candidates.length >= 2 ? result.confidence : "low" as const };
    })();
  const room = Array.isArray(roomAuthored) && roomAuthored.length === 3 && roomAuthored.every(finitePositive)
    ? { value: [...roomAuthored] as Vec3, confidence: "high" as const }
    : (() => {
      const candidates = scan.assemblies
        .filter((assembly) => categorizeAssembly(assembly.name) === "room" && assembly.bbox.every(finitePositive))
        .map((assembly) => ({ value: assembly.bbox as Vec3, weight }));
      if (!candidates.length) return { confidence: "none" as const };
      const value = [0, 1, 2].map((axis) => weightedAverage(candidates.map((candidate) => ({ value: candidate.value[axis], weight: candidate.weight }))) ?? 0) as Vec3;
      return { value, confidence: candidates.length >= 2 ? "high" as const : "low" as const };
    })();
  return {
    wallThickness: "value" in wall && wall.value !== undefined ? { value: wall.value, confidence: wall.confidence } : undefined,
    floorHeight: "value" in floor && floor.value !== undefined ? { value: floor.value, confidence: floor.confidence } : undefined,
    roomSize: "value" in room && room.value !== undefined ? { value: room.value, confidence: room.confidence } : undefined,
  };
}

function collectConstructionDefaults(inputs: WeightedBuildingScan[]): BuildingConstructionDefaults {
  const walls: Array<{ value: number; weight: number }> = [];
  const floors: Array<{ value: number; weight: number }> = [];
  const rooms: Array<{ value: Vec3; weight: number }> = [];
  for (const input of inputs) {
    const weight = input.weight ?? 1;
    const values = scanConstructionDefaults(input.scan, weight);
    if (values.wallThickness?.value !== undefined && values.wallThickness.confidence !== "none") walls.push({ value: values.wallThickness.value, weight });
    if (values.floorHeight?.value !== undefined && values.floorHeight.confidence !== "none") floors.push({ value: values.floorHeight.value, weight });
    if (values.roomSize?.value !== undefined && values.roomSize.confidence !== "none") rooms.push({ value: values.roomSize.value, weight });
  }
  const wall = weightedMode(walls, 2);
  const floor = weightedMode(floors, 2);
  const room = rooms.length ? [0, 1, 2].map((axis) => weightedAverage(rooms.map((item) => ({ value: item.value[axis], weight: item.weight }))) ?? 0) as Vec3 : undefined;
  const explicitDefaults = inputs.map((input) => input.scan.constructionDefaults ?? input.scan.defaults ?? {});
  const explicitWall = explicitDefaults.filter((defaults) => finitePositive(defaults.wallThickness));
  const explicitFloor = explicitDefaults.filter((defaults) => finitePositive(defaults.floorHeight));
  const explicitRoom = explicitDefaults.filter((defaults) => Array.isArray(defaults.roomSize) && defaults.roomSize.length === 3 && defaults.roomSize.every(finitePositive));
  const roomConfidence: Confidence = explicitRoom.length > 0 ? "high" : rooms.length >= 2 ? "high" : rooms.length ? "low" : "none";
  const wallConfidence: Confidence = explicitWall.length > 0 ? "high" : wall.confidence;
  const floorConfidence: Confidence = explicitFloor.length > 0 ? "high" : floor.confidence;
  return {
    ...(wall.value !== undefined && wall.confidence !== "none" ? { wallThickness: wall.value } : {}),
    ...(floor.value !== undefined && floor.confidence !== "none" ? { floorHeight: floor.value } : {}),
    ...(room ? { roomSize: room } : {}),
    confidence: { wallThickness: wallConfidence, floorHeight: floorConfidence, roomSize: roomConfidence },
  };
}

function manifestCapacity(manifest: SemanticManifest | undefined): number | undefined {
  if (!manifest) return undefined;
  if (finitePositive(manifest.capacity)) return round(manifest.capacity);
  const capacity = manifest.entries.reduce((sum, entry) => sum + (finitePositive(entry.capacity) ? entry.capacity : 0), 0);
  return capacity > 0 ? round(capacity) : undefined;
}

function scanUsableArea(scan: BuildingScanResult): number | undefined {
  if (finitePositive(scan.usableArea)) return scan.usableArea;
  const rooms = scan.assemblies.filter((assembly) => categorizeAssembly(assembly.name) === "room" && finitePositive(assembly.bbox[0]) && finitePositive(assembly.bbox[2]));
  if (rooms.length) return round(rooms.reduce((sum, room) => sum + room.bbox[0] * room.bbox[2], 0));
  const root = scan.assemblies.find((assembly) => assembly.depth === 0 && assembly.bbox.every(finitePositive));
  return root ? round(root.bbox[0] * root.bbox[2]) : undefined;
}

export function metricsForBuildingScan(scan: BuildingScanResult): BuildingSheetMetrics {
  if (!scan || !Array.isArray(scan.parts)) throw new Error("metricsForBuildingScan: scan is missing parts");
  const rawManifest = scan.semanticManifest ?? scan.manifest;
  const manifest = rawManifest === undefined ? undefined : parseSemanticManifest(rawManifest);
  const usableArea = scanUsableArea(scan);
  const attributeCapacity = scan.assemblies.reduce((sum, assembly) => {
    const value = numberValue(semanticValue(assembly.attributes, ["capacity", "semanticCapacity", "occupancy"]));
    return sum + (finitePositive(value) ? value : 0);
  }, 0);
  const semanticCapacity = finitePositive(scan.semanticCapacity)
    ? scan.semanticCapacity
    : manifestCapacity(manifest) ?? (attributeCapacity > 0 ? attributeCapacity : undefined);
  const metrics: BuildingSheetMetrics = { partCount: Math.max(0, scan.partCount || scan.parts.length) };
  if (usableArea !== undefined) metrics.usableArea = usableArea;
  if (semanticCapacity !== undefined) metrics.semanticCapacity = round(semanticCapacity);
  if (usableArea !== undefined && usableArea > 0) metrics.partsPerArea = round(metrics.partCount / usableArea, 6);
  if (semanticCapacity !== undefined && semanticCapacity > 0) metrics.partsPerCapacity = round(metrics.partCount / semanticCapacity, 6);
  return metrics;
}

function metricsForSheetOrScan(value: BuildingSheetMetrics | BuildingSheet | BuildingScanResult): BuildingSheetMetrics {
  if ("metrics" in value) return value.metrics;
  if ("parts" in value) return metricsForBuildingScan(value);
  return value;
}

/** Compare reference/candidate budgets as advisory evidence; never blocking. */
export function compareBuildingSheetMetrics(
  reference: BuildingSheetMetrics | BuildingSheet | BuildingScanResult,
  candidate: BuildingSheetMetrics | BuildingSheet | BuildingScanResult,
): BuildingBudgetComparison {
  const ref = metricsForSheetOrScan(reference);
  const cand = metricsForSheetOrScan(candidate);
  const metrics: (keyof BuildingSheetMetrics)[] = ["partCount", "usableArea", "semanticCapacity", "partsPerArea", "partsPerCapacity"];
  const differences: BudgetMetricDifference[] = [];
  const normalizedDifferences: Partial<Record<keyof BuildingSheetMetrics, number>> = {};
  const suggestedTargets: Partial<Record<keyof BuildingSheetMetrics, number>> = {};
  const missing: Array<keyof BuildingSheetMetrics> = [];
  const warnings: string[] = [];
  for (const metric of metrics) {
    const expected = ref[metric];
    const actual = cand[metric];
    if (expected === undefined || actual === undefined) {
      if (expected !== undefined && actual === undefined) {
        missing.push(metric);
        suggestedTargets[metric] = expected;
      }
      continue;
    }
    const normalized = expected === 0 ? 0 : (actual - expected) / Math.abs(expected);
    const difference = { metric, reference: expected, candidate: actual, absolute: round(actual - expected, 6), normalized: round(normalized, 6) };
    differences.push(difference);
    normalizedDifferences[metric] = difference.normalized;
    if (Math.abs(normalized) > 0.1) suggestedTargets[metric] = expected;
  }
  if (missing.length) warnings.push(`budget comparison degraded: candidate is missing ${missing.join(", ")}`);
  return {
    advisory: true,
    blocking: false,
    drift: differences.some((difference) => Math.abs(difference.normalized) > 0.1) || missing.length > 0,
    differences,
    normalizedDifferences,
    suggestedTargets,
    missing,
    warnings,
  };
}

export const compareBuildingBudgets = compareBuildingSheetMetrics;
export const extractBuildingSheetMetrics = metricsForBuildingScan;
export const compareReferenceMetrics = compareBuildingSheetMetrics;

export function buildBuildingSheet(inputs: WeightedBuildingScan[], name: string): BuildingSheet {
  if (!inputs.length) throw new Error("buildBuildingSheet: at least one scan is required");
  const sources: BuildingSheetSource[] = [];
  const groups = new Map<string, { assembly: BuildingAssemblySample; parts: BuildingPartSample[]; examples: string[]; weights: number[]; bboxes: Vec3[]; counts: number[]; childCategories: Set<AssemblyCategory> }>();
  const allParts: BuildingPartSample[] = [];
  const allAssemblies: BuildingAssemblySample[] = [];
  const warnings: string[] = [];
  const semanticManifests: SemanticManifest[] = [];
  const productionSamples = new Map<AssemblyCategory, { weight: number; children: Map<AssemblyCategory, number> }[]>();
  const relationSamples = new Map<string, { aRole: string; bRole: string; relation: AssemblyConnection["relation"]; weight: number }>();
  let totalRelationSampleWeight = 0;

  for (let inputIndex = 0; inputIndex < inputs.length; inputIndex++) {
    const input = inputs[inputIndex];
    const weight = input.weight ?? 1;
    if (!Number.isFinite(weight) || weight <= 0) throw new Error(`buildBuildingSheet: input ${inputIndex + 1} weight must be > 0`);
    const scan = input.scan;
    if (!scan || !Array.isArray(scan.assemblies) || !Array.isArray(scan.parts)) throw new Error(`buildBuildingSheet: input ${inputIndex + 1} is not a building scan`);
    sources.push({ label: input.label?.trim() || `source-${inputIndex + 1}`, place: scan.place, target: scan.target, weight, partsScanned: scan.partCount, sampled: scan.sampled });
    warnings.push(...(scan.warnings ?? []).map((warning) => `${input.label ?? scan.target}: ${warning}`));
    warnings.push(...lintUntaggedGlass(scan).map((warning) => `${input.label ?? scan.target}: ${warning.message}`));
    const semantic = extractSemanticManifest(scan);
    if (semantic.manifest) semanticManifests.push(semantic.manifest);
    else warnings.push(`${input.label ?? scan.target}: ${semantic.warnings[0]}`);
    allParts.push(...scan.parts);
    allAssemblies.push(...scan.assemblies);
    const partsByAssembly = new Map<string, BuildingPartSample[]>();
    for (const part of scan.parts) partsByAssembly.set(part.assembly, [...(partsByAssembly.get(part.assembly) ?? []), part]);
    const assemblyByPath = new Map(scan.assemblies.map((assembly) => [assembly.path, assembly]));
    const eligibleAssemblies = scan.assemblies.filter((assembly) => assembly.partCount > 0);
    const parentCategoryCounts = new Map<AssemblyCategory, number>();
    for (const assembly of eligibleAssemblies) {
      const category = categorizeAssembly(assembly.name);
      parentCategoryCounts.set(category, (parentCategoryCounts.get(category) ?? 0) + 1);
    }
    for (const assembly of eligibleAssemblies) {
      const parentCategory = categorizeAssembly(assembly.name);
      const assemblyWeight = weight / Math.max(eligibleAssemblies.length, 1);
      const productionWeight = weight / Math.max(parentCategoryCounts.get(parentCategory) ?? 0, 1);
      const childCounts = new Map<AssemblyCategory, number>();
      for (const childPath of assembly.childAssemblies) {
        const child = assemblyByPath.get(childPath);
        if (child) {
          const category = categorizeAssembly(child.name);
          childCounts.set(category, (childCounts.get(category) ?? 0) + 1);
        }
      }
      productionSamples.set(parentCategory, [...(productionSamples.get(parentCategory) ?? []), { weight: productionWeight, children: childCounts }]);
      const parts = partsByAssembly.get(assembly.path) ?? [];
      totalRelationSampleWeight += assemblyWeight;
      const seenRelations = new Set<string>();
      for (const relation of inferConnections(recipeFor(assembly, parts))) {
        const key = `${relation.a}|${relation.b}|${relation.relation}`;
        if (seenRelations.has(key)) continue;
        seenRelations.add(key);
        const current = relationSamples.get(key) ?? { aRole: relation.a, bRole: relation.b, relation: relation.relation, weight: 0 };
        current.weight += assemblyWeight;
        relationSamples.set(key, current);
      }
      const signature = signatureFor(assembly, parts);
      const current = groups.get(signature) ?? { assembly, parts, examples: [], weights: [], bboxes: [], counts: [], childCategories: new Set<AssemblyCategory>() };
      current.examples.push(assembly.path);
      current.weights.push(assemblyWeight);
      current.bboxes.push([...assembly.bbox] as Vec3);
      current.counts.push(assembly.partCount);
      for (const childPath of assembly.childAssemblies) {
        const child = assemblyByPath.get(childPath);
        if (child) current.childCategories.add(categorizeAssembly(child.name));
      }
      groups.set(signature, current);
    }
  }

  const templates: AssemblyTemplate[] = [...groups.entries()].map(([signature, group], index) => {
    const recipe = recipeFor(group.assembly, group.parts);
    const bboxMin = [0, 1, 2].map((axis) => Math.min(...group.bboxes.map((bbox) => bbox[axis]))) as Vec3;
    const bboxMax = [0, 1, 2].map((axis) => Math.max(...group.bboxes.map((bbox) => bbox[axis]))) as Vec3;
    return {
      id: `${categorizeAssembly(group.assembly.name)}-${index + 1}-${hashShort(signature)}`,
      name: group.assembly.name,
      category: categorizeAssembly(group.assembly.name),
      examples: group.examples,
      frequency: round(group.weights.reduce((sum, value) => sum + value, 0), 2),
      bbox: [...group.assembly.bbox] as Vec3,
      partCount: range(group.counts),
      variation: { bboxMin, bboxMax },
      childCategories: [...group.childCategories].sort(),
      recipe,
      connections: inferConnections(recipe),
      repetition: inferRepetition(recipe),
    };
  }).sort((a, b) => b.frequency - a.frequency || b.partCount.typical - a.partCount.typical);

  const productions: AssemblyProductionRule[] = [];
  for (const [parent, samples] of productionSamples) {
    const childCategories = new Set(samples.flatMap((sample) => [...sample.children.keys()]));
    const totalWeight = samples.reduce((sum, sample) => sum + sample.weight, 0);
    for (const child of childCategories) {
      const counts = samples.map((sample) => ({ value: sample.children.get(child) ?? 0, weight: sample.weight }));
      const presentWeight = counts.filter((sample) => sample.value > 0).reduce((sum, sample) => sum + sample.weight, 0);
      productions.push({
        parent,
        child,
        count: {
          min: Math.min(...counts.map((sample) => sample.value)),
          typical: round(weightedMedian(counts)),
          max: Math.max(...counts.map((sample) => sample.value)),
        },
        support: round(presentWeight / Math.max(totalWeight, Number.EPSILON)),
      });
    }
  }
  productions.sort((a, b) => b.support - a.support || a.parent.localeCompare(b.parent) || a.child.localeCompare(b.child));

  const relations: SemanticRelationRule[] = [...relationSamples.values()]
    .map((relation) => ({ aRole: relation.aRole, bRole: relation.bRole, relation: relation.relation, support: round(relation.weight / Math.max(totalRelationSampleWeight, Number.EPSILON)) }))
    .sort((a, b) => b.support - a.support || a.aRole.localeCompare(b.aRole))
    .slice(0, 400);

  const categoryCounts = Object.fromEntries((["building", "shell", "floor", "room", "wall", "opening", "glazing", "roof", "circulation", "detail", "prop", "generic"] as AssemblyCategory[]).map((category) => [category, 0])) as Record<AssemblyCategory, number>;
  for (const assembly of allAssemblies) categoryCounts[categorizeAssembly(assembly.name)] += 1;
  const totalAssemblies = Math.max(1, allAssemblies.length);
  for (const category of Object.keys(categoryCounts) as AssemblyCategory[]) categoryCounts[category] = round((categoryCounts[category] / totalAssemblies) * 100, 1);
  const anchored = allParts.filter((part) => part.anchored).length;
  const collidable = allParts.filter((part) => part.canCollide).length;
  const standards: ConstructionStandard = {
    anchoredPartPct: allParts.length ? round((anchored / allParts.length) * 100, 1) : 0,
    collidablePartPct: allParts.length ? round((collidable / allParts.length) * 100, 1) : 0,
    hierarchyDepth: range(allAssemblies.map((assembly) => assembly.depth)),
    partsPerAssembly: range(allAssemblies.map((assembly) => assembly.partCount)),
    categoryMix: categoryCounts,
  };
  const assemblyNames = [...new Set(allAssemblies.map((assembly) => assembly.name))].sort();
  const partRoles = [...new Set(allParts.map((part) => normalizeRole(part.name)))].sort();

  const totalWeight = inputs.reduce((sum, input) => sum + (input.weight ?? 1), 0);
  const inputMetrics = inputs.map((input) => ({ input, metrics: metricsForBuildingScan(input.scan) }));
  const metrics: BuildingSheetMetrics = {
    partCount: round(inputMetrics.reduce((sum, item) => sum + item.metrics.partCount * (item.input.weight ?? 1), 0) / Math.max(totalWeight, Number.EPSILON), 3),
  };
  const area = weightedAverage(inputMetrics.filter((item) => item.metrics.usableArea !== undefined).map((item) => ({ value: item.metrics.usableArea!, weight: item.input.weight ?? 1 })));
  const capacity = weightedAverage(inputMetrics.filter((item) => item.metrics.semanticCapacity !== undefined).map((item) => ({ value: item.metrics.semanticCapacity!, weight: item.input.weight ?? 1 })));
  if (area !== undefined && area > 0) metrics.usableArea = area;
  if (capacity !== undefined && capacity > 0) metrics.semanticCapacity = capacity;
  if (metrics.usableArea !== undefined && metrics.usableArea > 0) metrics.partsPerArea = round(metrics.partCount / metrics.usableArea, 6);
  if (metrics.semanticCapacity !== undefined && metrics.semanticCapacity > 0) metrics.partsPerCapacity = round(metrics.partCount / metrics.semanticCapacity, 6);
  const constructionDefaults = collectConstructionDefaults(inputs);
  const semanticManifest = semanticManifests.length ? {
    schema: 1,
    capacity: semanticManifests.some((manifest) => finitePositive(manifest.capacity))
      ? round(semanticManifests.reduce((sum, manifest) => sum + (manifest.capacity ?? 0), 0))
      : undefined,
    entries: semanticManifests.flatMap((manifest) => manifest.entries),
    routes: semanticManifests.flatMap((manifest) => manifest.routes ?? []),
  } : undefined;

  return {
    schema: BUILDING_SHEET_SCHEMA_VERSION,
    name,
    created: new Date().toISOString(),
    sources,
    standards,
    templates,
    grammar: { productions, relations },
    vocabulary: { assemblyNames, partRoles },
    guidance: [
      "Use template recipes as proportions and connection grammar, not as a mandate to clone every part.",
      "Preserve hierarchy and construction order: site, shell, circulation, detail, interior, dressing, QA.",
      "Treat high-support production and relation rules as invariants; lower-support rules are controlled alternatives.",
      "Reuse repetition rules with controlled variation inside each template's recorded range.",
      "Apply visual materials, palette, lighting, and atmosphere from the selected style sheet, not from this construction sheet.",
      "Validate every floor, side, room, circulation path, structural joint, and part budget before completion.",
    ],
    warnings: warnings.length ? warnings : undefined,
    constructionDefaults,
    semanticManifest,
    metrics,
  };
}

const persistenceFinite = z.number().finite();
const persistenceNonNegative = persistenceFinite.nonnegative();
const persistenceVec3 = z.tuple([persistenceFinite, persistenceFinite, persistenceFinite]);
const persistencePositiveVec3 = z.tuple([persistenceFinite.positive(), persistenceFinite.positive(), persistenceFinite.positive()]);
const assemblyCategorySchema = z.enum(["building", "shell", "floor", "room", "wall", "opening", "glazing", "roof", "circulation", "detail", "prop", "generic"]);
const relationSchema = z.enum(["above", "below", "adjacent-x", "adjacent-z", "inside"]);
const rangeSchema = z.object({ min: persistenceNonNegative, typical: persistenceNonNegative, max: persistenceNonNegative }).strict()
  .refine((range) => range.min <= range.typical && range.typical <= range.max, "must satisfy min <= typical <= max");
const categoryMixSchema = z.object({
  building: persistenceNonNegative, shell: persistenceNonNegative, floor: persistenceNonNegative,
  room: persistenceNonNegative, wall: persistenceNonNegative, opening: persistenceNonNegative,
  glazing: persistenceNonNegative.optional(),
  roof: persistenceNonNegative, circulation: persistenceNonNegative, detail: persistenceNonNegative,
  prop: persistenceNonNegative, generic: persistenceNonNegative,
}).strict();

export const BUILDING_SHEET_PERSISTENCE_SCHEMA = z.object({
  schema: z.literal(BUILDING_SHEET_SCHEMA_VERSION), name: z.string().min(1), created: z.string().min(1),
  sources: z.array(z.object({
    label: z.string(), place: z.string(), target: z.string(), weight: persistenceFinite.positive(),
    partsScanned: z.number().int().nonnegative(), sampled: z.boolean(),
  }).strict()),
  standards: z.object({
    anchoredPartPct: persistenceFinite.min(0).max(100), collidablePartPct: persistenceFinite.min(0).max(100),
    hierarchyDepth: rangeSchema, partsPerAssembly: rangeSchema, categoryMix: categoryMixSchema,
  }).strict(),
  templates: z.array(z.object({
    id: z.string().min(1), name: z.string(), category: assemblyCategorySchema, examples: z.array(z.string()),
    frequency: persistenceNonNegative, bbox: persistencePositiveVec3, partCount: rangeSchema,
    variation: z.object({ bboxMin: persistencePositiveVec3, bboxMax: persistencePositiveVec3 }).strict(),
    childCategories: z.array(assemblyCategorySchema),
    recipe: z.array(z.object({
      role: z.string().min(1), className: z.string(), shape: z.string(), sizeRatio: persistenceVec3,
      positionRatio: persistenceVec3, rotation: persistenceVec3, anchored: z.boolean(), canCollide: z.boolean().optional(),
      canQuery: z.boolean().optional(), canTouch: z.boolean().optional(), transparency: persistenceFinite.min(0).max(1).optional(),
      constructionRole: z.string().min(1).optional(),
    }).strict()),
    connections: z.array(z.object({
      a: z.string().min(1), b: z.string().min(1), relation: relationSchema, gap: persistenceNonNegative,
    }).strict()),
    repetition: z.array(z.object({
      role: z.string().min(1), axis: z.enum(["x", "y", "z"]), count: z.number().int().positive(),
      spacingRatio: persistenceFinite.positive(), toleranceRatio: persistenceNonNegative,
    }).strict()),
  }).strict()),
  grammar: z.object({
    productions: z.array(z.object({ parent: assemblyCategorySchema, child: assemblyCategorySchema, count: rangeSchema, support: persistenceFinite.min(0).max(1) }).strict()),
    relations: z.array(z.object({ aRole: z.string().min(1), bRole: z.string().min(1), relation: relationSchema, support: persistenceFinite.min(0).max(1) }).strict()),
  }).strict().optional(),
  vocabulary: z.object({ assemblyNames: z.array(z.string()), partRoles: z.array(z.string()) }).strict(),
  guidance: z.array(z.string()), warnings: z.array(z.string()).optional(),
  // Optional in the validator for backwards-compatible v1-shaped callers;
  // `parseBuildingSheet` requires them for a native V2 artifact and migration
  // supplies them for V1.
  constructionDefaults: z.object({
    wallThickness: persistenceFinite.positive().optional(),
    floorHeight: persistenceFinite.positive().optional(),
    roomSize: persistencePositiveVec3.optional(),
    confidence: z.object({ wallThickness: z.enum(["high", "low", "none"]), floorHeight: z.enum(["high", "low", "none"]), roomSize: z.enum(["high", "low", "none"]) }).strict().optional(),
  }).strict().optional(),
  semanticManifest: z.object({
    schema: z.number().int().positive().optional(),
    capacity: persistenceNonNegative.optional(),
    entries: z.array(z.object({
      id: z.string().min(1), role: z.string().min(1), requiredCount: z.number().int().nonnegative().optional(), capacity: persistenceNonNegative.optional(),
      destinations: z.array(z.string()).optional(), route: z.array(z.string()).optional(), required: z.boolean().optional(),
    }).strict()),
    routes: z.array(z.object({ id: z.string().min(1).optional(), from: z.string().min(1), to: z.string().min(1), via: z.array(z.string()).optional(), required: z.boolean().optional() }).strict()).optional(),
  }).strict().optional(),
  metrics: z.object({
    partCount: persistenceNonNegative,
    usableArea: persistenceFinite.positive().optional(),
    semanticCapacity: persistenceFinite.positive().optional(),
    partsPerArea: persistenceFinite.nonnegative().optional(),
    partsPerCapacity: persistenceFinite.nonnegative().optional(),
  }).strict().optional(),
}).strict();

const BUILDING_SHEET_V1_PERSISTENCE_SCHEMA = BUILDING_SHEET_PERSISTENCE_SCHEMA.extend({
  schema: z.literal(BUILDING_SHEET_V1_SCHEMA_VERSION),
});

function migrateBuildingSheetV1(value: unknown): BuildingSheet {
  const parsed = BUILDING_SHEET_V1_PERSISTENCE_SCHEMA.safeParse(value);
  if (!parsed.success) {
    const details = parsed.error.issues.slice(0, 4)
      .map((issue) => `${issue.path.join(".") || "value"}: ${issue.message}`)
      .join("; ");
    throw new Error(`building sheet v${BUILDING_SHEET_V1_SCHEMA_VERSION}: malformed (${details})`);
  }
  const legacy = parsed.data as unknown as Omit<BuildingSheet, "schema" | "constructionDefaults" | "metrics"> & { schema: 1 };
  const metrics = metricsForBuildingSheetLike(legacy);
  return {
    ...legacy,
    standards: {
      ...legacy.standards,
      categoryMix: { ...legacy.standards.categoryMix, glazing: legacy.standards.categoryMix.glazing ?? 0 },
    },
    schema: BUILDING_SHEET_SCHEMA_VERSION,
    constructionDefaults: {},
    metrics,
    warnings: [...(legacy.warnings ?? []), "migrated from building sheet schema v1; construction defaults were not present"],
  } as BuildingSheet;
}

export const migrateBuildingSheet = migrateBuildingSheetV1;

function metricsForBuildingSheetLike(value: { standards?: ConstructionStandard; sources?: BuildingSheetSource[]; templates?: AssemblyTemplate[] }): BuildingSheetMetrics {
  const partCount = value.sources?.length === 1
    ? value.sources[0].partsScanned
    : value.templates?.reduce((sum, template) => sum + template.frequency * template.partCount.typical, 0) ?? 0;
  const metrics: BuildingSheetMetrics = { partCount: round(Math.max(0, partCount), 3) };
  return metrics;
}

export function missingConstructionDimensions(spec: Record<string, unknown>, sheet: BuildingSheet): string[] {
  const kind = String(spec.kind ?? "").toLowerCase();
  const missing: string[] = [];
  const defaults = sheet.constructionDefaults ?? {};
  const confidence = defaults.confidence ?? { wallThickness: "high", floorHeight: "high", roomSize: "high" };
  if (kind === "room") {
    if (spec.size === undefined && (!defaults.roomSize || confidence.roomSize !== "high")) missing.push("size");
    if (spec.thickness === undefined && (!finitePositive(defaults.wallThickness) || confidence.wallThickness !== "high")) missing.push("thickness");
  } else if (kind === "slab") {
    if (spec.size === undefined) missing.push("size");
  }
  return missing;
}

export interface ConstructionSpecFill {
  spec: Record<string, unknown>;
  fills: string[];
  missing: string[];
  complete: boolean;
}

/** Fill only omitted construction dimensions from a BuildingSheet. */
export function fillSpecFromBuildingSheet(spec: Record<string, unknown>, sheet: BuildingSheet): ConstructionSpecFill {
  const out = { ...spec };
  const fills: string[] = [];
  const defaults = sheet.constructionDefaults ?? {};
  const confidence = defaults.confidence ?? { wallThickness: "high", floorHeight: "high", roomSize: "high" };
  const kind = String(out.kind ?? "").toLowerCase();
  const constructionKind = kind === "room" || kind === "stairs";
  if (constructionKind && out.thickness === undefined && finitePositive(defaults.wallThickness) && confidence.wallThickness === "high") {
    out.thickness = defaults.wallThickness;
    fills.push(`wall thickness ${defaults.wallThickness} studs (building sheet)`);
  }
  if (out.size === undefined && defaults.roomSize && confidence.roomSize === "high" && kind === "room") {
    out.size = [...defaults.roomSize];
    fills.push(`room size ${defaults.roomSize.join("×")} studs (building sheet)`);
  }
  if (out.size === undefined && finitePositive(defaults.floorHeight) && confidence.floorHeight === "high" && kind === "room") {
    // A floor-height-only sheet cannot infer a footprint.  Keep the dimension
    // explicitly detectable rather than inventing width/depth values.
    fills.push(`floor height ${defaults.floorHeight} studs (building sheet)`);
  } else if (out.size !== undefined && Array.isArray(out.size) && finitePositive(defaults.floorHeight) && confidence.floorHeight === "high" && kind === "room") {
    const size = [...out.size] as number[];
    if (size.length === 3 && !Number.isFinite(size[1])) {
      size[1] = defaults.floorHeight;
      out.size = size;
      fills.push(`floor height ${defaults.floorHeight} studs (building sheet)`);
    }
  }
  const missing = missingConstructionDimensions(out, sheet);
  return { spec: out, fills, missing, complete: missing.length === 0 };
}

export const resolveConstructionSpec = fillSpecFromBuildingSheet;

/** Throw a clear error when required dimensions are neither explicit nor sheet-derived. */
export function assertConstructionDimensions(spec: Record<string, unknown>, sheet: BuildingSheet): Record<string, unknown> {
  const filled = fillSpecFromBuildingSheet(spec, sheet);
  if (filled.missing.length) throw new Error(`construction dimensions missing for ${String(spec.kind ?? "build")}: ${filled.missing.join(", ")}; provide explicit values or extract higher-confidence building-sheet defaults`);
  return filled.spec;
}

export const validateConstructionDimensions = (spec: Record<string, unknown>, sheet: BuildingSheet) => {
  const filled = fillSpecFromBuildingSheet(spec, sheet);
  return { ...filled, errors: filled.missing.map((field) => `missing construction dimension: ${field}`) };
};

export function parseBuildingSheet(value: unknown): BuildingSheet {
  if (!value || typeof value !== "object") throw new Error("building sheet: not an object");
  const sheet = value as Record<string, unknown>;
  if (sheet.schema === BUILDING_SHEET_V1_SCHEMA_VERSION) return migrateBuildingSheetV1(value);
  if (sheet.schema !== BUILDING_SHEET_SCHEMA_VERSION) throw new Error(`building sheet schema v${String(sheet.schema)} is not supported (this BuildKit reads v${BUILDING_SHEET_SCHEMA_VERSION}; v1 is migrated on read); re-extract the sheet`);
  const parsed = BUILDING_SHEET_PERSISTENCE_SCHEMA.safeParse(value);
  if (!parsed.success) {
    const details = parsed.error.issues.slice(0, 4).map((issue) => `${issue.path.join(".") || "value"}: ${issue.message}`).join("; ");
    throw new Error(`building sheet: malformed (${details})`);
  }
  if (!parsed.data.constructionDefaults || !parsed.data.metrics) {
    throw new Error("building sheet: malformed (V2 requires constructionDefaults and metrics; re-extract the sheet)");
  }
  const current = parsed.data as BuildingSheet;
  if (current.standards.categoryMix.glazing === undefined) {
    current.standards = { ...current.standards, categoryMix: { ...current.standards.categoryMix, glazing: current.standards.categoryMix.glazing ?? 0 } };
  }
  return current;
}

export function checkBuildingSheet(scan: BuildingScanResult, reference: BuildingSheet): BuildingFinding[] {
  const candidate = buildBuildingSheet([{ scan }], `${reference.name}@${scan.target}`);
  const findings: BuildingFinding[] = [];
  const semantic = validateSemanticManifest(scan, reference.semanticManifest);
  for (const violation of semantic.blocking) {
    findings.push({ severity: "high", code: violation.code, message: violation.message });
  }
  for (const warning of semantic.warnings) {
    findings.push({ severity: "low", code: "semantic-manifest-warning", message: warning });
  }
  const referenceCategories = new Set(reference.templates.filter((template) => template.frequency > 0).map((template) => template.category));
  const candidateCategories = new Set(candidate.templates.map((template) => template.category));
  const missing = [...referenceCategories].filter((category) => !candidateCategories.has(category));
  if (missing.length) findings.push({ severity: "high", code: "missing-assembly-categories", message: `candidate omits construction categories present in the sheet: ${missing.join(", ")}` });
  const anchorDelta = reference.standards.anchoredPartPct - candidate.standards.anchoredPartPct;
  if (anchorDelta > 5) findings.push({ severity: "high", code: "unanchored-drift", message: `anchored parts are ${round(anchorDelta, 1)} percentage points below the sheet` });
  const depth = candidate.standards.hierarchyDepth.typical;
  if (depth + 1 < reference.standards.hierarchyDepth.typical) findings.push({ severity: "medium", code: "flat-hierarchy", message: `candidate hierarchy depth ${depth} is shallower than the sheet's typical ${reference.standards.hierarchyDepth.typical}` });
  const referenceConnections = reference.templates.reduce((sum, template) => sum + template.connections.length, 0);
  const candidateConnections = candidate.templates.reduce((sum, template) => sum + template.connections.length, 0);
  if (referenceConnections > 0 && candidateConnections === 0) findings.push({ severity: "high", code: "missing-construction-joins", message: "candidate has no detected assembly joins even though the sheet records joined construction" });
  const referenceRepeats = reference.templates.reduce((sum, template) => sum + template.repetition.length, 0);
  const candidateRepeats = candidate.templates.reduce((sum, template) => sum + template.repetition.length, 0);
  if (referenceRepeats > 0 && candidateRepeats === 0) findings.push({ severity: "medium", code: "missing-rhythm", message: "candidate lacks the repeated modules recorded by the building sheet" });
  const candidateProductions = new Set((candidate.grammar?.productions ?? []).map((rule) => `${rule.parent}>${rule.child}`));
  const missingProductions = (reference.grammar?.productions ?? [])
    .filter((rule) => rule.support >= 0.5 && !candidateProductions.has(`${rule.parent}>${rule.child}`))
    .map((rule) => `${rule.parent}>${rule.child}`);
  if (missingProductions.length) findings.push({
    severity: "high",
    code: "missing-production-rules",
    message: "candidate breaks common parent/child assembly grammar from the sheet",
    evidence: missingProductions.slice(0, 20),
  });
  return findings;
}

/** Advisory-only budget evidence kept separate from blocking construction checks. */
export function checkBuildingSheetBudgets(scan: BuildingScanResult, reference: BuildingSheet): BuildingBudgetComparison {
  return compareBuildingSheetMetrics(reference.metrics, metricsForBuildingScan(scan));
}

export const compareBuildingSheet = checkBuildingSheetBudgets;

/** Compile a learned proportional recipe into a regular BuildKit prop spec. */
export function compileBuildingTemplate(sheet: BuildingSheet, templateId: string, options: TemplateCompileOptions): Record<string, unknown> {
  const template = sheet.templates.find((candidate) => candidate.id === templateId);
  if (!template) throw new Error(`building template "${templateId}" does not exist in sheet "${sheet.name}"`);
  if (!template.recipe.length) throw new Error(`building template "${templateId}" has no direct part recipe; select a child assembly template`);
  if (![...options.center, ...options.size].every(Number.isFinite) || options.size.some((value) => value <= 0)) throw new Error("template center/size must be finite and size must be positive");
  const omitted = new Set((options.omitRoles ?? []).map(normalizeRole));
  const parts = template.recipe
    .filter((part) => !omitted.has(part.role))
    .map((part) => {
      const role = part.constructionRole ?? inferConstructionRole({ name: part.role });
      const raw = {
        shape: part.className === "WedgePart" || /wedge/i.test(part.shape) ? "wedge"
          : /cylinder/i.test(part.shape) ? "cylinder"
            : /ball|sphere/i.test(part.shape) ? "ball"
              : "box",
        pos: part.positionRatio.map((value, axis) => round(value * options.size[axis] * (options.mirrorX && axis === 0 ? -1 : 1))) as Vec3,
        size: part.sizeRatio.map((value, axis) => round(Math.max(0.05, Math.abs(value * options.size[axis])))) as Vec3,
        rot: [part.rotation[0], options.mirrorX ? -part.rotation[1] : part.rotation[1], options.mirrorX ? -part.rotation[2] : part.rotation[2]] as Vec3,
        groupRot: options.rotation ? [...options.rotation] as Vec3 : undefined,
        canCollide: part.canCollide,
        canQuery: part.canQuery,
        canTouch: part.canTouch,
        transparency: part.transparency,
        role,
        name: part.role,
      } as Record<string, unknown>;
      return applyConstructionRoleDefaults(raw, role);
    });
  if (!parts.length) throw new Error(`building template "${templateId}" has no parts after role filtering`);
  return { kind: "prop", center: [...options.center], name: options.name ?? template.name, parts };
}

function hashShort(value: string): string {
  let hash = 2166136261;
  for (let index = 0; index < value.length; index++) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(36).slice(0, 6);
}
