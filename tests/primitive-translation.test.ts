import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { scanNativeContacts } from "../src/native-contact-qa.js";
const source = (name: string) => readFileSync(new URL(`../plugin/src/${name}`, import.meta.url), "utf8");
const fixture = JSON.parse(readFileSync(new URL("./fixtures/primitive-translation-v1.json", import.meta.url), "utf8"));
const stub = readFileSync(new URL("./fixtures/primitive-roblox-stub.luau", import.meta.url), "utf8");
const fxParts = source("50-fx-parts.luau");
const runtimeModule = source("60-prop-regen.luau");
const runtime = runtimeModule.match(/local PROP_REGEN_SOURCE = \[==\[([\s\S]*?)\]==\]/)![1];
const initial = fxParts.slice(fxParts.indexOf("local FxParts = {}"), fxParts.indexOf("-- Embedded in every built prop"));
const preset = source("70-prop-presets.luau");
const scaleP = preset.slice(preset.indexOf("local function scaleP("), preset.indexOf("-- Opt-in CSG for props:"));
const geometry = source("10-geometry.luau");
const serializer = geometry.slice(geometry.indexOf("local function sceneDump("), geometry.indexOf("local totalByNode, dumpedByNode = partCounts(parts, inst, entryByPart, cache)")) + "return out end";
const assetsSerializer = geometry.slice(geometry.indexOf("local function assetsOf("), geometry.indexOf("-- Compact recursive scene readback:"));
function fromLuau(value: any): any {
  if (Array.isArray(value)) return value.map(fromLuau);
  if (!value || typeof value !== "object" || typeof value.get !== "function") return value;
  const keys = value.keys();
  if (keys.length && keys.every((key: unknown) => Number.isInteger(key))) return keys.sort((a: number,b: number) => a-b).map((key: unknown) => fromLuau(value.get(key)));
  return Object.fromEntries(keys.map((key: unknown) => [key, fromLuau(value.get(key))]));
}
function lua(value: any): string {
  if (Array.isArray(value)) return `{${value.map(lua).join(",")}}`;
  if (value && typeof value === "object") return `{${Object.entries(value).map(([k,v]) => `[${JSON.stringify(k)}]=${lua(v)}`).join(",")}}`;
  return value === null ? "nil" : JSON.stringify(value);
}
let state: any;
beforeAll(async () => {
  const { LuauState } = await import("../viewer/vendor/luau-web/src/index.js?runtime=asyncify");
  state = await LuauState.createAsync();
});
afterAll(() => state?.destroy());

