import * as THREE from "three";
import { loadAvatarModel as loadStageAvatar, disposeAvatarModel as disposeStageAvatar, avatarMatrix, invertAvatarPose as invertPose } from "./avatar-model.js";
export { loadStageAvatar, disposeStageAvatar, avatarMatrix };
export { avatarOutfitQuery } from "./avatar-model.js";

export async function stageAvatarOp(outfit, name = "Avatar", pose, placement) {
  const loaded = await loadStageAvatar(outfit, stagePoseToRadians(pose));
  try {
    const size = loaded.bounds.getSize(new THREE.Vector3()).toArray();
    const op = { action: "build", args: { kind: "prop", name, center: [0, 0, 0], avatar: { version: 1, outfit, originalSize: size, ...(pose ? { pose } : {}) }, parts: [{ shape: "box", pos: [0, size[1] / 2, 0], size }] } };
    if (placement) {
      const scale = Number(placement.scale) || 1;
      const matrix = avatarMatrix(placement.rootCFrame).multiply(new THREE.Matrix4().makeScale(scale, scale, scale)).multiply(avatarMatrix(loaded.rootCFrame).invert());
      const position = new THREE.Vector3(), quaternion = new THREE.Quaternion(), scaling = new THREE.Vector3();
      matrix.decompose(position, quaternion, scaling);
      const rotation = new THREE.Euler().setFromQuaternion(quaternion, "XYZ");
      op.args.center = loaded.bounds.getCenter(new THREE.Vector3()).applyMatrix4(matrix).toArray();
      op.args.parts[0] = { shape: "box", pos: [0, 0, 0], size: size.map((value) => value * scale), rot: [rotation.x, rotation.y, rotation.z].map(THREE.MathUtils.radToDeg) };
    }
    return op;
  } finally { disposeStageAvatar(loaded.object); }
}

export async function fillStageAvatar(proxy, avatar, size) {
  const { object, bounds, joints } = await loadStageAvatar(avatar.outfit, stagePoseToRadians(avatar.pose));
  if (proxy.userData.avatarDisposed) { disposeStageAvatar(object); return; }
  const center = bounds.getCenter(new THREE.Vector3());
  object.position.sub(center);
  const holder = new THREE.Group();
  holder.scale.set(...avatar.originalSize.map((original, axis) => size[axis] / original));
  holder.add(object);
  proxy.add(holder);
  proxy.material.visible = false;
  proxy.userData.avatarJoints = joints;
  object.traverse(node => {
    const joint = joints.find(item => !item.ambiguous && item.part1 === node.userData.avatarPartName);
    if (node.isMesh && joint) node.userData.selection = { ...proxy.userData.selection, avatarJoint: joint.name };
  });
  proxy.userData.avatarReady = true;
}

export function stagePoseToRadians(pose) {
  if (!pose || Object.keys(pose).length === 0) return undefined;
  return pose && { poses: Object.fromEntries(Object.entries(pose).map(([name, value]) => [name, invertPose({
    position: value.position || [0, 0, 0], rotation: (value.rotation || [0, 0, 0]).map(THREE.MathUtils.degToRad),
  })])) };
}

export function stagePoseFromRadians(pose) {
  return Object.fromEntries(Object.entries(pose.poses).map(([name, value]) => {
    const inverse = invertPose(value);
    return [name, { position: inverse.position, rotation: inverse.rotation.map(THREE.MathUtils.radToDeg) }];
  }));
}

// Bounds in the holder's coordinates, independent of the avatar's world rotation.
export function stageAvatarCenter(proxy) {
  const holder = proxy.children[0];
  holder.updateWorldMatrix(true, true);
  const inverse = holder.matrixWorld.clone().invert(), bounds = new THREE.Box3();
  holder.traverse(node => {
    if (!node.isMesh) return;
    node.geometry.computeBoundingBox();
    bounds.union(node.geometry.boundingBox.clone().applyMatrix4(inverse.clone().multiply(node.matrixWorld)));
  });
  return bounds.getCenter(new THREE.Vector3());
}
