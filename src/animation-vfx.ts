import type { AnimationProject } from "../viewer/animation-project.js";
import { scaleVfxProject } from "../viewer/vfx-model.js";
import { vfxRuntimeSource } from "./vfx.js";

export function animationVfxFiles(project: AnimationProject) {
  if (!project.vfx?.length) return [];
  const cues = project.vfx.map(({ effect, ...cue }) => ({ ...cue, duration: effect.duration, trackId: cue.actorId || project.actors[0].id }));
  const json = JSON.stringify(cues); let equals = "="; while (json.includes(`]${equals}]`)) equals += "=";
  const source = `-- Require from a LocalScript before playing tracks. Supply maps keyed by manifest actor ID.
-- bind({[actorId]=AnimationTrack}, {[actorId]=Model}, workspace) returns a stop function.
-- Reads actual TimePosition: pauses, rate changes, stop/replay and loops keep cue timing aligned.
local RunService = game:GetService("RunService")
local cues = game:GetService("HttpService"):JSONDecode([${equals}[${json}]${equals}])
local module = {}
function module.bind(tracks, actors, parent)
  assert(RunService:IsClient(), "VFX timeline must run on the client")
  parent = parent or workspace
  local prepared, previous, active = {}, {}, {}
  for _, cue in ipairs(cues) do if cue.enabled then
    local track = tracks[cue.trackId]
    assert(typeof(track) == "Instance" and track:IsA("AnimationTrack"), "Missing animation track: " .. cue.trackId)
    if cue.actorId then assert(typeof(actors[cue.actorId]) == "Instance" and actors[cue.actorId]:IsA("Model"), "Missing VFX actor") end
    local player = script.Parent:FindFirstChild("Vfx_" .. cue.id)
    assert(player and player:IsA("ModuleScript"), "Missing VFX module: " .. cue.id)
    prepared[cue.id] = require(player); previous[track] = -0.000001
  end end
  local stopped, connection = false, nil
  local function stop()
    if stopped then return end; stopped = true; if connection then connection:Disconnect() end
    for _, handle in pairs(active) do handle.stop() end; table.clear(active)
  end
  local function origin(cue)
    local base = CFrame.identity
    if cue.actorId then
      local actor = actors[cue.actorId]; assert(actor and actor.Parent, "VFX actor was removed")
      local part = actor:FindFirstChild(cue.joint); assert(part and part:IsA("BasePart"), "VFX joint is unavailable: " .. cue.joint); base = part.CFrame
    end
    return base * CFrame.new(unpack(cue.position)) * CFrame.Angles(unpack(cue.rotation))
  end
  connection = RunService.Heartbeat:Connect(function()
    local ok, failure = pcall(function()
      local current = {}; for track in pairs(previous) do current[track] = track.IsPlaying and track.TimePosition or -1 end
      for _, cue in ipairs(cues) do if cue.enabled then
        local track = tracks[cue.trackId]; local now = current[track]; local before = previous[track]
        if now < 0 or now < before then if active[cue.id] then active[cue.id].stop(); active[cue.id] = nil end; before = -0.000001 end
        if now >= cue.time and before < cue.time and now < cue.time + cue.duration then
          if active[cue.id] then active[cue.id].stop() end
          local at = cue.follow and function() return origin(cue) end or origin(cue)
          active[cue.id] = prepared[cue.id].play(parent, at, { looping = false, clock = function() return track.TimePosition - cue.time end })
        end
        if active[cue.id] and not active[cue.id].isPlaying() then active[cue.id] = nil end
      end end
      for track, now in pairs(current) do previous[track] = now < 0 and -0.000001 or now end
    end)
    if not ok then stop(); warn("BuildKit VFX timeline stopped: " .. tostring(failure)) end
  end)
  return stop
end
return module
`;
  return [{ name: "vfx-cues.json", source: JSON.stringify(cues, null, 2) }, { name: "VfxTimelinePlayer.luau", source }, ...project.vfx.map(cue => ({ name: `Vfx_${cue.id}.luau`, source: vfxRuntimeSource(scaleVfxProject(cue.effect, cue.scale)) }))];
}
