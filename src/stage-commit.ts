import type { StageOp } from "./stage-state.js";
import { validateStageOps } from "./stage-share.js";
import { createHash, randomUUID } from "node:crypto";

export const STAGE_COMMIT_MODES = ["append", "update-existing"] as const;
export type StageCommitMode = (typeof STAGE_COMMIT_MODES)[number];

export type StageCommitOptions = {
  mode: StageCommitMode;
  buildId: string;
  rootName?: string;
  expectedExisting?: boolean;
};

export type StageCommitRequest = StageCommitOptions & {
  ops: StageOp[];
};

const STABLE_BUILD_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const MAX_ROOT_NAME_LENGTH = 100;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function validateStageCommitOptions(value: unknown): StageCommitOptions {
  if (!isRecord(value)) throw new Error("stage commit options must be an object");
  if (!STAGE_COMMIT_MODES.includes(value.mode as StageCommitMode)) {
    throw new Error("stage commit mode must be 'append' or 'update-existing'");
  }
  if (typeof value.buildId !== "string" || !STABLE_BUILD_ID.test(value.buildId)) {
    throw new Error("stage commit buildId must be 1-64 letters, numbers, underscores, or hyphens");
  }

  let rootName: string | undefined;
  if (value.rootName !== undefined) {
    if (typeof value.rootName !== "string") throw new Error("stage commit rootName must be a string");
    rootName = value.rootName.trim();
    if (!rootName || rootName.length > MAX_ROOT_NAME_LENGTH || /[\u0000-\u001f\u007f]/.test(rootName)) {
      throw new Error("stage commit rootName must be 1-100 printable characters");
    }
  }

  if (value.expectedExisting !== undefined && value.expectedExisting !== (value.mode === "update-existing")) {
    throw new Error("expectedExisting must be true for update-existing and false for append");
  }
  return { mode: value.mode as StageCommitMode, buildId: value.buildId, ...(rootName ? { rootName } : {}), ...(value.expectedExisting === undefined ? {} : { expectedExisting: value.expectedExisting as boolean }) };
}

export function prepareStageCommit(ops: unknown, options: unknown): StageCommitRequest {
  const prepared = validateStageCommitOptions(options);
  const validated = validateStageOps(ops, "stage commit");
  if (validated.length === 0) throw new Error("stage commit needs a non-empty ops array");

  const unsupported = validated.findIndex((op) => op.action !== "build");
  if (unsupported >= 0) {
    throw new Error(`stage commit op ${unsupported + 1}: ${validated[unsupported].action} is unsupported; commit build ops only`);
  }

  return { ...prepared, ops: structuredClone(validated) };
}

export function validateStageCommitRequest(value: unknown): StageCommitRequest {
  if (!isRecord(value)) throw new Error("stage commit request must be an object");
  return prepareStageCommit(value.ops, value);
}

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (!isRecord(value)) return value;
  return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])]));
}

export function stageCommitDigest(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(canonical(value))).digest("hex");
}

export type StageCommitReview = {
  session: string;
  reviewToken: string;
  instanceEpoch: string;
  expectedRevision: number;
  payloadDigest: string;
  target: { sessionId: string; place: string };
  targetToken: string;
  request: StageCommitRequest;
  generators: string[];
};

export class StageCommitReviews {
  private readonly reviews = new Map<string, StageCommitReview>();

  create(input: Omit<StageCommitReview, "reviewToken" | "payloadDigest">): StageCommitReview {
    const review = structuredClone({ ...input, reviewToken: randomUUID(), payloadDigest: stageCommitDigest({ request: input.request, generators: input.generators }) });
    if (this.reviews.size >= 100) this.reviews.delete(this.reviews.keys().next().value!);
    this.reviews.set(review.reviewToken, review);
    return structuredClone(review);
  }

  consume(token: unknown, current: { session: string; instanceEpoch: string; expectedRevision: number; request: StageCommitRequest; generators: string[]; target: StageCommitReview["target"] }): StageCommitReview {
    const review = typeof token === "string" ? this.reviews.get(token) : undefined;
    if (!review) throw new Error("A current commit preview reviewToken is required; preview and review the exact replacement scope first");
    if (review.session !== current.session) throw new Error("Commit review belongs to a different Stage session");
    if (review.instanceEpoch !== current.instanceEpoch || review.expectedRevision !== current.expectedRevision) throw new Error("Stage changed since review: preview the current instance and revision again");
    if (review.target.sessionId !== current.target.sessionId || review.target.place !== current.target.place) throw new Error("Studio target changed since review");
    if (review.payloadDigest !== stageCommitDigest({ request: current.request, generators: current.generators })) throw new Error("Commit payload or enabled generator set changed since review");
    this.reviews.delete(review.reviewToken);
    return structuredClone(review);
  }
}
