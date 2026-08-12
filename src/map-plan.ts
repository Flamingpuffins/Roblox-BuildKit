import { createHash } from "node:crypto";
import { z } from "zod";

/**
 * Version 2 makes the map contract explicit at the persistence boundary.  V1
 * plans are still readable (see parseMapPlan), but anything returned by the
 * parser or written by the map store is V2.
 */
export const MAP_PLAN_SCHEMA_VERSION = 2 as const;
export const MAP_PLAN_LEGACY_SCHEMA_VERSION = 1 as const;
export const MAP_EXECUTION_STATE_SCHEMA_VERSION = 2 as const;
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
  /** Optional semantic capacity used by a generic map manifest. */
  capacity?: number;
  /** Optional destination/landmark aliases for semantic manifests. */
  destination?: boolean;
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

export type VerificationEvidenceKind = "qa" | "fit" | "performance" | "route" | "clearance" | "visibility" | "legacy";

export interface StageEvidenceRequirement {
  kind: VerificationEvidenceKind | "capture" | "navigation";
  target?: string;
  min?: number;
}

/**
 * V1 plans commonly wrote the command/result pair as a free string.  Keep
 * accepting that input at the persistence boundary, but canonicalize the
 * aliases we can actually satisfy into the typed requirement union.  Unknown
 * strings intentionally remain strings so validation can report the dead
 * requirement instead of silently dropping it.
 */
function knownEvidenceRequirement(value: string): StageEvidenceRequirement | null {
  const normalized = value.trim().toLowerCase().replace(/[_-]+/g, " ").replace(/\s+/g, " ");
  if (!normalized) return null;
  if (/^(?:qa|rbx qa)(?: (?:clean|ok|pass|passed|success|successful))?$/.test(normalized)) return { kind: "qa" };
  if (/^(?:fit|fitcheck|rbx fit)(?: (?:clean|ok|pass|passed|success|successful|within bounds))?$/.test(normalized)) return { kind: "fit" };
  if (/^(?:performance|optimize|rbx optimize)(?: (?:clean|ok|pass|passed|success|successful|within budget))?$/.test(normalized)) return { kind: "performance" };
  if (/^(?:capture|rbx capture|screen capture|floor plan|rbx floor plan)(?: (?:capture )?(?:checked|clean|ok|pass|passed|success|successful))?$/.test(normalized)) return { kind: "capture" };
  if (/^(?:visibility|rbx cast)(?: (?:visible|hit|checked|clean|ok|pass|passed|success|successful))?$/.test(normalized)) return { kind: "visibility" };
  if (/^(?:route|navigation|navcheck|pathfinding|rbx navcheck)(?: (?:reachable|checked|clean|ok|pass|passed|success|successful))?$/.test(normalized)) return { kind: "navigation" };
  if (normalized === "clearance" || normalized === "protected clearance") return { kind: "clearance" };
  if (normalized === "legacy") return { kind: "legacy" };
  return null;
}

function migrateEvidenceRequirement(value: string | StageEvidenceRequirement): string | StageEvidenceRequirement {
  return typeof value === "string" ? (knownEvidenceRequirement(value) ?? value) : value;
}

function evidenceRequirementLabel(value: string | StageEvidenceRequirement): string {
  return typeof value === "string" ? value : `${value.kind}${value.target ? `:${value.target}` : ""}`;
}

export type EvidenceMetricValue = string | number | boolean | null | string[] | number[];
export type EvidenceMetrics = Record<string, EvidenceMetricValue | Record<string, unknown> | undefined>;

export interface EvidenceRecordBase {
  /** Stable caller- or BuildKit-generated identifier for this observation. */
  id: string;
  /** Digest of the exact V2 plan that was checked. */
  planDigest: string;
  stageId: string;
  /** Stable scene/model/route/destination identifier, never free-form-only evidence. */
  target: string;
  timestamp: string;
  passed: boolean;
  metrics: EvidenceMetrics;
}

export interface QaEvidence extends EvidenceRecordBase { kind: "qa"; metrics: EvidenceMetrics; }
export interface FitEvidence extends EvidenceRecordBase { kind: "fit"; metrics: EvidenceMetrics; }
export interface PerformanceEvidence extends EvidenceRecordBase { kind: "performance"; metrics: EvidenceMetrics; }
export interface RouteEvidence extends EvidenceRecordBase { kind: "route"; metrics: EvidenceMetrics; }
export interface ClearanceEvidence extends EvidenceRecordBase { kind: "clearance"; metrics: EvidenceMetrics; }
export interface VisibilityEvidence extends EvidenceRecordBase { kind: "visibility"; metrics: EvidenceMetrics; }
export interface LegacyEvidence extends EvidenceRecordBase {
  kind: "legacy";
  /** Original V1 affirmative/free-text evidence, retained for audit only. */
  metrics: EvidenceMetrics & { sourceSchema?: number; originalEvidence?: string };
}

export type VerificationEvidence =
  | QaEvidence
  | FitEvidence
  | PerformanceEvidence
  | RouteEvidence
  | ClearanceEvidence
  | VisibilityEvidence
  | LegacyEvidence;

export interface SemanticRoleRequirement {
  required?: number;
  count?: number;
  min?: number;
  capacity?: number;
  minCapacity?: number;
}

export type SemanticRoleRule = number | SemanticRoleRequirement;

export interface SemanticDestinationRequirement {
  id?: string;
  target?: string;
  structure?: string;
  role?: string;
  required?: boolean;
  count?: number;
  requiredCaptures?: string[];
}

export interface SemanticRouteRequirement {
  id?: string;
  from?: string;
  to?: string;
  required?: boolean;
  maxJumps?: number;
  zeroJump?: boolean;
  requiredCaptures?: string[];
}

/**
 * Deliberately generic gameplay semantics.  Retail/game-specific concepts
 * belong in a caller's manifest, not in the BuildKit map schema.
 */
export interface MapSemanticManifest {
  roles?: Record<string, SemanticRoleRule> | Array<{ role: string } & SemanticRoleRequirement>;
  requiredRoles?: Record<string, SemanticRoleRule> | Array<{ role: string } & SemanticRoleRequirement>;
  roleRequirements?: Record<string, SemanticRoleRule> | Array<{ role: string } & SemanticRoleRequirement>;
  requiredRoleCounts?: Record<string, number>;
  counts?: Record<string, number | SemanticRoleRequirement>;
  requiredCounts?: Record<string, number | SemanticRoleRequirement>;
  capacities?: Record<string, number | SemanticRoleRequirement>;
  requiredCapacities?: Record<string, number | SemanticRoleRequirement>;
  destinations?: Array<string | SemanticDestinationRequirement> | Record<string, SemanticDestinationRequirement | number>;
  requiredDestinations?: Array<string | SemanticDestinationRequirement> | Record<string, SemanticDestinationRequirement | number>;
  routes?: Array<SemanticRouteRequirement | string> | Record<string, SemanticRouteRequirement | number>;
  requiredRoutes?: Array<SemanticRouteRequirement | string> | Record<string, SemanticRouteRequirement | number>;
  requiredCaptures?: string[];
  required?: {
    roles?: Record<string, SemanticRoleRule> | Array<{ role: string } & SemanticRoleRequirement>;
    counts?: Record<string, number>;
    capacities?: Record<string, number>;
    destinations?: Array<string | SemanticDestinationRequirement> | Record<string, SemanticDestinationRequirement | number>;
    routes?: Array<SemanticRouteRequirement | string> | Record<string, SemanticRouteRequirement | number>;
    captures?: string[];
  };
  [key: string]: unknown;
}

