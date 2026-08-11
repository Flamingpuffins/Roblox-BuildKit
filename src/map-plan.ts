import { createHash } from "node:crypto";
import { z } from "zod";

export const MAP_PLAN_SCHEMA_VERSION = 1 as const;
export type MapVec3 = [number, number, number];

export interface SheetReference {
  name: string;
  weight?: number;
}

export interface MapZone {
  id: string;
  purpose: string;
  center: MapVec3;
  size: MapVec3;
  density?: "landmark" | "dense" | "medium" | "open";
  entry?: boolean;
}

export interface ZoneConnection {
  id: string;
  from: string;
  to: string;
  kind: "road" | "path" | "bridge" | "transit";
  width?: number;
  bidirectional?: boolean;
}

export interface PlannedStructure {
  id: string;
  role: string;
  zone: string;
  center: MapVec3;
  size: MapVec3;
  rotation?: MapVec3;
  buildingSheet?: string;
  template?: string;
  landmark?: boolean;
  allowOverlap?: boolean;
  notes?: string;
}

export interface MapOperation {
  id: string;
  action: "build" | "edit" | "template";
  args: Record<string, unknown>;
  structure?: string;
  styleSheets?: SheetReference[];
}

export type MapStageKind = "site" | "shell" | "detail" | "circulation" | "interior" | "dressing" | "qa";

export interface MapStage {
  id: string;
  kind: MapStageKind;
  description: string;
  dependsOn?: string[];
  operations: MapOperation[];
  requiredEvidence?: string[];
}

export interface MapPlan {
  schema: 1;
  name: string;
  created: string;
  intent: string;
  site: { center: MapVec3; size: MapVec3 };
  styleSheets: SheetReference[];
  buildingSheets: SheetReference[];
  zones: MapZone[];
  connections: ZoneConnection[];
  structures: PlannedStructure[];
  stages: MapStage[];
  constraints: {
    maxParts: number;
    maxOperationsPerStage: number;
    minBuildingSpacing: number;
    requireStageVerification: boolean;
    requireConnectedZones: boolean;
  };
}

export interface PlanValidationIssue {
  severity: "error" | "warning";
  code: string;
  message: string;
  evidence?: string[];
}

export interface MapPlanValidationContext {
  availableStyles?: Set<string>;
  unavailableStyles?: Map<string, string>;
  availableBuildingSheets?: Map<string, Set<string>>;
  buildingTemplateParts?: Map<string, Map<string, number>>;
  validateBuildSpec?: (spec: Record<string, unknown>, operation: MapOperation) => string | null;
}

export interface MapPlanValidation {
  valid: boolean;
  digest: string;
  checkedAt: string;
  issues: PlanValidationIssue[];
  estimates: { operations: number; structures: number; roughParts: number };
}

const DEFAULT_CONSTRAINTS: MapPlan["constraints"] = {
  maxParts: 10000,
  maxOperationsPerStage: 100,
  minBuildingSpacing: 12,
  requireStageVerification: true,
  requireConnectedZones: true,
};

export function normalizeMapPlan(input: Omit<MapPlan, "schema" | "created" | "constraints" | "connections"> & { schema?: number; created?: string; connections?: ZoneConnection[]; constraints?: Partial<MapPlan["constraints"]> }): MapPlan {
  return {
    ...input,
    schema: MAP_PLAN_SCHEMA_VERSION,
    created: input.created ?? new Date().toISOString(),
    styleSheets: input.styleSheets ?? [],
    buildingSheets: input.buildingSheets ?? [],
    zones: input.zones ?? [],
    connections: input.connections ?? [],
    structures: input.structures ?? [],
    stages: input.stages ?? [],
    constraints: { ...DEFAULT_CONSTRAINTS, ...(input.constraints ?? {}) },
  };
}

