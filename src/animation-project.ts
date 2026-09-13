import { toAnimationProject, sampleActor, sampleCamera, cframeComponents, rotationQuaternion, type AnimationProject } from "../viewer/animation-project.js";
import { validateAnimationDocument, type RobloxNode } from "./animation.js";
import { avatarInsertRequest } from "./avatar-catalog.js";
import { animationVfxFiles } from "./animation-vfx.js";
import { directorSceneSchema } from './director.js';
import { toRobloxInsert } from './vfx.js';
import { scaleVfxProject } from '../viewer/vfx-model.js';
import {readFileSync} from 'node:fs';
// @ts-expect-error shared anatomy module
import { RIG_JOINTS, RIG_PARENTS } from "../viewer/animation-model.js";

export function validateAnimation(input: unknown) {
  if ((input as { version?: number })?.version !== 2) return validateAnimationDocument(input);
  const project = toAnimationProject(input);
  if (project.props) project.props = directorSceneSchema.shape.props.parse(project.props);
  for (const actor of project.actors) if (actor.outfit) {
    const { assets, bodyColors, scales, hideHead, hideFace } = actor.outfit;
    actor.outfit = avatarInsertRequest.parse({ assets, bodyColors, scales, hideHead, hideFace, rigType: actor.rig });
  }
  return project;
}

// Bake the same quaternion/easing sampler used by the editor. Roblox's Pose easing enum
// does not include every editor curve, and each joint has its own key times.
export function exportAnimationProject(input: unknown) {
  const project = toAnimationProject(validateAnimation(input));
  const times = new Set<number>([0, project.duration]);
  for (let frame = 0; frame <= Math.floor(project.duration * project.fps); frame++) times.add(frame / project.fps);
  for (const actor of project.actors) for (const keys of Object.values(actor.tracks)) for (const key of keys) times.add(key.time);
  for (const key of project.camera.keyframes) times.add(key.time);
  for (const cue of project.vfx || []) if (cue.enabled) times.add(cue.time);
  const ordered = [...times].sort((a, b) => a - b);
  const poseCount = project.actors.reduce((n, actor) => n + RIG_JOINTS[actor.rig].length, 0) * ordered.length;
  if (poseCount > 100000) throw new Error("Export exceeds 100,000 poses; shorten the clip or lower FPS");
  const sequences = project.actors.map(actor => {
    const parents = RIG_PARENTS[actor.rig] as Record<string, string | null>;
    const sequence: RobloxNode = { className: "KeyframeSequence", name: `${project.name.slice(0, 54)}_${actor.id}`, properties: { Loop: project.looping, Priority: actor.priority }, children: ordered.map(time => {
      const poses = sampleActor(actor, time);
      const hierarchy = (parent: string | null): RobloxNode[] => RIG_JOINTS[actor.rig].filter((joint: string) => parents[joint] === parent).map((joint: string) => ({ className: "Pose", name: joint, properties: { CFrame: poses[joint], Weight: actor.tracks[joint]?.length ? 1 : 0, EasingStyle: "Linear", EasingDirection: "Out" }, children: hierarchy(joint) }));
      const comments: RobloxNode[] = Object.entries(actor.tracks).flatMap(([joint, keys]) => keys.filter(key => key.time === time && key.comment).map(key => ({ className: "KeyframeMarker" as const, name: joint, properties: { Value: key.comment }, children: [] })));
      const effects: RobloxNode[] = (project.vfx || []).filter(cue => cue.enabled && cue.time === time && (cue.actorId || project.actors[0].id) === actor.id).map(cue => ({ className: "KeyframeMarker", name: `BuildKitVFX_${cue.id}`, properties: { Value: cue.id }, children: [] }));
      return { className: "Keyframe", name: `Frame_${time}`, properties: { Time: time }, children: [...hierarchy(null), ...comments, ...effects] };
    }) };
    return { actorId: actor.id, rig: actor.rig, sequence };
  });
  const camera = project.camera.keyframes.length ? ordered.map(time => {
    const frame = sampleCamera(project, time)!;
    return { time, cframe: cframeComponents(frame.position, frame.quaternion), fov: frame.fov, cut: project.camera.keyframes.some(key => key.time === time && key.cut) };
  }) : [];
  return { project, sequences, camera };
}

