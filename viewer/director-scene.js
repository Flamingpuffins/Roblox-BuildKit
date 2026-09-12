import * as THREE from "three";
export function libraryVector(value) {
  const values = typeof value === 'string' ? value.trim().split(/[\s,]+/).map(Number) : value;
  if (!Array.isArray(values) || values.length !== 3 || !values.every(Number.isFinite)) throw Error('Expected three finite library coordinates');
  return [...values];
}

export function directorPropPart(entry, args, part) {
  const rotation = new THREE.Euler(...libraryVector(part.rot || [0, 0, 0]).map(THREE.MathUtils.degToRad), "XYZ");
  rotation.reorder("YXZ");
  const position = libraryVector(part.pos || part.position || [0, 0, 0]);
  const center = libraryVector(args.center || [0, 0, 0]);
  const tint = (entry.colour || "7aa2d8").match(/../g).map(value => parseInt(value, 16));
  return { ...part, pos: position.map((value, axis) => value + center[axis]), rot: [rotation.x, rotation.y, rotation.z],
    color: libraryVector(part.color || tint), size: libraryVector(part.size || [1, 1, 1]),
    ...(args.meshImport && args.meshPreview ? { meshPreview: args.meshPreview } : {}) };
}
