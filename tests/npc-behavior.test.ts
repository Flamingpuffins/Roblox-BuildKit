import { describe, expect, it } from "vitest";
import { createNpcFollower, defaultNpcBehavior, generateNpcBehaviorLuau, nextNpcState, simulateNpcBehavior, validateNpcBehavior } from "../src/npc-behavior.js";

describe("NPC behavior authoring", () => {
  it("loads a working bounded patrol/chase default", () => {
    const behavior = defaultNpcBehavior();
    expect(behavior.initialState).toBe("Patrol");
    expect(behavior.states.map((state) => state.action)).toEqual(["patrol", "chase", "flee", "chatter"]);
    expect(behavior.states[0].waypoints).toEqual(["WaypointA", "WaypointB"]);
    expect(behavior.states.length).toBeLessThanOrEqual(32);
  });

  it("validates references and bounded values", () => {
    expect(() => validateNpcBehavior({ ...defaultNpcBehavior(), initialState: "Missing" })).toThrow(/missing state/);
    expect(() => validateNpcBehavior({ ...defaultNpcBehavior(), states: [{ ...defaultNpcBehavior().states[0], speed: 101 }] })).toThrow(/speed/);
    expect(() => validateNpcBehavior({ ...defaultNpcBehavior(), states: [{ ...defaultNpcBehavior().states[0], transitions: [{ condition: "waypoint", to: "Patrol" }] }] })).toThrow(/waypoint/);
    const base = defaultNpcBehavior();
    const cleaned = validateNpcBehavior({ ...base, states: [{ ...base.states[0], transitions: [{ condition: "see", to: "Chase", waypoint: "WaypointA", threshold: .5, comparison: "above" }] }, ...base.states.slice(1)] });
    expect(cleaned.states[0].transitions[0]).toEqual({ condition: "see", to: "Chase" });
  });

  it("performs deterministic transitions", () => {
    const behavior = defaultNpcBehavior();
    expect(nextNpcState(behavior, "Patrol", { canSee: true, health: 100, maxHealth: 100 })).toBe("Chase");
    expect(nextNpcState(behavior, "Chase", { canSee: false, health: 100, maxHealth: 100 })).toBe("Patrol");
    expect(simulateNpcBehavior(behavior, [
      { canSee: true, health: 100, maxHealth: 100 },
      { canSee: true, health: 10, maxHealth: 100 },
      { reachedWaypoint: "Safe", canSee: false, health: 10, maxHealth: 100 },
    ])).toEqual(["Patrol", "Chase", "Flee", "Chatter"]);
  });

  it("reports arrival only at the target and keeps one throttled follower", () => {
    const moves: Array<[number[], number]> = [];
    const follower = createNpcFollower({ recomputeMs: 500, moveTo: (destination, speed) => moves.push([destination, speed]) });
    follower.setTarget({ id: "A", position: [10, 0, 0] });
    expect(follower.tick(0, [0, 0, 0], 8)).toMatchObject({ active: true, arrived: false, recomputed: true });
    expect(follower.tick(100, [0, 0, 0], 8)).toMatchObject({ active: true, arrived: false, recomputed: false });
    expect(follower.tick(600, [0, 0, 0], 8)).toMatchObject({ active: true, arrived: false, recomputed: true });
    expect(moves).toHaveLength(2);
    expect(follower.tick(700, [10, 0, 0], 8)).toMatchObject({ active: false, arrived: true });
    expect(follower.active()).toBe(false);
  });

  it("generates a PathfindingService state-machine scaffold", async () => {
    const source = generateNpcBehaviorLuau(defaultNpcBehavior());
    expect(source).toContain('game:GetService("PathfindingService")');
    expect(source).toContain("path:ComputeAsync");
    expect(source).toContain("CONFIG.States");
    expect(source).toContain("loseSight");
    expect(source).toContain("FilterDescendantsInstances = { NPC }");
    expect(source).toContain("state.Waypoint");
    expect(source).toContain("away.Magnitude > 0.001");
    expect(source).toContain('follow(target.Position, state.Speed, target)');
    expect(source).toContain('if arrived then reachedWaypoint = state.Waypoint end');
    expect(source).toContain('local function stop()');
    expect(source).not.toContain('GetDebugId');
    expect(source).not.toContain("task.spawn(moveTo");
    expect(source).not.toContain("MoveToFinished:Wait");
    const { LuauState } = await import("../viewer/vendor/luau-web/src/index.js");
    const state = await LuauState.createAsync();
    expect(() => state.loadstring(source, "npc-behavior.luau", true)).not.toThrow();
    state.destroy();
  });

  it("runs the generated flee-to-chatter fixture and stops the humanoid", async () => {
    const behavior = validateNpcBehavior({
      name: "Runtime fixture", initialState: "Flee", waypoints: [{ id: "Safe", position: [0, 0, 0] }],
      states: [
        { id: "Flee", action: "flee", waypoint: "Safe", speed: 8, transitions: [{ condition: "waypoint", waypoint: "Safe", to: "Chatter" }] },
        { id: "Chatter", action: "chatter", chatter: "done", transitions: [] },
      ],
    });
    const source = generateNpcBehaviorLuau(behavior);
    const { LuauState } = await import("../viewer/vendor/luau-web/src/index.js?runtime=asyncify");
    const state = await LuauState.createAsync();
    const script = `
      local Vector3 = {}
      Vector3.new = function(x, y, z) return setmetatable({ X = x, Y = y, Z = z, Magnitude = math.sqrt(x*x + y*y + z*z) }, { __sub = function(a, b) return Vector3.new(a.X - b.X, a.Y - b.Y, a.Z - b.Z) end }) end
      local calls, waits = {}, 0
      local humanoid = { MaxHealth = 100, Health = 100, MoveTo = function(_, position) table.insert(calls, position) end }
      local root = { Position = Vector3.new(0, 0, 0) }
      local npc = { Parent = true, Name = "Fixture", WaitForChild = function(_, name) return name == "Humanoid" and humanoid or root end }
      local script = { Parent = npc }
      local game = { GetService = function(_, name)
        if name == "Players" then return { GetPlayers = function() return {} end } end
        if name == "PathfindingService" then return { CreatePath = function() return { Status = Enum.PathStatus.Success, ComputeAsync = function() end, GetWaypoints = function() return {} end } end } end
      end }
      local RaycastParams = { new = function() return {} end }
      local Enum = { RaycastFilterType = { Exclude = 1 }, PathStatus = { Success = 1 }, PathWaypointAction = { Jump = 1 } }
      local workspace = { Raycast = function() return nil end }
      local os = { clock = function() return 0 end }
      local task = { wait = function() waits += 1; if waits >= 2 then npc.Parent = false end end }
      ${source}
      return #calls
    `;
    const result = (await state.loadstring(script, "npc-runtime-fixture.luau", true)())[0];
    expect(result).toBe(1);
    state.destroy();
  });
});
