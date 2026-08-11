import { describe, expect, it } from "vitest";
import { mapPlanDigest, normalizeMapPlan, parseMapPlan, plannedStructureAabb, validateMapPlan, type MapPlan } from "../src/map-plan.js";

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
});