const persistenceFinite = z.number().finite();
const persistenceVec3 = z.tuple([persistenceFinite, persistenceFinite, persistenceFinite]);
const persistencePositiveVec3 = z.tuple([persistenceFinite.positive(), persistenceFinite.positive(), persistenceFinite.positive()]);
const sheetReferenceSchema = z.object({ name: z.string().min(1), weight: persistenceFinite.positive().optional() }).strict();
const mapConstraintsSchema = z.object({
  maxParts: z.number().int().positive(), maxOperationsPerStage: z.number().int().positive(),
  minBuildingSpacing: persistenceFinite.nonnegative(), requireStageVerification: z.boolean(), requireConnectedZones: z.boolean(),
}).strict();

export const MAP_PLAN_PERSISTENCE_SCHEMA = z.object({
  schema: z.literal(MAP_PLAN_SCHEMA_VERSION), name: z.string().min(1), created: z.string().min(1), intent: z.string(),
  site: z.object({ center: persistenceVec3, size: persistencePositiveVec3 }).strict(),
  styleSheets: z.array(sheetReferenceSchema), buildingSheets: z.array(sheetReferenceSchema),
  zones: z.array(z.object({
    id: z.string().min(1), purpose: z.string(), center: persistenceVec3, size: persistencePositiveVec3,
    density: z.enum(["landmark", "dense", "medium", "open"]).optional(), entry: z.boolean().optional(),
  }).strict()),
  connections: z.array(z.object({
    id: z.string().min(1), from: z.string().min(1), to: z.string().min(1),
    kind: z.enum(["road", "path", "bridge", "transit"]), width: persistenceFinite.positive().optional(), bidirectional: z.boolean().optional(),
  }).strict()).optional(),
  structures: z.array(z.object({
    id: z.string().min(1), role: z.string(), zone: z.string().min(1), center: persistenceVec3, size: persistencePositiveVec3,
    rotation: persistenceVec3.optional(), buildingSheet: z.string().min(1).optional(), template: z.string().min(1).optional(),
    landmark: z.boolean().optional(), allowOverlap: z.boolean().optional(), notes: z.string().optional(),
  }).strict()),
  stages: z.array(z.object({
    id: z.string().min(1), kind: z.enum(["site", "shell", "detail", "circulation", "interior", "dressing", "qa"]),
    description: z.string(), dependsOn: z.array(z.string().min(1)).optional(),
    operations: z.array(z.object({
      id: z.string().min(1), action: z.enum(["build", "edit", "template"]), args: z.record(z.unknown()),
      structure: z.string().min(1).optional(), styleSheets: z.array(sheetReferenceSchema).optional(),
    }).strict()), requiredEvidence: z.array(z.string()).optional(),
  }).strict()),
  constraints: mapConstraintsSchema.partial({ requireConnectedZones: true }),
}).strict();

function mapPlanParseError(error: z.ZodError): Error {
  const details = error.issues.slice(0, 4).map((issue) => `${issue.path.join(".") || "value"}: ${issue.message}`).join("; ");
  return new Error(`map plan: malformed (${details})`);
}

export function parseMapPlan(value: unknown): MapPlan {
  if (!value || typeof value !== "object") throw new Error("map plan: not an object");
  const plan = value as Record<string, unknown>;
  if (plan.schema !== MAP_PLAN_SCHEMA_VERSION) throw new Error(`map plan schema v${String(plan.schema)} is not supported (this BuildKit reads v${MAP_PLAN_SCHEMA_VERSION})`);
  const parsed = MAP_PLAN_PERSISTENCE_SCHEMA.safeParse(value);
  if (!parsed.success) throw mapPlanParseError(parsed.error);
  const legacyWithoutConnections = parsed.data.connections === undefined;
  const constraints = { ...parsed.data.constraints } as Partial<MapPlan["constraints"]>;
  // Connectivity did not exist in early schema-v1 plans. Keep those plans readable
  // without silently imposing a constraint they could not have authored.
  if (legacyWithoutConnections && constraints.requireConnectedZones === undefined) constraints.requireConnectedZones = false;
  return normalizeMapPlan({
    ...(parsed.data as unknown as Parameters<typeof normalizeMapPlan>[0]),
    connections: legacyWithoutConnections ? [] : parsed.data.connections as ZoneConnection[],
    constraints,
  });
}

