export const NPC_ACTIONS = ["idle", "patrol", "chase", "flee", "chatter"] as const;
export const NPC_CONDITIONS = ["see", "loseSight", "waypoint", "healthThreshold"] as const;
export type NpcAction = typeof NPC_ACTIONS[number];
export type NpcCondition = typeof NPC_CONDITIONS[number];
export type Vec3 = [number, number, number];
export type NpcWaypoint = { id: string; position: Vec3 };
export type NpcTransition = { to: string; condition: NpcCondition; waypoint?: string; threshold?: number; comparison?: "below" | "above" };
export type NpcState = { id: string; action: NpcAction; waypoint?: string; waypoints?: string[]; speed?: number; chatter?: string; transitions: NpcTransition[] };
export type NpcBehavior = { name: string; initialState: string; waypoints: NpcWaypoint[]; states: NpcState[] };
export type NpcContext = { canSee?: boolean; reachedWaypoint?: string | null; health: number; maxHealth: number };
export type Follower = { setTarget: (target: { id: string; position: Vec3 } | null) => void; tick: (nowMs: number, position: Vec3, speed: number) => FollowerTick; active: () => boolean };
export type FollowerTick = { active: boolean; arrived: boolean; recomputed: boolean; destination: Vec3 | null };

const ID = /^[A-Za-z][A-Za-z0-9_-]{0,31}$/;
const MAX_STATES = 32, MAX_TRANSITIONS = 8, MAX_WAYPOINTS = 128;
const finite = (value: unknown, name: string, min: number, max: number) => {
  if (typeof value !== "number" || !Number.isFinite(value) || value < min || value > max) throw new Error(`${name} must be a finite number between ${min} and ${max}`);
  return value;
};
const object = (value: unknown): Record<string, unknown> => {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("NPC behavior must be an object");
  return value as Record<string, unknown>;
};
const id = (value: unknown, name: string) => {
  if (typeof value !== "string" || !ID.test(value)) throw new Error(`${name} must match ${ID.source}`);
  return value;
};

