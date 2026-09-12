import { describe, expect, it } from "vitest";
import { applyStageReparent, parseStageReparentRequest } from "../src/stage-reparent.js";

const prop = (name: string, center: number[], parts: Record<string, unknown>[]) => ({
  action: "build" as const,
  args: { kind: "prop", name, center, parts },
});

describe("stage reparent", () => {
  it("accepts toolbar selections and rejects invalid request shapes", () => {
    expect(parseStageReparentRequest({
      action: "group",
      sources: [{ index: 0, partIndex: 1 }, { index: 2, partIndex: 0 }],
    })).toEqual({
      action: "group",
      sources: [{ index: 0, partIndex: 1 }, { index: 2, partIndex: 0 }],
    });
    expect(parseStageReparentRequest({ action: "ungroup", sources: [{ index: 0, partIndex: 1 }] })).toEqual({
      action: "ungroup",
      sources: [{ index: 0, partIndex: 1 }],
    });
    expect(() => parseStageReparentRequest({ action: "group", sources: [{ index: 0, partIndex: 0 }] })).toThrow(/at least two sources/);
    expect(() => parseStageReparentRequest({ action: "group", source: { index: 0, partIndex: 0 } })).toThrow(/targetIndex/);
    expect(() => parseStageReparentRequest({
      action: "group",
      sources: [{ index: 0, partIndex: 0 }, { index: 1, partIndex: 0 }],
      targetIndex: 1,
    })).toThrow(/targetIndex/);
  });

  it("groups a part while preserving its world position and rotation", () => {
    const result = applyStageReparent([
      { owner: "oak.js", op: prop("Trunk", [10, 0, 0], [{ name: "branch", pos: [1, 2, 3], rot: [4, 5, 6], size: [1, 1, 1] }]) },
      { owner: null, op: prop("Canopy", [0, 5, 0], [{ size: [2, 2, 2] }]) },
    ], parseStageReparentRequest({ action: "group", source: { index: 0, partIndex: 0 }, targetIndex: 1 }));
    expect(result.promotedOwners).toEqual(new Set(["oak.js"]));
    expect(result.entries).toHaveLength(1);
    expect(result.entries[0].op.args.parts).toEqual([
      { size: [2, 2, 2] },
      { name: "branch", pos: [11, -3, 3], rot: [4, 5, 6], size: [1, 1, 1] },
    ]);
  });

  it("groups selected parts across props into one world-positioned prop", () => {
    const entries = [
      {
        owner: "oak.js",
        op: prop("Trunk", [10, 0, 0], [
          { name: "keep", pos: [0, 0, 0], size: [1, 1, 1] },
          { name: "branch", pos: [1, 2, 3], rot: [4, 5, 6], size: [1, 1, 1] },
        ]),
      },
      {
        owner: "fern.js",
        op: prop("Canopy", [0, 5, 0], [
          { name: "leaf", pos: [-2, 1, 4], rot: [7, 8, 9], size: [2, 2, 2] },
          { name: "keep-leaf", pos: [0, 0, 0], size: [1, 1, 1] },
        ]),
      },
    ];
    const result = applyStageReparent(entries, parseStageReparentRequest({
      action: "group",
      sources: [{ index: 0, partIndex: 1 }, { index: 1, partIndex: 0 }],
    }));

    expect(result.promotedOwners).toEqual(new Set(["oak.js", "fern.js"]));
    expect(result.entries).toHaveLength(3);
    expect(result.entries[0].op.args.parts).toEqual([{ name: "keep", pos: [0, 0, 0], size: [1, 1, 1] }]);
    expect(result.entries[1].op.args.parts).toEqual([{ name: "keep-leaf", pos: [0, 0, 0], size: [1, 1, 1] }]);
    expect(result.entries[2].op.args).toEqual({
      kind: "prop",
      name: "Group",
      center: [0, 0, 0],
      parts: [
        { name: "branch", pos: [11, 2, 3], rot: [4, 5, 6], size: [1, 1, 1] },
        { name: "leaf", pos: [-2, 6, 4], rot: [7, 8, 9], size: [2, 2, 2] },
      ],
    });
  });

  it("ungroups a part into a standalone prop", () => {
    const result = applyStageReparent([
      { owner: null, op: prop("Tree", [10, 2, 0], [{ name: "leaf", pos: [1, 0, 3], rot: [0, 20, 0], size: [1, 1, 1] }, { size: [2, 2, 2] }]) },
    ], parseStageReparentRequest({ action: "ungroup", source: { index: 0, partIndex: 0 } }));
    expect(result.entries).toHaveLength(2);
    expect(result.entries[1].op.args.center).toEqual([11, 2, 3]);
    expect(result.entries[1].op.args.parts).toEqual([{ name: "leaf", pos: [0, 0, 0], rot: [0, 20, 0], size: [1, 1, 1] }]);
  });

  it("ungroups multiple selected parts atomically and preserves their world positions", () => {
    const result = applyStageReparent([
      { owner: null, op: prop("Tree", [10, 2, 0], [
        { name: "leaf-a", pos: [1, 0, 3], size: [1, 1, 1] },
        { name: "leaf-b", pos: [-2, 1, 0], rot: [0, 20, 0], size: [2, 2, 2] },
        { name: "keep", pos: [0, 0, 0], size: [1, 1, 1] },
      ]) },
    ], parseStageReparentRequest({
      action: "ungroup",
      sources: [{ index: 0, partIndex: 0 }, { index: 0, partIndex: 1 }],
    }));

    expect(result.entries).toHaveLength(3);
    expect(result.entries[0].op.args.parts).toEqual([{ name: "keep", pos: [0, 0, 0], size: [1, 1, 1] }]);
    expect(result.entries.slice(1).map(({ op }) => ({
      center: op.args.center,
      parts: op.args.parts,
    }))).toEqual([
      { center: [11, 2, 3], parts: [{ name: "leaf-a", pos: [0, 0, 0], size: [1, 1, 1] }] },
      { center: [8, 3, 0], parts: [{ name: "leaf-b", pos: [0, 0, 0], rot: [0, 20, 0], size: [2, 2, 2] }] },
    ]);
  });

  it("rejects invalid requests before changing the input", () => {
    const entries = [{ owner: null, op: prop("Tree", [0, 0, 0], [{ size: [1, 1, 1] }]) }];
    expect(() => applyStageReparent(entries, parseStageReparentRequest({ action: "group", source: { index: 0, partIndex: 0 }, targetIndex: 9 }))).toThrow(/target index/);
    expect(entries[0].op.args.parts).toHaveLength(1);
  });

  it("does not change any input when one selected source is invalid", () => {
    const entries = [
      { owner: null, op: prop("A", [1, 0, 0], [{ size: [1, 1, 1] }]) },
      { owner: null, op: prop("B", [2, 0, 0], [{ size: [1, 1, 1] }]) },
    ];
    const before = structuredClone(entries);
    expect(() => applyStageReparent(entries, parseStageReparentRequest({
      action: "group",
      sources: [{ index: 0, partIndex: 0 }, { index: 1, partIndex: 4 }],
    }))).toThrow(/partIndex is out of range/);
    expect(entries).toEqual(before);
  });
});
