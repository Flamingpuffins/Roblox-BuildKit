import { readFileSync } from "node:fs";
import { afterAll, beforeAll, expect, it } from "vitest";

let state: any;
beforeAll(async () => {
  const { LuauState } = await import("../viewer/vendor/luau-web/src/index.js?runtime=asyncify");
  state = await LuauState.createAsync();
});
afterAll(() => state?.destroy());
const source = (name: string) => readFileSync(new URL(`../plugin/src/${name}.luau`, import.meta.url), "utf8");
const harness = `
local active, descendantReads = 0, 0
local function signal()
  local callbacks = {}
  return {Connect=function(_, callback)
    local token = {}; callbacks[token] = callback; active += 1
    return {Disconnect=function() if callbacks[token] then callbacks[token]=nil; active-=1 end end}
  end, Fire=function(_, ...)
    local copy = table.clone(callbacks)
    for token, callback in pairs(copy) do if callbacks[token] then callback(...) end end
  end}
end
local function node(name, class, parent)
  local n = {Name=name, ClassName=class, Parent=parent, children={}, attributes={}, properties={},
    Changed=signal(), AttributeChanged=signal(), AncestryChanged=signal(), DescendantAdded=signal(), DescendantRemoving=signal()}
  if parent then table.insert(parent.children,n) end
  function n:IsA(kind)
    return kind==self.ClassName or (kind=='BasePart' and (self.ClassName=='Part' or self.ClassName=='Terrain'))
      or (kind=='Light' and self.ClassName=='PointLight') or (kind=='Decal' and self.ClassName=='Texture')
  end
  function n:GetPropertyChangedSignal(key) self.properties[key]=self.properties[key] or signal(); return self.properties[key] end
  function n:GetChildren() return table.clone(self.children) end
  function n:GetDescendants()
    descendantReads += 1
    local result={}
    local function visit(p) for _, c in ipairs(p.children) do result[#result+1]=c; visit(c) end end
    visit(self); return result
  end
  function n:GetAttribute(key) return self.attributes[key] end
  function n:GetFullName() return self.Parent and self.Parent:GetFullName()..'.'..self.Name or self.Name end
  function n:FindFirstChildOfClass(kind) for _, c in ipairs(self.children) do if c:IsA(kind) then return c end end end
  function n:FindFirstChild(name) for _, c in ipairs(self.children) do if c.Name==name then return c end end end
  function n:change(key, value)
    self[key]=value
    if self.properties[key] then self.properties[key]:Fire() end
    self.Changed:Fire(key)
  end
  return n
end
local world=node('Workspace','Workspace')
world.Terrain=node('Terrain','Terrain',world)
local root=node('Scene','Folder',world)
local group=node('Group','Folder',root)
local lighting=node('Lighting','Lighting')
local materials=node('MaterialService','MaterialService')
local selection={SelectionChanged=signal()}
local history={OnUndo=signal(),OnRedo=signal()}
local game={GetService=function(_, name) if name=='MaterialService' then return materials else return {} end end}
local Cache=(function() ${source("108-mirror-cache")} end)()
local function makeCache()
  local c=Cache.new(root); c:attach(lighting, materials, world, selection, history); return c
end
local function part(name,parent)
  local p=node(name,'Part',parent)
  p.Position={X=1,Y=2,Z=3}; p.Size={X=4,Y=5,Z=6}; p.Color={R=1,G=0,B=0}
  p.CFrame={ToOrientation=function() return 0,0,0 end}; p.Material={Name='Plastic'}
  p.Shape={Name='Block'}; p.Transparency=0; p.Anchored=true; p.CanCollide=true
  return p
end
local function equal(a,b)
  if type(a)~=type(b) then return false end
  if type(a)~='table' then return a==b end
  for k,v in pairs(a) do if not equal(v,b[k]) then return false end end
  for k in pairs(b) do if a[k]==nil then return false end end
  return true
end
`;
async function run(body: string) {
  expect(await state.loadstring(harness + body + "\nreturn true", "mirror-cache", true)()).toEqual([true]);
}

