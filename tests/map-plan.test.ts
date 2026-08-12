import { describe, expect, it } from "vitest";
import {
  createEvidenceRecord,
  mapPlanDigest,
  normalizeMapPlan,
  parseMapPlan,
  plannedStructureAabb,
  validateMapPlan,
  validateNavigationProxyResults,
  validateProtectedClearanceResults,
  validateStageEvidence,
  validateVisibilityProxyResults,
  type MapPlan,
} from "../src/map-plan.js";

function validPlan(): MapPlan {
  return normalizeMapPlan({
    name: "district",
    intent: "A walkable market district with a strong central landmark and quieter edges.",
    site: { center: [0, 20, 0], size: [300, 80, 300] },
    styleSheets: [{ name: "noir", weight: 2 }, { name: "industrial" }],
    buildingSheets: [{ name: "tenements" }],
    zones: [
      { id: "core", purpose: "market and landmark", center: [0, 20, 0], size: [140, 70, 140], density: "dense", entry: true },
      { id: "edge", purpose: "quiet transition", center: [100, 20, 100], size: [80, 60, 80], density: "open" },
    ],
    connections: [{ id: "core-edge", from: "core", to: "edge", kind: "road", width: 16 }],
    structures: [
      { id: "market", role: "landmark", zone: "core", center: [-35, 15, 0], size: [40, 30, 40], buildingSheet: "tenements", template: "building-1", landmark: true },
      { id: "shops", role: "support", zone: "core", center: [35, 15, 0], size: [30, 30, 40], buildingSheet: "tenements", template: "building-1" },
    ],
    stages: [
      { id: "site", kind: "site", description: "grade and roads", operations: [{ id: "ground", action: "build", args: { kind: "slab", center: [0, 0, 0], size: [300, 1, 300] } }], requiredEvidence: ["capture"] },
      { id: "shell", kind: "shell", description: "building envelopes", dependsOn: ["site"], operations: [
        { id: "market-shell", action: "build", structure: "market", args: { kind: "room", center: [-35, 15, 0], size: [40, 30, 40] } },
        { id: "shop-shell", action: "build", structure: "shops", args: { kind: "room", center: [35, 15, 0], size: [30, 30, 40] } },
      ], requiredEvidence: ["qa"] },
      { id: "paths", kind: "circulation", description: "walkable links", dependsOn: ["shell"], operations: [], requiredEvidence: ["navcheck"] },
      { id: "final-qa", kind: "qa", description: "whole-map verification", dependsOn: ["paths"], operations: [], requiredEvidence: ["qa", "capture", "navcheck"] },
    ],
  });
}

const context = {
  availableStyles: new Set(["noir", "industrial"]),
  availableBuildingSheets: new Map([["tenements", new Set(["building-1"])]]),
  buildingTemplateParts: new Map([["tenements", new Map([["building-1", 12]])]]),
  validateBuildSpec: (spec: Record<string, unknown>) => spec.kind ? null : "missing kind",
};

