import { readFileSync } from "node:fs";
import { afterAll, beforeAll, expect, it } from "vitest";

const source = readFileSync(new URL("../plugin/src/100-handlers.luau", import.meta.url), "utf8");
const queryHelper = source.slice(source.indexOf("local function realOverlaps("), source.indexOf("-- Conservative local face test:"));
let state: any;
beforeAll(async () => {
  const { LuauState } = await import("../viewer/vendor/luau-web/src/index.js?runtime=asyncify");
  state = await LuauState.createAsync();
});
afterAll(() => state?.destroy());

it("compiles the modified plugin handlers in the vendored Luau runtime", () => {
  expect(typeof state.loadstring(source, "contact-qa-handlers", true)).toBe("function");
});

it("executes query evidence classification for ordinary, nonqueryable, private and filtered parts", async () => {
  const run = state.loadstring(`
local Enum = {RaycastFilterType={Include="Include"}}
local OverlapParams = {new=function() return {} end}
local workspace = {}
local groupFailure = false
local game = {GetService=function(_, name)
  assert(name=="PhysicsService")
  return {CollisionGroupsAreCollidable=function(_, query, group)
    assert(query=="Default")
    if groupFailure then error("injected group lookup failure") end
    return group~="NonQueryableGroup"
  end}
end}
local function part(name, canQuery, inWorld, group)
  return {Name=name,CanQuery=canQuery,CollisionGroup=group or "Default",IsDescendantOf=function(_, root)
    assert(root==workspace) return inWorld
  end}
end
local a,b=part("a",true,true),part("b",true,true)
local fail=false
function workspace:GetPartsInPart(current, params)
  assert(params.RespectCanCollide==false and params.FilterType=="Include")
  assert(params.MaxParts==0 and #params.FilterDescendantsInstances==2)
  if fail then error("injected query failure") end
  return current==a and {b} or {a}
end
${queryHelper}
local hits, failures, evidence = realOverlaps({a,b})
assert(hits[a][b] and hits[b][a] and failures==0 and evidence.status=="usable")
a.CanQuery=false
local _,_,nonqueryable=realOverlaps({a,b})
assert(nonqueryable.status=="filtered-or-incomplete" and nonqueryable.canQueryFalse==1)
a.CanQuery=true
b.IsDescendantOf=function() return false end
local _,_,private=realOverlaps({a,b})
assert(private.status=="filtered-or-incomplete" and private.outsideWorkspace==1)
b.IsDescendantOf=function() return true end
b.CollisionGroup="NonQueryableGroup"
local _,_,filtered=realOverlaps({a,b})
assert(filtered.collisionGroupFiltered==1 and filtered.status=="filtered-or-incomplete")
b.CollisionGroup="Default"
groupFailure=true
local _,_,unknown=realOverlaps({a,b})
assert(unknown.collisionGroupUnknown==2 and unknown.status=="filtered-or-incomplete")
groupFailure=false
fail=true
local _,failed,errored=realOverlaps({a,b})
assert(failed==2 and errored.failures==2 and errored.status=="filtered-or-incomplete")
return true
`, "contact-query-evidence", true);
  expect(await run()).toEqual([true]);
});
