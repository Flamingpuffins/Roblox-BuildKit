import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const shared = readFileSync(new URL("../viewer/shared.js", import.meta.url), "utf8");
const stage = readFileSync(new URL("../viewer/stage.html", import.meta.url), "utf8");

describe("read-only mirror instancing contract", () => {
  it("batches only safe parts while retaining proxy selection and disposal paths", () => {
    expect(shared).toMatch(/export function addMirrorParts\(group, parts, previous = null\)/);
    expect(shared).toMatch(/new THREE\.InstancedMesh\(geometry, material, batch\.records\.length\)/);
    expect(shared).toMatch(/MIRROR_INSTANCE_SHAPES = new Set\(\["box", "block", "ball", "cylinder"\]\)/);
    expect(shared).toMatch(/part\.csgPartsJson !== undefined/);
    expect(shared).toMatch(/Array\.isArray\(part\.assets\) && part\.assets\.length/);
    expect(shared).toMatch(/proxy\.userData\.instancedProxy = true/);
    expect(shared).toMatch(/export function selectionTargetForHit\(hit\)/);
    expect(stage).toMatch(/addMirrorParts\(nextGroup, parts\.map/);
    expect(stage).toContain("placeholder: avatarPaths.has(part.fullPath || part.path) || part.placeholder, mirrorAvatarProxy: avatarPaths.has(part.fullPath || part.path)");
    expect(stage).toMatch(/if \(node\.userData\?\.instancedProxy\) return;/);
    expect(stage).toMatch(/selectionTargetForHit\(entry\)/);
  });
});
