import { describe, expect, it } from "vitest";
import {
  buildBuildingSheet,
  applyConstructionRoleDefaults,
  assertConstructionDimensions,
  categorizeAssembly,
  compareBuildingSheetMetrics,
  checkBuildingSheet,
  compileBuildingTemplate,
  extractSemanticManifest,
  GENERATED_GLAZING_DEFAULTS,
  inferConnections,
  inferConstructionRole,
  inferRepetition,
  lintUntaggedGlass,
  fillSpecFromBuildingSheet,
  metricsForBuildingScan,
  parseBuildingSheet,
  type BuildingScanResult,
  type PartRecipe,
} from "../src/building.js";

function scan(target: string, offset = 0): BuildingScanResult {
  return {
    place: "ReferencePlace",
    target,
    partCount: 5,
    sampled: false,
    assemblies: [
      { path: target, name: "Building", depth: 0, bbox: [20, 14, 20], partCount: 5, childAssemblies: [`${target}.Shell`] },
      { path: `${target}.Shell`, name: "Shell", parent: target, depth: 1, bbox: [20, 14, 20], partCount: 5, childAssemblies: [] },
    ],
    parts: [
      { path: `${target}.Shell.Floor`, name: "Floor", assembly: `${target}.Shell`, className: "Part", shape: "Block", size: [20, 1, 20], localPosition: [0, -6.5, 0], localRotation: [0, 0, 0], anchored: true, canCollide: true },
      ...[-6, 0, 6].map((x, index) => ({ path: `${target}.Shell.Window${index}`, name: `Window${index}`, assembly: `${target}.Shell`, className: "Part", shape: "Block", size: [2, 6, 0.5] as [number, number, number], localPosition: [x + offset, 1, -9.75] as [number, number, number], localRotation: [0, 0, 0] as [number, number, number], anchored: true, canCollide: false })),
      { path: `${target}.Shell.Wall`, name: "Wall", assembly: `${target}.Shell`, className: "Part", shape: "Block", size: [20, 14, 1], localPosition: [0, 0, -10], localRotation: [0, 0, 0], anchored: true, canCollide: true },
    ],
  };
}

