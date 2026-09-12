import { describe, expect, it } from "vitest";
import { DEFAULT_SYNC_PARTS, liveSyncPayload, MAX_SYNC_PARTS, normalizeSyncScope, requireRegionEcho } from "../src/sync-scope.js";

describe("sync scope", () => {
  it("defaults to the whole workspace with parts LOD", () => {
    expect(DEFAULT_SYNC_PARTS).toBe(800);
    expect(normalizeSyncScope()).toEqual({ target: "workspace", lod: "parts", maxParts: DEFAULT_SYNC_PARTS });
  });

  it("accepts target and both region shapes", () => {
    expect(normalizeSyncScope({ target: "House", lod: "bbox", maxParts: 12 })).toEqual({ target: "House", lod: "bbox", maxParts: 12 });
    expect(normalizeSyncScope({ region: { center: [1, 2, 3], radius: 10 } })).toMatchObject({ region: { center: [1, 2, 3], radius: 10 } });
    expect(normalizeSyncScope({ region: { min: [-1, 0, -2], max: [4, 5, 6] } })).toMatchObject({ region: { min: [-1, 0, -2], max: [4, 5, 6] } });
  });

  it("caps parts and builds the plugin payload", () => {
    expect(MAX_SYNC_PARTS).toBe(20_000);
    expect(normalizeSyncScope({ maxParts: 20_000 })).toMatchObject({ maxParts: 20_000 });
    const value = normalizeSyncScope({ target: "House", maxParts: MAX_SYNC_PARTS + 100 });
    expect(value.maxParts).toBe(MAX_SYNC_PARTS);
    expect(liveSyncPayload({ target: "House", lod: "bbox" }, 1500)).toEqual({ enabled: true, intervalMs: 1500, target: "House", lod: "bbox", maxParts: DEFAULT_SYNC_PARTS });
    expect(liveSyncPayload({ target: "House", lod: "bbox", maxParts: MAX_SYNC_PARTS }, 1500)).toMatchObject({ maxParts: MAX_SYNC_PARTS });
  });

  it("rejects ambiguous or malformed scopes", () => {
    expect(() => normalizeSyncScope({ target: "x", region: { center: [0, 0, 0], radius: 1 } })).toThrow(/target or region/);
    expect(() => normalizeSyncScope({ region: { center: [0, 0], radius: 1 } })).toThrow(/center/);
    expect(() => normalizeSyncScope({ region: { min: [1, 0, 0], max: [0, 1, 1] } })).toThrow(/min/);
    expect(() => normalizeSyncScope({ maxParts: 0 })).toThrow(/maxParts/);
    expect(() => normalizeSyncScope({ lod: "mesh" })).toThrow(/lod/);
    expect(() => liveSyncPayload({}, 99)).toThrow(/interval/);
  });

  it("rejects a stale plugin that silently ignores a requested region", () => {
    const region = { center: [0, 0, 0], radius: 3 };
    expect(() => requireRegionEcho(region, { parts: 754 })).toThrow(/restart Studio/);
    expect(requireRegionEcho(region, { parts: 2, region })).toMatchObject({ parts: 2 });
    expect(requireRegionEcho(undefined, { parts: 754 })).toMatchObject({ parts: 754 });
  });
});
