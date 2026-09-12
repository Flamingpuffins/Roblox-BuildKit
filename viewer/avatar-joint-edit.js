import * as THREE from "three";
import { avatarMatrix } from "./stage-avatar.js";

export function avatarPartMeshes(root, partName) {
  const meshes = [];
  root.traverse(node => { if (node.isMesh && node.userData.avatarPartName === partName) meshes.push(node); });
  return meshes;
}

export function jointPose(joint) {
  const matrix = avatarMatrix(joint.transform), rotation = new THREE.Euler().setFromRotationMatrix(matrix, "XYZ");
  return { position: new THREE.Vector3().setFromMatrixPosition(matrix).toArray(), rotation: [rotation.x, rotation.y, rotation.z] };
}

// RoAvatar uses Part0 * C0 * inverse(Transform) * inverse(C1).
// Stage's boundary converts this legacy convention to Studio's direct Transform.
export function beginAvatarJointEdit(root, joints, name) {
  const joint = joints.find(item => item.name === name && !item.ambiguous);
  if (!joint?.basis) throw new Error("This avatar part has no editable joint frame");
  root.updateWorldMatrix(true, true);
  const basis = root.matrixWorld.clone().multiply(avatarMatrix(joint.basis));
  const inverse = basis.clone().invert(), start = avatarMatrix(joint.transform);
  const poses = Object.fromEntries(joints.filter(item => !item.ambiguous).map(item => [item.name, jointPose(item)]));
  const parts = new Set([joint.part1]);
  for (let pass = 0; pass < joints.length; pass++) for (const item of joints) if (parts.has(item.part0)) parts.add(item.part1);
  const meshes = [];
  root.traverse(object => { if (object.isMesh && parts.has(object.userData.avatarPartName)) meshes.push({ object, world: object.matrixWorld.clone() }); });
  return {
    setPose(pose) {
      const local = new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(...pose.rotation, "XYZ")).setPosition(new THREE.Vector3(...pose.position));
      return this.apply(basis.clone().multiply(local.invert()).multiply(start).multiply(inverse));
    },
    apply(delta) {
      const local = inverse.clone().multiply(delta).multiply(basis).multiply(start.clone().invert()).invert();
      const position = new THREE.Vector3().setFromMatrixPosition(local).clampScalar(-100, 100);
      const rotation = new THREE.Euler().setFromRotationMatrix(local, "XYZ");
      poses[name] = { position: position.toArray(), rotation: [rotation.x, rotation.y, rotation.z] };
      // Preview precisely the bounded pose that will be rebuilt on release.
      const bounded = new THREE.Matrix4().makeRotationFromEuler(rotation).setPosition(position);
      const applied = basis.clone().multiply(bounded.invert()).multiply(start).multiply(inverse);
      for (const { object, world } of meshes) {
        object.parent.updateWorldMatrix(true, false);
        object.matrix.copy(object.parent.matrixWorld).invert().multiply(applied).multiply(world);
        object.matrix.decompose(object.position, object.quaternion, object.scale);
        object.updateMatrixWorld(true);
      }
      return { poses: structuredClone(poses) };
    },
  };
}