export interface ProtectedCirculationVolume {
  id: string;
  center: MapVec3;
  size: MapVec3;
  /** Extra padding around the declared volume, in studs. */
  clearance?: number;
  required?: boolean;
  route?: string;
}

export interface ProtectedCirculationRoute {
  id: string;
  from?: string | MapVec3;
  to?: string | MapVec3;
  points?: MapVec3[];
  width?: number;
  minClearance?: number;
  required?: boolean;
  volume?: string;
}

export interface ProtectedCirculationPlan {
  volumes?: ProtectedCirculationVolume[];
  routes?: ProtectedCirculationRoute[];
  minClearance?: number;
}

export interface NavigationProxyResult {
  id?: string;
  routeId?: string;
  source?: string | MapVec3;
  destination?: string | MapVec3;
  /** Aliases matching the Roblox navcheck wire result. */
  from?: string | MapVec3;
  to?: string | MapVec3;
  reachable?: boolean;
  status?: string;
  pathLength?: number;
  waypointCount?: number;
  jumpCount?: number;
  jumps?: number;
  maxJumps?: number;
  zeroJump?: boolean;
  captureRefs?: string[];
  captureRef?: string;
}

export interface VisibilityProxyResult {
  id?: string;
  target: string;
  visible?: boolean;
  raycastHit?: boolean;
  /** Aliases matching rbx_cast's { hit, part, distance } result. */
  hit?: boolean;
  part?: string;
  raycastDistance?: number;
  distance?: number;
  captureRefs?: string[];
  captureRef?: string;
}

export interface ProtectedClearanceResult {
  id?: string;
  target: string;
  clear: boolean;
  intersects?: boolean;
  intersections?: number;
  minimumDistance?: number;
  requiredDistance?: number;
  captureRefs?: string[];
}

export interface MapStage {
  id: string;
  kind: MapStageKind;
  description: string;
  dependsOn?: string[];
  operations: MapOperation[];
  requiredEvidence?: Array<string | StageEvidenceRequirement>;
}

export interface MapPlan {
  schema: 2;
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
  /** Optional generic semantic requirements for candidate/staged plans. */
  manifest?: MapSemanticManifest;
  /** Alias accepted for callers that prefer an explicit semantic name. */
  semanticManifest?: MapSemanticManifest;
  protectedCirculation?: ProtectedCirculationPlan;
  constraints: {
    maxParts: number;
    maxOperationsPerStage: number;
    minBuildingSpacing: number;
    requireStageVerification: boolean;
    requireConnectedZones: boolean;
    /** Route-level navigation policy; manifests may override these per route. */
    requireZeroJump?: boolean;
    maxRouteJumps?: number;
    requiredCaptureRefs?: string[];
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
  /** Either alias is accepted; plan.manifest/semanticManifest is used otherwise. */
  manifest?: MapSemanticManifest;
  semanticManifest?: MapSemanticManifest;
  /** Optional post-build candidate facts for semantic validation. */
  candidate?: {
    structures?: PlannedStructure[];
    connections?: ZoneConnection[];
    destinations?: string[];
    routes?: string[];
  };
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

export type MapPlanInput = Omit<MapPlan, "schema" | "created" | "constraints" | "connections"> & {
  schema?: number;
  created?: string;
  connections?: ZoneConnection[];
  constraints?: Partial<MapPlan["constraints"]>;
};

export function normalizeMapPlan(input: MapPlanInput): MapPlan {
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
  requireZeroJump: z.boolean().optional(), maxRouteJumps: z.number().int().nonnegative().optional(),
  requiredCaptureRefs: z.array(z.string().min(1)).optional(),
}).strict();

const evidenceKindSchema = z.enum(["qa", "fit", "performance", "route", "clearance", "visibility", "legacy"]);
const evidenceRequirementSchema = z.union([
  z.string().min(1),
  z.object({ kind: z.enum(["qa", "fit", "performance", "route", "clearance", "visibility", "legacy", "capture", "navigation"]), target: z.string().min(1).optional(), min: z.number().int().positive().optional() }).strict(),
]);
const evidenceRecordPersistenceSchema = z.object({
  id: z.string().min(1), planDigest: z.string().min(1), stageId: z.string().min(1), target: z.string().min(1),
  timestamp: z.string().min(1), passed: z.boolean(), kind: evidenceKindSchema, metrics: z.record(z.unknown()),
}).strict();
export const VERIFICATION_EVIDENCE_PERSISTENCE_SCHEMA = evidenceRecordPersistenceSchema;
const semanticRoleRequirementSchema = z.union([
  z.number().int().nonnegative(),
  z.object({ required: z.number().int().nonnegative().optional(), count: z.number().int().nonnegative().optional(), min: z.number().int().nonnegative().optional(), capacity: persistenceFinite.nonnegative().optional(), minCapacity: persistenceFinite.nonnegative().optional() }).passthrough(),
]);
const semanticDestinationSchema = z.union([
  z.string().min(1),
  z.object({ id: z.string().min(1).optional(), target: z.string().min(1).optional(), structure: z.string().min(1).optional(), role: z.string().min(1).optional(), required: z.boolean().optional(), count: z.number().int().nonnegative().optional(), requiredCaptures: z.array(z.string().min(1)).optional() }).passthrough(),
]);
const semanticRouteSchema = z.union([
  z.string().min(1),
  z.object({ id: z.string().min(1).optional(), from: z.string().min(1).optional(), to: z.string().min(1).optional(), required: z.boolean().optional(), maxJumps: z.number().int().nonnegative().optional(), zeroJump: z.boolean().optional(), requiredCaptures: z.array(z.string().min(1)).optional() }).passthrough(),
]);
const semanticManifestSchema = z.object({
  roles: z.union([z.record(semanticRoleRequirementSchema), z.array(z.object({ role: z.string().min(1), required: z.number().int().nonnegative().optional(), count: z.number().int().nonnegative().optional(), min: z.number().int().nonnegative().optional(), capacity: persistenceFinite.nonnegative().optional(), minCapacity: persistenceFinite.nonnegative().optional() }).passthrough())]).optional(),
  requiredRoles: z.union([z.record(semanticRoleRequirementSchema), z.array(z.object({ role: z.string().min(1), required: z.number().int().nonnegative().optional(), count: z.number().int().nonnegative().optional(), min: z.number().int().nonnegative().optional(), capacity: persistenceFinite.nonnegative().optional(), minCapacity: persistenceFinite.nonnegative().optional() }).passthrough())]).optional(),
  roleRequirements: z.union([z.record(semanticRoleRequirementSchema), z.array(z.object({ role: z.string().min(1), required: z.number().int().nonnegative().optional(), count: z.number().int().nonnegative().optional(), min: z.number().int().nonnegative().optional(), capacity: persistenceFinite.nonnegative().optional(), minCapacity: persistenceFinite.nonnegative().optional() }).passthrough())]).optional(),
  requiredRoleCounts: z.record(z.number().int().nonnegative()).optional(),
  counts: z.record(z.union([z.number().int().nonnegative(), semanticRoleRequirementSchema])).optional(), requiredCounts: z.record(z.union([z.number().int().nonnegative(), semanticRoleRequirementSchema])).optional(),
  capacities: z.record(z.union([persistenceFinite.nonnegative(), semanticRoleRequirementSchema])).optional(), requiredCapacities: z.record(z.union([persistenceFinite.nonnegative(), semanticRoleRequirementSchema])).optional(),
  destinations: z.union([z.array(semanticDestinationSchema), z.record(z.union([semanticDestinationSchema, z.number().int().nonnegative()]))]).optional(),
  requiredDestinations: z.union([z.array(semanticDestinationSchema), z.record(z.union([semanticDestinationSchema, z.number().int().nonnegative()]))]).optional(),
  routes: z.union([z.array(semanticRouteSchema), z.record(z.union([semanticRouteSchema, z.number().int().nonnegative()]))]).optional(),
  requiredRoutes: z.union([z.array(semanticRouteSchema), z.record(z.union([semanticRouteSchema, z.number().int().nonnegative()]))]).optional(),
  requiredCaptures: z.array(z.string().min(1)).optional(),
  required: z.object({
    roles: z.union([z.record(semanticRoleRequirementSchema), z.array(semanticRoleRequirementSchema.and(z.object({ role: z.string().min(1) }))) ]).optional(), counts: z.record(z.union([z.number().int().nonnegative(), semanticRoleRequirementSchema])).optional(),
    capacities: z.record(z.union([persistenceFinite.nonnegative(), semanticRoleRequirementSchema])).optional(), destinations: z.union([z.array(semanticDestinationSchema), z.record(z.union([semanticDestinationSchema, z.number().int().nonnegative()]))]).optional(),
    routes: z.union([z.array(semanticRouteSchema), z.record(z.union([semanticRouteSchema, z.number().int().nonnegative()]))]).optional(),
    captures: z.array(z.string().min(1)).optional(),
  }).passthrough().optional(),
}).passthrough();
const pointOrIdSchema = z.union([persistenceVec3, z.string().min(1)]);
const protectedVolumeSchema = z.object({ id: z.string().min(1), center: persistenceVec3, size: persistencePositiveVec3, clearance: persistenceFinite.nonnegative().optional(), required: z.boolean().optional(), route: z.string().min(1).optional() }).strict();
const protectedRouteSchema = z.object({ id: z.string().min(1), from: pointOrIdSchema.optional(), to: pointOrIdSchema.optional(), points: z.array(persistenceVec3).min(2).optional(), width: persistenceFinite.positive().optional(), minClearance: persistenceFinite.nonnegative().optional(), required: z.boolean().optional(), volume: z.string().min(1).optional() }).strict();
const protectedCirculationSchema = z.object({ volumes: z.array(protectedVolumeSchema).optional(), routes: z.array(protectedRouteSchema).optional(), minClearance: persistenceFinite.nonnegative().optional() }).strict();

// Keep the V1 reader intentionally narrow.  Unknown V1 fields were never part
// of the persisted contract and accepting them here would make migrations
// silently lossy.
export const MAP_PLAN_V1_PERSISTENCE_SCHEMA = z.object({
  schema: z.literal(MAP_PLAN_LEGACY_SCHEMA_VERSION), name: z.string().min(1), created: z.string().min(1), intent: z.string(),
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
  constraints: z.object({
    maxParts: z.number().int().positive(), maxOperationsPerStage: z.number().int().positive(),
    minBuildingSpacing: persistenceFinite.nonnegative(), requireStageVerification: z.boolean(), requireConnectedZones: z.boolean().optional(),
  }).strict(),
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
    landmark: z.boolean().optional(), allowOverlap: z.boolean().optional(), capacity: persistenceFinite.nonnegative().optional(), destination: z.boolean().optional(), notes: z.string().optional(),
  }).strict()),
  stages: z.array(z.object({
    id: z.string().min(1), kind: z.enum(["site", "shell", "detail", "circulation", "interior", "dressing", "qa"]),
    description: z.string(), dependsOn: z.array(z.string().min(1)).optional(),
    operations: z.array(z.object({
      id: z.string().min(1), action: z.enum(["build", "edit", "template"]), args: z.record(z.unknown()),
      structure: z.string().min(1).optional(), styleSheets: z.array(sheetReferenceSchema).optional(),
    }).strict()), requiredEvidence: z.array(evidenceRequirementSchema).optional(),
  }).strict()),
  manifest: semanticManifestSchema.optional(), semanticManifest: semanticManifestSchema.optional(),
  protectedCirculation: protectedCirculationSchema.optional(),
  constraints: mapConstraintsSchema.partial({ requireConnectedZones: true, requireZeroJump: true, maxRouteJumps: true, requiredCaptureRefs: true }),
}).strict();