describe("map plan validation", () => {
  it("accepts a complete plan and produces a stable digest", () => {
    const plan = validPlan();
    const result = validateMapPlan(plan, context);
    expect(result.valid).toBe(true);
    expect(result.estimates.operations).toBe(3);
    expect(mapPlanDigest(plan)).toBe(mapPlanDigest({ ...plan, created: "later" }));
    expect(parseMapPlan(JSON.parse(JSON.stringify(plan)))).toEqual(plan);
  });

  it("rejects missing sheets, overlaps, and an absent QA stage", () => {
    const plan = validPlan();
    plan.styleSheets = [];
    plan.structures[1].center = plan.structures[0].center;
    plan.stages = plan.stages.filter((stage) => stage.kind !== "qa");
    const result = validateMapPlan(plan, context);
    expect(result.valid).toBe(false);
    expect(result.issues.map((issue) => issue.code)).toEqual(expect.arrayContaining(["missing-style-sheet", "structure-overlap", "missing-qa-stage"]));
  });

  it("rejects dependency cycles and invalid build specs", () => {
    const plan = validPlan();
    plan.stages[0].dependsOn = ["shell"];
    plan.stages[1].operations[0].args = {};
    const result = validateMapPlan(plan, context);
    expect(result.valid).toBe(false);
    expect(result.issues.some((issue) => issue.code === "stage-cycle")).toBe(true);
    expect(result.issues.some((issue) => issue.code === "invalid-build-operation")).toBe(true);
  });

  it("rejects disconnected zones and preserves compatibility with plans saved before connections", () => {
    const plan = validPlan();
    plan.connections = [];
    const result = validateMapPlan(plan, context);
    expect(result.valid).toBe(false);
    expect(result.issues.some((issue) => issue.code === "unreachable-zones")).toBe(true);

    const legacy = JSON.parse(JSON.stringify(validPlan()));
    delete legacy.connections;
    delete legacy.constraints.requireConnectedZones;
    const parsedLegacy = parseMapPlan(legacy);
    expect(parsedLegacy.connections).toEqual([]);
    expect(parsedLegacy.constraints.requireConnectedZones).toBe(false);
    expect(validateMapPlan(parsedLegacy, context).issues.some((issue) => issue.code === "unreachable-zones")).toBe(false);
  });

  it.each([
    ["site vector", (plan: any) => { plan.site.center = [0, 1]; }, /site\.center/],
    ["zone size", (plan: any) => { plan.zones[0].size = [10, -1, 10]; }, /zones\.0\.size\.1/],
    ["stage operations", (plan: any) => { plan.stages[0].operations = [{}]; }, /stages\.0\.operations\.0/],
    ["constraints", (plan: any) => { plan.constraints.maxParts = 0; }, /constraints\.maxParts/],
  ])("rejects malformed current-schema nested %s", (_label, mutate, pathPattern) => {
    const malformed: any = JSON.parse(JSON.stringify(validPlan()));
    mutate(malformed);
    expect(() => parseMapPlan(malformed)).toThrow(pathPattern);
  });

  it("rejects macro structures that are unbuilt or contradicted by their build operations", () => {
    const plan = validPlan();
    plan.stages[1].operations = plan.stages[1].operations.filter((operation) => operation.structure !== "shops");
    plan.stages[1].operations[0].args.center = [100, 15, 0];
    const result = validateMapPlan(plan, context);
    expect(result.valid).toBe(false);
    expect(result.issues.map((issue) => issue.code)).toEqual(expect.arrayContaining(["unbuilt-structure", "operation-outside-structure"]));
  });

  it("uses rotated footprints for zone containment", () => {
    const plan = validPlan();
    plan.structures[0].rotation = [0, 45, 0];
    plan.structures[0].center = [-55, 15, -55];
    plan.stages[1].operations[0].args.center = [-55, 15, -55];
    const result = validateMapPlan(plan, context);
    expect(result.issues.some((issue) => issue.code === "structure-outside-zone")).toBe(true);
  });

  it("rejects invalid connection endpoints, self-links, and one-way paths that cannot reach a zone", () => {
    const plan = validPlan();
    plan.connections = [
      { id: "wrong-way", from: "edge", to: "core", kind: "path", bidirectional: false },
      { id: "self", from: "core", to: "core", kind: "road" },
      { id: "missing", from: "core", to: "nowhere", kind: "bridge" },
    ];
    const result = validateMapPlan(plan, context);
    expect(result.valid).toBe(false);
    expect(result.issues.map((issue) => issue.code)).toEqual(expect.arrayContaining(["unreachable-zones", "self-zone-connection", "unknown-connection-zone"]));
  });

  it("accepts learned-template operations and rejects templates without direct recipes", () => {
    const plan = validPlan();
    plan.stages[1].operations[1] = { id: "shop-template", action: "template", structure: "shops", args: { mirrorX: true } };
    expect(validateMapPlan(plan, context).valid).toBe(true);
    const emptyContext = { ...context, buildingTemplateParts: new Map([["tenements", new Map([["building-1", 0]])]]) };
    expect(validateMapPlan(plan, emptyContext).issues.some((issue) => issue.code === "empty-building-template")).toBe(true);
  });

  it("rejects edit-only stages as unrecoverable but permits empty and mixed stages", () => {
    const editOnly = validPlan();
    editOnly.stages[0].operations = [{ id: "recolor", action: "edit", args: { target: "Road", op: "recolor" } }];
    expect(validateMapPlan(editOnly, context).issues.some((issue) => issue.code === "edit-only-stage-unrecoverable")).toBe(true);

    const mixed = validPlan();
    mixed.stages[0].operations.push({ id: "site-edit", action: "edit", args: { target: "Ground", op: "rename", value: "Site" } });
    expect(validateMapPlan(mixed, context).issues.some((issue) => issue.code === "edit-only-stage-unrecoverable")).toBe(false);
    expect(validateMapPlan(validPlan(), context).issues.some((issue) => issue.code === "edit-only-stage-unrecoverable")).toBe(false);
  });

  it("validates operation-level style overrides independently of plan defaults", () => {
    const plan = validPlan();
    plan.stages[1].operations[0].styleSheets = [{ name: "missing-override" }];
    const result = validateMapPlan(plan, {
      ...context,
      unavailableStyles: new Map([["shots-only", "is shots-only and cannot fill build defaults"]]),
    });
    expect(result.issues.some((issue) => issue.code === "unknown-operation-style-sheet" && issue.message.includes("missing-override"))).toBe(true);

    plan.stages[1].operations[0].styleSheets = [{ name: "shots-only" }];
    const shotsOnly = validateMapPlan(plan, {
      ...context,
      unavailableStyles: new Map([["shots-only", "is shots-only and cannot fill build defaults"]]),
    });
    expect(shotsOnly.issues.some((issue) => issue.code === "unusable-operation-style-sheet" && issue.message.includes("shots-only"))).toBe(true);
  });

  it("requires learned-template execution for rotated structures and computes their world bounds", () => {
    const plan = validPlan();
    plan.structures[1].rotation = [0, 45, 0];
    expect(validateMapPlan(plan, context).issues.some((issue) => issue.code === "rotated-structure-requires-template")).toBe(true);
    plan.stages[1].operations[1] = { id: "shop-template", action: "template", structure: "shops", args: {} };
    expect(validateMapPlan(plan, context).issues.some((issue) => issue.code === "rotated-structure-requires-template")).toBe(false);
    const aabb = plannedStructureAabb(plan.structures[1]);
    expect(aabb.size[0]).toBeCloseTo(49.497, 2);
    expect(aabb.size[2]).toBeCloseTo(49.497, 2);
  });

  it("migrates V1 plans to V2 and keeps the digest deterministic", () => {
    const legacy: any = JSON.parse(JSON.stringify(validPlan()));
    legacy.schema = 1;
    delete legacy.manifest;
    delete legacy.protectedCirculation;
    const migrated = parseMapPlan(legacy);
    expect(migrated.schema).toBe(2);
    expect(mapPlanDigest(migrated)).toBe(mapPlanDigest({ ...migrated, created: "another timestamp" }));
    expect(parseMapPlan(JSON.parse(JSON.stringify(migrated)))).toEqual(migrated);
  });

  it("migrates known V1 evidence command strings into satisfiable typed requirements", () => {
    const legacy: any = JSON.parse(JSON.stringify(validPlan()));
    legacy.schema = 1;
    legacy.stages[0].requiredEvidence = ["floor-plan capture checked"];
    legacy.stages[1].requiredEvidence = ["rbx_qa clean"];
    legacy.stages[2].requiredEvidence = ["navcheck reachable"];
    legacy.stages[3].requiredEvidence = ["rbx_qa clean", "navcheck reachable"];
    delete legacy.manifest;
    delete legacy.protectedCirculation;
    const migrated = parseMapPlan(legacy);
    expect(migrated.stages[0].requiredEvidence).toEqual([{ kind: "capture" }]);
    expect(migrated.stages[1].requiredEvidence).toEqual([{ kind: "qa" }]);
    expect(migrated.stages[2].requiredEvidence).toEqual([{ kind: "navigation" }]);
    const digest = mapPlanDigest(migrated);
    const qa = createEvidenceRecord({ kind: "qa", planDigest: digest, stageId: "shell", target: "shell", timestamp: "2026-01-01T00:00:00.000Z", passed: true, metrics: { clean: true } });
    const route = createEvidenceRecord({ kind: "route", planDigest: digest, stageId: "paths", target: "core->edge", timestamp: "2026-01-01T00:00:00.000Z", passed: true, metrics: { reachable: true, jumpCount: 0 } });
    expect(validateStageEvidence(migrated, "shell", [qa]).valid).toBe(true);
    expect(validateStageEvidence(migrated, "paths", [route]).valid).toBe(true);
  });

  it("rejects unknown evidence strings instead of accepting an unsatisfiable plan", () => {
    const plan = validPlan();
    plan.stages[0].requiredEvidence = ["mystery verification phrase"];
    const result = validateMapPlan(plan, context);
    expect(result.valid).toBe(false);
    expect(result.issues.some((issue) => issue.code === "unknown-evidence-requirement")).toBe(true);
  });

  it("requires current typed evidence and rejects stale, wrong-stage, missing-target, and failed records", () => {
    const plan = validPlan();
    const digest = mapPlanDigest(plan);
    const base = { kind: "qa" as const, planDigest: digest, stageId: "shell", target: "shell-envelope", timestamp: "2026-01-01T00:00:00.000Z", passed: true, metrics: { clean: true, failures: 0 } };
    expect(validateStageEvidence(plan, "shell", [createEvidenceRecord(base)]).valid).toBe(true);
    expect(validateStageEvidence(plan, "shell", ["qa clean"]).valid).toBe(false);
    expect(validateStageEvidence(plan, "shell", [createEvidenceRecord({ ...base, planDigest: "stale" })]).issues.some((issue) => issue.code === "stale-plan-digest")).toBe(true);
    expect(validateStageEvidence(plan, "shell", [createEvidenceRecord({ ...base, stageId: "qa" })]).issues.some((issue) => issue.code === "wrong-stage-evidence")).toBe(true);
    expect(validateStageEvidence(plan, "shell", [{ ...createEvidenceRecord(base), target: "" }]).valid).toBe(false);
    expect(validateStageEvidence(plan, "shell", [createEvidenceRecord({ ...base, passed: false })]).issues.some((issue) => issue.code === "failed-evidence")).toBe(true);
    expect(validateStageEvidence(plan, "shell", []).issues.some((issue) => issue.code === "missing-structured-evidence")).toBe(true);
  });

  it("treats failed:false as neutral while rejecting failed:true", () => {
    const plan = validPlan();
    const digest = mapPlanDigest(plan);
    const metrics = { failed: false, clean: true };
    const clean = createEvidenceRecord({ kind: "qa", planDigest: digest, stageId: "shell", target: "shell", timestamp: "2026-01-01T00:00:00.000Z", passed: true, metrics });
    expect(validateStageEvidence(plan, "shell", [clean]).valid).toBe(true);
    const failed = createEvidenceRecord({ ...clean, metrics: { failed: true, clean: true } });
    expect(validateStageEvidence(plan, "shell", [failed]).valid).toBe(false);
  });

  it("treats dirty and blocked flags as negative-only metrics", () => {
    const plan = validPlan();
    const digest = mapPlanDigest(plan);
    const base = { kind: "qa" as const, planDigest: digest, stageId: "shell", target: "shell", timestamp: "2026-01-01T00:00:00.000Z", passed: true };
    expect(validateStageEvidence(plan, "shell", [createEvidenceRecord({ ...base, metrics: { dirty: false, clean: true, failures: 0 } })]).valid).toBe(true);
    expect(validateStageEvidence(plan, "shell", [createEvidenceRecord({ ...base, metrics: { dirty: true, clean: true, failures: 0 } })]).valid).toBe(false);
    expect(validateStageEvidence(plan, "shell", [createEvidenceRecord({ ...base, metrics: { blocked: false, clean: true, failures: 0 } })]).valid).toBe(true);
    expect(validateStageEvidence(plan, "shell", [createEvidenceRecord({ ...base, metrics: { blocked: true, clean: true, failures: 0 } })]).valid).toBe(false);
  });

  it("keeps frame-like capture evidence out of destination visibility", () => {
    const plan = normalizeMapPlan({ ...validPlan(), manifest: { destinations: ["market"] } });
    const digest = mapPlanDigest(plan);
    const capture = createEvidenceRecord({ kind: "visibility", planDigest: digest, stageId: "final-qa", target: "market", timestamp: "2026-01-01T00:00:00.000Z", passed: true, metrics: { captured: true, captureOnly: true, captureRefs: ["market-shot"] } });
    const result = validateStageEvidence(plan, "final-qa", [capture], { requireManifestNavigation: true });
    expect(result.issues.some((issue) => issue.code === "failed-visibility-evidence")).toBe(true);
    expect(result.issues.some((issue) => issue.code === "missing-capture-reference")).toBe(false);
  });

  it("does not let an unbudgeted performance audit satisfy required performance evidence", () => {
    const plan = normalizeMapPlan({ ...validPlan(), stages: validPlan().stages.map((stage) => stage.id === "shell" ? { ...stage, requiredEvidence: [{ kind: "performance" as const }] } : stage) });
    const digest = mapPlanDigest(plan);
    const advisory = createEvidenceRecord({ kind: "performance", planDigest: digest, stageId: "shell", target: "shell", timestamp: "2026-01-01T00:00:00.000Z", passed: true, metrics: { parts: 10, advisory: true } });
    expect(validateStageEvidence(plan, "shell", [advisory]).valid).toBe(false);
    const budgeted = createEvidenceRecord({ ...advisory, metrics: { parts: 10, maxParts: 20, withinBudget: true } });
    expect(validateStageEvidence(plan, "shell", [budgeted]).valid).toBe(true);
  });

  it("hard-fails declared semantic role/count/capacity/destination/route rules while absent manifests warn", () => {
    const plan = validPlan();
    const absent = validateMapPlan(plan, context);
    expect(absent.valid).toBe(true);
    expect(absent.issues.some((issue) => issue.code === "semantic-manifest-absent")).toBe(true);
    const candidate = { ...plan, manifest: {
      roles: { landmark: 2 }, requiredCounts: { structures: 4 }, capacities: { landmark: 100 },
      destinations: ["missing-destination"], routes: [{ id: "missing-route" }],
    } };
    const checked = validateMapPlan(candidate, context);
    expect(checked.valid).toBe(false);
    expect(checked.issues.map((issue) => issue.code)).toEqual(expect.arrayContaining(["manifest-role-count", "manifest-required-count", "manifest-required-capacity", "manifest-missing-destination", "manifest-missing-route"]));
  });

  it("validates navigation, visibility, and protected-clearance proxy coverage", () => {
    const plan = normalizeMapPlan({
      ...validPlan(),
      manifest: { routes: [{ id: "core-edge", zeroJump: true }], destinations: ["market"] },
      protectedCirculation: { volumes: [{ id: "corridor", center: [0, 0, 80], size: [20, 10, 40] }] },
    });
    expect(validateNavigationProxyResults(plan, [{ routeId: "core-edge", source: [0, 0, 0], destination: [1, 0, 1], reachable: true, jumpCount: 1 }]).valid).toBe(false);
    expect(validateVisibilityProxyResults(plan, [{ target: "market", visible: false }]).valid).toBe(false);
    expect(validateProtectedClearanceResults(plan, [{ target: "corridor", clear: false, intersects: true }]).valid).toBe(false);
    expect(validateNavigationProxyResults(plan, [{ routeId: "core-edge", source: [0, 0, 0], destination: [1, 0, 1], reachable: true, jumpCount: 0, captureRefs: [] }]).valid).toBe(true);
    expect(validateVisibilityProxyResults(plan, [{ target: "market", visible: true, raycastHit: true }]).valid).toBe(true);
    expect(validateProtectedClearanceResults(plan, [{ target: "corridor", clear: true, intersects: false, minimumDistance: 2 }]).valid).toBe(true);
  });

  it("requires every protected route result and enforces route or plan clearance", () => {
    const routeOnly = normalizeMapPlan({ ...validPlan(), protectedCirculation: { minClearance: 2, routes: [{ id: "aisle", minClearance: 3 }] } });
    expect(validateProtectedClearanceResults(routeOnly, []).valid).toBe(false);
    expect(validateProtectedClearanceResults(routeOnly, [{ target: "aisle", clear: true, intersects: false, requiredDistance: 0, minimumDistance: 2 }]).valid).toBe(false);
    expect(validateProtectedClearanceResults(routeOnly, [{ target: "aisle", clear: true, intersects: false, minimumDistance: 3 }]).valid).toBe(true);
    const volumeFallback = normalizeMapPlan({ ...validPlan(), protectedCirculation: { routes: [{ id: "aisle", volume: "aisle-volume", minClearance: 1 }], volumes: [{ id: "aisle-volume", center: [0, 0, 0], size: [10, 10, 10] }] } });
    expect(validateProtectedClearanceResults(volumeFallback, [{ target: "aisle-volume", clear: true, intersects: false, minimumDistance: 1 }]).valid).toBe(true);
  });
});