it("skips clean scans, preserves in-flight edits, reconciles missed changes and samples play mode", async () => {
  await run(`
    local p=part('Part',group)
    local c=makeCache()
    assert(c:shouldCapture(c.lastReconcile,false))
    local revision=c.revision
    c:acknowledge(revision)
    local reads=descendantReads
    for i=1,10 do assert(not c:shouldCapture(c.lastReconcile+i,false)) end
    assert(reads==descendantReads)
    p:change('CFrame',p.CFrame)
    c:acknowledge(revision)
    assert(c:shouldCapture(c.lastReconcile,false))
    c:acknowledge(c.revision)
    assert(c:shouldCapture(c.lastReconcile,true))
    assert(c:shouldCapture(c.lastReconcile+31,false) and c.structureDirty)
    c:dispose(); assert(active==0)
  `);
});

it("reuses captured appearance and hierarchy counts while matching fresh geometry after edits", async () => {
  await run(`
    local p=part('Part',group)
    local q=part('Other',group)
    local Geometry=(function() ${source("10-geometry")} end)()
    local c=makeCache()
    local first=Geometry.sceneDump(root,800,nil,false,c,{})
    local entry, counts=c.entries[p],c.counts
    local reads=descendantReads
    p:change('Position',{X=42,Y=2,Z=3})
    local timing={}
    local moved=Geometry.sceneDump(root,800,nil,false,c,timing)
    assert(c.entries[p]==entry and c.counts==counts and descendantReads==reads)
    assert(moved.parts[1].pos[1]==42 and first.parts[1].pos[1]==1 and timing.partCacheHits==2)
    assert(equal(moved,Geometry.sceneDump(root,800)))
    p:change('Color',{R=0,G=1,B=0})
    assert(c.entries[p]==nil and c.entries[q]~=nil)
    assert(equal(Geometry.sceneDump(root,800,nil,false,c),Geometry.sceneDump(root,800)))
    group:change('Name','Renamed'); c:refresh()
    assert(equal(Geometry.sceneDump(root,800,nil,false,c),Geometry.sceneDump(root,800)))
    local destination=node('Destination','Folder',root)
    table.remove(group.children,1); table.insert(destination.children,p); p.Parent=destination
    root.DescendantAdded:Fire(destination); p.AncestryChanged:Fire(); c:refresh()
    assert(equal(Geometry.sceneDump(root,800,nil,false,c),Geometry.sceneDump(root,800)))
    local filtered=function(v) return v.Position.X>10 end
    assert(equal(Geometry.sceneDump(root,1,filtered,false,c),Geometry.sceneDump(root,1,filtered)))
    c:dispose(); assert(active==0)
  `);
});

it("invalidates texture/outfit data, rebuilds membership, and releases removed and replaced-camera listeners", async () => {
  await run(`
    local p=part('Part',group)
    local texture=node('Texture','Texture',p)
    local model=node('Avatar','Model',root)
    local head=part('Head',model)
    local camera=node('Camera','Camera')
    world.CurrentCamera=camera
    local c=makeCache()
    c.entries[p]={assets={}}; c.outfits[model]={value={}}
    texture:change('Texture','rbxassetid://42'); assert(c.entries[p]==nil)
    head:change('CFrame',head.CFrame); assert(c.outfits[model]~=nil)
    head:change('Transparency',1); assert(c.outfits[model]==nil)
    local added=part('Added',root)
    root.DescendantAdded:Fire(added); c:refresh(); assert(c.watched[added])
    root.DescendantRemoving:Fire(added)
    table.remove(root.children); added.Parent=nil; added.AncestryChanged:Fire()
    c:refresh(); assert(c.watched[added]==nil and c.parents[added]==nil)
    c:acknowledge(c.revision)
    added:change('Color',{}); assert(not c:shouldCapture(c.lastReconcile,false))
    local replacement=node('Replacement','Camera')
    world:change('CurrentCamera',replacement); c:refresh(); c:acknowledge(c.revision)
    camera.DescendantAdded:Fire(node('OldEffect','PostEffect'))
    assert(not c:shouldCapture(c.lastReconcile,false))
    replacement.DescendantAdded:Fire(node('Bloom','PostEffect',replacement))
    assert(c:shouldCapture(c.lastReconcile,false))
    c:refresh(); c:acknowledge(c.revision)
    history.OnUndo:Fire(); assert(c:shouldCapture(c.lastReconcile,false))
    c:dispose(); c:dispose(); assert(active==0)
  `);
});