describe("primitive translation v1", () => {
  it.each(["none", "SpecialMesh", "BlockMesh", "CylinderMesh"])("uses native child readback to classify %s geometry for contact QA", async meshClass => {
    const result = await state.loadstring(`
${stub}
local part=Instance.new("Part")
part.Name="Box"
part.Shape=Enum.PartType.Block
part.Size=Vector3.new(2,2,2)
part.CFrame=CFrame.new()
part.Color=Color3.fromRGB(100,120,140)
if ${JSON.stringify(meshClass)} ~= "none" then
  local child={ClassName=${JSON.stringify(meshClass)}}
  function child:IsA(name) return name==self.ClassName or name=="DataModelMesh" end
  part.children={child}
end
local function partsOf() return {part} end
local function fullPathOf() return "Fixture.Box" end
local function relativePathOf() return "Box" end
local function shapeOf(p) return p.Shape.Name end
local function visualFields() return {} end
${assetsSerializer}
${serializer}
return sceneDump({},10,nil,true)[1]
`, `mesh-override-${meshClass}`, true)();
    const native = fromLuau(result[0]);
    expect(native.hasGeometryOverride).toBe(meshClass !== "none");
    expect(native.assets).toBeUndefined(); // Real assetsOf does not emit DataModelMesh records.
    const report = scanNativeContacts({ parts: [native], coverage: "complete", dumped: 1, totalParts: 1 }, { assemblies: [{ id: "body", parts: [native.fullPath] }] });
    expect(report.status).toBe(meshClass === "none" ? "passed" : "unverified");
    expect(report.clean).toBe(meshClass === "none");
    if (meshClass !== "none") expect(report.coverage.unsupported).toHaveLength(1);
  });

  it("keeps the standalone normalization copy identical and compiles the native observation probe", () => {
    const normalization = (text: string) => text.match(/-- BEGIN PRIMITIVE NORMALIZATION V1[^\n]*\n([\s\S]*?)-- END PRIMITIVE NORMALIZATION V1/)![1];
    expect(normalization(fxParts)).toBe(normalization(runtime));
    const observed = JSON.parse(readFileSync(new URL(`./fixtures/${fixture.nativeObservation.evidence}`, import.meta.url), "utf8"));
    expect(fixture.nativeObservation).toMatchObject({ status: "observed", studioVersion: observed.studioVersion });
    expect(observed.workspaceUnchanged).toBe(true);
    expect(observed.cases).toHaveLength(fixture.cases.reduce((count: number, item: any) => count + item.scales.length, 0));
    for (const item of fixture.cases) for (const scaled of item.scales) {
      const native = observed.cases.find((row: any) => row.id === item.id && row.scale === scaled.scale);
      expect(native.authored).toEqual(item.part);
      // Part Size storage in this measured version is float32; this verifies
      // normalization assignments separately from version-specific color storage.
      expect(native.nativeSize).toEqual(scaled.size.map(Math.fround));
      expect(native.color).toEqual(native.colorNormalized.map((channel: number) => Math.floor(channel * 255 + 0.5)));
    }
    expect(typeof state.loadstring(readFileSync(new URL("./fixtures/primitive-translation-native.luau", import.meta.url), "utf8"), "native-observation", true)).toBe("function");
  });

  it.each(fixture.cases)("preserves $id across initial construction, Scale regeneration and precise serialization", async (testCase: any) => {
    const result = await state.loadstring(`
${stub}
local case = ${lua(testCase)}
local expectedClass = case.part.shape == "wedge" and "WedgePart" or "Part"
local PART_SHAPES = {box=Enum.PartType.Block,cylinder=Enum.PartType.Cylinder,ball=Enum.PartType.Ball}
local function colorOf(arr,default) return arr and Color3.fromRGB(table.unpack(arr)) or default end
local function matOf(_,default) return default end
local function attachFx() error("FX are outside this fixture") end
${scaleP}
${initial}
local function close(a,b) assert(math.abs(a-b)<1e-10, tostring(a).." != "..tostring(b)) end
local attrs = {Scale=1, BuildKitParts="fixture", BuildKitSpec="spec", BuildKitRegenPivotOffset=CFrame.new()}
local children = {}
local changed
local model = {Name="TranslationFixture"}
function model:GetAttribute(key) return attrs[key] end
function model:SetAttribute(key,value) attrs[key]=value end
function model:GetPivot() return self.PrimaryPart and self.PrimaryPart.CFrame or CFrame.new() end
function model:GetChildren() local out={} for _,p in ipairs(children) do if not p.destroyed then table.insert(out,p) end end return out end
function model:GetDescendants() return self:GetChildren() end
function model:GetAttributeChangedSignal(name) assert(name=="Scale") return {Connect=function(_,f) changed=f end} end
local originalNew=Instance.new
Instance.new=function(class) local p=originalNew(class) table.insert(children,p) return p end
local script = {Parent=model}
local game = {GetService=function() return {JSONDecode=function(_,s) return s=="fixture" and {case.part} or {center={0,0,0}} end} end}
${runtime}
assert(type(changed)=="function")
local function partsOf() return model:GetChildren() end
local function fullPathOf() return "Fixture.Part" end
local function relativePathOf() return "Part" end
local function shapeOf(p) return p.ClassName=="WedgePart" and "Wedge" or p.Shape.Name end
local function visualFields() return {} end
local function assetsOf() return {} end
${serializer}
for _,expected in ipairs(case.scales) do
  attrs.Scale=expected.scale
  changed() -- execute the real embedded Script's Scale callback
  local native=model.PrimaryPart
  local initialPart=makePart({},scaleP(case.part,expected.scale),0,0,0)
  initialPart.destroyed=true -- keep the model's test collection limited to its runtime part
  assert(native.ClassName==expectedClass and initialPart.ClassName==expectedClass)
  if expectedClass=="Part" then assert(native.Shape==initialPart.Shape) end
  for i,key in ipairs({"X","Y","Z"}) do close(native.Size[key],expected.size[i]) close(initialPart.Size[key],expected.size[i]) end
  local a,b={native.CFrame:GetComponents()},{initialPart.CFrame:GetComponents()}
  for i=1,12 do close(a[i],b[i]) end
  for i,key in ipairs({"R","G","B"}) do close(native.Color[key],case.part.color[i]/255) close(native.Color[key],initialPart.Color[key]) end
  local dump=sceneDump(model,10,nil,true)
  assert(#dump==1)
  for i,key in ipairs({"R","G","B"}) do
    assert(dump[1].colorNormalized[i]==native.Color[key])
    assert(dump[1].color[i]==math.floor(native.Color[key]*255+0.5))
  end
  for i=1,12 do close(dump[1].cframe[i],a[i]) end
  assert(dump[1].inWorkspace==false and dump[1].canQuery==true)
end
return true
`, `primitive-${testCase.id}`, true)();
    expect(result).toEqual([true]);
  });

  it("keeps editor Scale regeneration on the same builder and avoids rounding Color attributes", () => {
    const builders = source("80-builders.luau");
    expect(builders).toContain("created[i] = makePart(model, scaleP(ps, k), c[1], c[2], c[3])");
    expect(builders).toContain('if type(sc) == "number" then spec.scale = sc end');
    expect(builders).toContain("local builtOk, builtResult = pcall(fn, spec, nil, preparedMesh)");
    expect(builders).toContain("spec.color = { col.R * 255, col.G * 255, col.B * 255 }");
  });
});
