import { describe, expect, it } from "vitest";
import { StageHistory, type StageEditState } from "../src/stage-history.js";

const state = (center: number, rot: number, size: number): StageEditState => ({
  manualOps: [{
    action: "build",
    args: {
      kind: "prop",
      center: [center, 0, 0],
      rot: [0, rot, 0],
      parts: [{ pos: [center, 0, 0], rot: [0, rot, 0], size: [size, 1, 1] }],
    },
  }],
  enabled: {},
});

describe("StageHistory", () => {
  it("bounds history even when each edit introduces an external state", () => {
    const history = new StageHistory();
    for (let index = 0; index < 100; index++) history.record(state(index * 2, 0, 1), state(index * 2 + 1, 0, 1));
    expect(history.list()).toHaveLength(50);
    expect(history.move(-1)).toEqual(state(198, 0, 1));
    expect(history.move(1)).toEqual(state(199, 0, 1));
  });
  it("undoes and redoes nested move, rotate, and scale edits", () => {
    const history = new StageHistory();
    const initial = state(0, 0, 1);
    const moved = state(1, 0, 1);
    const rotated = state(1, 45, 1);
    const scaled = state(1, 45, 2);

    history.record(initial, moved);
    history.record(moved, rotated);
    history.record(rotated, scaled);

    expect(history.move(-1)).toEqual(rotated);
    expect(history.move(-1)).toEqual(moved);
    expect(history.move(-1)).toEqual(initial);
    expect(history.move(1)).toEqual(moved);
    expect(history.move(1)).toEqual(rotated);
    expect(history.move(1)).toEqual(scaled);
  });

  it("does not let later input mutation alter recorded snapshots", () => {
    const history = new StageHistory();
    const before = state(0, 0, 1);
    const after = state(1, 0, 1);
    history.record(before, after);
    after.manualOps[0].args.center = [99, 0, 0];

    expect(history.move(-1)).toEqual(before);
    expect(history.move(1)?.manualOps[0].args.center).toEqual([1, 0, 0]);
  });

  it("lists labeled snapshots and restores a stable history index", () => {
    const history = new StageHistory();
    const initial = state(0, 0, 1);
    const moved = state(1, 0, 1);
    const rotated = state(1, 45, 1);
    const branched = state(2, 45, 1);

    history.record(initial, moved, "Move part");
    history.record(moved, rotated, "Rotate part");

    expect(history.serialize()).toMatchObject({
      index: 2,
      history: [
      { index: 0, label: "Initial state", current: false },
      { index: 1, label: "Move part", current: false },
      { index: 2, label: "Rotate part", current: true },
      ],
    });
    expect(history.list().every((entry) => entry.timestamp && entry.snapshot)).toBe(true);
    expect(history.currentIndex()).toBe(2);
    expect(history.jump(1)).toEqual(moved);
    expect(history.currentIndex()).toBe(1);
    expect(history.jump(99)).toBeNull();

    history.record(moved, branched, "Branch edit");
    expect(history.list().map((entry) => entry.label)).toEqual(["Initial state", "Move part", "Branch edit"]);
    expect(history.currentIndex()).toBe(3);
    expect(JSON.parse(JSON.stringify(history.list()))).toHaveLength(3);
  });
});