it("reuses decoded avatar outfits until appearance changes and keeps fresh captures uncached", async () => {
  await run(`
    local model=node('Avatar','Model',root)
    model.attributes.BuildKitAvatarVersion=1
    model.attributes.BuildKitAvatarOutfit='first'
    function model:GetScale() return 1 end
    local p=part('HumanoidRootPart',model)
    p.CFrame.GetComponents=function() return 1,2,3,1,0,0,0,1,0,0,0,1 end
    local decodes=0
    game={GetService=function(_,name)
      if name=='HttpService' then return {JSONDecode=function(_,value) decodes+=1; return {marker=value} end} end
      return materials
    end}
    local Geometry=(function() ${source("10-geometry")} end)()
    local c=makeCache()
    local a=Geometry.sceneDump(root,800,nil,false,c)
    p:change('CFrame',p.CFrame)
    local b=Geometry.sceneDump(root,800,nil,false,c)
    assert(decodes==1 and equal(a,b) and #b.avatars==1)
    model.attributes.BuildKitAvatarOutfit='second'; model.AttributeChanged:Fire('BuildKitAvatarOutfit')
    local updated=Geometry.sceneDump(root,800,nil,false,c)
    assert(decodes==2 and updated.avatars[1].outfit.marker=='second')
    assert(equal(updated,Geometry.sceneDump(root,800)) and decodes==3)
    c:dispose(); assert(active==0)
  `);
});

it("keeps diagnostic samples bounded with useful timing aggregates", async () => {
  await run(`
    local d=Cache.diagnostics()
    for i=1,100 do d:record({captureMs=i,snapshotBytes=i*100}) end
    local s=d:status()
    assert(s.scans==100 and s.sampleCount==64 and s.last.snapshotBytes==10000)
    assert(s.timingsMs.captureMs.max==100 and s.timingsMs.captureMs.p95==97)
    assert(s.timingsMs.captureMs.mean==68.5)
  `);
});

it("retries failed uploads and does not acknowledge newer changes or overwrite a reconfigured sync", async () => {
  const poll = source("110-poll");
  const push = poll.slice(poll.indexOf("local function pushMirror()"), poll.indexOf("\ntask.spawn(function()", poll.indexOf("local function pushMirror()")));
  await run(`
    local c=makeCache()
    local liveCache, syncGeneration, mirrorJson, liveSyncScope = c, 1, nil, {}
    local diagnostics=Cache.diagnostics()
    local captures, uploads, fail, during = 0,0,false,nil
    local game={GetService=function() return {IsRunning=function() return false end} end}
    local HttpService={JSONEncode=function() return 'snapshot' end}
    local function PLACE() return 'test' end
    local function scopedSceneDump(_,_,live)
      captures+=1; live.cache=c; live.revision=c.revision; live.generation=syncGeneration
      return {parts={},totalParts=0,dumped=0}
    end
    local function post()
      uploads+=1
      if during then during() end
      return not fail
    end
    ${push}
    fail=true; assert(not pushMirror() and c.acknowledged==0)
    fail=false; during=function() c.revision+=1 end
    assert(pushMirror() and c.revision~=c.acknowledged)
    during=nil; assert(pushMirror() and c.revision==c.acknowledged)
    local before=captures; assert(pushMirror() and captures==before and diagnostics.skipped==1)
    mirrorJson=nil
    during=function() syncGeneration+=1; mirrorJson=nil end
    assert(pushMirror() and mirrorJson==nil)
    assert(diagnostics.failures==1 and diagnostics.unchanged==1)
    c:dispose(); assert(active==0)
  `);
});
