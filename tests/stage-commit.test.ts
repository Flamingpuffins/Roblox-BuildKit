import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  prepareStageCommit,
  STAGE_COMMIT_MODES,
  validateStageCommitRequest,
  validateStageCommitOptions,
  StageCommitReviews,
  stageCommitDigest,
} from "../src/stage-commit.js";

const ops = [
  {
    action: "build" as const,
    args: { kind: "slab", center: [0, 1, 0], size: [4, 2, 4], name: "Platform" },
  },
];

describe("stage commit contract", () => {
  it("binds a single-use review to revision, instance, payload, generators and exact Studio session", () => {
    const reviews = new StageCommitReviews();
    const input = { session: "draft-a", instanceEpoch: "epoch", expectedRevision: 4, target: { sessionId: "studio-1", place: "Map" }, targetToken: "native-review", request: prepareStageCommit(ops, { mode: "append", buildId: "house_01", rootName: "House", expectedExisting: false }), generators: ["house.js"] };
    const review = reviews.create(input);
    expect(review.payloadDigest).toMatch(/^[a-f0-9]{64}$/);
    for (const change of [
      { session: "draft-b" }, { instanceEpoch: "restart" }, { expectedRevision: 5 },
      { target: { sessionId: "other-studio", place: "Map" } },
      { generators: ["house.js", "unrelated.js"] },
      { request: { ...input.request, buildId: "typo" } },
      { request: { ...input.request, ops: [{ ...ops[0], args: { ...ops[0].args, size: [40, 2, 4] } }] } },
    ]) expect(() => reviews.consume(review.reviewToken, { ...input, ...change })).toThrow();
    const accepted = reviews.consume(review.reviewToken, input);
    expect(accepted.request).toEqual(input.request);
    expect(() => reviews.consume(review.reviewToken, input)).toThrow(/reviewToken/);
    expect(() => validateStageCommitOptions({ mode: "update-existing", buildId: "house", expectedExisting: false })).toThrow(/expectedExisting/);
    expect(stageCommitDigest({ a: 1, b: 2 })).toEqual(stageCommitDigest({ b: 2, a: 1 }));
  });
  it("rejects nonuniform imported-mesh scaling before stage_commit", () => {
    expect(() => prepareStageCommit([{
      action: "build",
      args: {
        kind: "prop",
        center: [0, 0, 0],
        parts: [{ id: "mesh-bounds", shape: "box", pos: [0, 0, 0], size: [2, 4, 7] }],
        meshImport: { version: 1, assetId: 123, originalBounds: { size: [2, 4, 6] } },
      },
    }], { mode: "append", buildId: "mesh-invalid" })).toThrow(/uniform scaling/);
  });

  it("requires an explicit mode and stable build id", () => {
    expect(STAGE_COMMIT_MODES).toEqual(["append", "update-existing"]);
    expect(validateStageCommitOptions({ mode: "append", buildId: "house_01" })).toEqual({
      mode: "append",
      buildId: "house_01",
    });
    expect(() => validateStageCommitOptions({ mode: "update", buildId: "house_01" })).toThrow(/mode/);
    expect(() => validateStageCommitOptions({ mode: "append", buildId: "../wrong" })).toThrow(/buildId/);
    expect(() => validateStageCommitOptions({ mode: "append", buildId: "" })).toThrow(/buildId/);
  });

  it("validates builds, rejects edits, and clones the request", () => {
    const request = prepareStageCommit(ops, { mode: "update-existing", buildId: "house_01", rootName: "House" });
    expect(request).toEqual({
      mode: "update-existing",
      buildId: "house_01",
      rootName: "House",
      ops,
    });
    expect(request.ops).not.toBe(ops);
    expect(request.ops[0]).not.toBe(ops[0]);
    expect(() => prepareStageCommit([{ action: "edit", args: { target: "Workspace.Part", op: "delete" } }], {
      mode: "append",
      buildId: "house_01",
    })).toThrow(/unsupported/);
    expect(() => prepareStageCommit([], { mode: "append", buildId: "house_01" })).toThrow(/non-empty/);
  });

  it("keeps append and update-existing addressable by the same stable build id", () => {
    const append = prepareStageCommit(ops, { mode: "append", buildId: "stable_house" });
    const update = validateStageCommitRequest({
      mode: "update-existing",
      buildId: append.buildId,
      rootName: "House",
      ops: append.ops,
    });
    expect(append.mode).toBe("append");
    expect(update.mode).toBe("update-existing");
    expect(update.buildId).toBe(append.buildId);
    expect(update.ops).toEqual(append.ops);
  });

  it("keeps the plugin transaction separate from the legacy batch path", () => {
    const handlers = readFileSync(new URL("../plugin/src/100-handlers.luau", import.meta.url), "utf8");
    const transaction = readFileSync(new URL("../plugin/src/105-stage-commit.luau", import.meta.url), "utf8");
    const detail = readFileSync(new URL("../plugin/src/20-detail.luau", import.meta.url), "utf8");
    expect(handlers).toContain("function handlers.stage_commit(args)");
    expect(handlers).toContain("StageCommit.commit(args, handlers.build)");
    expect(transaction).toContain("local function revalidateTarget");
    expect(transaction).toContain("mixed owned/unowned subtree");
    expect(transaction).toContain("local function rollback");
    expect(transaction).toContain('GetAttribute("BuildKitBuildId")');
    expect(transaction).toContain('SetAttribute("BuildKitOwned", true)');
    expect(transaction).toContain("Instance.new(\"Model\")");
    expect(detail).toContain("Detail._buildParent");
    expect(detail).toContain("coroutine.running()");
    expect(detail).toContain("if Detail._buildParent then");
  });
});