export function validateNpcBehavior(input: unknown): NpcBehavior {
  const root = object(input), name = typeof root.name === "string" && root.name.trim() ? root.name.trim().slice(0, 80) : "NPC Behavior";
  if (!Array.isArray(root.waypoints) || root.waypoints.length > MAX_WAYPOINTS) throw new Error(`waypoints must be an array of at most ${MAX_WAYPOINTS}`);
  const waypoints = root.waypoints.map((raw, index) => { const item = object(raw), waypoint = id(item.id, `waypoints[${index}].id`); if (!Array.isArray(item.position) || item.position.length !== 3) throw new Error(`waypoints[${index}].position must contain 3 numbers`); return { id: waypoint, position: item.position.map((value, axis) => finite(value, `waypoints[${index}].position[${axis}]`, -100000, 100000)) as Vec3 }; });
  if (new Set(waypoints.map((item) => item.id)).size !== waypoints.length) throw new Error("waypoint ids must be unique");
  if (!Array.isArray(root.states) || root.states.length === 0 || root.states.length > MAX_STATES) throw new Error(`states must contain 1-${MAX_STATES} entries`);
  const stateIds = new Set<string>();
  const states = root.states.map((raw, index) => {
    const item = object(raw), stateId = id(item.id, `states[${index}].id`), action = item.action;
    if (stateIds.has(stateId)) throw new Error(`duplicate state id: ${stateId}`); stateIds.add(stateId);
    if (typeof action !== "string" || !(NPC_ACTIONS as readonly string[]).includes(action)) throw new Error(`states[${index}].action must be one of ${NPC_ACTIONS.join(", ")}`);
    const state: NpcState = { id: stateId, action: action as NpcAction, transitions: [] };
    if (item.waypoint !== undefined) state.waypoint = id(item.waypoint, `states[${index}].waypoint`);
    if (item.waypoints !== undefined) { if (!Array.isArray(item.waypoints) || item.waypoints.length > MAX_WAYPOINTS) throw new Error(`states[${index}].waypoints is too large`); state.waypoints = item.waypoints.map((value, waypointIndex) => id(value, `states[${index}].waypoints[${waypointIndex}]`)); }
    if (state.action === "patrol" && !state.waypoints?.length) throw new Error(`states[${index}].patrol needs at least one waypoint`);
    if (item.speed !== undefined) state.speed = finite(item.speed, `states[${index}].speed`, 0, 100);
    if (item.chatter !== undefined) { if (typeof item.chatter !== "string" || item.chatter.length > 240) throw new Error(`states[${index}].chatter must be at most 240 characters`); state.chatter = item.chatter; }
    if (!Array.isArray(item.transitions) || item.transitions.length > MAX_TRANSITIONS) throw new Error(`states[${index}].transitions must contain at most ${MAX_TRANSITIONS} entries`);
    state.transitions = item.transitions.map((rawTransition, transitionIndex) => {
      const transition = object(rawTransition), condition = transition.condition;
      if (typeof condition !== "string" || !(NPC_CONDITIONS as readonly string[]).includes(condition)) throw new Error(`states[${index}].transitions[${transitionIndex}].condition is invalid`);
      const result: NpcTransition = { to: id(transition.to, `states[${index}].transitions[${transitionIndex}].to`), condition: condition as NpcCondition };
      if (result.condition === "waypoint") result.waypoint = id(transition.waypoint, `states[${index}].transitions[${transitionIndex}].waypoint`);
      if (result.condition === "healthThreshold") { result.threshold = finite(transition.threshold, `states[${index}].transitions[${transitionIndex}].threshold`, 0, 1); result.comparison = transition.comparison === undefined ? "below" : transition.comparison === "above" || transition.comparison === "below" ? transition.comparison : (() => { throw new Error("health comparison must be below or above"); })(); }
      return result;
    });
    return state;
  });
  const waypointIds = new Set(waypoints.map((item) => item.id));
  for (const state of states) {
    if (state.waypoint && !waypointIds.has(state.waypoint)) throw new Error(`state ${state.id} references missing waypoint ${state.waypoint}`);
    if (state.waypoints?.some((waypoint) => !waypointIds.has(waypoint))) throw new Error(`state ${state.id} references missing patrol waypoint`);
    for (const transition of state.transitions) if (!stateIds.has(transition.to) || (transition.waypoint && !waypointIds.has(transition.waypoint))) throw new Error(`state ${state.id} references a missing transition target`);
  }
  const initialState = id(root.initialState, "initialState"); if (!stateIds.has(initialState)) throw new Error(`initialState references missing state ${initialState}`);
  return { name, initialState, waypoints, states };
}

export function defaultNpcBehavior(): NpcBehavior { return validateNpcBehavior({ name: "Patrol and chase", initialState: "Patrol", waypoints: [{ id: "WaypointA", position: [0, 0, 0] }, { id: "WaypointB", position: [12, 0, 0] }, { id: "Safe", position: [-12, 0, 0] }], states: [
  { id: "Patrol", action: "patrol", waypoints: ["WaypointA", "WaypointB"], speed: 8, transitions: [{ condition: "see", to: "Chase" }] },
  { id: "Chase", action: "chase", speed: 14, transitions: [{ condition: "loseSight", to: "Patrol" }, { condition: "healthThreshold", threshold: .25, comparison: "below", to: "Flee" }] },
  { id: "Flee", action: "flee", waypoint: "Safe", speed: 16, transitions: [{ condition: "waypoint", waypoint: "Safe", to: "Chatter" }] },
  { id: "Chatter", action: "chatter", chatter: "I need a moment.", transitions: [{ condition: "loseSight", to: "Patrol" }] },
] }); }

export function conditionMatches(condition: NpcTransition, context: NpcContext): boolean {
  if (condition.condition === "see") return context.canSee === true;
  if (condition.condition === "loseSight") return context.canSee === false;
  if (condition.condition === "waypoint") return context.reachedWaypoint === condition.waypoint;
  const health = context.maxHealth > 0 ? context.health / context.maxHealth : 0;
  return condition.comparison === "above" ? health >= (condition.threshold ?? 1) : health <= (condition.threshold ?? 0);
}
export function nextNpcState(input: NpcBehavior, currentState: string, context: NpcContext): string { const behavior = validateNpcBehavior(input), state = behavior.states.find((item) => item.id === currentState); if (!state) throw new Error(`unknown current state: ${currentState}`); return state.transitions.find((transition) => conditionMatches(transition, context))?.to ?? currentState; }
export function simulateNpcBehavior(input: NpcBehavior, contexts: readonly NpcContext[]): string[] { const behavior = validateNpcBehavior(input); let state = behavior.initialState; const trace = [state]; for (const context of contexts) { state = nextNpcState(behavior, state, context); trace.push(state); } return trace; }

