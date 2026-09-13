// Shared editor/server timeline contract. Three's math also drives the visible rigs.
import { Euler, Quaternion, Matrix4, Vector3 } from "three";
import { RIG_JOINTS, defaultAnimation, IDENTITY_POSE, ease, clone } from "./animation-model.js";
import { toVfxProject } from "./vfx-model.js";
import { libraryVector } from './director-scene.js';

export const ANIMATION_LIMITS = Object.freeze({ actors: 8, duration: 600, keysPerTrack: 500, totalKeys: 12000, comment: 2000 });
export const EASING_STYLES = ["Linear", "Cubic", "Sine", "Back"];
export const EASING_DIRECTIONS = ["In", "Out", "InOut"];
export const ANIMATION_PRIORITIES = ["Core", "Idle", "Movement", "Action", "Action2", "Action3", "Action4"];
const unsafe = new Set(["__proto__", "prototype", "constructor"]);
const object = value => value && typeof value === "object" && !Array.isArray(value);
function check(ok, message) { if (!ok) throw new Error(message); }
function text(value, label, max = 120) { check(typeof value === "string" && value.trim() && value.length <= max && !/[\u0000-\u001f\u007f]/.test(value), `${label} must be printable text (1–${max})`); }
function vector(value, length, label, max = 100000) { check(Array.isArray(value) && value.length === length && value.every(n => Number.isFinite(n) && Math.abs(n) <= max), `${label} must be ${length} finite numbers`); }
function easing(value) { check(value === undefined || (object(value) && EASING_STYLES.includes(value.style) && EASING_DIRECTIONS.includes(value.direction)), "Invalid keyframe easing"); }
function comment(value) { check(value === undefined || (typeof value === 'string' && value.length <= ANIMATION_LIMITS.comment && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(value)), 'Keyframe comment is invalid or too long'); }

