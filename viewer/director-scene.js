import * as THREE from "three";

export function directorPropPart(entry, args, part) {
  const rotation = new THREE.Euler(...(part.rot || [0, 0, 0]).map(THREE.MathUtils.degToRad), "XYZ");
  rotation.reorder("YXZ");
  const position = part.pos || part.position || [0, 0, 0];
  const center = args.center || [0, 0, 0];
  const tint = (entry.colour || "7aa2d8").match(/../g).map(value => parseInt(value, 16));
  return { ...part, pos: position.map((value, axis) => value + center[axis]), rot: [rotation.x, rotation.y, rotation.z],
    color: part.color || tint, size: part.size || [1, 1, 1],
    ...(args.meshImport && args.meshPreview ? { meshPreview: args.meshPreview } : {}) };
}