function mapPlanParseError(error: z.ZodError): Error {
  const details = error.issues.slice(0, 4).map((issue) => `${issue.path.join(".") || "value"}: ${issue.message}`).join("; ");
  return new Error(`map plan: malformed (${details})`);
}

export function parseMapPlan(value: unknown): MapPlan {
  if (!value || typeof value !== "object") throw new Error("map plan: not an object");
  const plan = value as Record<string, unknown>;
  if (plan.schema === MAP_PLAN_LEGACY_SCHEMA_VERSION) {
    const parsedLegacy = MAP_PLAN_V1_PERSISTENCE_SCHEMA.safeParse(value);
    if (!parsedLegacy.success) throw mapPlanParseError(parsedLegacy.error);
    const legacyWithoutConnections = parsedLegacy.data.connections === undefined;
    const constraints = { ...parsedLegacy.data.constraints } as Partial<MapPlan["constraints"]>;
    // V1 plans without a connections field could not have authored a
    // connectivity constraint.  Preserve that meaning during migration.
    if (legacyWithoutConnections && constraints.requireConnectedZones === undefined) constraints.requireConnectedZones = false;
    return normalizeMapPlan({
      ...(parsedLegacy.data as unknown as MapPlanInput),
      schema: MAP_PLAN_SCHEMA_VERSION,
      connections: legacyWithoutConnections ? [] : parsedLegacy.data.connections as ZoneConnection[],
      stages: parsedLegacy.data.stages.map((stage) => ({
        ...stage,
        requiredEvidence: stage.requiredEvidence?.map((requirement) => migrateEvidenceRequirement(requirement)),
      })),
      constraints,
    });
  }
  if (plan.schema !== MAP_PLAN_SCHEMA_VERSION) throw new Error(`map plan schema v${String(plan.schema)} is not supported (this BuildKit reads v${MAP_PLAN_SCHEMA_VERSION} (V1 is readable for migration))`);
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

/** Explicit name for integrations that want to document a read migration. */
export const migrateMapPlan = parseMapPlan;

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

  const semanticManifest = context.semanticManifest ?? context.manifest ?? plan.semanticManifest ?? plan.manifest;
  if (semanticManifest) {
    issues.push(...validateSemanticManifest(plan, semanticManifest, context.candidate));
  } else {
    // An absent manifest is intentionally non-blocking.  Keeping a warning in
    // the persisted validation makes the omission visible to callers without
    // pretending a generic contract was checked.
    warning("semantic-manifest-absent", "no semantic manifest supplied; role/count/capacity/destination/route checks were skipped");
  }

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
    if (structure.capacity !== undefined && (!Number.isFinite(structure.capacity) || structure.capacity < 0)) error("invalid-structure-capacity", `structure "${structure.id}" capacity must be >= 0`);
    if (structure.buildingSheet) {
      const sheetTemplates = context.availableBuildingSheets?.get(structure.buildingSheet);
      if (context.availableBuildingSheets && !sheetTemplates) error("unknown-structure-sheet", `structure "${structure.id}" references missing building sheet "${structure.buildingSheet}"`);
      else if (structure.template && sheetTemplates && !sheetTemplates.has(structure.template)) error("unknown-template", `structure "${structure.id}" references missing template "${structure.template}" in "${structure.buildingSheet}"`);
    }
  }

  validateProtectedCirculation(plan, issues);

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
    for (const requirement of stage.requiredEvidence ?? []) {
      if (typeof requirement === "string" && !knownEvidenceRequirement(requirement)) {
        error("unknown-evidence-requirement", `stage "${stage.id}" requires unknown or unsatisfiable evidence string "${requirement}"; use a known alias (qa, fit, performance, route/navigation, clearance, visibility, or capture) or a structured requirement`, [stage.id, requirement]);
      }
    }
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

