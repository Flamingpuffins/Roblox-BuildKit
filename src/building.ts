// Building sheets capture construction grammar: hierarchy, reusable assemblies,
// local part placement, joins, repetition, and controlled variation. They deliberately
// exclude palette/environment; those remain the responsibility of style sheets.

import { z } from "zod";

export const BUILDING_SHEET_SCHEMA_VERSION = 1 as const;

export type Vec3 = [number, number, number];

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
  canCollide: boolean;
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
  canCollide: boolean;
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

export interface BuildingSheet {
  schema: 1;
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
  if (/door|window|opening|frame|arch/.test(value)) return "opening";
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
  }));
}

export function buildBuildingSheet(inputs: WeightedBuildingScan[], name: string): BuildingSheet {
  if (!inputs.length) throw new Error("buildBuildingSheet: at least one scan is required");
  const sources: BuildingSheetSource[] = [];
  const groups = new Map<string, { assembly: BuildingAssemblySample; parts: BuildingPartSample[]; examples: string[]; weights: number[]; bboxes: Vec3[]; counts: number[]; childCategories: Set<AssemblyCategory> }>();
  const allParts: BuildingPartSample[] = [];
  const allAssemblies: BuildingAssemblySample[] = [];
  const warnings: string[] = [];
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

  const categoryCounts = Object.fromEntries((["building", "shell", "floor", "room", "wall", "opening", "roof", "circulation", "detail", "prop", "generic"] as AssemblyCategory[]).map((category) => [category, 0])) as Record<AssemblyCategory, number>;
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
  };
}

const persistenceFinite = z.number().finite();
const persistenceNonNegative = persistenceFinite.nonnegative();
const persistenceVec3 = z.tuple([persistenceFinite, persistenceFinite, persistenceFinite]);
const persistencePositiveVec3 = z.tuple([persistenceFinite.positive(), persistenceFinite.positive(), persistenceFinite.positive()]);
const assemblyCategorySchema = z.enum(["building", "shell", "floor", "room", "wall", "opening", "roof", "circulation", "detail", "prop", "generic"]);
const relationSchema = z.enum(["above", "below", "adjacent-x", "adjacent-z", "inside"]);
const rangeSchema = z.object({ min: persistenceNonNegative, typical: persistenceNonNegative, max: persistenceNonNegative }).strict()
  .refine((range) => range.min <= range.typical && range.typical <= range.max, "must satisfy min <= typical <= max");
const categoryMixSchema = z.object({
  building: persistenceNonNegative, shell: persistenceNonNegative, floor: persistenceNonNegative,
  room: persistenceNonNegative, wall: persistenceNonNegative, opening: persistenceNonNegative,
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
      positionRatio: persistenceVec3, rotation: persistenceVec3, anchored: z.boolean(), canCollide: z.boolean(),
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
}).strict();

export function parseBuildingSheet(value: unknown): BuildingSheet {
  if (!value || typeof value !== "object") throw new Error("building sheet: not an object");
  const sheet = value as Record<string, unknown>;
  if (sheet.schema !== BUILDING_SHEET_SCHEMA_VERSION) throw new Error(`building sheet schema v${String(sheet.schema)} is not supported (this BuildKit reads v${BUILDING_SHEET_SCHEMA_VERSION}); re-extract the sheet`);
  const parsed = BUILDING_SHEET_PERSISTENCE_SCHEMA.safeParse(value);
  if (!parsed.success) {
    const details = parsed.error.issues.slice(0, 4).map((issue) => `${issue.path.join(".") || "value"}: ${issue.message}`).join("; ");
    throw new Error(`building sheet: malformed (${details})`);
  }
  return parsed.data as BuildingSheet;
}

export function checkBuildingSheet(scan: BuildingScanResult, reference: BuildingSheet): BuildingFinding[] {
  const candidate = buildBuildingSheet([{ scan }], `${reference.name}@${scan.target}`);
  const findings: BuildingFinding[] = [];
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

/** Compile a learned proportional recipe into a regular BuildKit prop spec. */
export function compileBuildingTemplate(sheet: BuildingSheet, templateId: string, options: TemplateCompileOptions): Record<string, unknown> {
  const template = sheet.templates.find((candidate) => candidate.id === templateId);
  if (!template) throw new Error(`building template "${templateId}" does not exist in sheet "${sheet.name}"`);
  if (!template.recipe.length) throw new Error(`building template "${templateId}" has no direct part recipe; select a child assembly template`);
  if (![...options.center, ...options.size].every(Number.isFinite) || options.size.some((value) => value <= 0)) throw new Error("template center/size must be finite and size must be positive");
  const omitted = new Set((options.omitRoles ?? []).map(normalizeRole));
  const parts = template.recipe
    .filter((part) => !omitted.has(part.role))
    .map((part) => ({
      shape: part.className === "WedgePart" || /wedge/i.test(part.shape) ? "wedge"
        : /cylinder/i.test(part.shape) ? "cylinder"
          : /ball|sphere/i.test(part.shape) ? "ball"
            : "box",
      pos: part.positionRatio.map((value, axis) => round(value * options.size[axis] * (options.mirrorX && axis === 0 ? -1 : 1))) as Vec3,
      size: part.sizeRatio.map((value, axis) => round(Math.max(0.05, Math.abs(value * options.size[axis])))) as Vec3,
      rot: [part.rotation[0], options.mirrorX ? -part.rotation[1] : part.rotation[1], options.mirrorX ? -part.rotation[2] : part.rotation[2]] as Vec3,
      groupRot: options.rotation ? [...options.rotation] as Vec3 : undefined,
      canCollide: part.canCollide,
      name: part.role,
    }));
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