export function mapPlanDigest(plan: MapPlan): string {
  const clean = { ...plan, created: "" };
  return createHash("sha256").update(stableStringify(clean)).digest("hex");
}

export function validateMapPlan(plan: MapPlan, context: MapPlanValidationContext = {}): MapPlanValidation {
  const issues: PlanValidationIssue[] = [];
  const error = (code: string, message: string, evidence?: string[]) => issues.push({ severity: "error", code, message, evidence });
  const warning = (code: string, message: string, evidence?: string[]) => issues.push({ severity: "warning", code, message, evidence });

  if (!plan.name.trim()) error("missing-name", "plan needs a name");
  if (!plan.intent.trim()) error("missing-intent", "plan needs a design and gameplay intent");
  if (!validBox(plan.site.center, plan.site.size)) error("invalid-site", "site center/size must be finite vectors with positive size");
  if (!plan.styleSheets.length) error("missing-style-sheet", "a full map plan must select at least one style sheet");
  if (!plan.buildingSheets.length) error("missing-building-sheet", "a full map plan must select at least one building sheet");
  validateSheetRefs(plan.styleSheets, "style", issues);
  validateSheetRefs(plan.buildingSheets, "building", issues);

  if (context.availableStyles) {
    const missing = plan.styleSheets.map((ref) => ref.name).filter((name) => !context.availableStyles!.has(name) && !context.unavailableStyles?.has(name));
    if (missing.length) error("unknown-style-sheet", `style sheets not found: ${missing.join(", ")}`);
    for (const ref of plan.styleSheets) {
      const reason = context.unavailableStyles?.get(ref.name);
      if (reason) error("unusable-style-sheet", `style sheet "${ref.name}" ${reason}`);
    }
  }
  if (context.availableBuildingSheets) {
    const missing = plan.buildingSheets.map((ref) => ref.name).filter((name) => !context.availableBuildingSheets!.has(name));
    if (missing.length) error("unknown-building-sheet", `building sheets not found: ${missing.join(", ")}`);
  }

  uniqueIds(plan.zones, "zone", issues);
  uniqueIds(plan.connections, "connection", issues);
  uniqueIds(plan.structures, "structure", issues);
  uniqueIds(plan.stages, "stage", issues);
  const stageOps = plan.stages.flatMap((stage) => stage.operations);
  uniqueIds(stageOps, "operation", issues);

  const zoneById = new Map(plan.zones.map((zone) => [zone.id, zone]));
  for (const zone of plan.zones) {
    if (!validBox(zone.center, zone.size)) error("invalid-zone", `zone "${zone.id}" has invalid center/size`);
    else if (!containsBox(plan.site, zone)) error("zone-outside-site", `zone "${zone.id}" extends outside the site bounds`);
  }

  const connectionKeys = new Set<string>();
  for (const connection of plan.connections) {
    if (!zoneById.has(connection.from)) error("unknown-connection-zone", `connection "${connection.id}" starts at missing zone "${connection.from}"`);
    if (!zoneById.has(connection.to)) error("unknown-connection-zone", `connection "${connection.id}" ends at missing zone "${connection.to}"`);
    if (connection.from === connection.to) error("self-zone-connection", `connection "${connection.id}" cannot connect zone "${connection.from}" to itself`);
    if (connection.width !== undefined && (!Number.isFinite(connection.width) || connection.width <= 0)) error("invalid-connection-width", `connection "${connection.id}" width must be > 0`);
    const key = connection.bidirectional === false
      ? `${connection.from}>${connection.to}`
      : [connection.from, connection.to].sort().join("<>");
    if (connectionKeys.has(key)) warning("duplicate-zone-connection", `connection "${connection.id}" duplicates an existing zone link`);
    connectionKeys.add(key);
  }
  if (plan.constraints.requireConnectedZones && plan.zones.length > 1) {
    const entries = plan.zones.filter((zone) => zone.entry);
    if (!entries.length) {
      error("missing-entry-zone", "connected map plans with multiple zones must mark at least one zone as entry:true");
    } else {
      const adjacency = new Map(plan.zones.map((zone) => [zone.id, new Set<string>()]));
      for (const connection of plan.connections) {
        if (!adjacency.has(connection.from) || !adjacency.has(connection.to) || connection.from === connection.to) continue;
        adjacency.get(connection.from)!.add(connection.to);
        if (connection.bidirectional !== false) adjacency.get(connection.to)!.add(connection.from);
      }
      const reached = new Set(entries.map((zone) => zone.id));
      const queue = [...reached];
      while (queue.length) {
        for (const next of adjacency.get(queue.shift()!) ?? []) {
          if (reached.has(next)) continue;
          reached.add(next);
          queue.push(next);
        }
      }
      const unreachable = plan.zones.map((zone) => zone.id).filter((id) => !reached.has(id));
      if (unreachable.length) error("unreachable-zones", `zones are not reachable from an entry: ${unreachable.join(", ")}`, unreachable);
    }
  }

  const structureById = new Map(plan.structures.map((structure) => [structure.id, structure]));
  for (const structure of plan.structures) {
    if (!validBox(structure.center, structure.size)) error("invalid-structure", `structure "${structure.id}" has invalid center/size`);
    const zone = zoneById.get(structure.zone);
    if (!zone) error("unknown-zone", `structure "${structure.id}" references missing zone "${structure.zone}"`);
    else if (!containsStructure(zone, structure)) error("structure-outside-zone", `structure "${structure.id}" extends outside zone "${zone.id}"`);
    if (structure.template && !structure.buildingSheet) error("template-without-sheet", `structure "${structure.id}" names template "${structure.template}" without a buildingSheet`);
    if (structure.buildingSheet) {
      const sheetTemplates = context.availableBuildingSheets?.get(structure.buildingSheet);
      if (context.availableBuildingSheets && !sheetTemplates) error("unknown-structure-sheet", `structure "${structure.id}" references missing building sheet "${structure.buildingSheet}"`);
      else if (structure.template && sheetTemplates && !sheetTemplates.has(structure.template)) error("unknown-template", `structure "${structure.id}" references missing template "${structure.template}" in "${structure.buildingSheet}"`);
    }
  }

  for (let index = 0; index < plan.structures.length; index++) {
    for (let other = index + 1; other < plan.structures.length; other++) {
      const a = plan.structures[index];
      const b = plan.structures[other];
      if (a.allowOverlap || b.allowOverlap) continue;
      const gap = horizontalGap(a, b);
      if (gap < 0) error("structure-overlap", `structures "${a.id}" and "${b.id}" overlap`, [`horizontal penetration ${round(-gap)} studs`]);
      else if (gap < plan.constraints.minBuildingSpacing) warning("tight-building-spacing", `structures "${a.id}" and "${b.id}" are only ${round(gap)} studs apart; target is ${plan.constraints.minBuildingSpacing}`);
    }
  }

  const stageById = new Map(plan.stages.map((stage) => [stage.id, stage]));
  const builtStructures = new Set<string>();
  for (const stage of plan.stages) {
    if (stage.operations.length > plan.constraints.maxOperationsPerStage) error("stage-too-large", `stage "${stage.id}" has ${stage.operations.length} operations; max is ${plan.constraints.maxOperationsPerStage}`);
    const hasEdits = stage.operations.some((operation) => operation.action === "edit");
    const hasRecoverableBuildMarker = stage.operations.some((operation) => operation.action === "build" || operation.action === "template");
    if (hasEdits && !hasRecoverableBuildMarker) {
      error("edit-only-stage-unrecoverable", `stage "${stage.id}" contains edits but no build/template operation; after a lost result it cannot be recovered safely. Keep edits in a mixed atomic stage with a tagged build/template operation`);
    }
    for (const dependency of stage.dependsOn ?? []) if (!stageById.has(dependency)) error("unknown-stage-dependency", `stage "${stage.id}" depends on missing stage "${dependency}"`);
    for (const operation of stage.operations) {
      if (operation.structure && !structureById.has(operation.structure)) error("unknown-operation-structure", `operation "${operation.id}" references missing structure "${operation.structure}"`);
      if ((operation.action === "build" || operation.action === "template") && operation.structure && structureById.has(operation.structure)) {
        builtStructures.add(operation.structure);
        const structure = structureById.get(operation.structure)!;
        if (operation.action === "build" && !operationFitsStructure(operation.args, structure)) {
          error("operation-outside-structure", `operation "${operation.id}" does not fit inside declared structure "${structure.id}"`);
        }
        if (operation.action === "build" && (structure.rotation ?? [0, 0, 0]).some((value) => Math.abs(value) > 1e-6)) {
          error("rotated-structure-requires-template", `rotated structure "${structure.id}" must use action "template" so its planned transform is executed`);
        }
      }
      if (operation.action === "build" && context.validateBuildSpec) {
        const message = context.validateBuildSpec(operation.args, operation);
        if (message) error("invalid-build-operation", `operation "${operation.id}": ${message}`);
      }
      if (operation.action === "template") {
        if (!operation.structure) error("template-operation-without-structure", `template operation "${operation.id}" must reference a structure`);
        const structure = operation.structure ? structureById.get(operation.structure) : undefined;
        if (structure && (!structure.buildingSheet || !structure.template)) {
          error("template-operation-without-template", `template operation "${operation.id}" needs buildingSheet and template on structure "${structure.id}"`);
        } else if (structure?.buildingSheet && structure.template && context.buildingTemplateParts) {
          const count = context.buildingTemplateParts.get(structure.buildingSheet)?.get(structure.template);
          if (count === 0) error("empty-building-template", `template "${structure.template}" on structure "${structure.id}" has no direct part recipe`);
        }
      }
      if (operation.styleSheets) {
        validateSheetRefs(operation.styleSheets, `operation ${operation.id} style`, issues);
        if (context.availableStyles) {
          const missing = operation.styleSheets.map((ref) => ref.name).filter((name) => !context.availableStyles!.has(name) && !context.unavailableStyles?.has(name));
          if (missing.length) error("unknown-operation-style-sheet", `operation "${operation.id}" style sheets not found: ${missing.join(", ")}`);
          for (const ref of operation.styleSheets) {
            const reason = context.unavailableStyles?.get(ref.name);
            if (reason) error("unusable-operation-style-sheet", `operation "${operation.id}" style sheet "${ref.name}" ${reason}`);
          }
        }
      }
    }
  }
  for (const structure of plan.structures) {
    if (!builtStructures.has(structure.id)) error("unbuilt-structure", `planned structure "${structure.id}" has no build operation`);
  }
  const cycle = dependencyCycle(plan.stages);
  if (cycle.length) error("stage-cycle", `stage dependency cycle: ${cycle.join(" -> ")}`);
  if (!plan.stages.some((stage) => stage.kind === "site")) warning("missing-site-stage", "plan has no site/terrain stage");
  if (!plan.stages.some((stage) => stage.kind === "shell")) error("missing-shell-stage", "plan needs a shell stage before detail/interiors");
  if (!plan.stages.some((stage) => stage.kind === "circulation")) warning("missing-circulation-stage", "plan does not explicitly build or validate circulation");
  if (!plan.stages.some((stage) => stage.kind === "qa")) error("missing-qa-stage", "plan needs a final QA stage");

  const roughParts = stageOps.reduce((sum, operation) => {
    if (operation.action === "build") return sum + estimateParts(operation.args);
    if (operation.action === "template" && operation.structure) {
      const structure = structureById.get(operation.structure);
      return sum + (structure?.buildingSheet && structure.template ? context.buildingTemplateParts?.get(structure.buildingSheet)?.get(structure.template) ?? 20 : 20);
    }
    return sum;
  }, 0);
  if (roughParts > plan.constraints.maxParts) error("part-budget", `rough estimate ${roughParts} parts exceeds maxParts ${plan.constraints.maxParts}`);

  return {
    valid: !issues.some((issue) => issue.severity === "error"),
    digest: mapPlanDigest(plan),
    checkedAt: new Date().toISOString(),
    issues,
    estimates: { operations: stageOps.length, structures: plan.structures.length, roughParts },
  };
}