/** Validate a generic semantic manifest against a macro plan (or candidate facts). */
export function validateSemanticManifest(
  plan: MapPlan,
  manifest: MapSemanticManifest,
  candidate: MapPlanValidationContext["candidate"] = {},
): PlanValidationIssue[] {
  const issues: PlanValidationIssue[] = [];
  const error = (code: string, message: string, evidence?: string[]) => issues.push({ severity: "error", code, message, evidence });
  const structures = candidate.structures ?? plan.structures;
  const connections = candidate.connections ?? plan.connections;
  const roles = new Map<string, PlannedStructure[]>();
  for (const structure of structures) {
    const bucket = roles.get(structure.role) ?? [];
    bucket.push(structure);
    roles.set(structure.role, bucket);
  }

  const required = manifest.required ?? {};
  const roleRules = [
    ...semanticRoleEntries(manifest.roles), ...semanticRoleEntries(manifest.requiredRoles), ...semanticRoleEntries(manifest.roleRequirements),
    ...Object.entries(manifest.requiredRoleCounts ?? {}).map(([role, count]) => [role, count] as [string, SemanticRoleRule]),
    ...semanticRoleEntries(required.roles),
  ];
  for (const [role, rawRule] of roleRules) {
    const rule = semanticRoleRule(rawRule);
    const found = roles.get(role)?.length ?? 0;
    if (found < rule.count) error("manifest-role-count", `semantic manifest requires ${rule.count} structure(s) with role "${role}"; found ${found}`, [role]);
    if (rule.capacity !== undefined) {
      const capacity = (roles.get(role) ?? []).reduce((sum, structure) => sum + structureCapacity(plan, structure), 0);
      if (capacity < rule.capacity) error("manifest-role-capacity", `semantic manifest requires capacity ${rule.capacity} for role "${role}"; found ${capacity}`, [role]);
    }
  }

  const countRules = { ...(manifest.counts ?? {}), ...(manifest.requiredCounts ?? {}), ...(required.counts ?? {}) };
  for (const [label, minimum] of Object.entries(countRules)) {
    const actual = semanticCount(label, structures, connections, candidate.destinations, candidate.routes);
    const requiredCount = typeof minimum === "number" ? minimum : (minimum.required ?? minimum.count ?? minimum.min ?? 0);
    if (actual < requiredCount) error("manifest-required-count", `semantic manifest requires at least ${requiredCount} ${label}; found ${actual}`, [label]);
  }

  const capacityRules = { ...(manifest.capacities ?? {}), ...(manifest.requiredCapacities ?? {}), ...(required.capacities ?? {}) };
  for (const [target, minimum] of Object.entries(capacityRules)) {
    const matching = structures.filter((structure) => structure.id === target || structure.role === target);
    const actual = matching.reduce((sum, structure) => sum + structureCapacity(plan, structure), 0);
    const requiredCapacity = typeof minimum === "number" ? minimum : (minimum.capacity ?? minimum.minCapacity ?? 0);
    if (actual < requiredCapacity) error("manifest-required-capacity", `semantic manifest requires capacity ${requiredCapacity} for "${target}"; found ${actual}`, [target]);
  }

  const destinationRequirements = [
    ...semanticDestinationEntries(manifest.destinations),
    ...semanticDestinationEntries(manifest.requiredDestinations),
    ...semanticDestinationEntries(required.destinations),
  ];
  for (const requirement of destinationRequirements) {
    if (requirement.required === false) continue;
    const requested = requirement.id ?? requirement.target ?? requirement.structure;
    const matches = requested
      ? structures.filter((structure) => structure.id === requested || structure.role === requested || (structure.destination === true && structure.id === requested))
      : requirement.role ? (roles.get(requirement.role) ?? []) : [];
    const minimum = requirement.count ?? 1;
    if (matches.length < minimum) error("manifest-missing-destination", `semantic manifest destination ${requested ?? requirement.role ?? "<unnamed>"} requires ${minimum}; found ${matches.length}`, [requested ?? requirement.role ?? "destination"]);
  }

  const routeRequirements = [
    ...semanticRouteEntries(manifest.routes),
    ...semanticRouteEntries(manifest.requiredRoutes),
    ...semanticRouteEntries(required.routes),
  ];
  const protectedRoutes = plan.protectedCirculation?.routes ?? [];
  for (const requirement of routeRequirements) {
    if (requirement.required === false) continue;
    const route = connections.find((connection) => {
      if (requirement.id && connection.id === requirement.id) return true;
      if (!requirement.from || !requirement.to) return false;
      const forward = connection.from === requirement.from && connection.to === requirement.to;
      const reverse = connection.bidirectional !== false && connection.from === requirement.to && connection.to === requirement.from;
      return forward || reverse;
    }) ?? protectedRoutes.find((candidateRoute) => {
      if (requirement.id && candidateRoute.id === requirement.id) return true;
      if (!requirement.from || !requirement.to) return false;
      return candidateRoute.from === requirement.from && candidateRoute.to === requirement.to;
    });
    if (!route) error("manifest-missing-route", `semantic manifest route ${requirement.id ?? `${requirement.from ?? "?"}->${requirement.to ?? "?"}`} is not present`, [requirement.id ?? requirement.from ?? "route"]);
  }
  return issues;
}

function semanticRoleRule(raw: SemanticRoleRule): { count: number; capacity?: number } {
  if (typeof raw === "number") return { count: raw };
  return { count: raw.required ?? raw.count ?? raw.min ?? 0, capacity: raw.capacity ?? raw.minCapacity };
}

function semanticRoleEntries(raw: MapSemanticManifest["roles"] | undefined): Array<[string, SemanticRoleRule]> {
  if (!raw) return [];
  if (Array.isArray(raw)) return raw.map((item) => [item.role, item] as [string, SemanticRoleRule]);
  return Object.entries(raw);
}

function semanticCount(label: string, structures: PlannedStructure[], connections: ZoneConnection[], destinations?: string[], routes?: string[]): number {
  if (label === "structures" || label === "buildings") return structures.length;
  if (label === "connections" || label === "routes") return label === "routes" ? (routes?.length ?? connections.length) : connections.length;
  if (label === "zones") return new Set(structures.map((structure) => structure.zone)).size;
  if (label === "destinations") return destinations?.length ?? structures.filter((structure) => structure.destination === true || structure.landmark === true).length;
  return structures.filter((structure) => structure.role === label).length;
}

