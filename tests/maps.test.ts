import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { mapPlanDigest, normalizeMapPlan, validateMapPlan } from "../src/map-plan.js";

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
});
