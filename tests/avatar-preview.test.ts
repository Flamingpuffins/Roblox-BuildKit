import { describe, expect, it } from "vitest";
import { avatarPreviewSchema, MAX_AVATAR_PREVIEW_JOINTS, validateAvatarPreviewSpec } from "../src/avatar-preview.js";
import { BUILD_SPEC, validateBatchOps } from "../src/schemas.js";
import { prepareStageCommit } from "../src/stage-commit.js";

const outfit = {
  assets: [{ id: 123, typeId: 8, order: 0, name: "Saved shirt", displayName: "stripped" }],
  bodyColors: { head: "#ffffff" },
  rigType: "R15",
  hideHead: false,
  hideFace: false,
  name: "Saved outfit name",
  parent: "Workspace",
  position: [9, 9, 9],
  anchored: true,
};
const valid = {
  kind: "prop",
  center: [0, 0, 0],
  parts: [{ id: "avatar-proxy", shape: "box", pos: [0, 0, 0], size: [2, 4, 2] }],
  avatar: { version: 1, outfit, originalSize: [2, 4, 2], pose: { UpperTorso: { position: [0, 0, 0], rotation: [0, 15, 0] } } },
};

describe("avatar preview build contract", () => {
  it("reuses the outfit validator, strips saved metadata, and accepts a uniform proxy", () => {
    const parsed = BUILD_SPEC.parse(valid);
    expect(parsed.avatar.outfit).not.toHaveProperty("name");
    expect(parsed.avatar.outfit).not.toHaveProperty("parent");
    expect(parsed.avatar.outfit.assets[0]).toEqual({ id: 123, typeId: 8, order: 0 });
    expect(parsed.avatar.pose?.UpperTorso.rotation).toEqual([0, 15, 0]);
    expect(avatarPreviewSchema.parse(valid.avatar).outfit.assets[0]).toEqual({ id: 123, typeId: 8, order: 0 });
  });

  it("rejects nonuniform, mixed, mesh, and CSG avatar props before all shared build paths", () => {
    const badScale = { ...valid, parts: [{ ...valid.parts[0], size: [2, 4, 3] }] };
    expect(BUILD_SPEC.safeParse(badScale).success).toBe(false);
    expect(() => validateBatchOps([{ action: "build", args: badScale }])).toThrow(/uniform scaling/);
    expect(() => prepareStageCommit([{ action: "build", args: badScale }], { mode: "append", buildId: "avatar-preview" })).toThrow(/uniform scaling/);
    expect(() => validateAvatarPreviewSpec({ ...valid, parts: [...valid.parts, valid.parts[0]] })).toThrow(/exactly one/);
    expect(() => validateAvatarPreviewSpec({ ...valid, parts: [{ ...valid.parts[0], op: "union" }] })).toThrow(/plain box/);
    expect(BUILD_SPEC.safeParse({ ...valid, meshImport: {} }).success).toBe(false);
    expect(BUILD_SPEC.safeParse({ ...valid, meshPreview: {} }).success).toBe(false);
    expect(BUILD_SPEC.safeParse({ ...valid, csg: false }).success).toBe(false);
    expect(BUILD_SPEC.safeParse({ ...valid, parts: [{ ...valid.parts[0], meshPreview: {} }] }).success).toBe(false);
    expect(BUILD_SPEC.safeParse({ ...valid, parts: [{ ...valid.parts[0], assets: [] }] }).success).toBe(false);
  });

  it("accepts uniformly scaled sizes below the old denominator clamp", () => {
    const tiny = {
      ...valid,
      parts: [{ ...valid.parts[0], size: [0.0002, 0.0004, 0.0006] }],
      avatar: { ...valid.avatar, originalSize: [0.0001, 0.0002, 0.0003] },
    };
    expect(BUILD_SPEC.safeParse(tiny).success).toBe(true);
  });

  it("bounds pose joints and rejects invalid outfit data", () => {
    const tooMany = Object.fromEntries(Array.from({ length: MAX_AVATAR_PREVIEW_JOINTS + 1 }, (_, index) => [`Joint${index}`, { position: [0, 0, 0], rotation: [0, 0, 0] }]));
    expect(avatarPreviewSchema.safeParse({ ...valid.avatar, pose: tooMany }).success).toBe(false);
    expect(BUILD_SPEC.safeParse({ ...valid, avatar: { ...valid.avatar, outfit: { ...outfit, assets: [{ id: 0, typeId: 8 }] } } }).success).toBe(false);
  });
});
