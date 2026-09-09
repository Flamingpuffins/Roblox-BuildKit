import { describe, expect, it } from "vitest";
import {
  applyStageConnection,
  previewStageConnection,
  type StageConnectionState,
} from "../src/stage-connect.js";

const prop = (parts: Record<string, unknown>[]): StageConnectionState => ({
  revision: 1,
  ops: [{ action: "build", args: { kind: "prop", center: [0, 0, 0], parts } }],
});

describe("stage connection core", () => {
  it("previews and applies a seat with a fixed residual and revision", () => {
    const state = prop([
      { id: "source", pos: [0, 5, 0], size: [2, 2, 2] },
      { id: "target", pos: [0, 0, 0], size: [8, 2, 8] },
    ]);
    const plan = previewStageConnection(state, { intent: "seat", source: "source", target: "target", expectedRevision: 1 });
    expect(plan.ok).toBe(true);
    expect(plan.residual.max).toBeLessThan(1e-9);

    const result = applyStageConnection(state, plan, 1);
    expect(result.ok).toBe(true);
    expect(result.revision).toBe(2);
    expect(result.residual.max).toBeLessThan(1e-9);
    expect((result.ops![0].args.parts as Record<string, unknown>[])[0].pos).toEqual([0, 2, 0]);
    expect(state.revision).toBe(1);
  });

  it("uses support faces for join and socket frames for align", () => {
    const state = prop([
      { id: "source", pos: [0, 0, 0], size: [2, 2, 2] },
      { id: "target", pos: [4, 0, 0], size: [2, 2, 2] },
    ]);
    const join = previewStageConnection(state, { intent: "join", source: "source", target: "target", expectedRevision: 1 });
    expect(join.ok).toBe(true);
    expect(join.residual.max).toBeLessThan(1e-9);

    const align = previewStageConnection(state, {
      intent: "align",
      source: "source",
      target: "target",
      sourceSocket: { pos: [1, 0, 0], rot: [0, 0, 0] },
      targetSocket: { pos: [-1, 0, 0], rot: [0, 0, 0] },
      expectedRevision: 1,
    });
    expect(align.ok).toBe(true);
    expect(align.residual.max).toBeLessThan(1e-9);
    expect(applyStageConnection(state, align, 1).residual.max).toBeLessThan(1e-9);
  });

  it("rejects forged actions and leaves the source state untouched", () => {
    const state = prop([
      { id: "s", pos: [0, 5, 0], size: [2, 2, 2] },
      { id: "t", pos: [0, 0, 0], size: [8, 2, 8] },
    ]);
    const plan = previewStageConnection(state, { intent: "seat", source: "s", target: "t", expectedRevision: 1 });
    const before = structuredClone(state);
    (plan.actions[0].patch as Record<string, unknown>).pos = [99, 0, 0];

    const result = applyStageConnection(state, plan, 1);
    expect(result.ok).toBe(false);
    expect(result.code).toBe("INVALID_PLAN");
    expect(result.findings.some((finding) => finding.code === "PLAN_TAMPERED")).toBe(true);
    expect(state).toEqual(before);
  });

  it("fails closed for a location ref with a conflicting stable id", () => {
    const state = prop([
      { id: "s", pos: [0, 5, 0], size: [2, 2, 2] },
      { id: "t", pos: [0, 0, 0], size: [8, 2, 8] },
    ]);
    expect(() => previewStageConnection(state, {
      intent: "seat",
      source: { index: 0, partIndex: 0, id: "t" },
      target: "t",
      expectedRevision: 1,
    })).toThrow(/conflicts/);
  });
});