function validateSheetRefs(refs: SheetReference[], label: string, issues: PlanValidationIssue[]): void {
  const names = new Set<string>();
  for (const ref of refs) {
    if (!ref.name?.trim()) issues.push({ severity: "error", code: "invalid-sheet-ref", message: `${label} sheet reference needs a name` });
    if (names.has(ref.name)) issues.push({ severity: "error", code: "duplicate-sheet-ref", message: `${label} sheet "${ref.name}" is listed twice` });
    names.add(ref.name);
    const weight = ref.weight ?? 1;
    if (!Number.isFinite(weight) || weight <= 0) issues.push({ severity: "error", code: "invalid-sheet-weight", message: `${label} sheet "${ref.name}" weight must be > 0` });
  }
}

function uniqueIds(items: { id: string }[], label: string, issues: PlanValidationIssue[]): void {
  const seen = new Set<string>();
  for (const item of items) {
    if (!item.id?.trim()) issues.push({ severity: "error", code: `missing-${label}-id`, message: `${label} id cannot be empty` });
    else if (seen.has(item.id)) issues.push({ severity: "error", code: `duplicate-${label}-id`, message: `${label} id "${item.id}" is duplicated` });
    seen.add(item.id);
  }
}

function validBox(center: MapVec3, size: MapVec3): boolean {
  return Array.isArray(center) && center.length === 3 && center.every(Number.isFinite) && Array.isArray(size) && size.length === 3 && size.every((value) => Number.isFinite(value) && value > 0);
}

