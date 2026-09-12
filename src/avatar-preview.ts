import { z } from "zod";
import { avatarInsertRequest } from "./avatar-catalog.js";

export const MAX_AVATAR_PREVIEW_JOINTS = 64;
const MAX_AVATAR_PREVIEW_DIMENSION = 10_000;
const MAX_JOINT_NAME = 80;

const vector = z.array(z.number().finite()).length(3);
const positiveSize = vector.refine((value) => value.every((entry) => entry > 0 && entry <= MAX_AVATAR_PREVIEW_DIMENSION), "size must contain positive bounded dimensions");
const boundedPosition = z.array(z.number().finite().min(-MAX_AVATAR_PREVIEW_DIMENSION).max(MAX_AVATAR_PREVIEW_DIMENSION)).length(3);
const boundedRotation = z.array(z.number().finite().min(-360).max(360)).length(3);

// Saved library outfits carry display-only asset names and may contain the four
// insertion-only fields. Strip those fields while reusing the authoritative request
// validator for all wearable data and its existing asset/id/order bounds.
const previewOutfit = avatarInsertRequest.omit({ name: true, parent: true, position: true, anchored: true }).strip();
const poseJoint = z.object({ position: boundedPosition, rotation: boundedRotation }).strict();
const pose = z.record(z.string().trim().min(1).max(MAX_JOINT_NAME), poseJoint).superRefine((value, ctx) => {
  if (Object.keys(value).length > MAX_AVATAR_PREVIEW_JOINTS) ctx.addIssue({ code: "custom", message: `pose exceeds ${MAX_AVATAR_PREVIEW_JOINTS} joints` });
});

export const avatarPreviewSchema = z.object({
  version: z.literal(1),
  outfit: previewOutfit,
  originalSize: positiveSize,
  pose: pose.optional(),
}).strict();

type RecordValue = Record<string, unknown>;
function isRecord(value: unknown): value is RecordValue { return !!value && typeof value === "object" && !Array.isArray(value); }

function uniformScale(original: number[], target: number[]): boolean {
  const ratios = target.map((entry, axis) => entry / original[axis]);
  const spread = Math.max(...ratios) - Math.min(...ratios);
  return spread <= 0.001 * Math.max(1, Math.max(...ratios));
}

/** Validates the complete BUILD_SPEC cross-field contract for an avatar preview prop. */
export function validateAvatarPreviewSpec(value: unknown): void {
  if (!isRecord(value) || value.kind !== "prop") throw new Error("avatar preview requires kind 'prop'");
  const marker = avatarPreviewSchema.parse(value.avatar);
  if (value.meshImport !== undefined || value.mesh !== undefined) throw new Error("avatar preview cannot be combined with meshImport");
  if (value.meshPreview !== undefined) throw new Error("avatar preview cannot include meshPreview metadata");
  if (value.csg !== undefined) throw new Error("avatar preview cannot be combined with CSG");
  if (!Array.isArray(value.parts) || value.parts.length !== 1 || !isRecord(value.parts[0])) throw new Error("avatar preview requires exactly one proxy part");
  const proxy = value.parts[0];
  if (proxy.shape !== "box" || proxy.op !== undefined || proxy.negate !== undefined || proxy.assets !== undefined || proxy.meshPreview !== undefined) throw new Error("avatar preview proxy must be a plain box part without mesh metadata");
  if (!Array.isArray(proxy.size) || proxy.size.length !== 3 || proxy.size.some((entry) => !Number.isFinite(Number(entry)) || Number(entry) <= 0 || Number(entry) > MAX_AVATAR_PREVIEW_DIMENSION)) throw new Error("avatar preview proxy size must be positive and bounded");
  if (!uniformScale(marker.originalSize, proxy.size.map(Number))) throw new Error("avatar preview only supports uniform scaling");
}