function structureCapacity(plan: MapPlan, structure: PlannedStructure): number {
  if (structure.capacity !== undefined) return structure.capacity;
  for (const stage of plan.stages) {
    for (const operation of stage.operations) {
      if (operation.structure !== structure.id) continue;
      for (const key of ["capacity", "maxCapacity", "seats", "slots"]) {
        const value = operation.args[key];
        if (typeof value === "number" && Number.isFinite(value) && value >= 0) return value;
      }
    }
  }
  return 0;
}

function semanticDestinationEntries(raw: MapSemanticManifest["destinations"] | undefined): SemanticDestinationRequirement[] {
  if (!raw) return [];
  if (Array.isArray(raw)) return raw.map((item) => typeof item === "string" ? { id: item } : item);
  return Object.entries(raw).map(([id, item]) => typeof item === "number" ? { id, count: item } : { id, ...item });
}

function semanticRouteEntries(raw: MapSemanticManifest["routes"] | undefined): SemanticRouteRequirement[] {
  if (!raw) return [];
  if (Array.isArray(raw)) return raw.map((item) => typeof item === "string" ? { id: item } : item);
  return Object.entries(raw).map(([id, item]) => typeof item === "number" ? { id } : { id, ...item });
}

function validateProtectedCirculation(plan: MapPlan, issues: PlanValidationIssue[]): void {
  const circulation = plan.protectedCirculation;
  if (!circulation) return;
  const error = (code: string, message: string, evidence?: string[]) => issues.push({ severity: "error", code, message, evidence });
  const volumes = circulation.volumes ?? [];
  const routes = circulation.routes ?? [];
  uniqueIds(volumes, "protected-volume", issues);
  uniqueIds(routes, "protected-route", issues);
  const volumeById = new Map(volumes.map((volume) => [volume.id, volume]));
  for (const volume of volumes) {
    if (!validBox(volume.center, volume.size)) error("invalid-protected-volume", `protected circulation volume "${volume.id}" has invalid center/size`);
    else if (!containsBox(plan.site, volume)) error("protected-volume-outside-site", `protected circulation volume "${volume.id}" extends outside the site`);
    if (volume.clearance !== undefined && (!Number.isFinite(volume.clearance) || volume.clearance < 0)) error("invalid-protected-clearance", `protected volume "${volume.id}" clearance must be >= 0`);
    if (volume.route && !routes.some((route) => route.id === volume.route)) error("unknown-protected-route", `protected volume "${volume.id}" references missing route "${volume.route}"`);
  }
  for (const route of routes) {
    if (route.width !== undefined && (!Number.isFinite(route.width) || route.width <= 0)) error("invalid-protected-route-width", `protected route "${route.id}" width must be > 0`);
    if (route.minClearance !== undefined && (!Number.isFinite(route.minClearance) || route.minClearance < 0)) error("invalid-protected-clearance", `protected route "${route.id}" minClearance must be >= 0`);
    if (route.volume && !volumeById.has(route.volume)) error("unknown-protected-volume", `protected route "${route.id}" references missing volume "${route.volume}"`);
    if (route.points && route.points.some((point) => !point.every(Number.isFinite))) error("invalid-protected-route-points", `protected route "${route.id}" has non-finite points`);
  }
  for (const volume of volumes) {
    const padding = volume.clearance ?? circulation.minClearance ?? 0;
    const padded = { center: volume.center, size: volume.size.map((value) => value + padding * 2) as MapVec3 };
    for (const structure of plan.structures) {
      if (structure.allowOverlap) continue;
      const structureBox = plannedStructureAabb(structure);
      if (aabbIntersects(padded, structureBox)) {
        error("protected-circulation-intersection", `structure "${structure.id}" intersects protected circulation volume "${volume.id}"`, [volume.id, structure.id]);
      }
    }
  }
}

function aabbIntersects(a: { center: MapVec3; size: MapVec3 }, b: { center: MapVec3; size: MapVec3 }): boolean {
  return [0, 1, 2].every((axis) => Math.abs(a.center[axis] - b.center[axis]) < (a.size[axis] + b.size[axis]) / 2 - 1e-6);
}

export interface StageEvidenceValidationOptions {
  /** Only migrated, already-verified stages may opt into legacy records. */
  allowLegacy?: boolean;
  requireManifestNavigation?: boolean;
  now?: Date;
}

export interface StageEvidenceValidation {
  valid: boolean;
  planDigest: string;
  stageId: string;
  evidence: VerificationEvidence[];
  issues: PlanValidationIssue[];
}

export interface ProxyValidation {
  valid: boolean;
  issues: PlanValidationIssue[];
}

/** Deterministically derive an evidence id from its immutable observation fields. */
export function stableEvidenceId(input: Omit<EvidenceRecordBase, "id">): string {
  const clean = { ...input };
  return `ev-${createHash("sha256").update(stableStringify(clean)).digest("hex").slice(0, 32)}`;
}

export const evidenceId = stableEvidenceId;

export function createEvidenceRecord(input: Omit<EvidenceRecordBase, "id"> & { id?: string; kind: VerificationEvidenceKind }): VerificationEvidence {
  const record = { ...input } as Omit<EvidenceRecordBase, "id"> & { kind: VerificationEvidenceKind };
  return { ...record, id: input.id ?? stableEvidenceId(record) } as VerificationEvidence;
}

export function parseVerificationEvidence(value: unknown): VerificationEvidence {
  const parsed = evidenceRecordPersistenceSchema.safeParse(value);
  if (!parsed.success) throw mapPlanParseError(parsed.error);
  return parsed.data as VerificationEvidence;
}

/** Convert a V1 string (or a missing V1 record) to auditable legacy evidence. */
export function migrateLegacyEvidence(
  planDigest: string,
  stageId: string,
  originalEvidence?: string,
  timestamp = "1970-01-01T00:00:00.000Z",
): LegacyEvidence {
  const metrics: LegacyEvidence["metrics"] = { sourceSchema: MAP_PLAN_LEGACY_SCHEMA_VERSION };
  if (originalEvidence !== undefined) metrics.originalEvidence = originalEvidence;
  return createEvidenceRecord({
    kind: "legacy", planDigest, stageId, target: stageId, timestamp, passed: true, metrics,
  }) as LegacyEvidence;
}

/**
 * Validate typed evidence for one stage.  This is the gate used by execution
 * integrations; it deliberately does not accept affirmative/free-text strings.
 */
