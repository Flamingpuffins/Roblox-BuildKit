import { describe, expect, it } from "vitest";
import { deletePatchesForSelection } from "../viewer/stage-delete.js";

const part = () => ({ shape: "box" });
const prop = (...parts: unknown[]) => ({ action: "build", args: { kind: "prop", parts } });
const block = () => ({ action: "build", args: { kind: "part" } });

describe("deletePatchesForSelection", () => {
  it("deletes multiple operations in first-seen operation order", () => {
    expect(deletePatchesForSelection([block(), block()], [
      { opIndex: 1, partIndex: -1 },
      { opIndex: 0, partIndex: -1 },
    ])).toEqual([
      { index: 1, patch: { remove: true } },
      { index: 0, patch: { remove: true } },
    ]);
  });

  it("deletes a whole prop when its whole operation is selected", () => {
    expect(deletePatchesForSelection([prop(part(), part())], [
      { opIndex: 0, partIndex: -1 },
    ])).toEqual([{ index: 0, patch: { remove: true } }]);
  });

  it("deletes partial prop parts in descending index order", () => {
    expect(deletePatchesForSelection([prop(part(), part(), part())], [
      { opIndex: 0, partIndex: 0 },
      { opIndex: 0, partIndex: 2 },
    ])).toEqual([
      { index: 0, partIndex: 2, patch: { remove: true } },
      { index: 0, partIndex: 0, patch: { remove: true } },
    ]);
  });

  it("deduplicates refs and collapses all selected prop parts", () => {
    expect(deletePatchesForSelection([prop(part(), part())], [
      { opIndex: 0, partIndex: 1 },
      { opIndex: 0, partIndex: 1 },
      { opIndex: 0, partIndex: 0 },
    ])).toEqual([{ index: 0, patch: { remove: true } }]);
  });
});
