import { describe, expect, it } from "vitest";
import { ChangeLedger, applyStageAgentPatch, ensureStageIds } from "../src/stage-agent-edits.js";
import type { StageOp } from "../src/stage-state.js";

const prop = (center: number, locked = false): StageOp => ({
  action: "build",
  args: {
    kind: "prop",
    center: [center, 0, 0],
    parts: [{ name: `part-${center}`, pos: [0, 0, 0], size: [2, 2, 2], rot: [0, 45, 0], ...(locked ? { locked: true } : {}) }],
  },
});

const request = (revision: number, instance: string, id: string, changes: Record<string, unknown>) => ({
  expectedRevision: revision,
  expectedInstance: instance,
  patches: [{ id, changes }],
});

describe("stage agent edits", () => {
  it("validates every patch atomically without mutating source ops", () => {
    const source = ensureStageIds([prop(0), prop(4)]);
    const before = structuredClone(source);
    expect(() => applyStageAgentPatch(source, {
      expectedRevision: 3,
      expectedInstance: "instance-a",
      patches: [{ id: source[0].args.id as string, changes: { center: [1, 0, 0] } }, { id: "missing", remove: true }],
    }, { revision: 3, instance: "instance-a" })).toThrow(/not found/);
    expect(source).toEqual(before);
    expect(() => applyStageAgentPatch([prop(0)], request(3, "instance-a", "missing", { center: [1, 0, 0] }), { revision: 3, instance: "instance-a" })).toThrow(/missing|id/);
  });

  it("rejects stale revision, instance, duplicate refs, and locked targets", () => {
    const source = ensureStageIds([prop(0, true)]);
    const id = source[0].args.id as string;
    expect(() => applyStageAgentPatch(source, request(2, "a", id, { center: [1, 0, 0] }), { revision: 1, instance: "a" })).toThrow(/revision/);
    expect(() => applyStageAgentPatch(source, request(1, "b", id, { center: [1, 0, 0] }), { revision: 1, instance: "a" })).toThrow(/instance/);
    const duplicate = structuredClone(source);
    (duplicate[0].args.parts as Record<string, unknown>[])[0].id = id;
    expect(() => applyStageAgentPatch(duplicate, request(1, "a", id, { center: [1, 0, 0] }), { revision: 1, instance: "a" })).toThrow(/duplicate|ambiguous/);
    const partId = (source[0].args.parts as Record<string, unknown>[])[0].id as string;
    expect(() => applyStageAgentPatch(source, request(1, "a", partId, { pos: [1, 0, 0] }), { revision: 1, instance: "a" })).toThrow(/locked/);
  });

  it("preserves identity across reorder and reports changed IDs plus op indices", () => {
    const source = ensureStageIds([prop(0), prop(4)]);
    const byCenter = new Map(source.map((op) => [(op.args.center as number[])[0], op.args.id as string]));
    const reordered = ensureStageIds([source[1], source[0]]);
    expect(new Map(reordered.map((op) => [(op.args.center as number[])[0], op.args.id as string]))).toEqual(byCenter);
    const partId = (reordered[1].args.parts as Record<string, unknown>[])[0].id as string;
    const result = applyStageAgentPatch(reordered, request(4, "a", partId, { pos: [2, 0, 0] }), { revision: 4, instance: "a" });
    expect(result.ok).toBe(true);
    expect(result.changedIds).toEqual([partId]);
    expect(result.affectedIndices).toEqual([1]);
    expect((result.ops[1].args.parts as Record<string, unknown>[])[0].id).toBe(partId);
    expect(ensureStageIds([prop(8)])[0].args.id).not.toBe(source[0].args.id);
  });

  it("applies removals and edits by resolved IDs, and rejects parent-child overlap", () => {
    const source = ensureStageIds([prop(0), prop(4)]);
    const firstId = source[0].args.id as string;
    const secondId = source[1].args.id as string;
    const result = applyStageAgentPatch(source, {
      expectedRevision: 4,
      expectedInstance: "a",
      patches: [{ id: firstId, remove: true }, { id: secondId, changes: { center: [9, 0, 0] } }],
    }, { revision: 4, instance: "a" });
    expect(result.ops).toHaveLength(1);
    expect(result.ops[0].args.center).toEqual([9, 0, 0]);
    const partId = (source[1].args.parts as Record<string, unknown>[])[0].id as string;
    expect(() => applyStageAgentPatch(source, {
      expectedRevision: 4,
      expectedInstance: "a",
      patches: [{ id: secondId, changes: { center: [8, 0, 0] } }, { id: partId, changes: { color: [1, 2, 3] } }],
    }, { revision: 4, instance: "a" })).toThrow(/overlapping/);
  });

  it("does not report no-op patches as changes", () => {
    const source = ensureStageIds([prop(0)]);
    const id = source[0].args.id as string;
    const result = applyStageAgentPatch(source, request(1, "a", id, { center: [0, 0, 0] }), { revision: 1, instance: "a" });
    expect(result.changedIds).toEqual([]);
    expect(result.affectedIndices).toEqual([]);
  });

  it("rejects unsupported root raw-prop transforms and invalid part sizes atomically", () => {
    const source = ensureStageIds([prop(0)]);
    const before = structuredClone(source);
    const opId = source[0].args.id as string;
    const partId = (source[0].args.parts as Record<string, unknown>[])[0].id as string;
    expect(() => applyStageAgentPatch(source, request(1, "a", opId, { rot: [0, 90, 0] }), { revision: 1, instance: "a" })).toThrow(/unsupported/);
    expect(() => applyStageAgentPatch(source, request(1, "a", partId, { size: [0, 1, 1] }), { revision: 1, instance: "a" })).toThrow(/positive/);
    expect(source).toEqual(before);
  });

  it("keeps sibling part targets stable after part removal", () => {
    const source = ensureStageIds([{
      action: "build",
      args: {
        kind: "prop",
        center: [0, 0, 0],
        parts: [
          { pos: [0, 0, 0], size: [1, 1, 1] },
          { pos: [1, 0, 0], size: [1, 1, 1] },
          { pos: [2, 0, 0], size: [1, 1, 1] },
        ],
      },
    }]);
    const parts = source[0].args.parts as Record<string, unknown>[];
    const result = applyStageAgentPatch(source, {
      expectedRevision: 1,
      expectedInstance: "a",
      patches: [{ id: parts[0].id as string, remove: true }, { id: parts[2].id as string, changes: { color: [1, 2, 3] } }],
    }, { revision: 1, instance: "a" });
    expect((result.ops[0].args.parts as Record<string, unknown>[]).map((part) => part.id)).toEqual([parts[1].id, parts[2].id]);
  });

  it("returns bounded initial and since diffs, removals, QA changes, and expires old history", () => {
    const ledger = new ChangeLedger(2);
    const initial = ensureStageIds([prop(0), prop(4)]);
    ledger.record(0, "a", initial);
    const first = ledger.inspect({ revision: 0, instance: "a" });
    expect(first.inventory.length).toBe(4);
    const changed = applyStageAgentPatch(initial, request(0, "a", initial[0].args.id as string, { center: [20, 0, 0] }), { revision: 0, instance: "a" }).ops;
    ledger.record(1, "a", changed);
    const diff = ledger.inspect({ revision: 1, instance: "a", since: 0 });
    expect(diff.changed.some((item: { id: string }) => item.id === initial[0].args.id)).toBe(true);
    expect("inventory" in diff).toBe(false);
    const recolored = applyStageAgentPatch(changed, request(1, "a", (changed[0].args.parts as Record<string, unknown>[])[0].id as string, { color: [255, 0, 0] }), { revision: 1, instance: "a" }).ops;
    ledger.record(2, "a", recolored);
    expect(ledger.inspect({ revision: 2, instance: "a", since: 1 }).changed.some((item: { id: string }) => item.id === (changed[0].args.parts as Record<string, unknown>[])[0].id)).toBe(true);
    ledger.record(3, "a", [recolored[0]]);
    const removal = ledger.inspect({ revision: 3, instance: "a", since: 2 });
    expect(removal.removed.some((item: { id: string }) => item.id === changed[1].args.id)).toBe(true);
    expect(() => ledger.inspect({ revision: 3, instance: "a", since: 0 })).toThrow(/no longer retained/);
    expect(() => ledger.inspect({ revision: 3, instance: "a", since: 4 })).toThrow(/exceed/);
    expect(first.qaTotal).toBe(0);
    expect(first.qaNextOffset).toBeNull();
    expect(first.truncated).toBe(false);
  });

  it("retains all stage-capped identities while paging the default inventory", () => {
    const many = ensureStageIds(Array.from({ length: 260 }, (_, index) => prop(index * 4)));
    const ledger = new ChangeLedger();
    ledger.record(0, "a", many);
    const initial = ledger.inspect({ revision: 0, instance: "a" });
    expect(initial.inventory).toHaveLength(50);
    expect(initial.inventoryTotal).toBe(520);
    expect(initial.inventory[0].id).toBe(many[0].args.id);
    expect(initial.inventoryNextOffset).toBe(50);
    const lastPage = ledger.inspect({ revision: 0, instance: "a", offset: 500 });
    expect(lastPage.inventory).toHaveLength(20);
    expect(lastPage.inventoryNextOffset).toBeNull();
    const target = (many[259].args.parts as Record<string, unknown>[])[0].id as string;
    const changed = applyStageAgentPatch(many, request(0, "a", target, { color: [255, 0, 0] }), { revision: 0, instance: "a" }).ops;
    ledger.record(1, "a", changed);
    const delta = ledger.inspect({ revision: 1, instance: "a", since: 0 });
    expect(delta.changedTotal).toBe(1);
    expect(delta.changed[0].id).toBe(target);
  });

  it("suppresses definitive QA resolutions when the current scan is partial", () => {
    const seam = ensureStageIds([
      { action: "build", args: { kind: "prop", center: [0, 0, 0], parts: [{ pos: [0, 0, 0], size: [1, 1, 1] }] } },
      { action: "build", args: { kind: "prop", center: [1.1, 0, 0], parts: [{ pos: [0, 0, 0], size: [1, 1, 1] }] } },
    ]);
    const ledger = new ChangeLedger();
    ledger.record(0, "a", seam);
    expect(ledger.inspect({ revision: 0, instance: "a" }).qaTotal).toBeGreaterThan(0);
    const partId = (seam[1].args.parts as Record<string, unknown>[])[0].id as string;
    const partial = applyStageAgentPatch(seam, request(0, "a", partId, { shape: "ball" }), { revision: 0, instance: "a" }).ops;
    ledger.record(1, "a", partial);
    const delta = ledger.inspect({ revision: 1, instance: "a", since: 0 });
    expect(delta.qa.partial).toBe(true);
    expect(delta.qa.resolvedSuppressed).toBe(true);
    expect(delta.qa.resolved).toEqual([]);
  });
});