export function createNpcFollower({ arrivalDistance = 2, recomputeMs = 500, moveTo = () => {} }: { arrivalDistance?: number; recomputeMs?: number; moveTo?: (destination: Vec3, speed: number) => void } = {}): Follower {
  finite(arrivalDistance, "arrivalDistance", 0.01, 100); finite(recomputeMs, "recomputeMs", 50, 10000);
  let target: { id: string; position: Vec3 } | null = null, lastCompute = -Infinity, isActive = false;
  const setTarget = (next: { id: string; position: Vec3 } | null) => { target = next; isActive = !!next; if (!next) lastCompute = -Infinity; };
  const tick = (nowMs: number, position: Vec3, speed: number): FollowerTick => {
    if (!target) return { active: false, arrived: false, recomputed: false, destination: null };
    const delta = target.position.map((value, index) => value - position[index]) as Vec3, distance = Math.hypot(...delta);
    if (distance <= arrivalDistance) { const destination = target.position; target = null; isActive = false; return { active: false, arrived: true, recomputed: false, destination }; }
    const recomputed = nowMs - lastCompute >= recomputeMs; if (recomputed) { lastCompute = nowMs; moveTo(target.position, speed); }
    return { active: true, arrived: false, recomputed, destination: target.position };
  };
  return { setTarget, tick, active: () => isActive };
}

function lua(value: unknown): string { if (typeof value === "string") return JSON.stringify(value); if (typeof value === "number" || typeof value === "boolean") return String(value); if (Array.isArray(value)) return `{ ${value.map(lua).join(", ")} }`; if (value && typeof value === "object") return `{ ${Object.entries(value).map(([key, item]) => `[${JSON.stringify(key)}] = ${lua(item)}`).join(", ")} }`; return "nil"; }

