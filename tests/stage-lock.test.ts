import { describe, expect, it } from "vitest";
import { lockPatchesForSelection } from "../viewer/stage-lock.js";

const prop = (locked: boolean[]) => ({
  action: "build",
  args: { kind: "prop", parts: locked.map((value, index) => ({ name: `Part${index}`, ...(value ? { locked: true } : {}) })) },
});

describe("stage lock patches", () => {
  it("locks a mixed selection, then unlocks an entirely locked selection", () => {
    const ops = [prop([true, false])];
    expect(lockPatchesForSelection(ops, [{ opIndex: 0, partIndex: 0 }, { opIndex: 0, partIndex: 1 }]))
      .toEqual([
        { index: 0, partIndex: 0, patch: { name: "Part0", locked: true } },
        { index: 0, partIndex: 1, patch: { name: "Part1", locked: true } },
      ]);
    expect(lockPatchesForSelection([prop([true, true])], [{ opIndex: 0, partIndex: 0 }, { opIndex: 0, partIndex: 1 }]))
      .toEqual([
        { index: 0, partIndex: 0, patch: { name: "Part0", locked: false } },
        { index: 0, partIndex: 1, patch: { name: "Part1", locked: false } },
      ]);
  });

  it("deduplicates refs and patches whole operations", () => {
    const ops = [{ action: "build", args: { kind: "slab", center: [0, 0, 0] } }];
    expect(lockPatchesForSelection(ops, [{ opIndex: 0, partIndex: -1 }, { opIndex: 0, partIndex: -1 }]))
      .toEqual([{ index: 0, patch: { action: "build", args: { kind: "slab", center: [0, 0, 0], locked: true } } }]);
    expect(lockPatchesForSelection([{ action: "build", args: { kind: "slab", locked: true } }], [{ opIndex: 0, partIndex: -1 }]))
      .toEqual([{ index: 0, patch: { action: "build", args: { kind: "slab", locked: false } } }]);
  });

  it("expands whole props so explicit part locks cannot override the toggle", () => {
    expect(lockPatchesForSelection([prop([false, false])], [{ opIndex: 0, partIndex: -1 }]))
      .toEqual([
        { index: 0, partIndex: 0, patch: { name: "Part0", locked: true } },
        { index: 0, partIndex: 1, patch: { name: "Part1", locked: true } },
      ]);
  });
});
