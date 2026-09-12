import { describe, expect, it } from "vitest";
import {
  decodeStageArtifact,
  encodeStageArtifact,
  MAX_STAGE_ITEMS,
  STAGE_FORMAT,
  STAGE_VERSION,
} from "../src/stage-share.js";

const ops = [
  {
    action: "build" as const,
    args: {
      kind: "prop" as const,
      center: [1, 2, 3],
      parts: [{ shape: "box" as const, size: [2, 3, 4] }],
    },
  },
  { action: "edit" as const, args: { target: "Oak", color: [12, 34, 56] } },
];

describe(".bkstage share format", () => {
  it("round trips the canonical artifact", () => {
    const encoded = encodeStageArtifact({
      name: "RealisticOak",
      created: "2026-08-30T07:40:00Z",
      ops,
    });

    expect(JSON.parse(encoded)).toEqual({
      format: STAGE_FORMAT,
      version: STAGE_VERSION,
      name: "RealisticOak",
      created: "2026-08-30T07:40:00Z",
      ops,
    });
    expect(decodeStageArtifact(encoded)).toEqual({
      format: STAGE_FORMAT,
      version: STAGE_VERSION,
      name: "RealisticOak",
      created: "2026-08-30T07:40:00Z",
      ops,
    });
  });

  it("rejects unknown formats and versions", () => {
    const artifact = {
      format: STAGE_FORMAT,
      version: STAGE_VERSION,
      name: "Oak",
      created: "2026-08-30T07:40:00Z",
      ops,
    };

    expect(() => decodeStageArtifact(JSON.stringify({ ...artifact, format: "other" }))).toThrow(/format/);
    expect(() => decodeStageArtifact(JSON.stringify({ ...artifact, version: 2 }))).toThrow(/version/);
  });

  it("rejects non-object data and malformed operations", () => {
    expect(() => decodeStageArtifact("null")).toThrow(/object/);
    expect(() => decodeStageArtifact(JSON.stringify({
      format: STAGE_FORMAT,
      version: STAGE_VERSION,
      name: "Oak",
      created: "2026-08-30T07:40:00Z",
      ops: [{ action: "build", args: { kind: "not-a-kind", center: [0, 0, 0], size: [1, 1, 1] } }],
    }))).toThrow(/Invalid \.bkstage ops/);
    expect(() => decodeStageArtifact(JSON.stringify({
      format: STAGE_FORMAT,
      version: STAGE_VERSION,
      name: "Oak",
      created: "2026-08-30T07:40:00Z",
      ops: [{ action: "delete", args: {} }],
    }))).toThrow(/op 1/);
  });

  it("caps the combined imported operation and part count", () => {
    const manyOps = Array.from({ length: MAX_STAGE_ITEMS }, () => ({
      action: "edit" as const,
      args: {},
    }));
    const artifact = {
      format: STAGE_FORMAT,
      version: STAGE_VERSION,
      name: "Large",
      created: "2026-08-30T07:40:00Z",
      ops: [...manyOps, { action: "edit" as const, args: {} }],
    };

    expect(() => decodeStageArtifact(JSON.stringify(artifact))).toThrow(/5000/);
  });

  it("does not mutate caller data", () => {
    const input = {
      name: "Oak",
      created: "2026-08-30T07:40:00Z",
      ops: structuredClone(ops),
    };
    const before = structuredClone(input);

    encodeStageArtifact(input);

    expect(input).toEqual(before);
  });
});
