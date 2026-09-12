import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { generate } from "../generators/streetlamp.js";
import { runGeneratorSource } from "../src/generators.js";

type Part = {
  name: string;
  shape: string;
  pos: [number, number, number];
  size: [number, number, number];
  color: [number, number, number];
  material: string;
  light?: { color: [number, number, number]; brightness: number; range: number };
};

const byName = (parts: Part[], name: string) => parts.find((part) => part.name === name)!;

describe("streetlamp draft generator", () => {
  it("builds the exact grade-centered, -Z-facing pedestrian lamp", async () => {
    const direct = generate();
    const source = await readFile(new URL("../generators/streetlamp.js", import.meta.url), "utf8");
    const ops = runGeneratorSource(source, "streetlamp.js") as typeof direct;

    expect(ops).toEqual(direct);
    expect(ops).toHaveLength(1);
    expect(ops[0]).toMatchObject({
      action: "build",
      args: { kind: "prop", name: "Streetlamp_Pedestrian", center: [0, 0, 0] },
    });

    const parts = ops[0].args.parts as Part[];
    expect(parts).toHaveLength(8);
    expect(parts.every((part) => part.shape === "box")).toBe(true);
    expect(parts.every((part) => part.size.every((value) => value > 0))).toBe(true);

    expect(byName(parts, "FootPlate")).toMatchObject({ pos: [0, 0.25, 0], size: [1.5, 0.5, 1.5] });
    expect(byName(parts, "BaseCollar")).toMatchObject({ pos: [0, 1, 0], size: [1, 1, 1] });
    expect(byName(parts, "Pole")).toMatchObject({ pos: [0, 6.75, 0], size: [0.5, 10.5, 0.5] });
    expect(byName(parts, "RearElbow")).toMatchObject({ pos: [0, 12.5, 0], size: [0.5, 1, 0.5] });
    expect(byName(parts, "Arm")).toMatchObject({ pos: [0, 13, -1], size: [0.5, 0.5, 2.5] });
    expect(byName(parts, "HeadHousing")).toMatchObject({ pos: [0, 13, -2.5], size: [1.5, 0.5, 1.5] });
    expect(byName(parts, "Lens")).toMatchObject({
      pos: [0, 12.5, -2.5],
      size: [1, 0.5, 1],
      color: [255, 227, 163],
      material: "Neon",
      light: { color: [255, 227, 163], brightness: 1.5, range: 12 },
    });
    expect(byName(parts, "TopCap")).toMatchObject({ pos: [0, 13.25, -2.5], size: [1, 0.5, 1] });

    const bounds = parts.reduce(
      (box, part) => ({
        min: box.min.map((value, axis) => Math.min(value, part.pos[axis] - part.size[axis] / 2)),
        max: box.max.map((value, axis) => Math.max(value, part.pos[axis] + part.size[axis] / 2)),
      }),
      { min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] },
    );
    expect(bounds).toEqual({ min: [-0.75, 0, -3.25], max: [0.75, 13.5, 0.75] });
    expect(byName(parts, "Arm").pos[2]).toBeLessThan(0);
    expect(byName(parts, "HeadHousing").pos[2]).toBeLessThan(byName(parts, "Arm").pos[2]);

    const lit = parts.filter((part) => part.light);
    expect(lit).toHaveLength(1);
    expect(lit[0].name).toBe("Lens");
    expect(parts.filter((part) => part.material === "Metal").every((part) => part.color.join() === "43,46,50")).toBe(true);
  });
});
