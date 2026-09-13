import { readFileSync } from "node:fs";
import { afterAll, beforeAll, expect, it } from "vitest";

let state: any;
beforeAll(async () => {
  const { LuauState } = await import("../viewer/vendor/luau-web/src/index.js?runtime=asyncify");
  state = await LuauState.createAsync();
});
afterAll(() => state?.destroy());

it('keeps toolbar controls usable if Library mounting fails and cleans up on reload', async () => {
  const source = readFileSync(new URL('../plugin/src/120-toolbar.luau', import.meta.url), 'utf8');
  const library = readFileSync(new URL('../plugin/src/125-library.luau', import.meta.url), 'utf8');
  const creation = source.slice(source.indexOf('local toolbar ='), source.indexOf('local photo ='));
  const libraryButton = library.slice(library.indexOf("\tlocal button=toolbar:CreateButton"), library.indexOf('\tlocal dock='));
  const mount = source.slice(source.indexOf('local libraryOk,'), source.indexOf('print("[BuildKit] plugin loaded'));
  const click = source.match(/photoButton\.Click:Connect\(function\(\) photo.Enabled = not photo.Enabled end\)/)![0];
  const run = state.loadstring(`
    local function signal()
      return {Connect=function(self,fn) self.callback=fn end}
    end
    for _,fail in ipairs({false,true}) do
      local buttons, warnings = {}, 0
      local Core={RUNNING=true}
      local game={GetService=function() return {} end}
      local plugin={Unloading=signal()}
      function plugin:CreateToolbar()
        return {CreateButton=function(_,id,tooltip,icon,label)
          assert(not buttons[id] and label and label~='')
          local b={Click=signal(),SetActive=function(self,value) self.active=value end}
          buttons[id]=b; return b
        end,Destroy=function() for _,b in pairs(buttons) do b.destroyed=true end end}
      end
      local function warn() warnings+=1 end
      local function print() end
      local Library={mount=function(toolbar)
        ${libraryButton}
        if fail then error('Injected dock failure') end
      end}
      ${creation}
      local photo={Enabled=false}
      ${click}
      ${mount}
      for _,b in pairs(buttons) do assert(b.Name and b.Enabled and b.ClickableWhenViewportHidden) end
      btn.Click.callback(); assert(not Core.RUNNING and not btn.active)
      photoButton.Click.callback(); assert(photo.Enabled)
      assert(warnings==(fail and 1 or 0))
      plugin.Unloading.callback()
      for _,b in pairs(buttons) do assert(b.destroyed) end
    end
    return true
  `, 'toolbar-lifecycle', true);
  expect(await run()).toEqual([true]);
});

it("preserves precise scene transforms and excludes Terrain before the part budget and region predicate", async () => {
  const source = readFileSync(new URL("../plugin/src/10-geometry.luau", import.meta.url), "utf8");
  const helper = source.slice(source.indexOf("local function sceneDump("), source.indexOf("local totalByNode, dumpedByNode = partCounts(parts, inst, entryByPart, cache)"));
  const run = state.loadstring(`
    local part = {Name="Part",ClassName="Part",Position={X=0.0123,Y=0,Z=0},Size={X=0.0345,Y=1,Z=1},Color={R=1,G=1,B=1},Material={Name="Plastic"},Transparency=0,
      CFrame={ToOrientation=function() return 0.01234,0.02345,0.03456 end},GetAttribute=function() return nil end,IsA=function() return false end}
    local terrain = {IsA=function(_, class) return class == "Terrain" end}
    local function partsOf() return {terrain,part} end
    local function fullPathOf() return "Workspace.Part" end
    local function relativePathOf() return "Part" end
    local function shapeOf() return "Block" end
    local function visualFields() return {} end
    local function assetsOf() return {} end
    ${helper}
      return out, omittedTerrain
    end
    local entries, omitted = sceneDump({},1,function(p) assert(p == part) return true end)
    assert(#entries == 1 and omitted == 1)
    local entry = entries[1]
    assert(entry.pos[1] == 0.0123 and entry.size[1] == 0.0345)
    assert(entry.rot[1] == 0.01234 and entry.rot[3] == 0.03456)
    return true
  `, "scene-transform-precision", true);
  expect(await run()).toEqual([true]);
});

it("disconnects parametric watchers on detach before attaching a new watcher", async () => {
  const source = readFileSync(new URL("../plugin/src/30-parametric.luau", import.meta.url), "utf8");
  const helper = source.slice(source.indexOf("local function watchBuildKit("), source.indexOf("local function scanBuildKit("));
  const run = state.loadstring(`
    local _watched, _pending, _regenBusy, REGEN_ATTRIBUTES, Parametric = {}, {}, {}, {}, {}
    local active = 0
    local function signal()
      local result = {}
      function result:Connect(callback)
        active += 1
        self.callback = callback
        return {Disconnect=function() active -= 1 end}
      end
      return result
    end
    ${helper}
    local model = {Parent={},GetAttribute=function() return "chair" end,AttributeChanged=signal(),AncestryChanged=signal()}
    watchBuildKit(model)
    watchBuildKit(model)
    assert(active == 2)
    model.Parent = nil
    model.AncestryChanged.callback()
    assert(active == 0 and _watched[model] == nil)
    model.Parent = {}
    watchBuildKit(model)
    assert(active == 2)
    return true
  `, "parametric-watch-cleanup", true);
  expect(await run()).toEqual([true]);
});

