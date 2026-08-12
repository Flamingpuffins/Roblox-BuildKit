import { mkdir, readFile, readdir, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { z } from "zod";
import {
  MAP_EXECUTION_STATE_SCHEMA_VERSION,
  MAP_PLAN_LEGACY_SCHEMA_VERSION,
  mapPlanDigest,
  migrateLegacyEvidence,
  parseMapPlan,
  validateStageEvidence,
  type MapPlan,
  type MapPlanValidation,
  type PlanValidationIssue,
  type VerificationEvidence,
} from "./map-plan.js";
import { slugify } from "./styles.js";
import { atomicWriteFile } from "./atomic-file.js";

export const MAP_PLANS_DIR = process.env.BUILDKIT_MAP_PLANS_DIR ?? path.join(os.homedir(), ".buildkit", "maps");

export type StageExecutionStatus = "pending" | "built" | "verified";

export interface StageExecutionState {
  status: StageExecutionStatus;
  builtAt?: string;
  verifiedAt?: string;
  /** V2 records. string[] is accepted only as a legacy input to saveMapState. */
  evidence?: VerificationEvidence[] | string[];
  result?: unknown;
  /** Set only when this stage was already verified in a migrated V1 state. */
  legacy?: boolean;
}

export interface MapExecutionState {
  /** Optional on input for source compatibility; every persisted state is V2. */
  schema?: 2;
  planDigest?: string;
  validation?: MapPlanValidation;
  stages: Record<string, StageExecutionState>;
  migratedFromSchema?: number;
}

export interface MapExecutionStateValidation {
  valid: boolean;
  complete: boolean;
  issues: PlanValidationIssue[];
}

export interface StoredMapPlan {
  name: string;
  dir: string;
  plan: MapPlan;
  state: MapExecutionState;
}

const persistedEvidence = z.object({
  id: z.string().min(1), planDigest: z.string().min(1), stageId: z.string().min(1), target: z.string().min(1),
  timestamp: z.string().min(1), passed: z.boolean(), kind: z.enum(["qa", "fit", "performance", "route", "clearance", "visibility", "legacy"]), metrics: z.record(z.unknown()),
}).strict();
const persistedStage = z.object({
  status: z.enum(["pending", "built", "verified"]), builtAt: z.string().optional(), verifiedAt: z.string().optional(),
  evidence: z.array(persistedEvidence).optional(), result: z.unknown().optional(), legacy: z.boolean().optional(),
}).strict();
const persistedV2State = z.object({
  schema: z.literal(MAP_EXECUTION_STATE_SCHEMA_VERSION), planDigest: z.string().optional(), validation: z.unknown().optional(),
  stages: z.record(persistedStage), migratedFromSchema: z.number().int().positive().optional(),
}).strict();
export const MAP_EXECUTION_STATE_PERSISTENCE_SCHEMA = persistedV2State;
const persistedLegacyState = z.object({
  schema: z.number().int().positive().optional(), planDigest: z.string().optional(), validation: z.unknown().optional(),
  stages: z.record(z.object({
    status: z.enum(["pending", "built", "verified"]), builtAt: z.string().optional(), verifiedAt: z.string().optional(),
    evidence: z.array(z.string()).optional(), result: z.unknown().optional(), legacy: z.boolean().optional(),
  }).passthrough()),
}).passthrough();

// A V1 state that never recorded a plan digest cannot be treated as current
// after migration.  The sentinel keeps migrated legacy evidence parseable
// while making the stale check fail until the caller submits fresh V2 checks.
const LEGACY_MISSING_PLAN_DIGEST = "legacy-missing-plan-digest";

function stateParseError(error: z.ZodError): Error {
  const details = error.issues.slice(0, 4).map((issue) => `${issue.path.join(".") || "value"}: ${issue.message}`).join("; ");
  return new Error(`map execution state: malformed (${details})`);
}

/**
 * Read/migrate V1 state without granting its free-text evidence to a pending
 * stage.  A V1 verified stage is retained as an explicit legacy record so it
 * remains auditable and cannot be confused with a fresh check.
 */
export function migrateMapExecutionState(value: unknown, plan: MapPlan): MapExecutionState {
  if (!value || typeof value !== "object") throw new Error("map execution state: not an object");
  const raw = value as Record<string, unknown>;
  if (raw.schema !== undefined && raw.schema !== MAP_EXECUTION_STATE_SCHEMA_VERSION && raw.schema !== MAP_PLAN_LEGACY_SCHEMA_VERSION) {
    throw new Error(`map execution state schema v${String(raw.schema)} is not supported (this BuildKit reads V2; V1 is readable for migration)`);
  }
  const inferredV2 = raw.schema === undefined && raw.stages && typeof raw.stages === "object"
    && Object.values(raw.stages as Record<string, unknown>).some((stage) => stage && typeof stage === "object" && Array.isArray((stage as Record<string, unknown>).evidence)
      && ((stage as Record<string, unknown>).evidence as unknown[]).some((item) => item && typeof item === "object"));
  const sourceSchema = raw.schema === MAP_EXECUTION_STATE_SCHEMA_VERSION || inferredV2 ? MAP_EXECUTION_STATE_SCHEMA_VERSION : MAP_PLAN_LEGACY_SCHEMA_VERSION;
  if (sourceSchema === MAP_EXECUTION_STATE_SCHEMA_VERSION) {
    for (const [stageId, stage] of Object.entries((raw.stages ?? {}) as Record<string, unknown>)) {
      if (stage && typeof stage === "object" && Array.isArray((stage as Record<string, unknown>).evidence)
        && ((stage as Record<string, unknown>).evidence as unknown[]).some((record) => typeof record === "string")) {
        throw new Error(`map execution state: stage "${stageId}" has unstructured V2 evidence; migrate the state from V1 or submit typed records`);
      }
    }
    const parsed = persistedV2State.safeParse(raw.schema === undefined ? { ...raw, schema: MAP_EXECUTION_STATE_SCHEMA_VERSION } : value);
    if (!parsed.success) throw stateParseError(parsed.error);
    // A V2 state must never persist free-text verification.  We keep the
    // union in the TypeScript input type only so old index integrations can be
    // migrated at this boundary; malformed V2 writes fail loudly.
    return {
      schema: MAP_EXECUTION_STATE_SCHEMA_VERSION,
      planDigest: parsed.data.planDigest,
      validation: parsed.data.validation as MapPlanValidation | undefined,
      stages: parsed.data.stages as Record<string, StageExecutionState>,
      migratedFromSchema: parsed.data.migratedFromSchema,
    };
  }

  const parsed = persistedLegacyState.safeParse(value);
  if (!parsed.success) throw stateParseError(parsed.error);
  // Preserve only the digest that the V1 execution state actually recorded.
  // A validation snapshot is not an execution-state attestation; if the
  // top-level field is absent, callers must explicitly revalidate the plan.
  const recordedDigest = typeof parsed.data.planDigest === "string" && parsed.data.planDigest.trim()
    ? parsed.data.planDigest
    : undefined;
  const evidenceDigest = recordedDigest ?? LEGACY_MISSING_PLAN_DIGEST;
  const stages: Record<string, StageExecutionState> = {};
  for (const [stageId, stage] of Object.entries(parsed.data.stages)) {
    const evidence = stage.status === "verified"
      ? (stage.evidence?.length
        ? stage.evidence.map((item) => migrateLegacyEvidence(evidenceDigest, stageId, item, stage.verifiedAt ?? stage.builtAt))
        : [migrateLegacyEvidence(evidenceDigest, stageId, undefined, stage.verifiedAt ?? stage.builtAt)])
      // Preserve old evidence attached to a pending/built stage as legacy
      // audit data.  validateMapExecutionState will reject it as a verifier
      // input instead of silently dropping it or treating it as current QA.
      : stage.evidence?.map((item) => migrateLegacyEvidence(evidenceDigest, stageId, item, stage.builtAt));
    stages[stageId] = {
      status: stage.status,
      builtAt: stage.builtAt,
      verifiedAt: stage.verifiedAt,
      result: stage.result,
      evidence,
      legacy: stage.status === "verified",
    };
  }
  const validation = parsed.data.validation as MapPlanValidation | undefined;
  // Keep the V1 validation snapshot byte-for-byte meaningful for audit.  In
  // particular, do not overwrite a stale digest with the digest of `plan`.
  return {
    schema: MAP_EXECUTION_STATE_SCHEMA_VERSION,
    planDigest: recordedDigest,
    validation,
    stages,
    migratedFromSchema: sourceSchema,
  };
}

export const parseMapExecutionState = migrateMapExecutionState;
export const migrateExecutionState = migrateMapExecutionState;

export interface MapStageVerificationResult {
  valid: boolean;
  state: MapExecutionState;
  issues: PlanValidationIssue[];
}

/** Verify one built stage and return a new state snapshot; never mutates input. */
export function verifyMapStage(plan: MapPlan, state: MapExecutionState, stageId: string, evidence: unknown): MapStageVerificationResult {
  const stageState = state.stages?.[stageId];
  const issues: PlanValidationIssue[] = [];
  const digest = mapPlanDigest(plan);
  if (state.planDigest !== digest) issues.push({ severity: "error", code: "stale-execution-state", message: "execution state belongs to a different plan digest", evidence: [state.planDigest ?? "missing", digest] });
  if (state.validation && state.validation.digest !== digest) issues.push({ severity: "error", code: "stale-validation-digest", message: "persisted validation belongs to a different plan digest", evidence: [state.validation.digest, digest] });
  if (!stageState) issues.push({ severity: "error", code: "missing-execution-stage", message: `execution state has no record for stage "${stageId}"`, evidence: [stageId] });
  else if (stageState.status !== "built") issues.push({ severity: "error", code: "stage-not-built", message: `stage "${stageId}" is not awaiting verification`, evidence: [stageId] });
  const validation = validateStageEvidence(plan, stageId, evidence, { allowLegacy: false });
  issues.push(...validation.issues);
  if (issues.some((issue) => issue.severity === "error")) return { valid: false, state, issues };
  const next: MapExecutionState = {
    ...state,
    schema: MAP_EXECUTION_STATE_SCHEMA_VERSION,
    planDigest: digest,
    stages: { ...state.stages, [stageId]: { ...stageState, status: "verified", verifiedAt: new Date().toISOString(), evidence: validation.evidence, legacy: false } },
  };
  return { valid: true, state: next, issues: [] };
}

export const verifyMapStageEvidence = verifyMapStage;

/** Validate persisted state and evidence without changing it. */
export function validateMapExecutionState(plan: MapPlan, state: MapExecutionState): MapExecutionStateValidation {
  const issues: PlanValidationIssue[] = [];
  const error = (code: string, message: string, evidence?: string[]) => issues.push({ severity: "error", code, message, evidence });
  const digest = mapPlanDigest(plan);
  if (state.planDigest !== digest) error("stale-execution-state", "execution state belongs to a different plan digest", [state.planDigest ?? "missing", digest]);
  if (state.validation && state.validation.digest !== digest) error("stale-validation-digest", "persisted validation belongs to a different plan digest", [state.validation.digest, digest]);
  const stageIds = new Set(plan.stages.map((stage) => stage.id));
  for (const [stageId, stageState] of Object.entries(state.stages ?? {})) {
    if (!stageIds.has(stageId)) { error("unknown-execution-stage", `execution state references missing stage "${stageId}"`, [stageId]); continue; }
    if (stageState.status === "pending" && stageState.evidence?.length) {
      if (stageState.evidence.some((item) => typeof item === "string" || (typeof item === "object" && item.kind === "legacy"))) error("pending-legacy-evidence", `pending stage "${stageId}" cannot carry legacy or free-text evidence`, [stageId]);
    }
    if (stageState.status !== "verified") continue;
    const stage = plan.stages.find((candidate) => candidate.id === stageId)!;
    const evidence = stageState.evidence ?? [];
    const legacy = state.migratedFromSchema === MAP_PLAN_LEGACY_SCHEMA_VERSION
      && stageState.legacy === true && evidence.length > 0 && evidence.every((item) => typeof item === "object" && item.kind === "legacy");
    const check = validateStageEvidence(plan, stageId, evidence, { allowLegacy: legacy });
    issues.push(...check.issues);
  }
  for (const stage of plan.stages) {
    const stageState = state.stages?.[stage.id];
    if (!stageState) { error("missing-execution-stage", `execution state has no record for stage "${stage.id}"`, [stage.id]); continue; }
    if (!stageState.status) error("missing-stage-status", `execution state has no status for stage "${stage.id}"`, [stage.id]);
  }
  const complete = state.planDigest === digest && plan.stages.length > 0 && plan.stages.every((stage) => {
    const status = state.stages?.[stage.id]?.status;
    return status === "verified" || (!plan.constraints.requireStageVerification && status === "built");
  });
  return { valid: !issues.some((issue) => issue.severity === "error"), complete, issues };
}

export const validateExecutionState = validateMapExecutionState;

export function mapPlanDir(name: string): string {
  if (typeof name !== "string" || !name || name === "." || name === ".." || name.includes("..") || /[\\/]/.test(name)) throw new Error(`invalid map plan name: "${String(name)}"`);
  const slug = slugify(name);
  if (!slug) throw new Error(`invalid map plan name: "${name}"`);
  return path.join(MAP_PLANS_DIR, slug);
}

async function readOptional(file: string): Promise<string | null> {
  try {
    return await readFile(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

async function writeJson(file: string, value: unknown): Promise<void> {
  await atomicWriteFile(file, JSON.stringify(value, null, 2));
}

export async function saveMapPlan(plan: MapPlan): Promise<string> {
  // Canonicalize V1-shaped input before it reaches disk.  This keeps every
  // newly written plan at V2 while retaining the read migration path.
  const canonical = parseMapPlan(plan);
  const dir = mapPlanDir(canonical.name);
  await mkdir(dir, { recursive: true });
  await writeJson(path.join(dir, "plan.json"), canonical);
  const existing = await readOptional(path.join(dir, "state.json"));
  if (existing === null) {
    await writeJson(path.join(dir, "state.json"), { schema: MAP_EXECUTION_STATE_SCHEMA_VERSION, stages: {} } satisfies MapExecutionState);
  } else {
    // A plan save is also a V2 persistence boundary for an older state file.
    // Do not reset stages here; migration is explicit and preserves verified
    // stages as legacy evidence.
    const migrated = migrateMapExecutionState(JSON.parse(existing), canonical);
    await writeJson(path.join(dir, "state.json"), migrated);
  }
  return dir;
}

export async function loadMapPlan(name: string): Promise<StoredMapPlan> {
  const dir = mapPlanDir(name);
  const rawPlan = await readOptional(path.join(dir, "plan.json"));
  if (rawPlan === null) throw new Error(`map plan "${slugify(name)}" does not exist`);
  const rawState = await readOptional(path.join(dir, "state.json"));
  const plan = parseMapPlan(JSON.parse(rawPlan));
  const state = rawState ? migrateMapExecutionState(JSON.parse(rawState), plan) : { schema: MAP_EXECUTION_STATE_SCHEMA_VERSION, stages: {} } satisfies MapExecutionState;
  return { name: slugify(name), dir, plan, state };
}

export async function saveMapState(name: string, state: MapExecutionState): Promise<string> {
  const dir = mapPlanDir(name);
  await mkdir(dir, { recursive: true });
  const file = path.join(dir, "state.json");
  const rawPlan = await readOptional(path.join(dir, "plan.json"));
  const plan = rawPlan === null ? undefined : parseMapPlan(JSON.parse(rawPlan));
  const canonical = plan ? migrateMapExecutionState(state, plan) : normalizeStateWithoutPlan(state);
  await writeJson(file, canonical);
  return file;
}

function normalizeStateWithoutPlan(state: MapExecutionState): MapExecutionState {
  if (state.schema === MAP_EXECUTION_STATE_SCHEMA_VERSION) {
    const parsed = persistedV2State.safeParse(state);
    if (!parsed.success) throw stateParseError(parsed.error);
    if (Object.values(parsed.data.stages).some((stage) => stage.evidence?.some((item) => typeof item === "string"))) throw new Error("map execution state: unstructured V2 evidence");
    return { ...state, schema: MAP_EXECUTION_STATE_SCHEMA_VERSION };
  }
  // Without a plan digest there is no safe digest to stamp on a legacy
  // evidence record.  Preserve the shape but force callers to load a plan
  // before attempting verification.
  const parsed = persistedLegacyState.safeParse(state);
  if (!parsed.success) throw stateParseError(parsed.error);
  if (Object.values(parsed.data.stages).some((stage) => stage.evidence?.length)) {
    throw new Error("map execution state: cannot save legacy evidence without a plan for V1 migration");
  }
  return { ...state, schema: MAP_EXECUTION_STATE_SCHEMA_VERSION, migratedFromSchema: MAP_PLAN_LEGACY_SCHEMA_VERSION };
}

export async function listMapPlans(): Promise<{ name: string; modified: string; valid: boolean; complete: boolean }[]> {
  let entries;
  try {
    entries = await readdir(MAP_PLANS_DIR, { withFileTypes: true });
  } catch {
    return [];
  }
  const out: { name: string; modified: string; valid: boolean; complete: boolean }[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const dir = path.join(MAP_PLANS_DIR, entry.name);
    const planRaw = await readOptional(path.join(dir, "plan.json"));
    if (planRaw === null) continue;
    const stateRaw = await readOptional(path.join(dir, "state.json"));
    let valid = false;
    let complete = false;
    if (stateRaw) {
      try {
        const plan = parseMapPlan(JSON.parse(planRaw));
        const state = migrateMapExecutionState(JSON.parse(stateRaw), plan);
        const currentDigest = mapPlanDigest(plan);
        const current = state.planDigest === currentDigest;
        const execution = validateMapExecutionState(plan, state);
        valid = current && state.validation?.valid === true && execution.valid;
        const statuses = plan.stages.map((stage) => state.stages?.[stage.id]?.status);
        complete = current && statuses.length > 0 && execution.complete;
      } catch {
        // Keep the plan visible; load reports malformed state if it matters.
      }
    }
    let modified = "unknown";
    try {
      modified = (await stat(dir)).mtime.toISOString();
    } catch {
      // ignored
    }
    out.push({ name: entry.name, modified, valid, complete });
  }
  return out.sort((a, b) => (a.modified < b.modified ? 1 : -1));
}
