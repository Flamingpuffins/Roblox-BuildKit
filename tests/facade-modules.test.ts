import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { generate } from "../generators/facade-modules.js";
import { runGeneratorSource } from "../src/generators.js";
import { validateBatchOps } from "../src/schemas.js";

type Part = {
  name: string;
  shape: string;
  pos: [number, number, number];
  size: [number, number, number];
  material: string;
  rot?: [number, number, number];
  transparency?: number;
  canCollide?: boolean;
};

const byName = (parts: Part[], name: string) => parts.find((part) => part.name === name)!;

function bounds(parts: Part[]) {
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (const part of parts) {
    for (let axis = 0; axis < 3; axis += 1) {
      min[axis] = Math.min(min[axis], part.pos[axis] - part.size[axis] / 2);
      max[axis] = Math.max(max[axis], part.pos[axis] + part.size[axis] / 2);
    }
  }
  return { min, max };
}

describe("facade module draft", () => {
  it("exports exactly two schema-valid prop ops, including the sandbox path", async () => {
    const direct = generate();
    const source = await readFile(new URL("../generators/facade-modules.js", import.meta.url), "utf8");
    const ops = runGeneratorSource(source, "facade-modules.js") as typeof direct;

    expect(ops).toEqual(direct);
    expect(ops).toHaveLength(2);
    expect(ops.map((op) => op.args.name)).toEqual(["UpperFloorWindowBay", "StorefrontBay"]);
    expect(ops.every((op) => op.action === "build" && op.args.kind === "prop")).toBe(true);
    expect(() => validateBatchOps(ops)).not.toThrow();
  });

  it("keeps the pivots grounded and the structural footprints on the module grid", () => {
    const ops = generate();
    expect(ops.map((op) => op.args.center)).toEqual([[0, 0, 0], [20, 0, 0]]);

    const upper = bounds(ops[0].args.parts as Part[]);
    const storefront = bounds(ops[1].args.parts as Part[]);
    expect([upper.min[0], upper.max[0], upper.min[1], upper.max[1]]).toEqual([-4, 4, 0, 14]);
    expect([storefront.min[0], storefront.max[0], storefront.min[1], storefront.max[1]]).toEqual([-8, 8, 0, 14]);
    expect((upper.max[0] - upper.min[0]) * 2).toBe(storefront.max[0] - storefront.min[0]);

    const upperWall = byName(ops[0].args.parts as Part[], "BrickShellLeft");
    const leftPier = byName(ops[1].args.parts as Part[], "BrickPierLeft");
    expect(upperWall.size).toEqual([1.5, 14, 1]);
    expect(leftPier.size).toEqual([1, 14, 1]);
    expect(upper.max[0]).toBeLessThan(ops[1].args.center[0] + storefront.min[0]);
  });

  it("uses a real half-stud glazing recess and keeps all primitives positive", () => {
    const ops = generate();
    for (const op of ops) {
      expect((op.args.parts as Part[]).every((part) => part.size.every((value) => value > 0))).toBe(true);
    }

    for (const parts of ops.map((op) => op.args.parts as Part[])) {
      for (const part of parts.filter((item) => item.name.includes("Glass") || item.name === "EntryDoor")) {
        expect(part.pos[2] - part.size[2] / 2).toBe(0.5);
        expect(part.transparency).toBeGreaterThan(0);
        expect(part.transparency).toBeLessThan(1);
        expect(part.canCollide).toBe(false);
      }
    }
  });

  it("tiles cleanly, leaves the doorway clear, and supports the awning", () => {
    const storefrontParts = generate()[1].args.parts as Part[];
    const doorRange = [-2, 2];
    const doorwayObstructions = storefrontParts.filter((part) => {
      if (["EntryDoor", "DoorFrameLeft", "DoorFrameRight", "DoorFrameTop", "ConcreteThreshold"].includes(part.name)) return false;
      const left = part.pos[0] - part.size[0] / 2;
      const right = part.pos[0] + part.size[0] / 2;
      const bottom = part.pos[1] - part.size[1] / 2;
      return right > doorRange[0] && left < doorRange[1] && bottom < 9;
    });
    expect(doorwayObstructions).toEqual([]);

    const awning = byName(storefrontParts, "Awning");
    expect(awning.size).toEqual([12, 0.5, 3]);
    expect(awning.pos[1] - awning.size[1] / 2).toBe(10);
    expect(awning.pos[2] + awning.size[2] / 2).toBe(0);
    const braceLength = Math.hypot(0.5, 2.8);
    const braceAngle = Math.atan2(-2.8, 0.5);
    for (const [name, x] of [["AwningBraceLeft", -5.5], ["AwningBraceRight", 5.5]] as const) {
      const brace = byName(storefrontParts, name);
      expect(brace.shape).toBe("box");
      expect(brace.material).toBe("Metal");
      expect(brace.pos[0]).toBe(x);
      expect(brace.size).toEqual([0.2, braceLength, 0.2]);
      expect(brace.size[0]).toBeLessThanOrEqual(0.25);
      expect(brace.size[2]).toBeLessThanOrEqual(0.25);
      expect(brace.rot?.[0]).toBeCloseTo(braceAngle * 180 / Math.PI, 10);

      const axis = [0, Math.cos(braceAngle), Math.sin(braceAngle)];
      const endpoints = [-1, 1].map((direction) => brace.pos.map((value, axisIndex) =>
        value + direction * axis[axisIndex] * braceLength / 2));
      expect(endpoints[0][0]).toBeCloseTo(x, 10);
      expect(endpoints[0][1]).toBeCloseTo(9.5, 10);
      expect(endpoints[0][2]).toBeCloseTo(0, 10);
      expect(endpoints[1][0]).toBeCloseTo(x, 10);
      expect(endpoints[1][1]).toBeCloseTo(awning.pos[1] - awning.size[1] / 2, 10);
      expect(endpoints[1][2]).toBeCloseTo(-2.8, 10);
      expect(Math.abs(x) + brace.size[0] / 2).toBeLessThanOrEqual(8);
    }

    const upperParts = generate()[0].args.parts as Part[];
    expect(byName(upperParts, "GlassLeft").size[0]).toBeLessThanOrEqual(2.5);
    expect(byName(upperParts, "GlassRight").size[0]).toBeLessThanOrEqual(2.5);
    expect(byName(storefrontParts, "DisplayGlassLeft").size[0]).toBeLessThanOrEqual(5);
    expect(byName(storefrontParts, "DisplayGlassRight").size[0]).toBeLessThanOrEqual(5);
  });
});