const xml = (value: unknown) => String(value).replace(/[<>&"']/g, char => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;", "'": "&apos;" })[char]!);
const priorities: Record<string, number> = { Core: 1000, Idle: 0, Movement: 1, Action: 2, Action2: 3, Action3: 4, Action4: 5 };
export function sequenceXml(sequence: RobloxNode) {
  let referent = 0;
  function node(item: RobloxNode): string {
    const p = item.properties;
    let properties = `<string name="Name">${xml(item.name)}</string>`;
    if (item.className === "KeyframeSequence") properties += `<bool name="Loop">${p.Loop === true}</bool><token name="Priority">${priorities[String(p.Priority)]}</token>`;
    else if (item.className === "Keyframe") properties += `<float name="Time">${p.Time}</float>`;
    else if (item.className === "KeyframeMarker") properties += `<string name="Value">${xml(p.Value)}</string>`;
    else {
      const pose = p.CFrame as { position: number[]; rotation: number[] };
      const cf = cframeComponents(pose.position, rotationQuaternion(pose.rotation).toArray());
      properties += `<CoordinateFrame name="CFrame">${["X", "Y", "Z", "R00", "R01", "R02", "R10", "R11", "R12", "R20", "R21", "R22"].map((tag, i) => `<${tag}>${cf[i]}</${tag}>`).join("")}</CoordinateFrame><float name="Weight">${p.Weight ?? 1}</float><token name="EasingStyle">0</token><token name="EasingDirection">1</token>`;
    }
    return `<Item class="${item.className}" referent="RBX${referent++}"><Properties>${properties}</Properties>${item.children.map(node).join("")}</Item>`;
  }
  return `<?xml version="1.0" encoding="utf-8"?><roblox version="4">${node(sequence)}</roblox>`;
}

function cameraModule(project: AnimationProject, frames: ReturnType<typeof exportAnimationProject>["camera"]) {
  const data = frames.map(frame => `{${frame.time}, CFrame.new(${frame.cframe.join(",")}), ${frame.fov}, ${frame.cut}}`).join(",\n");
  return `-- Generated camera companion. Require from a LocalScript, then call .play().
-- Returns a stop function; stopping/completion restores the previous camera settings.
local RunService = game:GetService("RunService")
local frames = {${data}}
local activeStop
local module = {}
function module.play()
  if activeStop then activeStop() end
  local camera = workspace.CurrentCamera
  assert(camera, "CurrentCamera is unavailable")
  if #frames == 0 then return function() end end
  local oldType, oldFrame, oldFov = camera.CameraType, camera.CFrame, camera.FieldOfView
  local oldFovMode = camera.FieldOfViewMode
  local elapsed, index, stopped = 0, 1, false
  local connection
  local function stop()
    if stopped then return end
    stopped = true
    if connection then connection:Disconnect() end
    camera.FieldOfViewMode = oldFovMode
    camera.CameraType, camera.CFrame, camera.FieldOfView = oldType, oldFrame, oldFov
    activeStop = nil
  end
  activeStop = stop
  camera.CameraType = Enum.CameraType.Scriptable
  camera.FieldOfViewMode = Enum.FieldOfViewMode.Vertical
  camera.CFrame, camera.FieldOfView = frames[1][2], frames[1][3]
  connection = RunService.RenderStepped:Connect(function(dt)
    if workspace.CurrentCamera ~= camera then stop() return end
    elapsed += dt
    local time = ${project.looping ? `elapsed % ${project.duration}` : `math.min(elapsed, ${project.duration})`}
    if time < frames[index][1] then index = 1 end
    while index < #frames and frames[index + 1][1] < time do index += 1 end
    local a, b = frames[index], frames[math.min(index + 1, #frames)]
    local alpha = if a[1] == b[1] then 0 else math.clamp((time - a[1]) / (b[1] - a[1]), 0, 1)
    if b[4] and alpha < 1 then alpha = 0 end
    camera.CFrame, camera.FieldOfView = a[2]:Lerp(b[2], alpha), a[3] + (b[3] - a[3]) * alpha
    ${project.looping ? "" : `if elapsed >= ${project.duration} then stop() end`}
  end)
  return stop
end
return module
`;
}

