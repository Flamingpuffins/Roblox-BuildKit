import { expect, it } from "vitest";
import * as THREE from "three";
import { stagePoseToRadians, stagePoseFromRadians } from "../viewer/stage-avatar.js";
import { beginAvatarJointEdit } from "../viewer/avatar-joint-edit.js";

it("converts Studio degrees to inverse renderer transforms and round-trips translation plus rotation", () => {
  const pose = { Shoulder: { position: [1, 2, 3], rotation: [20, -35, 45] } };
  const renderer = stagePoseToRadians(pose), restored = stagePoseFromRadians(renderer);
  for (const key of ["position", "rotation"]) restored.Shoulder[key].forEach((value: number, axis: number) => expect(value).toBeCloseTo(pose.Shoulder[key][axis], 10));
  const matrix = (value: any, degrees = false) => new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(...value.rotation.map((n: number) => degrees ? THREE.MathUtils.degToRad(n) : n), "XYZ")).setPosition(new THREE.Vector3(...value.position));
  matrix(pose.Shoulder, true).multiply(matrix(renderer.poses.Shoulder)).elements.forEach((value: number, index: number) => expect(value).toBeCloseTo(new THREE.Matrix4().elements[index], 10));
});

it("moves only a joint subtree and leaves the parent and other poses untouched", () => {
  const root = new THREE.Group(), identity = [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1];
  const joints = [{ name: "Shoulder", part0: "Torso", part1: "Arm", basis: identity, transform: identity }, { name: "Elbow", part0: "Arm", part1: "Hand", basis: identity, transform: identity }];
  const parts = ["Torso", "Arm", "Hand"].map(name => { const mesh = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial()); mesh.userData.avatarPartName = name; root.add(mesh); return mesh; });
  const edit = beginAvatarJointEdit(root, joints, "Shoulder"), pose = edit.apply(new THREE.Matrix4().makeTranslation(.4, 0, 0));
  expect(parts.map(part => part.position.x)).toEqual([0, .4, .4]);
  expect(pose.poses.Shoulder.position[0]).toBeCloseTo(-.4);
  expect(pose.poses.Elbow.position).toEqual([0, 0, 0]);
  edit.apply(new THREE.Matrix4());
  expect(parts.map(part => part.position.x)).toEqual([0, 0, 0]);
  for (const part of parts) { part.geometry.dispose(); part.material.dispose(); }
});
