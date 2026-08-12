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

  it("rejects clearly expired edit and runtime commands before dispatch", async () => {
    const source = await readFile(path.resolve("plugin", "BuildKitPlugin.luau"), "utf8");
    expect(source.match(/local function commandIsStale\(cmd\)/g)).toHaveLength(2);
    expect(source.match(/cmd\.deadline <= DateTime\.now\(\)\.UnixTimestampMillis/g)).toHaveLength(2);
    expect(source).toContain('stale = true, error = "runtime command deadline expired before execution"');
    expect(source).toContain('stale = true, error = "plugin command deadline expired before execution"');
  });

  it("builds parametric regeneration in scratch before replacing owned geometry", async () => {
    const source = await readFile(path.resolve("plugin", "BuildKitPlugin.luau"), "utf8");
    const start = source.indexOf("regenBuildKit = function(model)");
    const end = source.indexOf("-- ---------- GUI builder", start);
    const regen = source.slice(start, end);
    expect(start).toBeGreaterThanOrEqual(0);
    expect(regen).toContain('local scratch = Instance.new("Model")');
    expect(regen).toContain("_regenTarget = scratch");
    expect(regen).toContain("local okBuild, buildErr = pcall(fn, spec)");
    expect(regen.indexOf("pcall(fn, spec)")).toBeLessThan(regen.indexOf("child:Destroy()"));
    expect(regen).toContain("child:GetAttribute(GENERATED_CHILD_ATTRIBUTE) == true");
    expect(regen).toContain("_regenTarget = nil");
    expect(regen).toContain("_regenBusy[model] = nil");
    expect(regen).toContain("error(message, 0)");
  });

  it("reapplies persisted quality before swapping regenerated geometry", async () => {
    const source = await readFile(path.resolve("plugin", "BuildKitPlugin.luau"), "utf8");
    const start = source.indexOf("regenBuildKit = function(model)");
    const end = source.indexOf("-- ---------- GUI builder", start);
    const regen = source.slice(start, end);
    expect(start).toBeGreaterThanOrEqual(0);
    expect(regen).toContain("applyQuality(scratch, spec)");
    expect(regen.indexOf("pcall(fn, spec)")).toBeLessThan(regen.indexOf("applyQuality(scratch, spec)"));
    expect(regen.indexOf("applyQuality(scratch, spec)")).toBeLessThan(regen.indexOf("markGeneratedChildren(scratch)"));
    expect(regen.indexOf("applyQuality(scratch, spec)")).toBeLessThan(regen.indexOf("child:Destroy()"));
  });

  it("persists prop CSG without applying the generic shell union twice", async () => {
    const source = await readFile(path.resolve("plugin", "BuildKitPlugin.luau"), "utf8");
    const propStart = source.indexOf("local function buildProp(spec)");
    const propEnd = source.indexOf("-- a wall along an axis", propStart);
    const prop = source.slice(propStart, propEnd);
    const qualityStart = source.indexOf("local function applyQuality(model, spec)");
    const qualityEnd = source.indexOf("-- Generic primitive", qualityStart);
    const quality = source.slice(qualityStart, qualityEnd);
    expect(propStart).toBeGreaterThanOrEqual(0);
    expect(prop).toContain("local wantCsg = spec.csg");
    expect(source).not.toContain("spec.csg = nil");
    expect(prop).toContain("if wantCsg and csgProp(model) then");
    expect(qualityStart).toBeGreaterThanOrEqual(0);
    expect(quality).toContain('if spec.csg and spec.kind ~= "prop" then pcall(csgShell, model) end');
    expect(source).toContain("HttpService:JSONEncode(spec)");
    expect(source.indexOf("applyQuality(model, spec)", source.indexOf("function handlers.build(spec)")))
      .toBeLessThan(source.indexOf("tagBuildKit(model, spec)", source.indexOf("function handlers.build(spec)")));
  });

  it("samples style analysis over parts while keeping exact rotated bounds", async () => {
    const source = await readFile(path.resolve("plugin", "BuildKitPlugin.luau"), "utf8");
    const start = source.indexOf("function handlers.style_scan(args)");
    const end = source.indexOf("-- rbx_building_sheet", start);
    const scan = source.slice(start, end);
    expect(scan).toContain("local allParts = {}");
    expect(scan).toContain('if not part:IsA("Terrain")');
    expect(scan).toContain("local partCount = #allParts");
    expect(scan).toContain("local d = allParts[i]");
    expect(scan).toContain("local center, half = worldAABB(part)");
    expect(scan).toContain("thinAxis = d.CFrame.UpVector");
    expect(scan).toContain("isVertical = math.abs(thinAxis.Y) < 0.5");
    expect(scan).toContain("footprintArea = s.X * s.Y");
    expect(scan).not.toContain("scannedParts * stride");
  });

  it("defaults environment application to replacement and reports guarded removals", async () => {
    const source = await readFile(path.resolve("plugin", "BuildKitPlugin.luau"), "utf8");
    const start = source.indexOf("function handlers.style_apply_env(args)");
    const end = source.indexOf("-- Isolate:", start);
    const apply = source.slice(start, end);
    expect(apply).toContain('local mode = args.mode or "replace"');
    expect(apply).toContain('mode ~= "replace" and mode ~= "merge"');
    expect(apply).toContain("supportedEffects[child.ClassName] and not usedEffects[child]");
    expect(apply).toContain("local effectPools, usedEffects, usedCounts = {}, {}, {}");
    expect(apply).toContain("local ok = pcall(function() inst:Destroy() end)");
    expect(apply).toContain("removedCount = #removed");
    expect(apply.indexOf('recorded("BuildKit style apply"')).toBeLessThan(apply.indexOf("removeInst(child)"));
  });

  it("defensively rejects scalar GUI theme groups inside the plugin", async () => {
    const source = await readFile(path.resolve("plugin", "BuildKitPlugin.luau"), "utf8");
    expect(source).toContain("GUI theme override must be a table");
    expect(source).toContain("GUI theme group '");
  });

  it("consumes fit in the plugin QA handler and keeps cross-assembly fit opt-in", async () => {
    const source = await readFile(path.resolve("plugin", "BuildKitPlugin.luau"), "utf8");
    expect(source).toContain("return qaScan(args)");
    expect(source).toContain("args.fit = args.fit == true");
    expect(source).toContain("if args.fit and assemblyId(a) ~= assemblyId(b) then");
    expect(source).toContain("fitGaps = fitGaps");
  });

  it("uses a rotation-aware spatial broad phase with exact checks and no 1200-part skip", async () => {
    const source = await readFile(path.resolve("plugin", "BuildKitPlugin.luau"), "utf8");
    expect(source).toContain("local function spatialBroadPhase(parts, bounds, margin)");
    expect(source).toContain("local function exactOverlapPair(a, b)");
    expect(source).toContain("local candidates = spatialBroadPhase(parts, AB, args.fit and 0.6 or 0)");
    expect(source).toContain("exactChecks = #candidates");
    expect(source).toContain("sampleCap = SAMPLE_CAP");
    expect(source).toContain("scannedParts = n");
    expect(source).toContain("completeness = coverage.complete");
    expect(source).not.toContain("overlap scan skipped");
    expect(source).not.toContain("local CAP = 1200");
  });

  it("preserves generated glazing defaults and explicit physics precedence", async () => {
    const source = await readFile(path.resolve("plugin", "BuildKitPlugin.luau"), "utf8");
    expect(source).toContain("local declaredGlazing = ps.glazing == true");
    expect(source).toContain('if ps.transparency == nil then p.Transparency = 0.35 end');
    expect(source).toContain('if ps.canCollide == nil then p.CanCollide = false end');
    expect(source.match(/if ps\.canQuery == nil then p\.CanQuery = false end/g)?.length).toBeGreaterThanOrEqual(2);
    expect(source).toContain('if ps.canTouch == nil then p.CanTouch = false end');
    expect(source).toContain('if ps.canCollide ~= nil then p.CanCollide = ps.canCollide end');
    expect(source).toContain('if ps.canQuery ~= nil then p.CanQuery = ps.canQuery end');
    expect(source).toContain('if ps.canTouch ~= nil then p.CanTouch = ps.canTouch end');
    expect(source).toContain('p.Material == Enum.Material.Glass and p:GetAttribute("BuildKitGlazing") ~= true');
  });

  it("tags every generated model before the parametric-kind guard", async () => {
    const source = await readFile(path.resolve("plugin", "BuildKitPlugin.luau"), "utf8");
    const start = source.indexOf("local function tagBuildKit(model, spec)");
    const end = source.indexOf("local function watchBuildKit", start);
    const tag = source.slice(start, end);
    const guard = tag.indexOf("if not PARAMETRIC_KINDS[spec.kind] then return end");
    expect(start).toBeGreaterThanOrEqual(0);
    expect(guard).toBeGreaterThan(0);
    expect(tag.indexOf("BuildKitPlanId")).toBeLessThan(guard);
    expect(tag.indexOf("BuildKitRole")).toBeLessThan(guard);
    expect(tag.indexOf("BuildKitProtectedCirculation")).toBeLessThan(guard);
    expect(tag.indexOf("markGeneratedChildren(model)")).toBeLessThan(guard);
    expect(tag.indexOf("BuildKitKind", guard)).toBeGreaterThan(guard);
  });

  it("requires pairwise relation declarations for seating and butt-joint fixes", async () => {
    const source = await readFile(path.resolve("plugin", "BuildKitPlugin.luau"), "utf8");
    expect(source).toContain("attrRefMatches(a, b) and attrRefMatches(b, a)");
    expect(source).toContain("sharedPairOrGroupId");
    expect(source).toContain('{ "BuildKitPairId", "BuildKitGroupId" }');
    const relationStart = source.indexOf("local function explicitlyRelated");
    const relationEnd = source.indexOf("local function isSupportSurface", relationStart);
    const relation = source.slice(relationStart, relationEnd);
    expect(relation).not.toContain("or ar ==");
    expect(relation).not.toContain("BuildKitTrimJoint");
    const buttStart = source.indexOf("local function isDeclaredButtJoint");
    const buttEnd = source.indexOf("-- Geometric lint", buttStart);
    expect(source.slice(buttStart, buttEnd)).toContain("if not explicitlyRelated(a, b) then return false end");
  });

  it("plumbs exact-query failures into coverage and reports capped fix batches", async () => {
    const source = await readFile(path.resolve("plugin", "BuildKitPlugin.luau"), "utf8");
    expect(source).toContain('if not ok then return "failed", false');
    expect(source).toContain("overlapFailureTotal");
    expect(source).toContain("clearanceFailureTotal");
    expect(source).toContain("complete = not overlapIncomplete");
    expect(source).toContain('category = "clearance"');
    expect(source).toContain("zFixSkipped");
    expect(source).toContain("fix skipped:");
  });

  it("bounds nearest-gap broadphase work and preserves scan attributes", async () => {
    const source = await readFile(path.resolve("plugin", "BuildKitPlugin.luau"), "utf8");
    expect(source).toContain("local bucketSize = math.max(8, expansion * 2 + 1)");
    expect(source).toContain("local row = seen[i]");
    expect(source).not.toContain("spatialBroadPhase(ps, AB, 64)");
    expect(source).toContain("local componentBounds, roots = {}, {}");
    expect(source).toContain("attributes = simpleAttributes(part)");
  });

  it("uses Roblox typeof for Vector3 construction defaults", async () => {
    const source = await readFile(path.resolve("plugin", "BuildKitPlugin.luau"), "utf8");
    expect(source).toContain('typeof(rootAttrs.BuildKitRoomSize) == "Vector3"');
    expect(source).not.toContain('type(rootAttrs.BuildKitRoomSize) == "Vector3"');
  });

  it("restricts generated seating/joint corrections and protects circulation volumes", async () => {
    const source = await readFile(path.resolve("plugin", "BuildKitPlugin.luau"), "utf8");
    expect(source).toContain("isGeneratedPart");
    expect(source).toContain("safe threshold");
    expect(source).toContain("BuildKitSupportSurface");
    expect(source).toContain("BuildKitJointWith");
    expect(source).toContain("BuildKitProtectedCirculation");
    expect(source).toContain("clearanceIntersections");
    expect(source).toContain("verificationBlocked = clearanceBlocked");
    expect(source).toContain('recorded("BuildKit qa trim generated butt joints"');
  });
});
