import { describe, expect, it, vi } from "vitest";
import { scanStageIssues } from "../viewer/seam-qa.js";
import { summarizeStageVerification, verifyStage } from "../src/stage-verify.js";

const box = (gap = 0) => [{ action: "build" as const, args: {
  kind: "prop",
  center: [0, 0, 0],
  parts: [
    { id: "a", name: "A", pos: [0, 0, 0], size: [2, 2, 2] },
    { id: "b", name: "B", pos: [2 + gap, 0, 0], size: [2, 2, 2] },
  ],
} }];

describe("stage verification bundle", () => {
  it("keeps the default result compact and does not call an empty stage clean", () => {
    const report = scanStageIssues([]);
    const result = summarizeStageVerification({ session: "verify", revision: 0, currentRevision: 0, ops: [], report });
    expect(result).toMatchObject({ clean: false, reasons: ["empty-stage"], issues: { total: 0, shown: 0 } });
    expect(result).not.toHaveProperty("issueDetails");
    expect(result).not.toHaveProperty("ops.0");
  });

  it("requires current stage errors and complete coverage, even with no issue errors", () => {
    const ops = [{ action: "build" as const, args: { kind: "room", center: [0, 0, 0], size: [4, 4, 4] } }];
    const report = scanStageIssues(ops);
    const result = summarizeStageVerification({
      session: "verify",
      revision: 2,
      currentRevision: 2,
      ops,
      errors: ["generator: syntax error"],
      report,
    });
    expect(report.counts.errors).toBe(0);
    expect(result.clean).toBe(false);
    expect(result.reasons).toEqual(expect.arrayContaining(["stage-errors", "partial-coverage"]));
  });

  it("does not certify a warning-only seam report as clean", () => {
    const report = scanStageIssues(box(0.25));
    const result = summarizeStageVerification({ session: "verify", revision: 1, currentRevision: 1, ops: box(0.25), report });
    expect(report.counts.errors).toBe(0);
    expect(report.counts.warnings).toBeGreaterThan(0);
    expect(result).toMatchObject({ clean: false, noBlockingErrors: true, needsReview: true });
    expect(result.reasons).toContain("issue-warnings");
  });

  it("flags a revision change that happens while Stage render awaits", async () => {
    let revision = 4;
    const render = vi.fn(async () => {
      revision = 5;
      return [Buffer.from([1])];
    });
    const result = await verifyStage({ session: "verify", ops: box(), render: {}, }, { getRevision: () => revision, render });
    expect(render).toHaveBeenCalledOnce();
    expect(result.summary.render).toMatchObject({ revision: 4, currentRevision: 5, stale: true });
    expect(result.summary.clean).toBe(false);
    expect(result.summary.reasons).toEqual(expect.arrayContaining(["render-stale", "revision-changed"]));
  });
});
