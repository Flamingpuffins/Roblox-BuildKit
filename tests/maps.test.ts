import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { mapPlanDigest, normalizeMapPlan, parseMapPlan, validateMapPlan } from "../src/map-plan.js";

let tempDir: string;
let store: typeof import("../src/maps.js");

beforeAll(async () => {
  tempDir = await mkdtemp(path.join(os.tmpdir(), "bkmaps-"));
  process.env.BUILDKIT_MAP_PLANS_DIR = path.join(tempDir, "maps");
  store = await import("../src/maps.js");
});

afterAll(async () => {
  await rm(tempDir, { recursive: true, force: true });
});

describe("map plan store", () => {
  it("persists plan and execution state across loads", async () => {
    const plan = normalizeMapPlan({
      name: "map-one", intent: "test", site: { center: [0, 0, 0], size: [100, 50, 100] },
      styleSheets: [{ name: "style" }], buildingSheets: [{ name: "buildings" }], zones: [], structures: [],
      stages: [
        { id: "shell", kind: "shell", description: "shell", operations: [] },
        { id: "qa", kind: "qa", description: "qa", dependsOn: ["shell"], operations: [] },
      ],
    });
    await store.saveMapPlan(plan);
    const state = { planDigest: "abc", validation: validateMapPlan(plan), stages: { shell: { status: "built" as const } } };
    await store.saveMapState(plan.name, state);
    const loaded = await store.loadMapPlan(plan.name);
    expect(loaded.plan).toEqual(plan);
    expect(loaded.state.stages.shell.status).toBe("built");
    expect((await readdir(loaded.dir)).some((file) => file.endsWith(".tmp"))).toBe(false);
  });

  it("lists validation/completion state and rejects traversal", async () => {
    const [summary] = await store.listMapPlans();
    expect(summary.name).toBe("map-one");
    expect(summary.complete).toBe(false);
    expect(() => store.mapPlanDir("../bad")).toThrow();
  });

  it("does not list validation or completion from a stale plan digest", async () => {
    const loaded = await store.loadMapPlan("map-one");
    const validation = validateMapPlan(loaded.plan);
    await store.saveMapState(loaded.name, {
      planDigest: mapPlanDigest(loaded.plan), validation,
      stages: { shell: { status: "verified" }, qa: { status: "verified" } },
    });
    expect((await store.listMapPlans())[0]).toMatchObject({ valid: validation.valid, complete: true });
    loaded.plan.intent = "changed after check";
    await store.saveMapPlan(loaded.plan);
    expect((await store.listMapPlans())[0]).toMatchObject({ valid: false, complete: false });
  });

  it("treats built stages as complete when stage verification is optional", async () => {
    const plan = normalizeMapPlan({
      name: "optional-verification", intent: "test", site: { center: [0, 0, 0], size: [100, 50, 100] },
      styleSheets: [{ name: "style" }], buildingSheets: [{ name: "buildings" }], zones: [], structures: [],
      constraints: { requireStageVerification: false },
      stages: [
        { id: "shell", kind: "shell", description: "shell", operations: [] },
        { id: "details", kind: "detail", description: "details", dependsOn: ["shell"], operations: [] },
      ],
    });
    const validation = validateMapPlan(plan);
    await store.saveMapPlan(plan);
    await store.saveMapState(plan.name, {
      planDigest: mapPlanDigest(plan), validation,
      stages: { shell: { status: "built" }, details: { status: "built" } },
    });
    const summary = (await store.listMapPlans()).find((item) => item.name === "optional-verification");
    expect(summary).toMatchObject({ valid: validation.valid, complete: true });
  });

  it("rejects malformed nested current-schema plans when loading", async () => {
    const loaded = await store.loadMapPlan("map-one");
    const malformed: any = JSON.parse(JSON.stringify(loaded.plan));
    malformed.constraints.maxOperationsPerStage = -1;
    await writeFile(path.join(loaded.dir, "plan.json"), JSON.stringify(malformed));
    await expect(store.loadMapPlan("map-one")).rejects.toThrow(/constraints\.maxOperationsPerStage/);
  });

  it("reads V1 plan/state files as V2 and preserves verified stages as explicit legacy evidence", async () => {
    const plan = normalizeMapPlan({
      name: "v1-migration", intent: "migration", site: { center: [0, 0, 0], size: [100, 50, 100] },
      styleSheets: [{ name: "style" }], buildingSheets: [{ name: "buildings" }], zones: [], structures: [],
      stages: [{ id: "shell", kind: "shell", description: "shell", operations: [], requiredEvidence: ["qa"] }],
    });
    await store.saveMapPlan(plan);
    const loaded = await store.loadMapPlan(plan.name);
    const legacyPlan: any = JSON.parse(JSON.stringify(loaded.plan));
    legacyPlan.schema = 1;
    delete legacyPlan.manifest;
    delete legacyPlan.semanticManifest;
    delete legacyPlan.protectedCirculation;
    delete legacyPlan.constraints.requireZeroJump;
    delete legacyPlan.constraints.maxRouteJumps;
    delete legacyPlan.constraints.requiredCaptureRefs;
    const legacyState = {
      planDigest: "old-v1-digest", validation: validateMapPlan(plan),
      stages: { shell: { status: "verified", evidence: ["old QA capture"] } },
    };
    await writeFile(path.join(loaded.dir, "plan.json"), JSON.stringify(legacyPlan));
    await writeFile(path.join(loaded.dir, "state.json"), JSON.stringify(legacyState));
    const migrated = await store.loadMapPlan(plan.name);
    expect(migrated.plan.schema).toBe(2);
    expect(migrated.state.schema).toBe(2);
    expect(migrated.state.stages.shell.legacy).toBe(true);
    expect(migrated.state.stages.shell.evidence?.[0]).toMatchObject({ kind: "legacy", stageId: "shell", target: "shell" });
    const checked = store.validateMapExecutionState(migrated.plan, migrated.state);
    expect(migrated.state.planDigest).toBe("old-v1-digest");
    expect(migrated.state.validation?.digest).toBe(mapPlanDigest(plan));
    expect(checked.valid).toBe(false);
    expect(checked.complete).toBe(false);
    expect(checked.issues.some((issue) => issue.code === "stale-execution-state")).toBe(true);
  });

  it("preserves a genuinely current V1 digest and forces revalidation when no digest was recorded", async () => {
    const plan = normalizeMapPlan({
      name: "v1-digest-regression", intent: "migration", site: { center: [0, 0, 0], size: [100, 50, 100] },
      styleSheets: [{ name: "style" }], buildingSheets: [{ name: "buildings" }], zones: [], structures: [],
      stages: [{ id: "shell", kind: "shell", description: "shell", operations: [], requiredEvidence: ["qa"] }],
    });
    await store.saveMapPlan(plan);
    const loaded = await store.loadMapPlan(plan.name);
    const legacyPlan: any = JSON.parse(JSON.stringify(loaded.plan));
    legacyPlan.schema = 1;
    delete legacyPlan.manifest;
    delete legacyPlan.semanticManifest;
    delete legacyPlan.protectedCirculation;
    delete legacyPlan.constraints.requireZeroJump;
    delete legacyPlan.constraints.maxRouteJumps;
    delete legacyPlan.constraints.requiredCaptureRefs;
    const migratedPlan = parseMapPlan(legacyPlan);
    const digest = mapPlanDigest(migratedPlan);
    const validation = validateMapPlan(migratedPlan);
    const currentLegacyState = { planDigest: digest, validation, stages: { shell: { status: "verified", evidence: ["old QA capture"] } } };
    await writeFile(path.join(loaded.dir, "plan.json"), JSON.stringify(legacyPlan));
    await writeFile(path.join(loaded.dir, "state.json"), JSON.stringify(currentLegacyState));
    const current = await store.loadMapPlan(plan.name);
    expect(current.state.planDigest).toBe(digest);
    expect(current.state.stages.shell.evidence?.[0]?.planDigest).toBe(digest);
    expect(store.validateMapExecutionState(current.plan, current.state).valid).toBe(true);

    const noDigest = { validation, stages: { shell: { status: "verified", evidence: ["old QA capture"] } } };
    const migratedNoDigest = store.migrateMapExecutionState(noDigest, current.plan);
    expect(migratedNoDigest.planDigest).toBeUndefined();
    expect(migratedNoDigest.validation?.digest).toBe(digest);
    expect(store.validateMapExecutionState(current.plan, migratedNoDigest).valid).toBe(false);
    expect(store.validateMapExecutionState(current.plan, migratedNoDigest).issues.some((issue) => issue.code === "stale-execution-state")).toBe(true);
  });

  it("does not let legacy evidence verify a pending V2 stage or persist free text as V2", async () => {
    const plan = normalizeMapPlan({
      name: "pending-evidence", intent: "migration", site: { center: [0, 0, 0], size: [100, 50, 100] },
      styleSheets: [{ name: "style" }], buildingSheets: [{ name: "buildings" }], zones: [], structures: [],
      stages: [{ id: "shell", kind: "shell", description: "shell", operations: [], requiredEvidence: ["qa"] }],
    });
    await store.saveMapPlan(plan);
    await expect(store.saveMapState(plan.name, {
      schema: 2,
      planDigest: mapPlanDigest(plan),
      stages: { shell: { status: "verified", evidence: ["qa clean"] } },
    })).rejects.toThrow(/unstructured V2 evidence/);
    const state = store.migrateMapExecutionState({ stages: { shell: { status: "pending", evidence: ["old evidence"] } } }, plan);
    expect(store.validateMapExecutionState(plan, state).valid).toBe(false);
    expect(store.validateMapExecutionState(plan, state).issues.some((issue) => issue.code === "pending-legacy-evidence")).toBe(true);
  });
});