it("preserves the previous animation and destroys an invalid replacement without relying on Studio undo", async () => {
  const source = readFileSync(new URL("../plugin/src/135-animation.luau", import.meta.url), "utf8");
  const body = source.slice(source.indexOf("local Animation = {}"), source.lastIndexOf("return Animation"));
  const run = state.loadstring(`
    local old = { IsA=function() return true end, Destroy=function(self) self.destroyed=true end }
    local parent = { FindFirstChild=function() return old end }
    local Core = { recorded=function(_,fn) return fn() end }
    local Geometry = { findInst=function() return parent end }
    local objects = {}
    local Instance = {new=function(class)
      local value = {class=class, Destroy=function(self) self.destroyed=true end}
      table.insert(objects,value)
      return value
    end}
    local Enum = {AnimationPriority={Action="Action"}}
    ${body}
    local ok = pcall(Animation.apply, {sequence={className="KeyframeSequence",name="Walk",children={{className="Keyframe",properties={Time=-1}}}}})
    assert(not ok and not old.destroyed)
    assert(#objects == 1 and objects[1].destroyed and objects[1].Parent == nil)
    return true
  `, "animation-safe-replacement", true);
  expect(await run()).toEqual([true]);
});

it("reports real HTTP post outcomes and accepts size curves above one", async () => {
  const poll = readFileSync(new URL("../plugin/src/110-poll.luau", import.meta.url), "utf8");
  const post = poll.slice(poll.indexOf("local function post("), poll.indexOf("-- Keep the live-sync contract"));
  const vfx = readFileSync(new URL("../plugin/src/140-vfx.luau", import.meta.url), "utf8");
  const curves = vfx.slice(vfx.indexOf("local function finite("), vfx.indexOf("local function colorSequence("));
  const run = state.loadstring(`
    local BASE = "http://localhost"
    local function reqHeaders() return {} end
    local success = true
    local HttpService = {JSONEncode=function() return "{}" end, RequestAsync=function() return {Success=success} end}
    ${post}
    assert(post("/sync", {}) == true)
    success = false
    assert(post("/sync", {}) == false)
    HttpService.RequestAsync = function() error("offline") end
    assert(post("/sync", {}) == false)
    local MAX_KEYS = 32
    local NumberSequence = {new=function(value) return value end}
    local NumberSequenceKeypoint = {new=function(time,value) return {time=time,value=value} end}
    ${curves}
    local smoke = {{time=0,value=0.25},{time=1,value=1.2}}
    assert(numberSequence(smoke, "Size", 100)[2].value == 1.2)
    assert(not pcall(numberSequence, smoke, "Transparency"))
    return true
  `, "plugin-post-curves", true);
  expect(await run()).toEqual([true]);
});

it("preview cleanup preserves untagged UI and filters named previews", async () => {
  const source = readFileSync(new URL("../plugin/src/100-handlers.luau", import.meta.url), "utf8");
  const helper = source.slice(source.indexOf("local function clearPreview("), source.indexOf("function handlers.build_gui("));
  const targetHelper = source.slice(source.indexOf("local function optionalTarget("), source.indexOf("local VIEW_DIRS"));
    const run = state.loadstring(`${helper}
      local found, fallback = {}, {}
      local function findInst(target) if target == "exists" then return found end end
      ${targetHelper}
      assert(optionalTarget(nil, fallback) == fallback)
      assert(optionalTarget("exists", fallback) == found)
      assert(not pcall(optionalTarget, "missing", fallback))
      local function child(tag)
        return { GetAttribute = function() return tag end, Destroy = function(self) self.destroyed = true end }
      end
      local unrelated, first, second = child(nil), child("First"), child("Second")
      local root = { GetChildren = function() return {unrelated, first, second} end }
      assert(clearPreview(root, "First") == 1)
      assert(first.destroyed and not second.destroyed and not unrelated.destroyed)
      assert(clearPreview(root, nil) == 2)
      assert(second.destroyed and not unrelated.destroyed)
      return true
    `, "preview-cleanup", true);
    expect(await run()).toEqual([true]);
});

it("checkpoint replacement failures preserve the last save and restores use object identity", async () => {
  const source = readFileSync(new URL("../plugin/src/100-handlers.luau", import.meta.url), "utf8");
  const helper = source.slice(source.indexOf("local checkpoints = {}"), source.indexOf("-- rbx_navcheck:"));
    const run = state.loadstring(`
      local handlers, workspace = {}, {}
      local function recorded(_, fn) return fn() end
      local function r1(n) return n end
      local function bboxOf() return {}, {X=1,Y=1,Z=1} end
      local function object(name, parent)
        local value = {Name=name, Parent=parent}
        function value:Destroy() self.destroyed = true end
        function value:GetFullName() return self.Name end
        function value:Clone() if self.fail then return nil end; return object(self.Name, nil) end
        return value
      end
      local original = object("Target", workspace)
      local function findInst() return original end
      ${helper}
      handlers.checkpoint({name="saved", target="Target"})
      local saved = checkpoints.saved.clone
      original.fail = true
      assert(not pcall(handlers.checkpoint, {name="saved", target="Target"}))
      assert(checkpoints.saved.clone == saved and not saved.destroyed)
      local unrelated = object("Target", workspace)
      workspace.FindFirstChild = function() return unrelated end
      handlers.checkpoint({name="saved", mode="restore"})
      assert(original.Parent == nil and unrelated.Parent == workspace)
      assert(checkpoints.saved.instance ~= original)
      return true
    `, "checkpoint-safety", true);
    expect(await run()).toEqual([true]);
});
