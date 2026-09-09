import * as THREE from "three";

// Shared Stage/Director handles: native move arrows and plane-free scale cubes.
export function customizeLinearGizmo(helper) {
  const gizmo = helper?.children?.find((child) => child.isTransformControlsGizmo);
  const visible = gizmo?.gizmo?.scale;
  if (!visible) return;
  for (const child of [...visible.children]) {
    visible.remove(child);
    child.traverse(node => {
      node.geometry?.dispose();
      for (const material of [].concat(node.material || [])) material.dispose();
    });
  }
  for (const [axis, direction, color] of [["X", [1, 0, 0], 0xff0000], ["Y", [0, 1, 0], 0x00ff00], ["Z", [0, 0, 1], 0x0000ff]]) {
    const material = new THREE.MeshBasicMaterial({ color, depthTest: false, depthWrite: false, transparent: true, toneMapped: false });
    for (const sign of [-1, 1]) {
      const geometry = new THREE.BoxGeometry(.16, .16, .16);
      geometry.translate(...direction.map(value => value * .5 * sign));
      const cube = new THREE.Mesh(geometry, material); cube.name = axis; visible.add(cube);
    }
    const points = [-.5, .5].map(sign => new THREE.Vector3(...direction.map(value => value * sign)));
    const line = new THREE.Line(new THREE.BufferGeometry().setFromPoints(points), new THREE.LineBasicMaterial({ color, depthTest: false, depthWrite: false, transparent: true, toneMapped: false }));
    line.name = axis; visible.add(line);
  }
  const center = new THREE.Mesh(new THREE.BoxGeometry(.18, .18, .18), new THREE.MeshBasicMaterial({ color: 0xffffff, depthTest: false, depthWrite: false, transparent: true, toneMapped: false }));
  center.name = "XYZ"; visible.add(center);
}
