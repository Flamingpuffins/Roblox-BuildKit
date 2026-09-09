import * as THREE from "three";
import { loadStageAvatar, disposeStageAvatar, avatarMatrix } from "./stage-avatar.js";

// Director shares Stage's textured geometry, not camera-facing screenshots.
export function createDirectorAvatarPreview({ root, onStatus } = {}) {
  let signature, pending, generation = 0, disposed = false;
  const clear = () => { for (const child of [...root.children]) { root.remove(child); disposeStageAvatar(child); } };
  const place = cast => root.children.forEach((group, index) => {
    const entry = cast[index]; if (!entry) return;
    group.name = entry.name || "Avatar"; group.position.fromArray(entry.position || [0, 0, 0]);
    group.rotation.y = (entry.facing || 0) * Math.PI / 180; group.scale.setScalar(entry.scale || 1);
  });
  async function build(cast, ticket) {
    const groups = [];
    try {
      onStatus?.({ state: "loading", count: cast.length });
      let outfits;
      for (const entry of cast) {
        let outfit = entry.outfit;
        if (!outfit && entry.outfitId) {
          if (!outfits) {
            const response = await fetch("/avatar/library");
            if (!response.ok) throw new Error(`Avatar library failed (HTTP ${response.status})`);
            outfits = (await response.json()).outfits || [];
          }
          outfit = outfits.find(item => item.id === entry.outfitId)?.outfit;
          if (!outfit) throw new Error(`Saved outfit ${entry.outfitId} was not found`);
        }
        if (disposed || ticket !== generation) return { stale: true };
        const { object, bounds, joints = [], stageAnchor } = await loadStageAvatar(outfit, entry.pose);
        const group = new THREE.Group(); groups.push(group); group.add(object);
        group.userData.joints = joints.filter(joint => !joint.ambiguous).map(joint => {
          const matrix = avatarMatrix(joint.transform), rotation = new THREE.Euler().setFromRotationMatrix(matrix, "XYZ");
          return { ...joint, pose: { position: new THREE.Vector3().setFromMatrixPosition(matrix).toArray(), rotation: [rotation.x, rotation.y, rotation.z] } };
        });
        group.userData.rigType = outfit?.rigType || "R15";
        const center = bounds.getCenter(new THREE.Vector3());
        object.position.sub(stageAnchor ? new THREE.Vector3().fromArray(stageAnchor) : new THREE.Vector3(center.x, bounds.min.y, center.z));
        group.name = entry.name || "Avatar";
        group.position.fromArray(entry.position || [0, 0, 0]);
        group.rotation.y = (entry.facing || 0) * Math.PI / 180;
        group.scale.setScalar(entry.scale || 1);
      }
      if (disposed || ticket !== generation) return { stale: true };
      clear();
      root.add(...groups); groups.length = 0;
      onStatus?.({ state: "ready", count: cast.length });
      return { stale: false, count: cast.length };
    } catch (error) {
      if (ticket === generation) { signature = undefined; onStatus?.({ state: "error", error: error.message }); }
      throw error;
    } finally { groups.forEach(disposeStageAvatar); }
  }
  return {
    render(scene) {
      if (disposed) return Promise.reject(new Error("Director avatar preview is disposed"));
      const next = JSON.stringify(scene.cast.map(entry => [entry.outfit, entry.outfitId, entry.pose]));
      if (signature === next) return pending.then(result => { if (!result.stale) place(scene.cast); return result; });
      signature = next;
      pending = build(structuredClone(scene.cast), ++generation).then(result => { if (!result.stale) place(scene.cast); return result; });
      return pending;
    },
    dispose() { disposed = true; generation++; clear(); },
  };
}