export function validateProject(input) {
  check(object(input) && input.version === 2, "Expected Animation project version 2");
  text(input.name, "Project name");
  check(Number.isFinite(input.duration) && input.duration > 0 && input.duration <= ANIMATION_LIMITS.duration, "Duration must be 0–600 seconds, excluding zero");
  check(Number.isInteger(input.fps) && input.fps >= 1 && input.fps <= 60, "FPS must be 1–60");
  check(typeof input.looping === "boolean", "Looping must be boolean");
  check(Array.isArray(input.actors) && input.actors.length >= 1 && input.actors.length <= ANIMATION_LIMITS.actors, "A project needs 1–8 avatars");
  let count = 0;
  const ids = new Set();
  function keys(frames, label, camera = false) {
    check(Array.isArray(frames) && frames.length <= ANIMATION_LIMITS.keysPerTrack, `${label} exceeds 500 keys`);
    let previous = -1;
    for (const frame of frames) {
      check(object(frame) && Number.isFinite(frame.time) && frame.time >= 0 && frame.time <= input.duration && frame.time > previous, `${label} times must be unique, ordered, and inside the duration`);
      previous = frame.time;
      vector(frame.position, 3, `${label} position`);
      if (camera) {
        check(frame.cut === undefined || typeof frame.cut === "boolean", "Camera cut must be boolean");
        vector(frame.quaternion, 4, "Camera quaternion", 1.001);
        check(Math.abs(Math.hypot(...frame.quaternion) - 1) < 0.001, "Camera quaternion must be normalized");
        check(Number.isFinite(frame.fov) && frame.fov >= 10 && frame.fov <= 120, "Camera FOV must be 10–120");
      } else vector(frame.rotation, 3, `${label} rotation`, Math.PI * 20);
      easing(frame.easing);
      comment(frame.comment);
      count++;
    }
  }
  for (const actor of input.actors) {
    check(object(actor) && typeof actor.id === "string" && /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(actor.id) && !unsafe.has(actor.id) && !ids.has(actor.id), "Avatar IDs must be unique safe identifiers");
    ids.add(actor.id); text(actor.name, "Avatar name", 80);
    check(Object.hasOwn(RIG_JOINTS, actor.rig), "Avatar rig must be R6 or R15");
    check(ANIMATION_PRIORITIES.includes(actor.priority), "Invalid animation priority");
    vector(actor.position, 3, "Avatar position"); vector(actor.rotation, 3, "Avatar rotation", Math.PI * 20);
    check(object(actor.tracks), "Avatar tracks must be an object");
    for (const [joint, frames] of Object.entries(actor.tracks)) { check(RIG_JOINTS[actor.rig].includes(joint), `Unknown ${actor.rig} joint: ${joint}`); keys(frames, joint); }
    // Avatar's full request is checked again by its own server. Keep saved data bounded here.
    if (actor.outfit !== undefined) {
      check(object(actor.outfit) && Array.isArray(actor.outfit.assets) && actor.outfit.assets.length <= 64, "Invalid avatar outfit");
      check(JSON.stringify(actor.outfit).length <= 32768, "Avatar outfit is too large");
    }
  }
  check(object(input.camera), "Camera track is required");
  keys(input.camera.keyframes, "Camera", true);
  check(count <= ANIMATION_LIMITS.totalKeys, "Project exceeds the total keyframe budget");
  const result = clone(input);
  if (input.editorCamera !== undefined) {
    check(object(input.editorCamera), 'Invalid editor camera');
    vector(input.editorCamera.position,3,'Editor camera position'); vector(input.editorCamera.target,3,'Editor camera target');
    check(Number.isFinite(input.editorCamera.fov) && input.editorCamera.fov>=10 && input.editorCamera.fov<=120,'Invalid editor camera FOV');
  }
  if (input.props !== undefined) {
    check(Array.isArray(input.props) && input.props.length <= 64, 'Animator supports at most 64 scene props');
    check(JSON.stringify(input.props).length <= 2 * 1024 * 1024, 'Animator scene props exceed 2 MiB');
    let parts = 0;
    for (const prop of result.props) {
      check(object(prop) && prop.source === 'library' && Array.isArray(prop.ops) && prop.ops.length > 0 && prop.ops.length <= 128, 'Expected a library prop snapshot');
      text(prop.name, 'Scene prop name', 200); vector(prop.position, 3, 'Prop position'); vector(prop.rotation, 3, 'Prop rotation');
      check(Number.isFinite(prop.scale) && prop.scale >= .01 && prop.scale <= 100, 'Invalid prop scale');
      for (const op of prop.ops) {
        check(object(op) && op.action === 'build' && object(op.args), 'Invalid scene prop operation');
        if (op.args.center) { op.args.center = libraryVector(op.args.center); vector(op.args.center, 3, 'Prop center'); }
        check(Array.isArray(op.args.parts), 'Save a built Stage/Mirror prop preset first');
        parts += op.args.parts.length;
        for (const part of op.args.parts) {
          check(object(part), 'Invalid prop part');
          if (part.pos !== undefined) part.pos = libraryVector(part.pos);
          if (part.position !== undefined) part.position = libraryVector(part.position);
          if (part.rot !== undefined) part.rot = libraryVector(part.rot);
          part.size = libraryVector(part.size);
          if (part.color) part.color = libraryVector(part.color);
          vector(part.pos || part.position || [0,0,0], 3, 'Part position');
          vector(part.rot || [0,0,0], 3, 'Part rotation'); vector(part.size, 3, 'Part size');
          check(part.size.every(value => value > 0), 'Part size must be positive');
        }
      }
    }
    check(parts <= 5000, 'Animator scene props exceed 5000 parts');
  }
  if (input.vfx !== undefined) {
    check(Array.isArray(input.vfx) && input.vfx.length <= 32, "Animation supports at most 32 VFX cues");
    const cueIds = new Set();
    result.vfx = input.vfx.map(cue => {
      check(object(cue) && typeof cue.id === "string" && /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(cue.id) && !unsafe.has(cue.id) && !cueIds.has(cue.id), "VFX cue IDs must be unique safe identifiers"); cueIds.add(cue.id);
      text(cue.name, "VFX cue name", 80);
      check(Number.isFinite(cue.time) && cue.time >= 0 && cue.time < input.duration, "VFX trigger must be inside the animation duration");
      check(typeof cue.enabled === "boolean" && typeof cue.follow === "boolean", "VFX enabled/follow must be boolean");
      check(cue.actorId === null || (typeof cue.actorId === "string" && ids.has(cue.actorId)), "VFX actor does not exist");
      if (cue.actorId !== null) check(RIG_JOINTS[input.actors.find(a => a.id === cue.actorId).rig].includes(cue.joint), "VFX attachment joint does not exist on this rig");
      else check(cue.joint === "", "World VFX must not name an avatar joint");
      vector(cue.position, 3, "VFX offset"); vector(cue.rotation, 3, "VFX rotation", Math.PI * 20);
      check(Number.isFinite(cue.scale) && cue.scale >= .01 && cue.scale <= 100, "VFX scale must be 0.01–100");
      check(cue.libraryId === undefined || (typeof cue.libraryId === "string" && cue.libraryId.length <= 120), "Invalid VFX library reference");
      comment(cue.comment);
      return { id: cue.id, name: cue.name, time: cue.time, enabled: cue.enabled, actorId: cue.actorId, joint: cue.joint, follow: cue.follow, position: [...cue.position], rotation: [...cue.rotation], scale: cue.scale, ...(cue.comment !== undefined ? { comment: cue.comment } : {}), ...(cue.libraryId ? { libraryId: cue.libraryId } : {}), effect: toVfxProject(cue.effect) };
    });
    // Only concurrently visible cues need render resources; reject pathological stacks.
    for (const cue of result.vfx) check(result.vfx.filter(other => other.enabled && other.time <= cue.time && other.time + other.effect.duration > cue.time).length <= 8, "At most 8 VFX cues may overlap");
    check(JSON.stringify(result.vfx).length <= 1024 * 1024, "Embedded animation VFX exceeds 1 MiB");
  }
  return result;
}