export function validateStageEvidence(
  plan: MapPlan,
  stageId: string,
  evidence: unknown,
  options: StageEvidenceValidationOptions = {},
): StageEvidenceValidation {
  const digest = mapPlanDigest(plan);
  const issues: PlanValidationIssue[] = [];
  const stage = plan.stages.find((candidate) => candidate.id === stageId);
  const error = (code: string, message: string, details?: string[]) => issues.push({ severity: "error", code, message, evidence: details });
  if (!stage) {
    error("unknown-stage", `cannot verify missing stage "${stageId}"`);
    return { valid: false, planDigest: digest, stageId, evidence: [], issues };
  }
  if (!Array.isArray(evidence) || evidence.length === 0) {
    error("missing-structured-evidence", `stage "${stageId}" requires one or more typed evidence records`);
    return { valid: false, planDigest: digest, stageId, evidence: [], issues };
  }
  const parsedEvidence: VerificationEvidence[] = [];
  for (const item of evidence) {
    if (typeof item === "string") {
      error("unstructured-evidence", `stage "${stageId}" received free-text evidence; submit typed evidence records`);
      continue;
    }
    if (!item || typeof item !== "object" || typeof (item as Record<string, unknown>).target !== "string" || !(item as Record<string, unknown>).target) {
      error("missing-evidence-target", `stage "${stageId}" evidence must identify a non-empty target`);
      continue;
    }
    const parsed = evidenceRecordPersistenceSchema.safeParse(item);
    if (!parsed.success) {
      error("malformed-evidence", mapPlanParseError(parsed.error).message);
      continue;
    }
    const record = parsed.data as VerificationEvidence;
    parsedEvidence.push(record);
    if (record.planDigest !== digest) error("stale-plan-digest", `evidence "${record.id}" belongs to a different plan digest`, [record.id, record.planDigest, digest]);
    if (record.stageId !== stageId) error("wrong-stage-evidence", `evidence "${record.id}" belongs to stage "${record.stageId}", not "${stageId}"`, [record.id, record.stageId]);
    if (!record.target.trim()) error("missing-evidence-target", `evidence "${record.id}" must identify a target`, [record.id]);
    if (!record.timestamp.trim() || !Number.isFinite(Date.parse(record.timestamp))) error("invalid-evidence-timestamp", `evidence "${record.id}" has an invalid timestamp`, [record.id]);
    if (!Object.keys(record.metrics).length) error("missing-evidence-metrics", `evidence "${record.id}" must include metrics for kind "${record.kind}"`, [record.id]);
    if (record.kind === "legacy") {
      if (!options.allowLegacy) error("legacy-evidence-not-allowed", `legacy evidence "${record.id}" cannot verify a pending stage`, [record.id]);
    } else if (!record.passed) {
      error("failed-evidence", `evidence "${record.id}" reports a failed ${record.kind} check`, [record.id]);
    } else if (!hasKindRelevantMetric(record)) {
      error("missing-kind-metric", `evidence "${record.id}" is missing a kind-relevant metric for "${record.kind}"`, [record.id]);
    } else if (!evidenceMetricsPass(record, plan)) {
      error(`failed-${record.kind}-evidence`, `evidence "${record.id}" reports failed ${record.kind} metrics`, [record.id]);
    }
  }

  const currentEvidence = parsedEvidence.filter((record) => record.kind !== "legacy");
  const legacyEvidence = parsedEvidence.filter((record) => record.kind === "legacy");
  if (legacyEvidence.length && currentEvidence.length) error("mixed-legacy-evidence", `stage "${stageId}" cannot mix legacy and current evidence during verification`);
  const legacyOnly = legacyEvidence.length > 0 && currentEvidence.length === 0;
  if (!(legacyOnly && options.allowLegacy)) {
    for (const requirement of stage.requiredEvidence ?? []) {
      const matches = currentEvidence.filter((record) => evidenceMatchesRequirement(record, requirement));
      const min = typeof requirement === "object" && requirement.min !== undefined ? requirement.min : 1;
      if (matches.length < min) {
        const label = evidenceRequirementLabel(requirement);
        error("missing-required-evidence", `stage "${stageId}" is missing required ${label} evidence`, [label]);
      }
    }
    const requiredCaptures = requiredCaptureRefs(plan, stage);
    for (const capture of requiredCaptures) {
      if (!currentEvidence.some((record) => captureRefs(record).includes(capture))) error("missing-capture-reference", `stage "${stageId}" is missing required capture reference "${capture}"`, [capture]);
    }
    if (options.requireManifestNavigation || stage.kind === "circulation" || stage.kind === "qa") {
      const manifest = plan.manifest ?? plan.semanticManifest;
      for (const route of semanticRouteEntries(manifest?.routes).concat(semanticRouteEntries(manifest?.requiredRoutes), semanticRouteEntries(manifest?.required?.routes))) {
        if (route.required === false) continue;
        const target = route.id ?? `${route.from ?? "?"}->${route.to ?? "?"}`;
        const routeEvidence = currentEvidence.find((record) => record.kind === "route" && (record.target === target || record.target === route.id || record.target === `${route.from ?? "?"}->${route.to ?? "?"}`));
        if (!routeEvidence) error("missing-route-evidence", `stage "${stageId}" is missing route evidence for "${target}"`, [target]);
        else if (!navigationMetricsPass(routeEvidence, route, plan)) error("failed-route-evidence", `route evidence for "${target}" does not satisfy navigation constraints`, [target]);
      }
      for (const destination of semanticDestinationEntries(manifest?.destinations).concat(semanticDestinationEntries(manifest?.requiredDestinations), semanticDestinationEntries(manifest?.required?.destinations))) {
        if (destination.required === false) continue;
        const target = destination.id ?? destination.target ?? destination.structure ?? destination.role;
        if (!target) continue;
        const visibilityEvidence = currentEvidence.find((record) => record.kind === "visibility" && record.target === target);
        if (!visibilityEvidence) error("missing-visibility-evidence", `stage "${stageId}" is missing visibility evidence for destination "${target}"`, [target]);
        else if (!raycastVisibilityMetricsPass(visibilityEvidence, plan)) error("failed-visibility-evidence", `visibility evidence for destination "${target}" failed or is not raycast-derived`, [target]);
      }
    }
  }
  return { valid: !issues.some((issue) => issue.severity === "error"), planDigest: digest, stageId, evidence: parsedEvidence, issues };
}

export const validateVerificationEvidence = validateStageEvidence;

function evidenceMatchesRequirement(record: VerificationEvidence, requirement: string | StageEvidenceRequirement): boolean {
  const normalized = typeof requirement === "string" ? knownEvidenceRequirement(requirement) : requirement;
  if (!normalized) return false;
  const kind = normalized.kind;
  const target = typeof normalized === "object" ? normalized.target : undefined;
  const kindMatch = kind === "capture"
    ? record.kind === "visibility" && captureRefs(record).length > 0
    : kind === "navigation" ? record.kind === "route" : record.kind === kind;
  const visibilityMatch = kind === "visibility" ? raycastVisibilityEvidence(record) : true;
  return kindMatch && visibilityMatch && (!target || record.target === target);
}

function requiredCaptureRefs(plan: MapPlan, stage: MapStage): string[] {
  const manifest = plan.manifest ?? plan.semanticManifest;
  const values = [
    ...(plan.constraints.requiredCaptureRefs ?? []),
    ...(manifest?.requiredCaptures ?? []),
    ...(manifest?.required?.captures ?? []),
  ];
  for (const requirement of stage.requiredEvidence ?? []) {
    if (typeof requirement === "object" && requirement.kind === "capture" && requirement.target) values.push(requirement.target);
  }
  for (const destination of semanticDestinationEntries(manifest?.destinations).concat(semanticDestinationEntries(manifest?.requiredDestinations), semanticDestinationEntries(manifest?.required?.destinations))) values.push(...(destination.requiredCaptures ?? []));
  for (const route of semanticRouteEntries(manifest?.routes).concat(semanticRouteEntries(manifest?.requiredRoutes), semanticRouteEntries(manifest?.required?.routes))) values.push(...(route.requiredCaptures ?? []));
  return [...new Set(values)];
}

function captureRefs(record: VerificationEvidence): string[] {
  const metrics = record.metrics as Record<string, unknown>;
  const refs = metrics.captureRefs ?? metrics.captures;
  const out = Array.isArray(refs) ? refs.filter((item): item is string => typeof item === "string") : [];
  if (typeof metrics.captureRef === "string") out.push(metrics.captureRef);
  return out;
}

