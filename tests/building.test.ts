import { describe, expect, it } from "vitest";
import {
  buildBuildingSheet,
  categorizeAssembly,
  checkBuildingSheet,
  compileBuildingTemplate,
  inferConnections,
  inferRepetition,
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
});
