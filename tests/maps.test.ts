import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { normalizeMapPlan, validateMapPlan } from "../src/map-plan.js";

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
});
