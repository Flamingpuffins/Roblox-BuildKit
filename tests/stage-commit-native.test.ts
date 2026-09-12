import { readFileSync } from "node:fs";
import { afterAll, beforeAll, expect, it } from "vitest";

let state: any;
beforeAll(async () => {
  const { LuauState } = await import("../viewer/vendor/luau-web/src/index.js?runtime=asyncify");
  state = await LuauState.createAsync();
});
afterAll(() => state?.destroy());

// Userdata identity matches Roblox Instances; using tables would make a deep
// value comparison accidentally recurse through fake Parent/children cycles.
const fixture = `
local function clone(value)
  if type(value) ~= "table" then return value end
  local result = {}; for key,item in pairs(value) do result[key] = clone(item) end; return result
end
local activeConnections = 0
local function signal()
  local callbacks = {}
  return {
    Connect = function(_, callback)
      callbacks[callback] = true
      activeConnections += 1
      return { Disconnect = function()
        if callbacks[callback] then callbacks[callback] = nil; activeConnections -= 1 end
      end }
    end,
    Fire = function(_, ...) for callback in pairs(callbacks) do callback(...) end end,
  }
end
local objects, data = {}, {}
local failParent = nil
local methods = {}
function methods:GetChildren() return table.clone(data[self].children) end
function methods:GetDescendants()
  local result = {}
  local function visit(parent)
    for _, child in ipairs(parent:GetChildren()) do table.insert(result, child); visit(child) end
  end
  visit(self); return result
end
function methods:GetAttribute(name) return data[self].attributes[name] end
function methods:GetAttributes() return clone(data[self].attributes) end
function methods:SetAttribute(name, value)
  data[self].attributes[name] = value
  self.AttributeChanged:Fire(name)
  self.Changed:Fire(name)
end
function methods:IsA(class)
  return class == data[self].ClassName or (class == "BasePart" and (self.ClassName == "Part" or self.ClassName == "MeshPart"))
end
function methods:IsDescendantOf(parent)
  local current = self.Parent
  while current do if current == parent then return true end; current = current.Parent end
  return false
end
function methods:GetFullName() return (self.Parent and (self.Parent:GetFullName() .. ".") or "") .. self.Name end
function methods:GetPropertyChangedSignal(name)
  data[self].propertySignals[name] = data[self].propertySignals[name] or signal()
  return data[self].propertySignals[name]
end
function methods:Destroy()
  self.Destroying:Fire()
  for _, child in ipairs(self:GetChildren()) do child:Destroy() end
  self.Parent = nil
  data[self].destroyed = true
end
local Instance = {new = function(class)
  local object = newproxy(true)
  local entry = {ClassName=class,Name=class,children={},attributes={},propertySignals={},CFrame="origin",Size="size",Color="white",Material="Plastic",Transparency=0,CanCollide=true,Anchored=true}
  for _, name in ipairs({"Changed","AttributeChanged","AncestryChanged","DescendantAdded","DescendantRemoving","Destroying"}) do entry[name] = signal() end
  data[object] = entry; table.insert(objects,object)
  local mt = getmetatable(object)
  mt.__index = function(_,key) return methods[key] or entry[key] end
  mt.__newindex = function(_,key,value)
    if key == "Parent" and value ~= entry.Parent then
      if failParent and failParent(object,value) then error("injected parenting failure") end
      local old = entry.Parent
      if old then
        local ancestor = old
        while ancestor do ancestor.DescendantRemoving:Fire(object); ancestor = ancestor.Parent end
        table.remove(data[old].children, table.find(data[old].children,object))
      end
      entry.Parent = value
      if value then
        table.insert(data[value].children,object)
        local ancestor = value
        while ancestor do ancestor.DescendantAdded:Fire(object); ancestor = ancestor.Parent end
      end
      object.AncestryChanged:Fire(object,value)
    else entry[key] = value end
    object.Changed:Fire(key)
    if entry.propertySignals[key] then entry.propertySignals[key]:Fire() end
  end
  return object
end}
local workspace = Instance.new("Workspace"); workspace.Name = "Workspace"
local guid, recordings = 0, 0
local TestCore = {
  recorded=function(_, callback) recordings += 1; return callback() end,
  HttpService={
    GenerateGUID=function() guid += 1; return "preview-" .. guid end,
    JSONEncode=function(_,value) return clone(value) end,
    JSONDecode=function(_,value) return clone(value) end,
  },
}
local TestDetail = {}
local buildCalls = 0
local function buildOne(spec)
  buildCalls += 1
  local model = Instance.new("Model"); model.Name = spec.name or "Owned"
  model.Parent = TestDetail._buildParent
  table.insert(TestDetail._buildCreated,model)
  local part = Instance.new("Part"); part.Parent = model
  return {name=model.Name}
end
local function request(mode, count)
  local ops = {}
  for i=1,count or 1 do ops[i] = {action="build",args={kind="prop",name="Owned"..i,center={0,0,0},parts={{size={1,1,1}}}}} end
  return {mode=mode,buildId="test-build",rootName="TestRoot",expectedExisting=mode=="update-existing",ops=ops}
end
local function expectError(callback, message)
  local ok, failure = pcall(callback)
  assert(not ok, "expected error: " .. message)
  assert(string.find(tostring(failure),message,1,true),tostring(failure))
end
local function assertNoPrivateLeak()
  for _, object in ipairs(objects) do
    assert(data[object].destroyed or object == workspace or object:IsDescendantOf(workspace), "leaked private " .. object.Name)
  end
end
`;

