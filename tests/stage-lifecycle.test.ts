import { describe, expect, it } from "vitest";
import { StageState, type StageOp } from "../src/stage-state.js";
import { applyStageAgentPatch, ChangeLedger } from "../src/stage-agent-edits.js";
import { StageCommitReviews, prepareStageCommit } from "../src/stage-commit.js";
import { acquireStageOperation, advanceStageRevision, createStageLifetime, refreshStageGenerations, retainStageOperation, stageCanEvict, stageIsBusy } from "../src/stage-lifecycle.js";

const op = (center = 0): StageOp => ({ action: "build", args: { id: "op", name: "Owned", kind: "prop", center: [center, 0, 0], parts: [{ id: "part", name: "Part", size: [2, 2, 2] }] } });
const runtime = () => ({ ...createStageLifetime(), id: "worker", revision: 0, dirty: false, committing: false, clients: new Set(), state: new StageState() });
const refresh = (stage: ReturnType<typeof runtime>, generations: Parameters<typeof refreshStageGenerations>[1]) => {
  const changed = refreshStageGenerations(stage.state, generations);
  advanceStageRevision(stage, changed, true);
  return changed;
};

describe("Stage lifecycle", () => {
  it("keeps copied geometry editable and unchanged when its library source changes or disappears", () => {
    const stage = runtime();
    const source = { name: "snapshot.js", enabled: false, ops: [op(3)] };
    stage.state.appendManual(structuredClone(source.ops));
    refresh(stage, [source]);
    const before = structuredClone(stage.state.getOps());
    source.ops[0].args.center = [20, 0, 0];
    expect(refresh(stage, [source])).toBe(false);
    expect(refresh(stage, [{ ...source, ops: [], error: "broken" }])).toBe(false);
    expect(refresh(stage, [])).toBe(false);
    expect(stage.state.getOps()).toEqual(before);
    expect(stage.state.snapshot().generations.some(source => source.enabled)).toBe(false);
    expect(stage.revision).toBe(0);
  });
  it("refreshes disabled/new generator metadata without dirtying or revising an empty artifact", () => {
    const stage = runtime();
    expect(refresh(stage, [{ name: "other.js", enabled: false, ops: [op()] }])).toBe(false);
    expect(refresh(stage, [{ name: "other.js", enabled: false, ops: [op(5)], error: "invalid source" }, { name: "new.js", enabled: false, ops: [op(8)] }])).toBe(false);
    expect(stage).toMatchObject({ dirty: false, revision: 0 });
    expect(stageCanEvict(stage)).toBe(true);
    expect(stage.state.snapshot()).toMatchObject({ ops: [], errors: [] });
    expect(stage.state.snapshot().generations).toHaveLength(2);
    expect(stage.state.snapshot().generations[0].error).toBe("invalid source");
  });

  it("invalidates evidence for enabled output/error changes while preserving manual content", () => {
    const stage = runtime();
    stage.state.appendManual([op(9)]);
    expect(refresh(stage, [{ name: "owned.js", enabled: true, ops: [op()] }])).toBe(true);
    expect(stage).toMatchObject({ dirty: true, revision: 1 });
    stage.dirty = false;
    expect(refresh(stage, [{ name: "owned.js", enabled: true, ops: [op()] }, { name: "unrelated.js", enabled: false, ops: [op(7)] }])).toBe(false);
    expect(stage).toMatchObject({ dirty: false, revision: 1 });
    expect(refresh(stage, [{ name: "owned.js", enabled: true, ops: [], error: "broken" }])).toBe(true);
    expect(stage).toMatchObject({ dirty: true, revision: 2 });
    expect(stage.state.snapshot().ops.map(item => item.args.center)).toEqual([[0, 0, 0], [9, 0, 0]]);
    expect(stage.state.snapshot().errors).toEqual(["owned.js: broken"]);
    expect(refresh(stage, [{ name: "owned.js", enabled: true, ops: [op()] }])).toBe(true);
    expect(stage.state.snapshot().errors).toEqual([]);
  });

  it("preserves live evidence and review tokens across unrelated metadata refreshes", () => {
    const stage = runtime(); stage.state.appendManual([op()]); stage.revision = 1;
    const ledger = new ChangeLedger(); ledger.record(stage.revision, stage.instance, stage.state.getOps());
    const reviews = new StageCommitReviews();
    const input = { session: stage.id, instanceEpoch: stage.instance, expectedRevision: stage.revision, target: { sessionId: "native", place: "Map" }, targetToken: "native-review", request: prepareStageCommit(stage.state.getOps(), { mode: "append", buildId: "fixture", expectedExisting: false }), generators: [] };
    const review = reviews.create(input);
    expect(refresh(stage, [{ name: "hidden.js", enabled: false, ops: [op(30)], error: "bad unrelated file" }])).toBe(false);
    expect(reviews.consume(review.reviewToken, { ...input, expectedRevision: stage.revision })).toMatchObject({ reviewToken: review.reviewToken });
    expect(ledger.inspect({ revision: stage.revision, instance: stage.instance }).revision).toBe(1);
  });

  it("pins a clean session before a render can open a browser connection and releases on success", async () => {
    const stage = runtime();
    let resolve!: (value: string) => void;
    const waiting = new Promise<string>(done => { resolve = done; });
    const render = retainStageOperation(stage, () => waiting);
    expect(stage.clients.size).toBe(0);
    expect(stage.activeOperations).toBe(1);
    expect(stageIsBusy(stage)).toBe(true);
    expect(stageCanEvict(stage)).toBe(false);
    resolve("image bytes");
    await expect(render).resolves.toBe("image bytes");
    expect(stageCanEvict(stage)).toBe(true);
    expect(stage.activeOperations).toBe(0);
  });

  it("retains nested readbacks/HTTP requests until every operation releases, including errors", async () => {
    const stage = runtime();
    const releaseRequest = acquireStageOperation(stage);
    await expect(retainStageOperation(stage, () => { throw new Error("render failed"); })).rejects.toThrow("render failed");
    expect(stage.activeOperations).toBe(1);
    expect(stageCanEvict(stage)).toBe(false);
    releaseRequest(); releaseRequest();
    expect(stage.activeOperations).toBe(0);
    expect(stageCanEvict(stage)).toBe(true);
    stage.dirty = true; expect(stageCanEvict(stage)).toBe(false);
    stage.dirty = false; stage.committing = true; expect(stageCanEvict(stage)).toBe(false);
    stage.committing = false; stage.clients.add("viewer"); expect(stageCanEvict(stage)).toBe(false);
    stage.clients.clear(); stage.id = "default"; expect(stageCanEvict(stage)).toBe(false);
  });

  it("rejects stale patches, ledger reads and review tokens after recreating the same session ID/revision", () => {
    const old = runtime(), replacement = runtime();
    old.revision = replacement.revision = 1;
    old.state.appendManual([op()]); replacement.state.appendManual([op(10)]);
    expect(old.id).toBe(replacement.id);
    expect(old.instance).not.toBe(replacement.instance);
    const request = { expectedInstance: old.instance, expectedRevision: 1, patches: [{ id: "part", changes: { color: [1, 2, 3] } }] };
    expect(() => applyStageAgentPatch(replacement.state.getOps(), request, replacement)).toThrow(/instance/);
    const ledger = new ChangeLedger(); ledger.record(1, replacement.instance, replacement.state.getOps());
    expect(() => ledger.inspect({ revision: 1, instance: old.instance })).toThrow(/instance/);
    const reviews = new StageCommitReviews();
    const input = { session: old.id, instanceEpoch: old.instance, expectedRevision: 1, target: { sessionId: "native", place: "Map" }, targetToken: "native-review", request: prepareStageCommit(old.state.getOps(), { mode: "append", buildId: "fixture", expectedExisting: false }), generators: [] };
    const review = reviews.create(input);
    expect(() => reviews.consume(review.reviewToken, { ...input, instanceEpoch: replacement.instance })).toThrow(/instance/);
  });
});
