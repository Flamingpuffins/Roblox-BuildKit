import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { generate } from "../generators/street-tree.js";
import { runGeneratorSource } from "../src/generators.js";

type Part = {
  name: string;
  shape: string;
  pos: [number, number, number];
  size: [number, number, number];
  rot?: [number, number, number];
  canCollide?: boolean;
};

function bounds(part: Part) {
  const [x, y, z] = (part.rot ?? [0, 0, 0]).map((angle) => angle * Math.PI / 180);
  const sx = Math.sin(x), cx = Math.cos(x);
  const sy = Math.sin(y), cy = Math.cos(y);
  const sz = Math.sin(z), cz = Math.cos(z);
  const matrix = [
    [cy * cz, -cy * sz, sy],
    [cx * sz + sx * sy * cz, cx * cz - sx * sy * sz, -sx * cy],
    [sx * sz - cx * sy * cz, sx * cz + cx * sy * sz, cx * cy],
  ];
  const half = part.size.map((value) => value / 2);
  const extent = matrix.map((row) => row.reduce((sum, value, axis) => sum + Math.abs(value) * half[axis], 0));
  return {
    min: part.pos.map((value, axis) => value - extent[axis]),
    max: part.pos.map((value, axis) => value + extent[axis]),
  };
}

function cylinderEndpoints(part: Part) {
  const [, yaw, roll] = (part.rot ?? [0, 0, 0]).map((angle) => angle * Math.PI / 180);
  const axis = [Math.cos(yaw) * Math.cos(roll), Math.sin(roll), -Math.sin(yaw) * Math.cos(roll)];
  const halfLength = part.size[0] / 2;
  return [-1, 1].map((direction) =>
    part.pos.map((value, coordinate) => value + direction * axis[coordinate] * halfLength),
  );
}

describe("street tree draft", () => {
  it("builds one grounded, bounded, low-collision Starburst tree", async () => {
    const direct = generate();
    const source = await readFile(new URL("../generators/street-tree.js", import.meta.url), "utf8");
    const ops = runGeneratorSource(source, "street-tree.js") as typeof direct;

    expect(ops).toEqual(direct);
    expect(ops).toHaveLength(1);
    expect(ops[0]).toMatchObject({
      action: "build",
      args: { kind: "prop", name: "StreetTree_Starburst", center: [0, 0, 0] },
    });

    const parts = ops[0].args.parts as Part[];
    expect(parts.length).toBeLessThanOrEqual(28);
    expect(parts.every((part) => ["box", "ball", "cylinder"].includes(part.shape))).toBe(true);
    expect(parts.every((part) => part.size.every((value) => Number.isFinite(value) && value > 0))).toBe(true);
    expect(parts.filter((part) => part.name.startsWith("Foliage"))).toHaveLength(9);
    expect(parts.filter((part) => part.name.startsWith("Branch") || part.name.startsWith("Twig"))).toHaveLength(8);
    expect(parts.filter((part) => part.name.startsWith("Grate"))).toHaveLength(8);

    const boxes = parts.map(bounds);
    const min = [0, 1, 2].map((axis) => Math.min(...boxes.map((box) => box.min[axis])));
    const max = [0, 1, 2].map((axis) => Math.max(...boxes.map((box) => box.max[axis])));
    expect(max[0] - min[0]).toBeLessThanOrEqual(12);
    expect(max[1] - min[1]).toBeLessThanOrEqual(18);
    expect(max[2] - min[2]).toBeLessThanOrEqual(12);
    expect(max[1]).toBeLessThanOrEqual(18);
    const grateParts = parts.filter((part) => part.name.startsWith("Grate"));
    expect(grateParts.every((part) => bounds(part).max[1] === 0)).toBe(true);
    const trunkLower = parts.find((part) => part.name === "TrunkLower")!;
    const lowerEndpoint = cylinderEndpoints(trunkLower).sort((a, b) => a[1] - b[1])[0];
    expect(lowerEndpoint[0]).toBeCloseTo(0, 10);
    expect(lowerEndpoint[1]).toBeCloseTo(0, 10);
    expect(lowerEndpoint[2]).toBeCloseTo(0, 10);
    expect(lowerEndpoint[1]).toBeCloseTo(Math.max(...grateParts.map((part) => bounds(part).max[1])), 10);

    const foliage = parts.filter((part) => part.name.startsWith("Foliage"));
    expect(foliage.every((part) => bounds(part).min[1] >= 8)).toBe(true);
    const belowClearance = parts.filter((part) => !part.name.startsWith("Grate") && part.name !== "CentralSoilOpening" && bounds(part).min[1] < 7.5);
    expect(belowClearance.every((part) => bounds(part).min[0] >= -2.5 && bounds(part).max[0] <= 2.5 && bounds(part).min[2] >= -2.5 && bounds(part).max[2] <= 2.5)).toBe(true);

    const collidable = parts.filter((part) => part.canCollide !== false);
    expect(collidable.every((part) => part.name.startsWith("Trunk") || part.name.startsWith("Grate"))).toBe(true);
    expect(collidable.some((part) => part.name.startsWith("Trunk"))).toBe(true);
    expect(collidable.some((part) => part.name.startsWith("Grate"))).toBe(true);
    expect(foliage.every((part) => part.canCollide === false)).toBe(true);
  });
});