const source = readFileSync(new URL("../plugin/src/105-stage-commit.luau", import.meta.url), "utf8")
  .replace("local Core = require(script.Parent.Core)", "local Core = TestCore")
  .replace("local Detail = require(script.Parent.Detail)", "local Detail = TestDetail");

async function runScenario(body: string) {
  const run = state.loadstring(`${fixture}
    local StageCommit = (function() ${source} end)()
    local function review(args)
      args.preview = true
      local preview = StageCommit.commit(args,buildOne)
      args.preview = nil; args.targetToken = preview.targetToken
      return args
    end
    local function createManaged()
      local args = review(request("append"))
      StageCommit.commit(args,buildOne)
      return workspace:GetChildren()[1]
    end
    ${body}
    return true
  `, "native-stage-commit-transaction", true);
  expect(await run()).toEqual([true]);
}

it("native commit rejects missing update roots before constructing or recording anything", async () => {
  await runScenario(`
    expectError(function() review(request("update-existing")) end,"expected-existing condition failed")
    assert(buildCalls == 0 and recordings == 0 and #workspace:GetChildren() == 0)
    assertNoPrivateLeak()
  `);
});

it("native commit updates one stable root, preserves unrelated direct children, and rejects a repeated token", async () => {
  await runScenario(`
    local root = createManaged()
    local previous = root:GetChildren()[1]
    local unrelated = Instance.new("Folder"); unrelated.Name="UserContent"; unrelated.Parent=root
    local args = review(request("update-existing"))
    StageCommit.commit(args,buildOne)
    assert(#workspace:GetChildren() == 1 and workspace:GetChildren()[1] == root)
    assert(data[previous].destroyed and unrelated.Parent == root and not data[unrelated].destroyed)
    assert(#root:GetChildren() == 2 and buildCalls == 2)
    expectError(function() StageCommit.commit(args,buildOne) end,"current native preview targetToken")
    assert(buildCalls == 2)
    assertNoPrivateLeak()
  `);
});

it("native commit refuses foreign descendants nested inside an owned subtree", async () => {
  await runScenario(`
    local root = createManaged()
    local previous = root:GetChildren()[1]
    local foreign = Instance.new("Part"); foreign.Name="UserPart"; foreign.Parent=previous
    expectError(function() review(request("update-existing")) end,"mixed owned/unowned subtree")
    assert(foreign.Parent == previous and previous.Parent == root and not data[foreign].destroyed)
    assert(buildCalls == 1 and recordings == 1)
    assertNoPrivateLeak()
  `);
});

it.each(["append", "update-existing"])("native %s keeps reviewed payload immutable while builders normalize their arguments", async mode => {
  await runScenario(`
    if "${mode}" == "update-existing" then createManaged() end
    local args = request("${mode}")
    args.ops[1].args.csg = true
    args = review(args)
    StageCommit.commit(args,function(spec)
      -- Production buildProp clears csg; preset/default normalization adds fields.
      spec.csg = nil
      spec.material = "Wood"
      spec.parts[1].size[1] = 2
      return buildOne(spec)
    end)
    assert(args.ops[1].args.csg == true and args.ops[1].args.material == nil)
    assert(args.ops[1].args.parts[1].size[1] == 1, "nested reviewed payload mutated")
    assert(#workspace:GetChildren() == 1)
    expectError(function() StageCommit.commit(args,buildOne) end,"current native preview targetToken")
    assertNoPrivateLeak()
  `);
});

