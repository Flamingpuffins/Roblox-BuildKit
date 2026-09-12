import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const source = (name: string) => readFileSync(new URL(`../plugin/src/${name}.luau`, import.meta.url), "utf8");
describe("avatar Stage/Mirror plugin contract", () => {
  it("compiles the changed plugin modules in the vendored Luau runtime", async () => {
    const { LuauState } = await import("../viewer/vendor/luau-web/src/index.js?runtime=asyncify");
    const state = await LuauState.createAsync();
    try {
      for (const name of ["10-geometry", "20-detail", "100-handlers", "150-avatar-preview"]) {
        expect(typeof state.loadstring(source(name), name, true)).toBe("function");
      }
    } finally { state.destroy(); }
  });
  it("binds the private inserter before the build handler and preserves outfit identity", () => {
    const handlers = source("100-handlers");
    expect(handlers.indexOf("local insertAvatar\n")).toBeLessThan(handlers.indexOf("AvatarPreview.build(spec"));
    expect(handlers).toContain("insertAvatar = function(args, returnModel)");
    expect(handlers).toContain("Detail.adoptModel(model, args.parent)");
    expect(handlers).toContain('model:SetAttribute("BuildKitAvatarOutfit", HttpService:JSONEncode({');
    expect(handlers).toContain("if not isAvatarPreview then");
  });
  it("extracts real legacy outfits and HRP-relative live pose rather than empty avatar substitutes", () => {
    const geometry = source("10-geometry");
    expect(geometry).toContain("description:GetAccessories(true)");
    expect(geometry).not.toContain("humanoid:GetAccessories(true)");
    expect(geometry).toContain("typeId = typeId");
    expect(geometry).toContain("local root = rootPart.CFrame");
    expect(geometry).toContain("joint.C0:Inverse() * joint.Part0.CFrame:Inverse() * joint.Part1.CFrame * joint.C1");
    expect(geometry).toContain("if not admitted[child] then complete = false end");
    expect(geometry).toContain("#avatars >= 32");
  });
  it("centers whole avatars and cleans up a failed placement", () => {
    const avatar = source("150-avatar-preview");
    expect(avatar).toContain("MAX_POSE_JOINTS = 64");
    expect(avatar).toContain("model:ScaleTo(scale)");
    expect(avatar).toContain("pivotWorld(model, CFrame.new(destination) * turn * CFrame.new(-afterCenter))");
    expect(avatar).toContain("model:Destroy()");
    expect(avatar).toContain("local poseOk, poseJson = pcall");
    expect(avatar).not.toContain("math.max(original.");
  });
});