export function createActor(rig = "R15", id = "avatar-1", name = "Avatar 1") {
  check(Object.hasOwn(RIG_JOINTS, rig), "Unknown rig");
  return { id, name, rig, priority: "Action", position: [0, 0, 0], rotation: [0, 0, 0], tracks: Object.fromEntries(RIG_JOINTS[rig].map(joint => [joint, []])) };
}

// A v1 import becomes independent joint tracks without adding keys to unkeyed limbs.
export function toAnimationProject(input = defaultAnimation()) {
  if (input?.version === 2) return validateProject(input);
  check(object(input) && input.version === 1 && Object.hasOwn(RIG_JOINTS, input.rig) && Array.isArray(input.keyframes) && input.keyframes.length >= 1 && input.keyframes.length <= 500, "Invalid legacy animation");
  const actor = createActor(input.rig);
  actor.priority = input.priority;
  for (const frame of input.keyframes) {
    check(object(frame.poses), "Invalid legacy poses");
    for (const [joint, pose] of Object.entries(frame.poses)) {
      check(Object.hasOwn(actor.tracks, joint), `Unknown ${input.rig} joint: ${joint}`);
      actor.tracks[joint].push({ ...clone(pose), time: frame.time, ...(frame.comment ? { comment: frame.comment } : {}) });
    }
  }
  return validateProject({ version: 2, name: input.name, duration: input.duration, fps: 30, looping: input.looping, actors: [actor], camera: { keyframes: [] } });
}

export function timelineTime(project, time, loop = false) {
  if (!Number.isFinite(time)) throw new Error("Timeline time must be finite");
  return loop && project.looping ? ((time % project.duration) + project.duration) % project.duration : Math.max(0, Math.min(project.duration, time));
}
export function snapTime(project, time) { return Math.min(project.duration, Math.max(0, Math.round(time * project.fps) / project.fps)); }
export function rotationQuaternion(rotation) { return new Quaternion().setFromEuler(new Euler(...rotation, "XYZ")); }
function segment(keys, time) {
  if (!keys.length) return null;
  // Binary search: scrubbing/export never scans every key on every body track.
  let low = 0, high = keys.length;
  while (low < high) { const mid = (low + high) >>> 1; if (keys[mid].time < time) low = mid + 1; else high = mid; }
  const right = keys[Math.min(low, keys.length - 1)], left = keys[Math.max(0, low - 1)];
  return { left, right, amount: ease(right.time === left.time ? 0 : Math.max(0, Math.min(1, (time - left.time) / (right.time - left.time))), right.easing) };
}
export function sampleJointTrack(keys, time) {
  const span = segment(keys, time);
  if (!span) return clone(IDENTITY_POSE);
  const { left, right, amount } = span;
  const q = rotationQuaternion(left.rotation).slerp(rotationQuaternion(right.rotation), amount);
  const euler = new Euler().setFromQuaternion(q, "XYZ");
  return { position: left.position.map((n, i) => n + (right.position[i] - n) * amount), rotation: [euler.x, euler.y, euler.z], easing: clone(right.easing || IDENTITY_POSE.easing) };
}
export function sampleActor(actor, time) { return Object.fromEntries(RIG_JOINTS[actor.rig].map(joint => [joint, sampleJointTrack(actor.tracks[joint] || [], time)])); }
export function sampleCamera(project, time) {
  const span = segment(project.camera.keyframes, timelineTime(project, time));
  if (!span) return null;
  const { left, right } = span;
  const amount = right.cut ? (time >= right.time ? 1 : 0) : span.amount;
  return { position: left.position.map((n, i) => n + (right.position[i] - n) * amount), quaternion: new Quaternion().fromArray(left.quaternion).slerp(new Quaternion().fromArray(right.quaternion), amount).toArray(), fov: left.fov + (right.fov - left.fov) * amount };
}
export function cframeComponents(position, quaternion) {
  const m = new Matrix4().compose(new Vector3(...position), new Quaternion().fromArray(quaternion), new Vector3(1, 1, 1)).elements;
  return [...position, m[0], m[4], m[8], m[1], m[5], m[9], m[2], m[6], m[10]];
}
export function keyAt(keys, time) { return keys.find(frame => Math.abs(frame.time - time) < 0.000001); }
export function upsertKey(keys, frame) { const existing = keyAt(keys, frame.time); if (existing) Object.assign(existing, frame); else keys.push(clone(frame)); keys.sort((a, b) => a.time - b.time); }
export function moveKey(keys, from, to) {
  const selected = keyAt(keys, from); if (!selected) throw new Error("Keyframe no longer exists");
  if (Math.abs(from - to) < 0.000001) return;
  check(!keyAt(keys, to), "Another keyframe already occupies that time");
  selected.time = to; keys.sort((a, b) => a.time - b.time);
}
export function formatTime(time, fps = 30) {
  const frames = Math.max(0, Math.round(time * fps)), seconds = Math.floor(frames / fps);
  return `${String(Math.floor(seconds / 60)).padStart(2, "0")}:${String(seconds % 60).padStart(2, "0")}:${String(frames % fps).padStart(2, "0")}`;
}
