import { mkdir, readFile, readdir, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { mapPlanDigest, parseMapPlan, type MapPlan, type MapPlanValidation } from "./map-plan.js";
import { slugify } from "./styles.js";
import { atomicWriteFile } from "./atomic-file.js";

export const MAP_PLANS_DIR = process.env.BUILDKIT_MAP_PLANS_DIR ?? path.join(os.homedir(), ".buildkit", "maps");

export type StageExecutionStatus = "pending" | "built" | "verified";

export interface MapExecutionState {
  planDigest?: string;
  validation?: MapPlanValidation;
  stages: Record<string, { status: StageExecutionStatus; builtAt?: string; verifiedAt?: string; evidence?: string[]; result?: unknown }>;
}

export interface StoredMapPlan {
  name: string;
  dir: string;
  plan: MapPlan;
  state: MapExecutionState;
}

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
  const dir = mapPlanDir(plan.name);
  await mkdir(dir, { recursive: true });
  await writeJson(path.join(dir, "plan.json"), plan);
  const existing = await readOptional(path.join(dir, "state.json"));
  if (existing === null) await writeJson(path.join(dir, "state.json"), { stages: {} } satisfies MapExecutionState);
  return dir;
}

export async function loadMapPlan(name: string): Promise<StoredMapPlan> {
  const dir = mapPlanDir(name);
  const rawPlan = await readOptional(path.join(dir, "plan.json"));
  if (rawPlan === null) throw new Error(`map plan "${slugify(name)}" does not exist`);
  const rawState = await readOptional(path.join(dir, "state.json"));
  const state = rawState ? (JSON.parse(rawState) as MapExecutionState) : { stages: {} };
  if (!state.stages || typeof state.stages !== "object") state.stages = {};
  return { name: slugify(name), dir, plan: parseMapPlan(JSON.parse(rawPlan)), state };
}

export async function saveMapState(name: string, state: MapExecutionState): Promise<string> {
  const dir = mapPlanDir(name);
  await mkdir(dir, { recursive: true });
  const file = path.join(dir, "state.json");
  await writeJson(file, state);
  return file;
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
        const state = JSON.parse(stateRaw) as MapExecutionState;
        const plan = parseMapPlan(JSON.parse(planRaw));
        const currentDigest = mapPlanDigest(plan);
        const current = state.planDigest === currentDigest;
        valid = current && state.validation?.valid === true;
        const statuses = plan.stages.map((stage) => state.stages?.[stage.id]?.status);
        complete = current && statuses.length > 0 && statuses.every((status) =>
          status === "verified" || (!plan.constraints.requireStageVerification && status === "built")
        );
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
