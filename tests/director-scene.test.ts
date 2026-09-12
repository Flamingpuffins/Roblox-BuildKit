import { describe, expect, it } from "vitest";
import * as THREE from "three";
// @ts-ignore browser module
import { directorPropPart } from "../viewer/director-scene.js";
import { DEFAULT_DIRECTOR_SCENE, directorSceneSchema } from "../src/director.js";

describe("Director scene integration", () => {
  it("keeps build centers, authored XYZ degree rotations and real mesh previews", () => {
    const meshPreview = { version: 1, meshes: [] };
    const part = directorPropPart({ colour: "7aa2d8" }, { center: [10, 20, 30], meshImport: {}, meshPreview }, { pos: [1, 2, 3], rot: [20, 35, 80], size: [2, 3, 4] });
    expect(part.pos).toEqual([11, 22, 33]); expect(part.meshPreview).toBe(meshPreview);
    expect(part.color).toEqual([122, 162, 216]);
    const actual = new THREE.Quaternion().setFromEuler(new THREE.Euler(...part.rot, "YXZ"));
    const expected = new THREE.Quaternion().setFromEuler(new THREE.Euler(...[20, 35, 80].map(THREE.MathUtils.degToRad), "XYZ"));
    expect(Math.abs(actual.dot(expected))).toBeCloseTo(1);
  });
  it("persists grid independently from the ground plane", () => {
    const scene = directorSceneSchema.parse({ ...DEFAULT_DIRECTOR_SCENE, lighting: { ...DEFAULT_DIRECTOR_SCENE.lighting, ground: true, grid: false } });
    expect(scene.lighting.grid).toBe(false); expect(scene.lighting.ground).toBe(true);
    expect(directorSceneSchema.parse(DEFAULT_DIRECTOR_SCENE).lighting.grid).toBe(false);
  });
});
