import { z } from "zod";
// @ts-expect-error shared browser advisory module
import { animationQuality } from '../viewer/animation-quality.js';
import { validateAnimation, exportAnimationProject } from "./animation-project.js";
import type { AnimationProject } from "../viewer/animation-project.js";
// The browser imports this exact module. Keep anatomy, bind pivots, easing, and sampling in one place.
// @ts-expect-error shared browser/server ESM module intentionally has no generated declaration file.
import { RIG_JOINTS, RIG_PARENTS, IDENTITY_POSE, defaultAnimation as sharedDefaultAnimation, sampleAnimation as sharedSampleAnimation } from "../viewer/animation-model.js";

export type RigType = "R6" | "R15";
export type Vec3 = [number, number, number];
export type Pose = { position: Vec3; rotation: Vec3; easing?: Easing };
export type Easing = { style: "Linear" | "Cubic" | "Sine" | "Back"; direction: "In" | "Out" | "InOut" };
export type AnimationKeyframe = { time: number; poses: Record<string, Pose> };
export type AnimationDocument = {
  version: 1;
  name: string;
  rig: RigType;
  duration: number;
  looping: boolean;
  priority: "Core" | "Idle" | "Movement" | "Action" | "Action2" | "Action3" | "Action4";
  keyframes: AnimationKeyframe[];
};

const vector = z.array(z.number().finite()).length(3).transform((v) => v as Vec3);
const easing = z.object({ style: z.enum(["Linear", "Cubic", "Sine", "Back"]), direction: z.enum(["In", "Out", "InOut"]) });
const pose = z.object({ position: vector, rotation: vector, easing: easing.optional() });
const documentSchema = z.object({
  version: z.literal(1), name: z.string().trim().min(1).max(120), rig: z.enum(["R6", "R15"]),
  duration: z.number().finite().positive().max(600), looping: z.boolean(),
  priority: z.enum(["Core", "Idle", "Movement", "Action", "Action2", "Action3", "Action4"]),
  keyframes: z.array(z.object({ time: z.number().finite().min(0), poses: z.record(z.string(), pose) })).min(1).max(500),
});

export function defaultAnimation(rig: RigType = "R15"): AnimationDocument {
  return sharedDefaultAnimation(rig) as AnimationDocument;
}

export function validateAnimationDocument(input: unknown): AnimationDocument {
  const document = documentSchema.parse(input);
  const joints = new Set(RIG_JOINTS[document.rig]);
  let previous = -1;
  for (const [index, keyframe] of document.keyframes.entries()) {
    if (keyframe.time < previous) throw new Error(`keyframes must be ordered by time (index ${index})`);
    if (keyframe.time > document.duration) throw new Error(`keyframe ${index} exceeds duration`);
    for (const joint of Object.keys(keyframe.poses)) if (!joints.has(joint as never)) throw new Error(`unknown ${document.rig} joint '${joint}'`);
    previous = keyframe.time;
  }
  return document as AnimationDocument;
}

export function sampleAnimation(document: AnimationDocument, time: number): Record<string, Pose> {
  const value = validateAnimationDocument(document);
  return sharedSampleAnimation(value, time) as Record<string, Pose>;
}

export type RobloxNode = { className: "KeyframeSequence" | "Keyframe" | "Pose" | "KeyframeMarker"; name: string; properties: Record<string, unknown>; children: RobloxNode[] };

function poseNode(name: string, poseValue: Pose, children: RobloxNode[] = []): RobloxNode {
  return { className: "Pose", name, properties: { CFrame: { position: poseValue.position, rotation: poseValue.rotation }, EasingStyle: poseValue.easing?.style ?? "Linear", EasingDirection: poseValue.easing?.direction ?? "Out" }, children };
}

export function exportKeyframeSequence(document: AnimationDocument): RobloxNode {
  const value = validateAnimationDocument(document);
  if (value.keyframes.some(frame => Object.values(frame.poses).some(pose => pose.easing && pose.easing.style !== "Linear"))) return { ...exportAnimationProject(value).sequences[0].sequence, name: value.name };
  const parents = RIG_PARENTS[value.rig] as Record<string, string | null>;
  const hierarchy = (poses: Record<string, Pose>, parent: string | null): RobloxNode[] => RIG_JOINTS[value.rig].filter((joint: string) => parents[joint] === parent).map((joint: string) => poseNode(joint, poses[joint] ?? IDENTITY_POSE, hierarchy(poses, joint)));
  return { className: "KeyframeSequence", name: value.name, properties: { Name: value.name, Loop: value.looping, Priority: value.priority }, children: value.keyframes.map((frame) => ({ className: "Keyframe", name: `Keyframe_${frame.time}`, properties: { Time: frame.time }, children: hierarchy(frame.poses, null) })) };
}

export function animationOperations(document: AnimationDocument | AnimationProject, parent = "ReplicatedStorage"): { command: { action: "animation_apply"; args: Record<string, unknown> }; sequence: RobloxNode; sequences?: ReturnType<typeof exportAnimationProject>["sequences"] } {
  if (document.version === 2) {
    const { sequences } = exportAnimationProject(document);
    return { command: { action: "animation_apply", args: { parent, sequences } }, sequence: sequences[0].sequence, sequences };
  }
  const sequence = exportKeyframeSequence(document);
  return { command: { action: "animation_apply", args: { parent, rig: document.rig, sequence } }, sequence };
}

export const animationRequestSchema = z.object({ action: z.enum(["validate", "export"]), document: z.unknown(), parent: z.string().trim().min(1).max(512).optional() });
export function handleAnimationRequest(input: unknown) {
  const request = animationRequestSchema.parse(input);
  const document = validateAnimation(request.document);
  return request.action === "validate" ? { ok: true, document, quality:animationQuality(document) } : { ok: true, document, ...animationOperations(document, request.parent) };
}

/** Parent integration: POST /animation/action with this JSON body and return the result as JSON. */
export function animationToolHandler(args: unknown) {
  return handleAnimationRequest(args);
}

/** Parent integration: keep the route narrow; the viewer never gets a general command relay. */
export function animationHttpHandler(method: string, body: unknown) {
  if (method !== "POST") return { status: 405, body: { ok: false, error: "method not allowed" } };
  try { return { status: 200, body: handleAnimationRequest(body) }; }
  catch (error) { return { status: 400, body: { ok: false, error: error instanceof Error ? error.message : String(error) } }; }
}