export function animationProjectFiles(input: unknown) {
  const { project, sequences, camera } = exportAnimationProject(input);
  const files = [{ name: "animation.json", source: JSON.stringify(project, null, 2) }, ...sequences.map(({ actorId, sequence }) => ({ name: `avatar-${actorId}.rbxmx`, source: sequenceXml(sequence) })), { name: "manifest.json", source: JSON.stringify({ version: 1, duration: project.duration, fps: project.fps, looping: project.looping, actors: project.actors.map(actor => ({ id: actor.id, name: actor.name, rig: actor.rig, position: actor.position, rotation: actor.rotation, file: `avatar-${actor.id}.rbxmx`, assetId: null })), camera: camera.length ? "CameraPlayer.luau" : null }, null, 2) }, { name: "README.txt", source: "Each avatar-*.rbxmx contains one native KeyframeSequence. Import into Roblox Studio and publish each sequence under the intended experience owner to obtain animation asset IDs. No asset has been uploaded automatically. CameraPlayer.luau is a separate client ModuleScript; require it and call play(), retaining its returned stop function. Place actors using manifest.json. Source JSON preserves editable tracks, easing and key comments. Motion is baked at the project's FPS plus exact authored key times." }];
  if (camera.length) files.push({ name: "camera.json", source: JSON.stringify(camera) }, { name: "CameraPlayer.luau", source: cameraModule(project, camera) });
  if (project.vfx?.length) {
    files.push(...animationVfxFiles(project));
    const manifest = files.find(file => file.name === "manifest.json")!;
    manifest.source = JSON.stringify({ ...JSON.parse(manifest.source), vfx: "VfxTimelinePlayer.luau", vfxCues: "vfx-cues.json" }, null, 2);
    files.find(file => file.name === "README.txt")!.source += "\nVFX: import VfxTimelinePlayer.luau and each Vfx_*.luau as sibling ModuleScripts with their filename stems as names. Before playing tracks, call require(VfxTimelinePlayer).bind(tracksByActorId, modelsByActorId, workspace); retain and call its returned stop function when leaving the scene. VFX timing follows the actual AnimationTrack.TimePosition. Native KeyframeMarkers also preserve every enabled cue's exact authored time. Cues embed snapshots; later library edits do not change this export. Effects are client visual presentation, never combat authority. Native particle aging during discontinuous seeks is approximate; browser scrubbing is deterministic.";
  }
  if (files.reduce((sum, file) => sum + Buffer.byteLength(file.source), 0) > 32 * 1024 * 1024) throw new Error("Animation export exceeds 32 MiB; reduce duration or FPS");
  return files;
}

export function animationSceneInsert(input: unknown) {
  const exported = exportAnimationProject(input);
  return {...exported,
    files:[...animationProjectFiles(exported.project).filter(file=>!file.name.endsWith('.rbxmx')),
      {name:'ScenePlayback.client.luau',source:readFileSync(new URL('../viewer/animation-scene-player.client.luau',import.meta.url),'utf8')}],
    effects:(exported.project.vfx || []).map(cue=>({cue,request:toRobloxInsert(scaleVfxProject(cue.effect,cue.scale),'Workspace')})),
  };
}
