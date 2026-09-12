import { describe, expect, it } from "vitest";
import { addNativeContactReport, nativeContactOptionsSchema, scanNativeContacts } from "../src/native-contact-qa.js";

function box(path: string, center = [0, 0, 0], size = [2, 2, 2], angle = 0, extra = {}) {
  const c = Math.cos(angle), s = Math.sin(angle);
  return {
    path, fullPath: path, class: "Part", shape: "Block", exactSize: size,
    cframe: [...center, c, -s, 0, s, c, 0, 0, 0, 1],
    canQuery: true, canCollide: true, inWorkspace: true, hasGeometryOverride: false, ...extra,
  };
}
function snapshot(parts: ReturnType<typeof box>[], extra = {}) {
  return {
    parts, coverage: "complete", dumped: parts.length, totalParts: parts.length,
    scope: { target: "Workspace.Build" }, capturedAt: "2026-09-12T00:00:00.000Z", ...extra,
  };
}
const assembly = (parts: string[], extra = {}) => ({ assemblies: [{ id: "body", parts }], ...extra });

describe("native contact geometry", () => {
  it("accepts a rotated nonqueryable/noncolliding chain and fails its detached member", () => {
    const flags = { canQuery: false, canCollide: false, inWorkspace: false };
    const theta = Math.PI / 4, v = Math.SQRT2;
    const parts = [
      box("Workspace.Build.A", [0, 0, 0], [2, 2, 2], theta, flags),
      box("Workspace.Build.B", [v, v, 0], [2, 2, 2], theta, flags),
      box("Workspace.Build.C", [2 * v, 2 * v, 0], [2, 2, 2], theta, flags),
    ];
    const request = assembly(parts.map(part => part.path));
    const before = JSON.stringify(parts), pass = scanNativeContacts(snapshot(parts), request);
    expect(pass.status).toBe("passed");
    expect(pass.clean).toBe(true);
    expect(pass.queryFlags).toMatchObject({ canQueryFalse: 3, canCollideFalse: 3, outsideWorkspace: 3 });
    expect(JSON.stringify(parts)).toBe(before);
    parts[2] = box(parts[2].path, [3 * v, 3 * v, 0], [2, 2, 2], theta, flags);
    const fail = scanNativeContacts(snapshot(parts), request);
    expect(fail.clean).toBe(false);
    expect(fail.assemblies[0].status).toBe("failed");
    expect(fail.assemblies[0].components).toHaveLength(2);
  });

  it("handles boxes with different orientations and rejects overlapping AABBs without surface contact", () => {
    const touch = snapshot([box("a"), box("b", [1 + Math.SQRT2, 0, 0], [2, 2, 2], Math.PI / 4)]);
    expect(scanNativeContacts(touch, assembly(["a", "b"], { tolerance: 0 })).clean).toBe(true);
    const separate = snapshot([
      box("a", [0, 0, 0], [10, 0.5, 0.5], Math.PI / 4),
      box("b", [0, 1, 0], [10, 0.5, 0.5], Math.PI / 4),
    ]);
    expect(scanNativeContacts(separate, assembly(["a", "b"])).status).toBe("failed");
  });

  it("applies Euclidean tolerance instead of accepting a diagonal gap from per-axis padding", () => {
    const parts = [box("a"), box("b", [2.009, 2.009, 0])];
    expect(scanNativeContacts(snapshot(parts), assembly(["a", "b"], { tolerance: 0.01 })).clean).toBe(false);
    expect(scanNativeContacts(snapshot(parts), assembly(["a", "b"], { tolerance: 0.013 })).clean).toBe(true);
  });

  it("accepts overlap as geometric connectivity without treating it as structural/runtime certification", () => {
    const result = scanNativeContacts(snapshot([box("a"), box("b", [0.5, 0, 0])]), assembly(["a", "b"]));
    expect(result.clean).toBe(true);
    expect(result.coverage.unchecked).toContain("structural strength");
  });

  it.each([
    { class: "MeshPart", shape: "Block" },
    { class: "WedgePart", shape: "Wedge" },
    { class: "Part", shape: "Cylinder" },
    { class: "Part", shape: "Ball" },
    { class: "UnionOperation", shape: "Block" },
    { class: "Part", shape: "Block", assets: [{ kind: "SpecialMesh" }] },
    { class: "Part", shape: "Block", hasGeometryOverride: true },
  ])("keeps unsupported surfaces unverified even when bounds intersect: %j", extra => {
    const result = scanNativeContacts(snapshot([box("a"), box("b", [0, 0, 0], [2, 2, 2], 0, extra)]), assembly(["a", "b"]));
    expect(result.status).toBe("unverified");
    expect(result.clean).toBe(false);
    expect(result.coverage.status).toBe("partial");
    expect(result.coverage.unsupported).toHaveLength(1);
  });

  it("refuses rounded, nonorthonormal, ambiguous and incomplete native evidence", () => {
    const corruptions = [
      snapshot([box("a", [0, 0, 0], [2, 2, 2], 0, { cframe: undefined })]),
      snapshot([box("a", [0, 0, 0], [2, 2, 2], 0, { exactSize: undefined })]),
      snapshot([box("a", [0, 0, 0], [2, 2, 2], 0, { hasGeometryOverride: undefined })]),
      snapshot([box("a", [0, 0, 0], [2, 2, 2], 0, { cframe: [0, 0, 0, 2, 0, 0, 0, 1, 0, 0, 0, 1] })]),
      snapshot([box("a"), box("a")]),
      snapshot([box("a")], { truncated: true }),
      snapshot([box("a")], { coverage: "truncated" }),
      snapshot([box("a")], { totalParts: 2 }),
    ];
    for (const dump of corruptions) expect(scanNativeContacts(dump, assembly(["a"])).status).toBe("unverified");
    expect(scanNativeContacts(snapshot([box("a")]), assembly(["outside-region"])).clean).toBe(false);
  });
});

