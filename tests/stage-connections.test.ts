import { describe, expect, it } from "vitest";
import { BUILD_SPEC, STAGE_CONNECTION } from "../src/schemas.js";
import { normalizeStageConnections } from "../src/stage-connections.js";
import { applyStageReparent } from "../src/stage-reparent.js";
import { decodeStageArtifact, encodeStageArtifact } from "../src/stage-share.js";
import type { StageOp } from "../src/stage-state.js";
import { scanStageIssues } from "../viewer/seam-qa.js";

const part = (name: string, extra = {}) => ({ name, size: [2, 4, 6], pos: [0, 0, 0], ...extra });
const rule = (a = "a", b = "b") => ({ id: "joint", type: "touch", a: { part: a, point: [1, 2, 3] }, b: { part: b, point: [-1, -2, -3] } });
const prop = (parts: Record<string, unknown>[], extra = {}): StageOp => ({ action: "build", args: { kind: "prop", center: [10, 0, 0], parts, ...extra } });
const getParts = (ops: StageOp[]) => ops.flatMap(op => op.args.parts as any[]);
const roundtrip = (ops: StageOp[]) => decodeStageArtifact(encodeStageArtifact("Connections", ops)).ops;
const touchingProp = () => prop([
  part("a", { id: "a-id" }),
  part("b", { id: "b-id", pos: [2, 0, 0] }),
], { connections: [{
  id: "face-touch", type: "touch",
  a: { part: "a-id", point: [1, 0, 0] },
  b: { part: "b-id", point: [-1, 0, 0] },
}] });

function expectCleanJoints(ops: StageOp[], count: number) {
  const scan = scanStageIssues(ops);
  expect(scan.issues).toEqual([]);
  expect(scan.counts.total).toBe(0);
  expect(scan.coverage.authoredChecked).toBe(count);
  expect(scan.coverage.status).toBe("complete");
}

