import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { parseUiDocument } from "../src/ui-workbench.js";
import { exportReactLua } from "../src/ui-react-export.js";
import { importLibraryHud } from "../src/ui-library-import.js";
import { flattenShapePath, sampleAnimation, validateAnimation } from "../viewer/ui-effects.js";

const clip = { id: "fade", trigger: "show", keyframes: [{ time: 0, values: { opacity: 0, offset: [0, 20] } }, { time: 1, values: { opacity: 1, offset: [0, 0] } }] };
function document(effects: Record<string, unknown> = {}) {
  return parseUiDocument({ version: 1, id: "effects", name: "Effects", theme: "clean", root: { id: "root", type: "panel", size: "320,240", children: [{ id: "button", type: "button", text: "Open", size: "120,40" }], ...effects }, initialState: { open: true }, interactions: [], bindings: [], images: [] });
}
describe("general HUD effects", () => {
  it("compiles and runs the native validator and sampler in Luau", async () => {
    const { LuauState } = await import("../viewer/vendor/luau-web/src/index.js?runtime=asyncify");
    const vm = await LuauState.createAsync();
    try {
      const source = readFileSync(new URL("../plugin/src/92-ui-effects.luau", import.meta.url), "utf8");
      const run = vm.loadstring(`local Effects=(function() ${source} end)()
        local clip={id="fade",trigger="hide",keyframes={{time=0,values={opacity=0,offset={0,20}}},{time=1,values={opacity=1,offset={0,0}}}}}
        local node={id="root",type="panel",shape={kind="path",path="M 0 0 L 100 0 Q 100 100 0 100 Z"},animations={clip}}
        Effects.validateTree(node,{})
        assert(#Effects.shapePoints(node.shape)==18)
        local sample=Effects.sample(clip,.5)
        assert(sample.opacity==.5 and sample.offset[2]==10)
        clip["repeat"]=-1
        assert(not pcall(Effects.validateTree,node,{}),"infinite exit accepted")
        return true`, "native-ui-effects", true);
      expect(await run()).toEqual([true]);
    } finally { vm.destroy(); }
  });
  it("runs native opacity composition, reset, delayed exits, and reopen cancellation", async () => {
    const { LuauState } = await import("../viewer/vendor/luau-web/src/index.js?runtime=asyncify");
    const vm = await LuauState.createAsync();
    try {
      const source = readFileSync(new URL("../plugin/src/92-ui-effects.luau", import.meta.url), "utf8");
      const run = vm.loadstring(`
        local clock=0
        local os={clock=function() return clock end}
        local function signal()
          local listeners={}
          return {Connect=function(_,fn) listeners[fn]=true; return {Disconnect=function() listeners[fn]=nil end} end,
            Fire=function() for fn in pairs(listeners) do fn() end end}
        end
        local heartbeat=signal(); local preferences={ReducedMotionEnabled=false}
        local game={GetService=function(_,name) return name=="RunService" and {Heartbeat=heartbeat} or preferences end}
        local Color3={new=function(r,g,b) return {R=r,G=g,B=b} end}
        Color3.fromRGB=function(r,g,b) return Color3.new(r/255,g/255,b/255) end
        local UDim={new=function(scale,offset) return {Scale=scale,Offset=offset} end}
        local UDim2={fromOffset=function(x,y) return {X=x,Y=y} end}
        local Enum={UserInputType={},KeyCode={}}
        local function mock(class,parent)
          local item={ClassName=class,Parent=parent,children={},attributes={},Position={},Size={},Rotation=0,Visible=true,
            BackgroundColor3=Color3.fromRGB(30,40,50),BackgroundTransparency=0,TextTransparency=.2,ImageTransparency=.4,
            TextColor3=Color3.fromRGB(200,100,25),Color=Color3.fromRGB(20,30,40),Thickness=2,Transparency=.3}
          if parent then table.insert(parent.children,item) end
          item.IsA=function(self,name) return name==self.ClassName or name=="GuiObject" and self.ClassName~="UIStroke" and self.ClassName~="ScreenGui" end
          item.GetAttribute=function(self,key) return self.attributes[key] end
          item.SetAttribute=function(self,key,value) self.attributes[key]=value end
          item.GetDescendants=function(self) local all={}; local function visit(n) for _,child in ipairs(n.children) do table.insert(all,child); visit(child) end end; visit(self); return all end
          item.FindFirstChild=function(self,name) for _,child in ipairs(self.children) do if child.Name==name then return child end end end
          item.FindFirstChildOfClass=function(self,name) for _,child in ipairs(self.children) do if child.ClassName==name then return child end end end
          item.IsDescendantOf=function(self,ancestor) local n=self.Parent; while n do if n==ancestor then return true end; n=n.Parent end; return false end
          for _,name in ipairs({"Destroying","MouseEnter","MouseLeave","SelectionGained","SelectionLost","InputBegan","Activated"}) do item[name]=signal() end
          return item
        end
        local Effects=(function() ${source} end)()
        local screen=mock("ScreenGui")
        local root=mock("Frame",screen); local text=mock("TextLabel",root); local image=mock("ImageLabel",root); local stroke=mock("UIStroke",text)
        local theme={palette={text={255,255,255}},shape={}}
        local exit={id="exit",trigger="hide",delay=.5,keyframes={{time=0,values={opacity=.5}},{time=.5,values={opacity=0}}}}
        local childNode={id="text",type="label",opacity=.5}
        local node={id="root",type="panel",opacity=.5,animations={exit},children={childNode}}
        local child=Effects.decorate(text,childNode,theme)
        local parent=Effects.decorate(root,node,theme)
        assert(math.abs(text.TextTransparency-.8)<.0001,"ancestor opacity multiplication")
        assert(math.abs(image.ImageTransparency-.7)<.0001,"image opacity")
        assert(math.abs(stroke.Transparency-.825)<.0001,"stroke opacity")
        child.apply({color={0,255,0},rotation=30}); child.reset()
        assert(text.TextColor3.R==200/255 and text.Rotation==0,"reset authored color and rotation")
        local runtime=Effects.runtime(node,{root=root,text=text},{},theme)
        runtime.setVisible("root",false)
        assert(root.Visible and root:GetAttribute("BuildKitUiClosing"),"exit must retain visible closing panel")
        assert(root.BackgroundTransparency==.5,"delay changed the baseline")
        clock=.1; runtime.setVisible("root",true); clock=2; heartbeat.Fire()
        assert(root.Visible and not root:GetAttribute("BuildKitUiClosing"),"stale exit hid reopened panel")
        runtime.setVisible("root",false); clock=2.75; heartbeat.Fire()
        assert(math.abs(root.BackgroundTransparency-.75)<.0001,"delayed exit sample")
        clock=3.1; heartbeat.Fire(); assert(not root.Visible,"exit never hid panel")
        runtime.setVisible("root",true); preferences.ReducedMotionEnabled=true; runtime.setVisible("root",false)
        assert(not root.Visible,"reduced motion waited for an exit")
        runtime.destroy()
        return true`, "native-effects-runtime-check", true);
      expect(await run()).toEqual([true]);
    } finally { vm.destroy(); }
  });
  it("round trips editable styles and animation clips without changing existing documents", () => {
    const value = document({ shape: { kind: "star" }, texture: { kind: "checker", size: [24, 24], tint: [30, 200, 255], opacity: .25 }, dropShadow: { offset: [2, 4], blur: 8 }, highlight: { thickness: 2 }, rotation: 12, opacity: .8, clip: false, locked: true, animations: [clip] });
    expect(parseUiDocument(JSON.stringify(value))).toEqual(value);
    expect(document().root).not.toHaveProperty("animations");
  });
  it("rejects unsafe, dangling, malformed and unbounded effects", () => {
    for (const effects of [{ opacity: 2 }, { shape: { kind: "path", path: '<svg onload="alert(1)">' } }, { texture: { kind: "image", image: "https://evil.test/a.png" } }, { texture: { kind: "image", image: "image:missing" } }, { animations: [{ ...clip, sourceId: "missing", trigger: "action" }] }, { animations: [{ ...clip, trigger: "state", stateKey: "missing" }] }, { animations: [{ ...clip, trigger: "hide", repeat: -1 }] }, { animations: [clip, clip] }]) expect(() => document(effects)).toThrow();
    expect(() => document({ animations: [{ ...clip, keyframes: [{ time: 0, values: { opacity: 0 } }, { time: 1, values: { rotation: 20 } }] }] })).toThrow("same non-empty property set");
    expect(() => document({ animations: [{ ...clip, keyframes: [{ time: 0, values: { textureOffset: [0, 0] } }, { time: 1, values: { textureOffset: [10, 10] } }] }] })).toThrow("requires a texture");
  });
  it("bounds paths and samples color/vector/scalar tracks deterministically", () => {
    expect(flattenShapePath("M 0 0 L 100 0 Q 100 100 0 100 Z")).toHaveLength(18);
    expect(() => flattenShapePath("M 0 0 L 100 0 L 0 100")).toThrow("close with Z");
    expect(() => flattenShapePath("M 0 0 L 101 0 L 0 100 Z")).toThrow();
    validateAnimation(clip);
    expect(sampleAnimation(clip as any, .5)).toEqual({ opacity: .5, offset: [0, 10] });
    expect(sampleAnimation({ ...clip, easing: "easeIn" } as any, .5)).toEqual({ opacity: .25, offset: [0, 15] });
    expect(sampleAnimation(clip as any, -1)).toEqual(clip.keyframes[0].values);
    expect(sampleAnimation(clip as any, 100)).toEqual(clip.keyframes[1].values);
  });
  it("remaps animation references when importing another UI", () => {
    const value = document({ animations: [{ ...clip, trigger: "action", sourceId: "button" }, { ...clip, id: "state", trigger: "state", stateKey: "open", stateValue: false }] });
    const imported = importLibraryHud(value, value).document;
    const root = imported.root.children![1].children![0];
    expect(root.animations![0].sourceId).toBe("button-2");
    expect(root.animations![1].stateKey).toBe("open-2");
  });
  it("exports the shared native runtime and declarative refs without losing source data", () => {
    const value = document({ shape: { kind: "diamond" }, texture: { kind: "dots" }, animations: [clip] }), before = structuredClone(value);
    const result = exportReactLua(value, 7, { includeMountExample: false });
    expect(result.diagnostics).toEqual([]);
    expect(result.files.map(file => file.name)).toEqual(["Effects.generated.luau", "Effects.effects.luau"]);
    expect(result.files[0].source).toContain("[React.Ref]");
    expect(result.files[0].source).toContain("BuildKitUiContent");
    expect(result.files[0].source).toContain("controller.setVisible");
    expect(result.files[1].source).toContain("function UiEffects.runtime");
    expect(value).toEqual(before);
  });
});
