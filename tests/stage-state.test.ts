import { describe, expect, it } from "vitest";
import { StageState } from "../src/stage-state.js";

describe("StageState", () => {
  it("keeps generator ops ahead of manual ops and preserves toggles across reloads", () => {
    const state = new StageState();
    state.setGenerations([{ name: "house.js", enabled: true, ops: [{ action: "build", args: { kind: "slab" } }] }]);
    state.setGenerationEnabled("house.js", false);
    state.appendManual([{ action: "build", args: { kind: "prop" } }]);
    state.setGenerations([{ name: "house.js", enabled: true, ops: [{ action: "build", args: { kind: "room" } }] }]);

    expect(state.snapshot().ops).toEqual([{ action: "build", args: { kind: "prop" } }]);
    expect(state.snapshot().generations[0].enabled).toBe(false);
  });

  it("reports generator errors without dropping the last valid ops", () => {
    const state = new StageState();
    state.setGenerations([{ name: "oak.js", enabled: true, ops: [{ action: "build", args: { kind: "prop" } }] }]);
    state.setGenerations([{ name: "oak.js", enabled: true, ops: [{ action: "build", args: { kind: "room" } }], error: "syntax error" }]);

    expect(state.snapshot().ops).toEqual([{ action: "build", args: { kind: "prop" } }]);
    expect(state.snapshot().errors).toEqual(["oak.js: syntax error"]);
    state.setGenerationEnabled("oak.js", false);
    expect(state.snapshot().errors).toEqual([]);
    expect(state.snapshot().generations[0].error).toBe("syntax error");
  });
});