function metricBoolean(record: VerificationEvidence, ...keys: string[]): boolean | undefined {
  const metrics = record.metrics as Record<string, unknown>;
  for (const key of keys) if (typeof metrics[key] === "boolean") return metrics[key] as boolean;
  return undefined;
}

function metricNumber(record: VerificationEvidence, ...keys: string[]): number | undefined {
  const metrics = record.metrics as Record<string, unknown>;
  for (const key of keys) if (typeof metrics[key] === "number") return metrics[key] as number;
  return undefined;
}

function evidenceMetricsPass(record: VerificationEvidence, plan: MapPlan): boolean {
  if (record.kind === "legacy") return false;
  if (metricBoolean(record, "failed", "dirty", "blocked") === true) return false;
  // `failed:false` is an explicit neutral success flag.  It must not win the
  // positive-flag scan ahead of a clean/within-budget/reachable assertion.
  const failureFlag = metricBoolean(record, "clean", "withinBounds", "withinBudget", "reachable", "clear", "visible");
  if (failureFlag === false) return false;
  const failures = metricNumber(record, "failures", "defects", "errors", "intersections", "intersectionCount");
  if (failures !== undefined && failures > 0) return false;
  if (record.kind === "route") {
    const jumps = metricNumber(record, "jumpCount", "jumps");
    const max = metricNumber(record, "maxJumps") ?? plan.constraints.maxRouteJumps;
    if (jumps !== undefined && max !== undefined && jumps > max) return false;
    if ((metricBoolean(record, "zeroJump") === true || plan.constraints.requireZeroJump === true) && jumps !== undefined && jumps > 0) return false;
  }
  if (record.kind === "performance") {
    const amount = metricNumber(record, "parts", "partCount", "durationMs", "memoryMb");
    const budget = metricNumber(record, "budget", "maxParts", "budgetMs", "maxDurationMs", "maxMemoryMb");
    const withinBudget = metricBoolean(record, "withinBudget");
    // An audit without an authored/observed budget is advisory only.  It must
    // not satisfy a required performance evidence record merely because it
    // returned counters.
    if (withinBudget === undefined && (amount === undefined || budget === undefined)) return false;
    if (amount !== undefined && budget !== undefined && amount > budget) return false;
  }
  if (record.kind === "visibility" && metricBoolean(record, "raycastHit") === false) return false;
  if (record.kind === "clearance") {
    const minimum = metricNumber(record, "minimumDistance", "minDistance");
    const required = metricNumber(record, "requiredDistance", "requiredClearance");
    if (minimum !== undefined && required !== undefined && minimum < required) return false;
    if (metricBoolean(record, "intersects") === true) return false;
  }
  return true;
}

function raycastVisibilityEvidence(record: VerificationEvidence): boolean {
  return record.kind === "visibility" && metricBoolean(record, "raycastHit") === true;
}

function raycastVisibilityMetricsPass(record: VerificationEvidence, plan: MapPlan): boolean {
  return raycastVisibilityEvidence(record) && evidenceMetricsPass(record, plan);
}

function hasKindRelevantMetric(record: VerificationEvidence): boolean {
  const metrics = record.metrics as Record<string, unknown>;
  const has = (...keys: string[]) => keys.some((key) => Object.prototype.hasOwnProperty.call(metrics, key));
  if (record.kind === "qa") return has("clean", "failures", "defects", "errors", "checks", "passedChecks");
  if (record.kind === "fit") return has("withinBounds", "inside", "fits", "fit", "deviation", "maxDeviation");
  if (record.kind === "performance") return has("withinBudget", "parts", "partCount", "budget", "maxParts", "durationMs", "budgetMs", "maxDurationMs", "memoryMb", "maxMemoryMb");
  if (record.kind === "route") return has("reachable", "pathStatus", "pathLength", "waypointCount", "jumpCount", "jumps");
  if (record.kind === "clearance") return has("clear", "intersects", "intersections", "intersectionCount", "minimumDistance", "minDistance", "requiredDistance", "requiredClearance");
  if (record.kind === "visibility") return has("visible", "raycastHit", "raycastDistance", "captureRefs", "captureRef", "captures");
  return true;
}

function navigationMetricsPass(record: VerificationEvidence, requirement: SemanticRouteRequirement, plan: MapPlan): boolean {
  if (!evidenceMetricsPass(record, plan)) return false;
  const jumps = metricNumber(record, "jumpCount", "jumps");
  const max = requirement.maxJumps ?? (requirement.zeroJump || plan.constraints.requireZeroJump ? 0 : plan.constraints.maxRouteJumps);
  return !(jumps !== undefined && max !== undefined && jumps > max);
}

export function validateNavigationProxyResults(
  plan: MapPlan,
  results: readonly NavigationProxyResult[],
): ProxyValidation {
  const issues: PlanValidationIssue[] = [];
  const error = (code: string, message: string, evidence?: string[]) => issues.push({ severity: "error", code, message, evidence });
  const manifest = plan.manifest ?? plan.semanticManifest;
  const requirements = semanticRouteEntries(manifest?.routes).concat(semanticRouteEntries(manifest?.requiredRoutes), semanticRouteEntries(manifest?.required?.routes));
  for (const requirement of requirements) {
    if (requirement.required === false) continue;
    const target = requirement.id ?? `${requirement.from ?? "?"}->${requirement.to ?? "?"}`;
    const result = results.find((candidate) => {
      if (candidate.routeId === target || candidate.id === target) return true;
      const source = candidate.source ?? candidate.from;
      const destination = candidate.destination ?? candidate.to;
      if (requirement.from !== undefined && requirement.to !== undefined) return sameProxyEndpoint(source, requirement.from) && sameProxyEndpoint(destination, requirement.to);
      return `${source}->${destination}` === target;
    });
    if (!result) { error("missing-route-result", `no PathfindingService proxy result for route "${target}"`, [target]); continue; }
    const reachable = result.reachable ?? result.status?.toLowerCase() === "success";
    if (!reachable) error("route-unreachable", `route "${target}" is not reachable`, [target]);
    const max = requirement.maxJumps ?? (requirement.zeroJump || plan.constraints.requireZeroJump ? 0 : plan.constraints.maxRouteJumps);
    const jumps = result.jumpCount ?? result.jumps;
    if (max !== undefined && jumps === undefined) error("missing-route-jump-metric", `route "${target}" is missing jump-count evidence for its zero-jump/max-jump constraint`, [target]);
    else if (max !== undefined && jumps! > max) error("route-jump-budget", `route "${target}" has ${jumps ?? 0} jumps; max is ${max}`, [target]);
    const captureRefs = result.captureRefs ?? (result.captureRef ? [result.captureRef] : []);
    for (const capture of requirement.requiredCaptures ?? []) if (!captureRefs.includes(capture)) error("missing-route-capture", `route "${target}" is missing capture reference "${capture}"`, [capture]);
  }
  const globalCaptures = [...(manifest?.requiredCaptures ?? []), ...(manifest?.required?.captures ?? [])];
  for (const capture of globalCaptures) if (!results.some((result) => (result.captureRefs ?? []).includes(capture) || result.captureRef === capture)) error("missing-route-capture", `navigation proxy results are missing required capture reference "${capture}"`, [capture]);
  return { valid: !issues.some((issue) => issue.severity === "error"), issues };
}

export const validateNavigationResults = validateNavigationProxyResults;

