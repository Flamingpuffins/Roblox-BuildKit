import { describe, expect, it } from "vitest";
import {
  previewCameraFit,
  previewPlacementDelta,
} from "../viewer/library-preview.js";

describe("library preview camera fit", () => {
  it("returns a finite positive distance with defaults", () => {
    const { distance } = previewCameraFit(2, 1);

    expect(Number.isFinite(distance)).toBe(true);
    expect(distance).toBeGreaterThan(0);
  });

  it("moves the camera farther back for narrower previews", () => {
    const wide = previewCameraFit(2, 16 / 9, 45).distance;
    const narrow = previewCameraFit(2, 1 / 2, 45).distance;

    expect(narrow).toBeGreaterThan(wide);
  });

  it("increases the fit distance when padding increases", () => {
    const unpadded = previewCameraFit(2, 4 / 3, 45, 1).distance;
    const padded = previewCameraFit(2, 4 / 3, 45, 1.5).distance;

    expect(padded).toBeGreaterThan(unpadded);
  });
});

describe("library preview placement", () => {
  it("centers X/Z on the requested renderer target", () => {
    expect(
      previewPlacementDelta(
        { minX: 2, minY: 0, minZ: 6, maxX: 10, maxY: 4, maxZ: 14 },
        [20, 3, 30],
      ),
    ).toEqual([14, 3, 20]);
  });

  it("places the lowest bound on a non-zero target Y", () => {
    expect(
      previewPlacementDelta(
        { minX: -4, minY: 7, minZ: 1, maxX: 4, maxY: 11, maxZ: 9 },
        [0, 2, 5],
      ),
    ).toEqual([0, -5, 0]);
  });
});