describe("declared assemblies and required attachments", () => {
  it("connects nested subgroups through their declared parent instead of guessing leaf-model ownership", () => {
    const dump = snapshot([
      box("Workspace.Build.Left.A", [0, 0, 0]),
      box("Workspace.Build.Bridge", [2, 0, 0]),
      box("Workspace.Build.Right.B", [4, 0, 0]),
    ]);
    const result = scanNativeContacts(dump, { assemblies: [
      { id: "left", parts: [dump.parts[0].path] },
      { id: "right", parts: [dump.parts[2].path] },
      { id: "whole", parts: [dump.parts[1].path], includes: ["left", "right"] },
    ] });
    expect(result.clean).toBe(true);
    expect(result.assemblies[2].components?.[0]).toHaveLength(3);
  });

  it("does not let incidental pair contact satisfy a specified attachment endpoint", () => {
    const dump = snapshot([box("a"), box("b", [2, 0, 0])]);
    const joint = { id: "required", a: { part: "a", point: [1, 0, 0] }, b: { part: "b", point: [-1, 0, 0] } };
    const result = scanNativeContacts(dump, { ...assembly(["a", "b"]), attachments: [joint] });
    expect(result.clean).toBe(true);
    const failed = scanNativeContacts(dump, {
      ...assembly(["a", "b"]), attachments: [{ ...joint, b: { part: "b", point: [-1, 1, 0] } }],
    });
    expect(failed.assemblies[0].status).toBe("passed");
    expect(failed.attachments[0]).toMatchObject({ status: "failed", distance: 1 });
    expect(failed.clean).toBe(false);
  });

  it("checks required local endpoints against actual box surfaces and world rotations", () => {
    const dump = snapshot([box("a", [0, 0, 0], [2, 2, 2], Math.PI / 2), box("b", [0, 2, 0], [2, 2, 2], Math.PI / 2)]);
    const joint = { id: "ends", a: { part: "a", point: [1, 0, 0] }, b: { part: "b", point: [-1, 0, 0] } };
    expect(scanNativeContacts(dump, { attachments: [joint] }).clean).toBe(true);
    const inside = snapshot([box("a"), box("b")]);
    const result = scanNativeContacts(inside, { attachments: [{ ...joint, a: { part: "a", point: [0, 0, 0] }, b: { part: "b", point: [0, 0, 0] } }] });
    expect(result.status).toBe("failed");
    expect(result.attachments[0].reasons).toContain("Declared attachment endpoint is not on its box surface");
    const outsideCorner = scanNativeContacts(inside, { tolerance: 0.01, attachments: [{ ...joint, a: { part: "a", point: [1.009, 1.009, 0] }, b: { part: "b", point: [1.009, 1.009, 0] } }] });
    expect(outsideCorner.status).toBe("failed");
  });

  it("reports missing/cyclic declarations, exhausted budgets and unreferenced geometry honestly", () => {
    const dump = snapshot([box("a"), box("b", [2, 0, 0]), box("c", [4, 0, 0])]);
    const budget = scanNativeContacts(dump, assembly(["a", "b", "c"], { maxPairs: 1 }));
    expect(budget.status).toBe("unverified");
    expect(budget.coverage).toMatchObject({ status: "partial", pairsChecked: 1, budgetExceeded: true });
    expect(scanNativeContacts(dump, { assemblies: [{ id: "root", includes: ["missing"] }] }).clean).toBe(false);
    expect(scanNativeContacts(dump, { assemblies: [{ id: "a", includes: ["b"] }, { id: "b", includes: ["a"] }] }).clean).toBe(false);
    const scoped = scanNativeContacts(dump, assembly(["a"]));
    expect(scoped.clean).toBe(true);
    expect(scoped.coverage.unreferencedParts).toBe(2);
  });

  it("validates bounded declarations before executing geometry work", () => {
    expect(nativeContactOptionsSchema.safeParse({}).success).toBe(false);
    expect(nativeContactOptionsSchema.safeParse(assembly(["a"], { tolerance: -1 })).success).toBe(false);
    expect(nativeContactOptionsSchema.safeParse({ assemblies: [{ id: "same", parts: ["a"] }, { id: "same", parts: ["b"] }] }).success).toBe(false);
    expect(nativeContactOptionsSchema.safeParse({ attachments: [{ id: "bad", a: { part: "a" }, b: { part: "b" } }] }).success).toBe(false);
  });

  it("retains engine query diagnostics and fails closed with an older plugin", () => {
    const legacy = { counts: { nearGaps: 0 }, coverage: { queryEvidence: { status: "filtered-or-incomplete", outsideWorkspace: 2 } } };
    const older = addNativeContactReport(legacy, assembly(["a", "b"]));
    expect(older.contacts).toMatchObject({ status: "unverified", clean: false });
    const report = addNativeContactReport({ ...legacy, contactGeometry: snapshot([box("a"), box("b", [2, 0, 0])]) }, assembly(["a", "b"]));
    expect(report.contacts.clean).toBe(true);
    expect(report.coverage).toEqual(legacy.coverage);
    expect(report).not.toHaveProperty("contactGeometry");
  });
});