function sameProxyEndpoint(actual: string | MapVec3 | undefined, expected: string | MapVec3): boolean {
  if (typeof actual === "string" || typeof expected === "string") return actual === expected;
  return !!actual && actual.length === expected.length && actual.every((value, index) => Math.abs(value - expected[index]) <= 1e-6);
}

export function validateVisibilityProxyResults(plan: MapPlan, results: readonly VisibilityProxyResult[]): ProxyValidation {
  const issues: PlanValidationIssue[] = [];
  const manifest = plan.manifest ?? plan.semanticManifest;
  const requirements = semanticDestinationEntries(manifest?.destinations).concat(semanticDestinationEntries(manifest?.requiredDestinations), semanticDestinationEntries(manifest?.required?.destinations));
  for (const requirement of requirements) {
    if (requirement.required === false) continue;
    const target = requirement.id ?? requirement.target ?? requirement.structure ?? requirement.role;
    if (!target) continue;
    const result = results.find((candidate) => candidate.target === target);
    if (!result) { issues.push({ severity: "error", code: "missing-visibility-result", message: `no raycast visibility result for destination "${target}"`, evidence: [target] }); continue; }
    // Destination visibility is a ray-derived claim.  A presentation/capture
    // flag (`visible`) is not a substitute for the cast hit metric.
    const hit = result.raycastHit ?? result.hit;
    if (hit === undefined) issues.push({ severity: "error", code: "missing-raycast-metric", message: `destination "${target}" is missing a raycast-hit metric`, evidence: [target] });
    else if (hit !== true) issues.push({ severity: "error", code: "destination-not-visible", message: `destination "${target}" is not visible from its required proxy`, evidence: [target] });
    const captureRefs = result.captureRefs ?? (result.captureRef ? [result.captureRef] : []);
    for (const capture of requirement.requiredCaptures ?? []) if (!captureRefs.includes(capture)) issues.push({ severity: "error", code: "missing-visibility-capture", message: `destination "${target}" is missing capture reference "${capture}"`, evidence: [capture] });
  }
  const globalCaptures = [...(manifest?.requiredCaptures ?? []), ...(manifest?.required?.captures ?? [])];
  for (const capture of globalCaptures) if (!results.some((result) => (result.captureRefs ?? []).includes(capture) || result.captureRef === capture)) issues.push({ severity: "error", code: "missing-visibility-capture", message: `visibility proxy results are missing required capture reference "${capture}"`, evidence: [capture] });
  return { valid: !issues.some((issue) => issue.severity === "error"), issues };
}

export function validateProtectedClearanceResults(plan: MapPlan, results: readonly ProtectedClearanceResult[]): ProxyValidation {
  const issues: PlanValidationIssue[] = [];
  for (const volume of plan.protectedCirculation?.volumes ?? []) {
    if (volume.required === false) continue;
    const result = results.find((candidate) => candidate.target === volume.id);
    if (!result) { issues.push({ severity: "error", code: "missing-clearance-result", message: `no protected-clearance result for volume "${volume.id}"`, evidence: [volume.id] }); continue; }
    if (!result.clear || result.intersects === true || (typeof (result as unknown as Record<string, unknown>).intersections === "number" && Number((result as unknown as Record<string, unknown>).intersections) > 0)) issues.push({ severity: "error", code: "protected-clearance-failed", message: `protected circulation volume "${volume.id}" intersects geometry or failed clearance`, evidence: [volume.id] });
    const required = result.requiredDistance ?? volume.clearance ?? plan.protectedCirculation?.minClearance;
    if (required !== undefined && result.minimumDistance !== undefined && result.minimumDistance < required) issues.push({ severity: "error", code: "protected-clearance-failed", message: `protected circulation volume "${volume.id}" has ${result.minimumDistance} studs clearance; required ${required}`, evidence: [volume.id] });
  }
  for (const route of plan.protectedCirculation?.routes ?? []) {
    if (route.required === false) continue;
    // Route checks are required even when the author did not define a box
    // volume.  A volume result may be used as a fallback for compatibility,
    // but the route id is always the preferred identity.
    const result = results.find((candidate) => candidate.target === route.id)
      ?? (route.volume ? results.find((candidate) => candidate.target === route.volume) : undefined);
    if (!result) {
      issues.push({ severity: "error", code: "missing-clearance-result", message: `no protected-clearance result for route "${route.id}"`, evidence: [route.id] });
      continue;
    }
    if (!result.clear || result.intersects === true || (result.intersections !== undefined && result.intersections > 0)) {
      issues.push({ severity: "error", code: "protected-clearance-failed", message: `protected route "${route.id}" intersects geometry or failed clearance`, evidence: [route.id] });
    }
    const configuredMinimum = route.minClearance ?? plan.protectedCirculation?.minClearance;
    const required = configuredMinimum ?? result.requiredDistance;
    if (required !== undefined && (result.minimumDistance === undefined || result.minimumDistance < required)) {
      issues.push({ severity: "error", code: "protected-clearance-failed", message: `protected route "${route.id}" does not meet ${required} studs minimum clearance`, evidence: [route.id] });
    }
  }
  return { valid: !issues.some((issue) => issue.severity === "error"), issues };
}

export const validateClearanceResults = validateProtectedClearanceResults;

export function navigationResultToEvidence(result: NavigationProxyResult, planDigest: string, stageId: string, timestamp = new Date().toISOString()): RouteEvidence {
  const source = result.source ?? result.from ?? "unknown-source";
  const destination = result.destination ?? result.to ?? "unknown-destination";
  const reachable = result.reachable ?? result.status?.toLowerCase() === "success";
  const jumps = result.jumpCount ?? result.jumps;
  const target = result.routeId ?? result.id ?? `${source}->${destination}`;
  return createEvidenceRecord({
    kind: "route", planDigest, stageId, target, timestamp, passed: reachable,
    metrics: { reachable, status: result.status ?? null, pathLength: result.pathLength ?? null, waypointCount: result.waypointCount ?? null, jumpCount: jumps ?? null, maxJumps: result.maxJumps ?? null, zeroJump: result.zeroJump ?? false, captureRefs: result.captureRefs ?? (result.captureRef ? [result.captureRef] : []) },
  }) as RouteEvidence;
}

export function visibilityResultToEvidence(result: VisibilityProxyResult, planDigest: string, stageId: string, timestamp = new Date().toISOString()): VisibilityEvidence {
  const hit = result.raycastHit ?? result.hit ?? false;
  return createEvidenceRecord({
    kind: "visibility", planDigest, stageId, target: result.target, timestamp, passed: hit,
    metrics: { visible: result.visible ?? hit, raycastHit: hit, part: result.part ?? null, raycastDistance: result.raycastDistance ?? result.distance ?? null, captureRefs: result.captureRefs ?? (result.captureRef ? [result.captureRef] : []) },
  }) as VisibilityEvidence;
}

export function clearanceResultToEvidence(result: ProtectedClearanceResult, planDigest: string, stageId: string, timestamp = new Date().toISOString()): ClearanceEvidence {
  return createEvidenceRecord({
    kind: "clearance", planDigest, stageId, target: result.target, timestamp, passed: result.clear && result.intersects !== true,
    metrics: { clear: result.clear, intersects: result.intersects ?? false, intersections: result.intersections ?? 0, minimumDistance: result.minimumDistance ?? null, requiredDistance: result.requiredDistance ?? null, captureRefs: result.captureRefs ?? [] },
  }) as ClearanceEvidence;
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