export function generateNpcBehaviorLuau(input: unknown): string {
  const behavior = validateNpcBehavior(input);
  const data = { InitialState: behavior.initialState, Waypoints: Object.fromEntries(behavior.waypoints.map((waypoint) => [waypoint.id, waypoint.position])), States: Object.fromEntries(behavior.states.map((state) => [state.id, { Action: state.action, Waypoint: state.waypoint, Waypoints: state.waypoints, Speed: state.speed, Chatter: state.chatter, Transitions: state.transitions.map((transition) => ({ To: transition.to, Condition: transition.condition, Waypoint: transition.waypoint, Threshold: transition.threshold, Comparison: transition.comparison })) }])) };
  return `-- Generated by BuildKit NPC behavior authoring.\nlocal PathfindingService = game:GetService("PathfindingService")\nlocal Players = game:GetService("Players")\nlocal NPC = script.Parent\nlocal Humanoid = NPC:WaitForChild("Humanoid")\nlocal Root = NPC:WaitForChild("HumanoidRootPart")\nlocal CONFIG = ${lua(data)}\nlocal currentState, previousState = CONFIG.InitialState, nil\nlocal patrolIndex, reachedWaypoint, path, pathIndex, pathTarget, nextRecompute = 1, nil, nil, 1, nil, 0\nlocal ARRIVAL_DISTANCE, RECOMPUTE_SECONDS = 2, 0.5\nlocal rayParams = RaycastParams.new()\nrayParams.FilterType = Enum.RaycastFilterType.Exclude\nrayParams.FilterDescendantsInstances = { NPC }\n\nlocal function nearestPlayer()\n\tlocal best, distance = nil, math.huge\n\tfor _, player in Players:GetPlayers() do\n\t\tlocal root = player.Character and player.Character:FindFirstChild("HumanoidRootPart")\n\t\tif root then local nextDistance = (root.Position - Root.Position).Magnitude; if nextDistance < distance then best, distance = root, nextDistance end end\n\tend\n\treturn best\nend\nlocal function canSee(target)\n\tif not target then return false end\n\tlocal result = workspace:Raycast(Root.Position, target.Position - Root.Position, rayParams)\n\treturn not result or result.Instance:IsDescendantOf(target.Parent)\nend\nlocal function follow(destination, speed, key)\n\tif not destination then path = nil; pathTarget = nil; return false end\n\tlocal distance = (destination - Root.Position).Magnitude\n\tif distance <= ARRIVAL_DISTANCE then path = nil; pathTarget = nil; return true end\n\tlocal now = os.clock()\n\tif pathTarget ~= key or now >= nextRecompute then\n\t\tpathTarget, nextRecompute, pathIndex = key, now + RECOMPUTE_SECONDS, 1\n\t\tpath = PathfindingService:CreatePath({ AgentRadius = 2, AgentHeight = 5, AgentCanJump = true, WaypointSpacing = 4 })\n\t\tif not pcall(function() path:ComputeAsync(Root.Position, destination) end) or path.Status ~= Enum.PathStatus.Success then path = nil end\n\tend\n\tlocal nextPoint = path and path:GetWaypoints()[pathIndex]\n\tif nextPoint and (nextPoint.Position - Root.Position).Magnitude <= ARRIVAL_DISTANCE then pathIndex += 1; nextPoint = path:GetWaypoints()[pathIndex] end\n\tHumanoid.WalkSpeed = speed or 8; Humanoid:MoveTo((nextPoint and nextPoint.Position) or destination)\n\tif nextPoint and nextPoint.Action == Enum.PathWaypointAction.Jump then Humanoid.Jump = true end\n\treturn false\nend\nlocal function stop()\n\tpath, pathTarget = nil, nil\n\tHumanoid:MoveTo(Root.Position)\nend\nlocal function matches(transition, target, health)\n\tif transition.Condition == "see" then return canSee(target) end\n\tif transition.Condition == "loseSight" then return not canSee(target) end\n\tif transition.Condition == "waypoint" then return reachedWaypoint == transition.Waypoint end\n\tif transition.Comparison == "above" then return health >= (transition.Threshold or 1) end\n\treturn health <= (transition.Threshold or 0)\nend\nwhile NPC.Parent do\n\tlocal target, state = nearestPlayer(), CONFIG.States[currentState]\n\tif not state then break end\n\tlocal entered = currentState ~= previousState\n\tif entered then previousState, patrolIndex, reachedWaypoint = currentState, 1, nil; if state.Action == "chatter" then print(NPC.Name .. ": " .. (state.Chatter or "...")) end end\n\tlocal arrived = false\n\tif state.Action == "patrol" then\n\t\tlocal waypointId = state.Waypoints and state.Waypoints[patrolIndex]\n\t\tlocal waypoint = waypointId and CONFIG.Waypoints[waypointId]\n\t\tarrived = follow(waypoint and Vector3.new(table.unpack(waypoint)), state.Speed, "patrol:" .. tostring(waypointId))\n\t\tif arrived then reachedWaypoint = waypointId; patrolIndex = (patrolIndex % #state.Waypoints) + 1 end\n\telseif state.Action == "chase" and target then arrived = follow(target.Position, state.Speed, target)\n\telseif state.Action == "flee" then\n\t\tlocal waypoint = state.Waypoint and CONFIG.Waypoints[state.Waypoint]\n\t\tif waypoint then arrived = follow(Vector3.new(table.unpack(waypoint)), state.Speed, "flee:" .. state.Waypoint); if arrived then reachedWaypoint = state.Waypoint end\n\t\telseif target then local away = Root.Position - target.Position; local direction = away.Magnitude > 0.001 and away.Unit or Vector3.new(1, 0, 0); arrived = follow(Root.Position + direction * 24, state.Speed, "flee:away") end\n\telse stop() end\n\tlocal health = Humanoid.MaxHealth > 0 and Humanoid.Health / Humanoid.MaxHealth or 0\n\tfor _, transition in state.Transitions do if matches(transition, target, health) and (transition.Condition ~= "waypoint" or arrived) then currentState = transition.To; path = nil; break end end\n\ttask.wait(0.1)\nend\n`;
}