it("native commit still rejects caller payload changes after review", async () => {
  await runScenario(`
    local args = review(request("append"))
    args.ops[1].args.parts[1].size[1] = 2
    expectError(function() StageCommit.commit(args,buildOne) end,"payload changed")
    assert(buildCalls == 0 and #workspace:GetChildren() == 0)
    assertNoPrivateLeak()
  `);
});

it("native commit rejects a target edit after review, including appearance and collision changes", async () => {
  await runScenario(`
    local root = createManaged()
    local part = root:GetDescendants()[2]
    for _, property in ipairs({"CFrame","Material","CanCollide"}) do
      local args = review(request("update-existing"))
      if property == "CanCollide" then part.CanCollide = false else part[property] = "user edit" end
      expectError(function() StageCommit.commit(args,buildOne) end,"target changed")
      assert(buildCalls == 1 and not data[part].destroyed)
    end
    assertNoPrivateLeak()
  `);
});

it("native commit detects target changes during a yielding build and cleans the candidate", async () => {
  await runScenario(`
    local root = createManaged()
    local previous = root:GetChildren()[1]
    local part = previous:GetChildren()[1]
    local args = review(request("update-existing"))
    expectError(function() StageCommit.commit(args,function(spec)
      local result = buildOne(spec)
      part.Size = "edited while candidate was building"
      return result
    end) end,"target changed")
    assert(previous.Parent == root and not data[previous].destroyed)
    assert(part.Size == "edited while candidate was building")
    assert(TestDetail._buildParent == nil and TestDetail._buildCreated == nil)
    assertNoPrivateLeak()
    StageCommit.commit(review(request("update-existing")),buildOne)
    assertNoPrivateLeak()
  `);
});

it("native commit preserves the old root on builder failure and restores its private context", async () => {
  await runScenario(`
    local root = createManaged()
    local previous = root:GetChildren()[1]
    local args = review(request("update-existing",2))
    local calls = 0
    expectError(function() StageCommit.commit(args,function(spec)
      calls += 1
      local result = buildOne(spec)
      if calls == 2 then error("injected build failure") end
      return result
    end) end,"injected build failure")
    assert(previous.Parent == root and not data[previous].destroyed and #root:GetChildren() == 1)
    assert(TestDetail._buildParent == nil and TestDetail._buildCreated == nil and TestDetail._buildThread == nil)
    assertNoPrivateLeak()
    StageCommit.commit(review(request("update-existing")),buildOne)
    assertNoPrivateLeak()
  `);
});

it("native commit rolls back a partial swap when attaching a later candidate child fails", async () => {
  await runScenario(`
    local root = createManaged()
    local previous = root:GetChildren()[1]
    local args = review(request("update-existing",2))
    failParent = function(child,parent)
      if parent == root and child.Name == "Owned2" then failParent = nil; return true end
      return false
    end
    expectError(function() StageCommit.commit(args,buildOne) end,"injected parenting failure")
    assert(previous.Parent == root and not data[previous].destroyed and #root:GetChildren() == 1)
    assertNoPrivateLeak()
    StageCommit.commit(review(request("update-existing")),buildOne)
    assertNoPrivateLeak()
  `);
});

it("native review connections are released on commit, target rejection, and early commit failure", async () => {
  await runScenario(`
    local root = createManaged()
    local args = review(request("update-existing"))
    assert(activeConnections > 0)
    StageCommit.commit(args,buildOne)
    assert(activeConnections == 0)
    args = review(request("update-existing"))
    root.Name = "UserRenamedRoot"
    expectError(function() StageCommit.commit(args,buildOne) end,"target changed")
    assert(activeConnections == 0)
    root.Name = "TestRoot"
    args = review(request("update-existing"))
    expectError(function() StageCommit.commit(args,nil) end,"build callback is unavailable")
    assert(activeConnections == 0,"early callback failure leaked review connections")
    args = review(request("update-existing"))
    local active = StageCommit.enter()
    expectError(function() StageCommit.commit(args,buildOne) end,"transaction is busy")
    StageCommit.leave(active)
    assert(activeConnections == 0,"busy transaction failure leaked review connections")
    assertNoPrivateLeak()
  `);
});

it("native review eviction bounds retained connections and rejects the oldest token", async () => {
  await runScenario(`
    createManaged()
    local first = review(request("update-existing"))
    local perReview = activeConnections
    for _=1,24 do review(request("update-existing")) end
    assert(activeConnections > 0 and activeConnections <= perReview * 16)
    expectError(function() StageCommit.commit(first,buildOne) end,"current native preview targetToken")
    assert(buildCalls == 1)
  `);
});