function containsBox(outer: { center: MapVec3; size: MapVec3 }, inner: { center: MapVec3; size: MapVec3 }): boolean {
  return [0, 1, 2].every((axis) => Math.abs(inner.center[axis] - outer.center[axis]) + inner.size[axis] / 2 <= outer.size[axis] / 2 + 1e-6);
}

function containsStructure(outer: { center: MapVec3; size: MapVec3 }, inner: PlannedStructure): boolean {
  return containsBox(outer, plannedStructureAabb(inner));
}

export function plannedStructureAabb(structure: PlannedStructure): { center: MapVec3; size: MapVec3 } {
  const [rx, ry, rz] = (structure.rotation ?? [0, 0, 0]).map((value) => (value * Math.PI) / 180);
  const sx = Math.sin(rx), cx = Math.cos(rx);
  const sy = Math.sin(ry), cy = Math.cos(ry);
  const sz = Math.sin(rz), cz = Math.cos(rz);
  const matrix = [
    [cy * cz, -cy * sz, sy],
    [cx * sz + sx * sy * cz, cx * cz - sx * sy * sz, -sx * cy],
    [sx * sz - cx * sy * cz, sx * cz + cx * sy * sz, cx * cy],
  ];
  const size = matrix.map((row) => row.reduce((sum, value, axis) => sum + Math.abs(value) * structure.size[axis], 0)) as MapVec3;
  return { center: [...structure.center] as MapVec3, size };
}

