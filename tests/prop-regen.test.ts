import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const source = (name: string) => readFileSync(new URL(`../plugin/src/${name}`, import.meta.url), "utf8");
const builders = source("80-builders.luau");
const parametric = source("30-parametric.luau");
const embedded = source("60-prop-regen.luau");

describe("parametric regeneration safeguards", () => {
  it("regenerates only for geometry attributes, not ownership metadata", () => {
    expect(parametric).toContain("local REGEN_ATTRIBUTES = { Scale = true, Width = true, Height = true, Depth = true, Color = true }");
    expect(parametric).toContain("if not REGEN_ATTRIBUTES[attr] or _regenBusy[model] or _pending[model] then return end");
    expect(parametric).toContain('model:SetAttribute("BuildKitRegenPivotOffset", root:ToObjectSpace(model:GetPivot()))');
  });

  it("keeps the authored root, ownership, and unrelated children across both regen paths", () => {
    for (const regen of [builders, embedded]) {
      expect(regen).toContain("BuildKitGenerated");
      expect(regen).toContain("BuildKitBuildId");
      expect(regen).toContain("BuildKitOwned");
      expect(regen).toContain("local genericGenerated = not managed");
      expect(regen).toContain("refuses a mixed generated/unowned subtree");
      expect(regen).toContain("cannot identify legacy geometry safely");
      expect(regen).toContain("BuildKitRegenPivotOffset");
      expect(regen).not.toContain("GetPivot().Position");
      expect(regen).not.toContain("model:PivotTo(root * pivotOffset)");
    }
    expect(builders).toContain("model.PrimaryPart = created[1] or model:FindFirstChildWhichIsA(\"BasePart\")");
    expect(builders).toContain("generatedPrimary = model.PrimaryPart");
    expect(builders).toContain("local artifacts = {}");
    expect(builders).toContain("table.insert(artifacts, child)");
    expect(builders).toContain("for _, artifact in ipairs(artifacts) do");
    expect(embedded).toContain("if child ~= script and isGenerated(child) then child:Destroy() end");
    expect(embedded).toContain("descendant:SetAttribute(\"BuildKitOwned\", true)");
    expect(embedded).toContain("p.CFrame = rootRotation * p.CFrame");
    expect(embedded).toContain("local ok, result = pcall(function()");
    expect(embedded).toContain("\n\tend)\n\tbuilding = false");
    expect(embedded.indexOf("markGenerated(p)")).toBeGreaterThan(embedded.indexOf("if ps.fx"));
    expect(embedded).not.toContain("for _, child in ipairs(model:GetDescendants()) do");
    expect(builders).toContain("local rootRotation = root * CFrame.new(-root.Position)");
    expect(builders).toContain("if not builtOk then error(builtResult) end");
    expect(builders).toContain("pivotOffset = root:ToObjectSpace(model:GetPivot())");
  });
});
