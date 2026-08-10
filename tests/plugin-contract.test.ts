import { describe, expect, it } from "vitest";
import { readFile } from "node:fs/promises";
import path from "node:path";

describe("Studio plugin contracts used by sheets and map reconciliation", () => {
  it("keeps template appearance, transform, pivot, and revision metadata wired", async () => {
    const source = await readFile(path.resolve("plugin", "BuildKitPlugin.luau"), "utf8");
    expect(source).toContain("if ps.color == nil and spec.color ~= nil then ps.color = spec.color end");
    expect(source).toContain("if ps.material == nil and spec.material ~= nil then ps.material = spec.material end");
    expect(source.match(/ps\.groupRot/g)?.length).toBeGreaterThanOrEqual(4);
    expect(source).toContain("bboxCenterLocal =");
    expect(source).toContain("BuildKitPlanDigest");
    expect(source).toContain("BuildKitStructureRotationY");
  });
});