describe("stage connection normalization", () => {
  it("leaves connection-free inputs identical and normalizes without mutating metadata inputs", () => {
    const plain = [prop([part("a")])];
    expect(normalizeStageConnections(plain)).toBe(plain);
    const ops = [prop([part("a"), part("b")], { connections: [rule()] })];
    const before = structuredClone(ops), normalized = normalizeStageConnections(ops);
    expect(ops).toEqual(before);
    const [a, b] = getParts(normalized);
    expect(a.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(a.connections[0]).toEqual({ ...rule(a.id, b.id), a: { part: a.id, point: [1, 2, 3], size: [2, 4, 6] }, b: { part: b.id, point: [-1, -2, -3], size: [2, 4, 6] } });
    expect(normalized[0].args.connections).toBeUndefined();
    expect(normalizeStageConnections(normalized)).toEqual(normalized);
  });

  it("prefers IDs and allows only unique cross-op IDs, not cross-op names", () => {
    const ops = [prop([part("a", { id: "a-id" }), part("a-id")], { connections: [rule("a-id", "b-id")] }), prop([part("b", { id: "b-id" })])];
    const normalized = normalizeStageConnections(ops);
    expect(getParts(normalized)[0].connections[0].b.part).toBe("b-id");
    const dangling = [prop([part("a")], { connections: [rule()] }), prop([part("b")])];
    expect(normalizeStageConnections(dangling)[0].args.connections).toEqual([rule()]);
  });

  it("repairs duplicate library IDs using the original op scope before grouping", () => {
    const copy = prop([part("a", { id: "a" }), part("b", { id: "b" })], { connections: [rule()] });
    const normalized = normalizeStageConnections([copy, structuredClone(copy)]);
    const all = getParts(normalized);
    expect(new Set(all.map(p => p.id)).size).toBe(4);
    expect(all[0].connections[0].b.part).toBe(all[1].id);
    expect(all[2].connections[0].b.part).toBe(all[3].id);
    expect(normalizeStageConnections(roundtrip(normalized))).toEqual(normalized);
  });

  it("preserves malformed, dangling and ambiguous rules for QA, idempotently", () => {
    const bad = [rule("missing"), { ...rule(), tolerance: -1 }, rule("duplicate")];
    const ops = [prop([part("b"), part("duplicate"), part("duplicate")], { connections: bad })];
    const normalized = normalizeStageConnections(ops);
    expect(normalized[0].args.connections).toEqual(bad);
    expect(normalizeStageConnections(normalized)).toEqual(normalized);
    const collision = normalizeStageConnections([prop([part("b")], { connections: [rule("id")] }), prop([part("x", { id: "id" })]), prop([part("y", { id: "id" })])]);
    expect(collision[0].args.connections).toEqual([rule("id")]);
    expect(getParts(collision).filter(p => p.id === "id")).toHaveLength(2);
    expect(normalizeStageConnections(collision)).toEqual(collision);
  });

  it("survives legacy ungroup, regroup, scaling and export without resetting reference sizes", () => {
    const source = [prop([part("a"), part("b")], { connections: [rule()] })];
    const split = applyStageReparent(source.map(op => ({ owner: null, op })), { action: "ungroup", source: { index: 0, partIndex: 0 } }).entries;
    let ops = roundtrip(split.map(entry => entry.op));
    const originalRule = structuredClone(getParts(ops).find(p => p.connections).connections[0]);
    const grouped = applyStageReparent(ops.map(op => ({ owner: null, op })), { action: "group", sources: [{ index: 0, partIndex: 0 }, { index: 1, partIndex: 0 }] }).entries;
    ops = roundtrip(grouped.map(entry => entry.op));
    for (const p of getParts(ops)) { p.size = [4, 12, 24]; p.rot = [0, 90, 0]; p.pos = [3, 4, 5]; }
    ops = normalizeStageConnections(roundtrip(ops));
    const a = getParts(ops).find(p => p.connections);
    expect(a.connections[0]).toEqual(originalRule);
    expect(originalRule.a.point.map((n: number, i: number) => n * a.size[i] / originalRule.a.size[i])).toEqual([2, 6, 12]);
    expect(getParts(ops).some(p => p.id === originalRule.b.part)).toBe(true);
    expect(normalizeStageConnections(ops)).toEqual(ops);
  });

  it("validates IDs, endpoint shapes, finite values and nonnegative ordered ranges", () => {
    expect(STAGE_CONNECTION.safeParse(rule()).success).toBe(true);
    for (const change of [{ id: " " }, { type: "other" }, { tolerance: Infinity }, { min: -1 }, { min: 2, max: 1 }, { a: { part: "a", point: [NaN, 0, 0] } }, { b: { part: "b", point: [0, 0, 0], size: [1, 0, 1] } }]) {
      expect(STAGE_CONNECTION.safeParse({ ...rule(), ...change }).success).toBe(false);
    }
    expect(BUILD_SPEC.safeParse(prop([part("a", { id: 2 })]).args).success).toBe(false);
    expect(BUILD_SPEC.safeParse(prop([part("a", { connections: [rule()] })]).args).success).toBe(true);
  });

  it("keeps dangling rules on the emptied source op and rejects unresolved collision reparenting", () => {
    const ops = [prop([part("a")], { connections: [rule("missing")] }), prop([part("b")])];
    const result = applyStageReparent(ops.map(op => ({ owner: null, op })), { action: "group", source: { index: 0, partIndex: 0 }, targetIndex: 1 });
    expect(result.entries[0].op.args.parts).toEqual([]);
    expect(result.entries[0].op.args.connections).toEqual([rule("missing")]);
    const collision = [prop([part("b")], { connections: [rule("duplicate")] }), prop([part("x", { id: "duplicate" })]), prop([part("y", { id: "duplicate" })])];
    expect(() => applyStageReparent(collision.map(op => ({ owner: null, op })), { action: "ungroup", source: { index: 1, partIndex: 0 } })).toThrow(/collision/);
  });
});

describe("stage connections through the seam engine", () => {
  it("checks boundary touch after normalize, ungroup, uniform resize, export and regroup", () => {
    let ops = normalizeStageConnections([touchingProp()]);
    expectCleanJoints(ops, 1);
    const connection = structuredClone(getParts(ops)[0].connections[0]);
    ops = roundtrip(applyStageReparent(ops.map(op => ({ owner: null, op })), {
      action: "ungroup", source: { index: 0, partIndex: 0 },
    }).entries.map(entry => entry.op));
    expect(ops).toHaveLength(2);
    expectCleanJoints(ops, 1);

    for (const op of ops) {
      op.args.center = (op.args.center as number[]).map(n => n * 3);
      for (const p of getParts([op])) {
        p.pos = p.pos.map((n: number) => n * 3);
        p.size = p.size.map((n: number) => n * 3);
      }
    }
    ops = roundtrip(normalizeStageConnections(ops));
    expect(getParts(ops).find(p => p.connections).connections[0]).toEqual(connection);
    expectCleanJoints(ops, 1);
    // Without reference-size reprojection the unchanged +/-1 endpoints are four studs apart.
    const withoutReferenceSizes = structuredClone(ops);
    const unscaledRule = getParts(withoutReferenceSizes).find(p => p.connections).connections[0];
    delete unscaledRule.a.size;
    delete unscaledRule.b.size;
    expect(scanStageIssues(withoutReferenceSizes).issues).toEqual([
      expect.objectContaining({ type: "touch", gap: 4, severity: "error" }),
    ]);

    const worldBefore = getParts(ops).map(p => ({
      id: p.id, size: p.size,
      pos: p.pos.map((n: number, i: number) => n + (ops.find(op => getParts([op]).includes(p))!.args.center as number[])[i]),
    }));
    ops = roundtrip(applyStageReparent(ops.map(op => ({ owner: null, op })), {
      action: "group", sources: [{ index: 0, partIndex: 0 }, { index: 1, partIndex: 0 }],
    }).entries.map(entry => entry.op));
    expect(ops).toHaveLength(1);
    expect(getParts(ops).map(p => ({ id: p.id, size: p.size, pos: p.pos }))).toEqual(worldBefore);
    expect(getParts(ops).find(p => p.connections).connections[0]).toEqual(connection);
    expectCleanJoints(ops, 1);
  });

  it("binds each duplicate library copy to its own local endpoints", () => {
    const libraryItem = normalizeStageConnections([touchingProp()])[0];
    const copy = structuredClone(libraryItem);
    copy.args.center = [100, 0, 0];
    const ops = roundtrip(normalizeStageConnections([libraryItem, copy]));
    expect(new Set(getParts(ops).map(p => p.id)).size).toBe(4);
    for (const op of ops) {
      const [a, b] = getParts([op]);
      expect(a.connections[0].a.part).toBe(a.id);
      expect(a.connections[0].b.part).toBe(b.id);
    }
    expectCleanJoints(ops, 2);
    const broken = structuredClone(ops);
    getParts([broken[1]])[1].pos[0] += 0.25;
    expect(scanStageIssues(broken).issues).toEqual([
      expect.objectContaining({ type: "touch", gap: 0.25, a: { opIndex: 1, partIndex: 0 }, b: { opIndex: 1, partIndex: 1 } }),
    ]);
  });

  it("prefers a local ID over another local part's matching name", () => {
    const op = touchingProp();
    (op.args.parts as unknown[]).push(part("a-id", { pos: [50, 0, 0] }));
    expectCleanJoints(normalizeStageConnections([op]), 1);
  });

  it("prefers a unique cross-op ID over an unrelated local name", () => {
    const ops = normalizeStageConnections([touchingProp()]);
    const split = applyStageReparent(ops.map(op => ({ owner: null, op })), {
      action: "ungroup", source: { index: 0, partIndex: 1 },
    }).entries.map(entry => entry.op);
    (split[0].args.parts as unknown[]).push(part("b-id", { pos: [50, 0, 0] }));
    expectCleanJoints(normalizeStageConnections(split), 1);
  });
});