function operationFitsStructure(args: Record<string, unknown>, structure: PlannedStructure): boolean {
  const center = args.center;
  if (!Array.isArray(center) || center.length !== 3 || !center.every(Number.isFinite)) return false;
  const size = args.size;
  const half = Array.isArray(size) && size.length === 3 && size.every((value) => Number.isFinite(value) && value > 0)
    ? (size as number[]).map((value) => value / 2)
    : [0, 0, 0];
  const radians = -((structure.rotation?.[1] ?? 0) * Math.PI) / 180;
  const dx = center[0] - structure.center[0];
  const dz = center[2] - structure.center[2];
  const localX = dx * Math.cos(radians) - dz * Math.sin(radians);
  const localZ = dx * Math.sin(radians) + dz * Math.cos(radians);
  const projectedHalfX = Math.abs(Math.cos(radians)) * half[0] + Math.abs(Math.sin(radians)) * half[2];
  const projectedHalfZ = Math.abs(Math.sin(radians)) * half[0] + Math.abs(Math.cos(radians)) * half[2];
  return Math.abs(localX) + projectedHalfX <= structure.size[0] / 2 + 1e-6
    && Math.abs(center[1] - structure.center[1]) + half[1] <= structure.size[1] / 2 + 1e-6
    && Math.abs(localZ) + projectedHalfZ <= structure.size[2] / 2 + 1e-6;
}

