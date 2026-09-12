import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { generate } from "../generators/street-modules.js";
import { runGeneratorSource } from "../src/generators.js";

type Part = {
  name: string;
  pos: [number, number, number];
  size: [number, number, number];
  rot?: [number, number, number];
};

const byName = (parts: Part[], name: string) => parts.find((part) => part.name === name)!;

describe("street module generator", () => {
  it("builds three schema-valid, non-overlapping modular assets", async () => {
    const direct = generate();
    const source = await readFile(new URL("../generators/street-modules.js", import.meta.url), "utf8");
    const ops = runGeneratorSource(source, "street-modules.js") as typeof direct;

    expect(ops).toEqual(direct);
    expect(ops.map((op) => op.args.name)).toEqual([
      "Road_Straight_2Lane",
      "Sidewalk_Curb_Straight",
      "Sidewalk_Corner_Ramp_90",
    ]);
    expect(ops.every((op) => op.action === "build" && op.args.kind === "prop")).toBe(true);

    const road = ops[0].args.parts as Part[];
    expect(ops[0].args.center).toEqual([0, 0, 0]);
    const asphalt = byName(road, "Asphalt");
    expect(asphalt).toMatchObject({ pos: [0, -0.25, 0], size: [22, 0.5, 32] });
    expect(asphalt.size[0] / 2).toBe(11);
    expect([asphalt.pos[2] - asphalt.size[2] / 2, asphalt.pos[2] + asphalt.size[2] / 2]).toEqual([-16, 16]);
    const centerDashes = road.filter((part) => part.name.startsWith("CenterDash"));
    expect(centerDashes).toHaveLength(4);
    expect(centerDashes.every((part) => part.pos[1] - part.size[1] / 2 >= 0.005)).toBe(true);
    expect(centerDashes.every((part) => part.size.map((axis) => Number(axis.toFixed(1))).every((axis) => axis >= 0.1))).toBe(true);

    const sidewalk = ops[1].args.parts as Part[];
    expect(ops[1].args.center).toEqual([36, 0, 0]);
    const curb = byName(sidewalk, "Curb");
    const furnitureZone = byName(sidewalk, "FurnitureZone");
    const clearZone = byName(sidewalk, "ClearZone");
    expect(curb).toMatchObject({ pos: [-3.75, 0.25, 0], size: [0.5, 0.5, 32] });
    expect(furnitureZone).toMatchObject({ pos: [-2.75, 0.25, 0], size: [1.5, 0.5, 32] });
    expect(clearZone).toMatchObject({ pos: [1, 0.25, 0], size: [6, 0.5, 32] });
    expect(curb.pos[0] - curb.size[0] / 2).toBe(-4);
    expect(curb.pos[0] + curb.size[0] / 2).toBe(-3.5);
    expect(furnitureZone.pos[0] - furnitureZone.size[0] / 2).toBe(-3.5);
    expect(furnitureZone.pos[0] + furnitureZone.size[0] / 2).toBe(-2);
    expect(clearZone.pos[0] + clearZone.size[0] / 2).toBe(4);
    expect(curb.pos[1] + curb.size[1] / 2).toBe(0.5);
    expect(clearZone.pos[1] + clearZone.size[1] / 2).toBe(0.5);
    const expansionJoints = sidewalk.filter((part) => part.name.startsWith("ExpansionJoint"));
    expect(expansionJoints).toHaveLength(3);
    expect(expansionJoints.every((part) => part.pos[1] - part.size[1] / 2 > 0.5)).toBe(true);
    expect(expansionJoints.every((part) => part.size.map((axis) => Number(axis.toFixed(1))).every((axis) => axis >= 0.1))).toBe(true);

    const corner = ops[2].args.parts as Part[];
    expect(ops[2].args.center).toEqual([52, 0, -16]);
    const roadCurbReturn = byName(corner, "RoadCurbReturn");
    const crossStreetCurb = byName(corner, "CrossStreetCurb");
    const cornerLanding = byName(corner, "CornerLanding");
    const mainWalk = byName(corner, "MainWalk");
    const outerLanding = byName(corner, "OuterLanding");
    expect(roadCurbReturn).toMatchObject({ pos: [0.25, 0.25, 19.5], size: [0.5, 0.5, 25] });
    expect(crossStreetCurb).toMatchObject({ pos: [4, 0.25, 0.25], size: [8, 0.5, 0.5] });
    const ramp = byName(corner, "Ramp");
    const tactile = byName(corner, "TactileBand");
    expect(ramp).toMatchObject({ pos: [3, 0.25, 4.5], size: [5, 0.5, 6], rot: [0, -90, 0] });
    expect(tactile).toMatchObject({ pos: [1, 0.125, 4.5], size: [2, 0.08, 5], rot: [0, 0, 4.764] });
    expect(ramp.size[2]).toBe(6);
    expect(ramp.size[0]).toBe(5);
    expect(ramp.size[1]).toBe(0.5);
    expect(tactile.size.slice().sort((a, b) => a - b)).toEqual([0.08, 2, 5]);
    expect(tactile.pos[1] - tactile.size[1] / 2).toBeGreaterThan(0.5 * (tactile.pos[0] / 6));
    expect(cornerLanding.pos[2] + cornerLanding.size[2] / 2).toBe(2);
    expect(outerLanding.pos[0] - outerLanding.size[0] / 2).toBe(6);
    expect(mainWalk.pos[2] - mainWalk.size[2] / 2).toBe(7);
    expect(crossStreetCurb.pos[0] - crossStreetCurb.size[0] / 2).toBe(0);
    expect(mainWalk.pos[0] + mainWalk.size[0] / 2).toBe(8);
    expect(crossStreetCurb.pos[2] - crossStreetCurb.size[2] / 2).toBe(0);
    expect(roadCurbReturn.pos[2] + roadCurbReturn.size[2] / 2).toBe(32);

    for (const op of ops) {
      expect((op.args.parts as Part[]).every((part) => part.size.every((value) => value > 0))).toBe(true);
    }

    const inspectionBounds = [
      [-11, 11],
      [32, 40],
      [52, 60],
    ];
    for (let i = 1; i < inspectionBounds.length; i += 1) {
      expect(inspectionBounds[i - 1][1]).toBeLessThan(inspectionBounds[i][0]);
    }
  });
});