describe("building sheet analysis", () => {
  it("classifies construction hierarchy names", () => {
    expect(categorizeAssembly("Roof_Parapet")).toBe("roof");
    expect(categorizeAssembly("SharedStairCore")).toBe("circulation");
    expect(categorizeAssembly("Kitchen")).toBe("room");
  });

  it("detects touching joins and repeated modules", () => {
    const recipe: PartRecipe[] = [
      { role: "wall", className: "Part", shape: "Block", sizeRatio: [1, 1, 0.1], positionRatio: [0, 0, 0], rotation: [0, 0, 0], anchored: true, canCollide: true },
      ...[-0.3, 0, 0.3].map((x) => ({ role: "window", className: "Part", shape: "Block", sizeRatio: [0.1, 0.4, 0.02] as [number, number, number], positionRatio: [x, 0, -0.06] as [number, number, number], rotation: [0, 0, 0] as [number, number, number], anchored: true, canCollide: false })),
    ];
    expect(inferConnections(recipe).length).toBeGreaterThan(0);
    expect(inferRepetition(recipe)).toContainEqual(expect.objectContaining({ role: "window", axis: "x", count: 3 }));
  });

  it("combines multiple references into templates with variation ranges", () => {
    const sheet = buildBuildingSheet([{ scan: scan("workspace.A"), label: "A" }, { scan: scan("workspace.B", 0.5), label: "B" }], "city-buildings");
    expect(sheet.sources).toHaveLength(2);
    expect(sheet.templates.length).toBeGreaterThan(0);
    expect(sheet.templates.some((template) => template.repetition.length > 0)).toBe(true);
    expect(sheet.grammar?.productions).toContainEqual(expect.objectContaining({ parent: "building", child: "shell", support: 1 }));
    expect(sheet.grammar?.relations.length).toBeGreaterThan(0);
    expect(parseBuildingSheet(JSON.parse(JSON.stringify(sheet)))).toEqual(sheet);
  });

  it("rejects malformed current-schema standards and templates with nested paths", () => {
    const valid = buildBuildingSheet([{ scan: scan("workspace.Valid") }], "valid");
    const badStandards: any = JSON.parse(JSON.stringify(valid));
    badStandards.standards.hierarchyDepth = {};
    expect(() => parseBuildingSheet(badStandards)).toThrow(/standards\.hierarchyDepth/);

    const badTemplate: any = JSON.parse(JSON.stringify(valid));
    badTemplate.templates[0].bbox = [10, 20];
    expect(() => parseBuildingSheet(badTemplate)).toThrow(/templates\.0\.bbox/);
  });

  it("normalizes grammar evidence per source instead of letting source cardinality dominate", () => {
    const crowded = scan("workspace.Crowded");
    crowded.assemblies = Array.from({ length: 20 }, (_, index) => ({
      path: `workspace.Crowded.Building${index}`,
      name: `Building${index}`,
      depth: 0,
      bbox: [10, 10, 10] as [number, number, number],
      partCount: 1,
      childAssemblies: [],
    }));
    crowded.parts = [];
    const combined = buildBuildingSheet([{ scan: scan("workspace.Structured"), weight: 1 }, { scan: crowded, weight: 1 }], "balanced");
    expect(combined.grammar?.productions.find((rule) => rule.parent === "building" && rule.child === "shell")?.support).toBe(0.5);

    const fractional = buildBuildingSheet([{ scan: scan("workspace.Fractional"), weight: 0.25 }], "fractional");
    expect(fractional.grammar?.productions.find((rule) => rule.parent === "building" && rule.child === "shell")?.support).toBe(1);
    expect(fractional.grammar?.relations.every((relation) => relation.support > 0 && relation.support <= 1)).toBe(true);
  });

  it("reports missing construction categories and anchoring drift", () => {
    const reference = buildBuildingSheet([{ scan: scan("workspace.Reference") }], "reference");
    const candidate = scan("workspace.Candidate");
    candidate.parts = candidate.parts.map((part) => ({ ...part, anchored: false }));
    candidate.assemblies = candidate.assemblies.filter((assembly) => assembly.name !== "Shell");
    candidate.parts = [];
    const findings = checkBuildingSheet(candidate, reference);
    expect(findings.some((finding) => finding.code === "missing-assembly-categories")).toBe(true);
    expect(findings.some((finding) => finding.code === "unanchored-drift")).toBe(true);
  });

  it("compiles a learned recipe into a proportionally scaled build spec", () => {
    const referenceScan = scan("workspace.Reference");
    referenceScan.assemblies.find((assembly) => assembly.name === "Shell")!.bboxCenterLocal = [2, 0, 0];
    const sheet = buildBuildingSheet([{ scan: referenceScan }], "reference");
    const template = sheet.templates.find((candidate) => candidate.recipe.length > 0)!;
    const spec = compileBuildingTemplate(sheet, template.id, { center: [10, 20, 30], size: [40, 28, 40], rotation: [0, 90, 0] }) as { kind: string; center: number[]; parts: { name: string; pos: number[]; size: number[]; groupRot: number[] }[] };
    expect(spec.kind).toBe("prop");
    expect(spec.center).toEqual([10, 20, 30]);
    expect(spec.parts).toHaveLength(template.recipe.length);
    expect(spec.parts.every((part) => part.size.every((value) => value > 0))).toBe(true);
    expect(spec.parts.every((part) => part.groupRot[1] === 90)).toBe(true);
    expect(spec.parts.find((part) => part.name === "wall")?.pos[0]).toBe(-4);
  });

  it("writes V2 construction authority and migrates V1 sheets on read", () => {
    const current = buildBuildingSheet([{ scan: { ...scan("workspace.V2"), constructionDefaults: { wallThickness: 1.5, floorHeight: 14, roomSize: [24, 14, 24] } } }], "v2");
    expect(current.schema).toBe(2);
    expect(current.constructionDefaults.wallThickness).toBe(1.5);
    expect(current.metrics.partCount).toBe(5);
    const legacy = { ...current, schema: 1 } as any;
    delete legacy.constructionDefaults;
    delete legacy.metrics;
    const migrated = parseBuildingSheet(legacy);
    expect(migrated.schema).toBe(2);
    expect(migrated.constructionDefaults).toEqual({});
    expect(migrated.metrics.partCount).toBe(5);
  });

  it("uses explicit construction values before sheet defaults and detects missing required dimensions", () => {
    const sheet = buildBuildingSheet([{ scan: { ...scan("workspace.Defaults"), constructionDefaults: { wallThickness: 1.5, floorHeight: 14, roomSize: [24, 14, 24] } } }], "defaults");
    const filled = fillSpecFromBuildingSheet({ kind: "room", center: [0, 0, 0] }, sheet);
    expect(filled.spec.size).toEqual([24, 14, 24]);
    expect(filled.spec.thickness).toBe(1.5);
    expect(assertConstructionDimensions({ kind: "room", center: [0, 0, 0], size: [10, 10, 10], thickness: 0.5 }, sheet)).toMatchObject({ size: [10, 10, 10], thickness: 0.5 });
    const explicit = fillSpecFromBuildingSheet({ kind: "room", center: [0, 0, 0], size: [10, 10, 10], thickness: 0.5 }, sheet);
    expect(explicit.fills).toEqual([]);
    const emptySheet = buildBuildingSheet([{ scan: scan("workspace.EmptyDefaults") }], "empty-defaults");
    expect(() => assertConstructionDimensions({ kind: "room", center: [0, 0, 0] }, emptySheet)).toThrow(/size, thickness/);

    const slab = { kind: "slab", center: [0, 0, 0], size: [20, 1, 20] };
    expect(fillSpecFromBuildingSheet(slab, emptySheet)).toMatchObject({ spec: slab, fills: [], missing: [], complete: true });
    expect(assertConstructionDimensions(slab, emptySheet)).toMatchObject(slab);
    expect(() => assertConstructionDimensions({ kind: "slab", center: [0, 0, 0] }, emptySheet)).toThrow(/size/);
    const slabExplicit = fillSpecFromBuildingSheet({ ...slab, thickness: 0.5 }, sheet);
    expect(slabExplicit.spec).toMatchObject({ size: slab.size, thickness: 0.5 });
    expect(slabExplicit.fills).toEqual([]);
  });

  it("applies safe glazing defaults while preserving explicit values and lints untagged Glass", () => {
    const omitted = { role: "glazing" };
    expect(applyConstructionRoleDefaults(omitted)).toMatchObject(GENERATED_GLAZING_DEFAULTS);
    expect(omitted).toEqual({ role: "glazing" });
    const explicit = { role: "window", transparency: 0, canCollide: true, canQuery: true, canTouch: true };
    expect(applyConstructionRoleDefaults(explicit)).toMatchObject({ transparency: 0, canCollide: true, canQuery: true, canTouch: true });
    expect(explicit).toMatchObject({ transparency: 0, canCollide: true, canQuery: true, canTouch: true });

    const sheet = buildBuildingSheet([{ scan: scan("workspace.TemplateGlazing") }], "template-glazing");
    const template = sheet.templates.find((candidate) => candidate.recipe.length > 0)!;
    const compiled = compileBuildingTemplate(sheet, template.id, { center: [0, 0, 0], size: [20, 14, 20] }) as { parts: Array<Record<string, unknown>> };
    expect(compiled.parts.find((part) => part.role === "glazing")).toMatchObject(GENERATED_GLAZING_DEFAULTS);

    const explicitScan = scan("workspace.ExplicitTemplateGlazing");
    explicitScan.parts = explicitScan.parts.map((part) => part.name.startsWith("Window")
      ? { ...part, transparency: 0, canCollide: true, canQuery: true, canTouch: true }
      : part);
    const explicitSheet = buildBuildingSheet([{ scan: explicitScan }], "explicit-template-glazing");
    const explicitTemplate = explicitSheet.templates.find((candidate) => candidate.recipe.length > 0)!;
    const explicitCompiled = compileBuildingTemplate(explicitSheet, explicitTemplate.id, { center: [0, 0, 0], size: [20, 14, 20] }) as { parts: Array<Record<string, unknown>> };
    expect(explicitCompiled.parts.find((part) => part.role === "glazing")).toMatchObject({ transparency: 0, canCollide: true, canQuery: true, canTouch: true });
    expect(inferConstructionRole({ name: "Panel", tags: ["Glazing"] })).toBe("glazing");
    const warnings = lintUntaggedGlass({ parts: [{ ...scan("workspace.Glass").parts[0], name: "GlassPanel", material: "Glass", path: "workspace.Glass.GlassPanel" }] });
    expect(warnings).toHaveLength(1);
    expect(warnings[0].code).toBe("untagged-glass");
  });

  it("extracts optional semantic proposals and blocks declared required rules", () => {
    const semanticScan = scan("workspace.Semantic");
    semanticScan.parts = [{ ...semanticScan.parts[0], name: "Entrance", attributes: { semanticRole: "entrance" } }];
    const missing = extractSemanticManifest(semanticScan, { entries: [{ id: "exit", role: "exit", required: true, requiredCount: 1 }] });
    expect(missing.validation.blocking.some((rule) => rule.code === "missing-required-semantic-count" || rule.code === "missing-required-semantic-id")).toBe(true);
    const optional = extractSemanticManifest(semanticScan);
    expect(optional.warnings.length).toBeGreaterThan(0);
    expect(optional.validation.blocking).toEqual([]);
  });

  it("reports advisory normalized budget drift without blocking", () => {
    const reference = { partCount: 100, usableArea: 50, semanticCapacity: 10, partsPerArea: 2, partsPerCapacity: 10 };
    const candidate = { partCount: 50 };
    const comparison = compareBuildingSheetMetrics(reference, candidate);
    expect(comparison.advisory).toBe(true);
    expect(comparison.blocking).toBe(false);
    expect(comparison.missing).toContain("usableArea");
    expect(comparison.suggestedTargets.partCount).toBe(100);
    expect(metricsForBuildingScan(scan("workspace.Metrics"))).toMatchObject({ partCount: 5, usableArea: 400 });
  });
});