function horizontalGap(a: PlannedStructure, b: PlannedStructure): number {
  const angleA = ((a.rotation?.[1] ?? 0) * Math.PI) / 180;
  const angleB = ((b.rotation?.[1] ?? 0) * Math.PI) / 180;
  const axes = [
    [Math.cos(angleA), Math.sin(angleA)], [-Math.sin(angleA), Math.cos(angleA)],
    [Math.cos(angleB), Math.sin(angleB)], [-Math.sin(angleB), Math.cos(angleB)],
  ];
  const delta = [b.center[0] - a.center[0], b.center[2] - a.center[2]];
  let greatestSeparation = Number.NEGATIVE_INFINITY;
  for (const axis of axes) {
    const centerDistance = Math.abs(delta[0] * axis[0] + delta[1] * axis[1]);
    const radiusA = projectedRadius(a, angleA, axis);
    const radiusB = projectedRadius(b, angleB, axis);
    greatestSeparation = Math.max(greatestSeparation, centerDistance - radiusA - radiusB);
  }
  return greatestSeparation;
}

function projectedRadius(structure: PlannedStructure, angle: number, axis: number[]): number {
  const localX = [Math.cos(angle), Math.sin(angle)];
  const localZ = [-Math.sin(angle), Math.cos(angle)];
  return Math.abs(axis[0] * localX[0] + axis[1] * localX[1]) * structure.size[0] / 2
    + Math.abs(axis[0] * localZ[0] + axis[1] * localZ[1]) * structure.size[2] / 2;
}

function dependencyCycle(stages: MapStage[]): string[] {
  const graph = new Map(stages.map((stage) => [stage.id, stage.dependsOn ?? []]));
  const visiting = new Set<string>();
  const visited = new Set<string>();
  const path: string[] = [];
  const visit = (id: string): boolean => {
    if (visiting.has(id)) {
      path.push(id);
      return true;
    }
    if (visited.has(id)) return false;
    visiting.add(id);
    for (const dependency of graph.get(id) ?? []) if (visit(dependency)) { path.push(id); return true; }
    visiting.delete(id);
    visited.add(id);
    return false;
  };
  for (const id of graph.keys()) if (visit(id)) return path.reverse();
  return [];
}

function estimateParts(args: Record<string, unknown>): number {
  const kind = String(args.kind ?? "");
  if (kind === "room") return 6 + (Array.isArray(args.doors) ? args.doors.length * 3 : 0) + (Array.isArray(args.windows) ? args.windows.length * 5 : 0);
  if (kind === "stairs") return Math.max(4, Number(args.steps) || 12);
  if (kind === "slab") return 1;
  if (kind === "prop" && Array.isArray(args.parts)) return args.parts.length;
  return 20;
}

function stableStringify(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  if (value && typeof value === "object") return `{${Object.entries(value as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b)).map(([key, item]) => `${JSON.stringify(key)}:${stableStringify(item)}`).join(",")}}`;
  return JSON.stringify(value);
}

const round = (value: number) => Math.round(value * 100) / 100;
