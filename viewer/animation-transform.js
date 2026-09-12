import * as THREE from "three";
import { TransformControls } from "three/addons/controls/TransformControls.js";
import { customizeLinearGizmo } from "./transform-gizmo.js";
import { beginAvatarJointEdit, avatarPartMeshes } from "./avatar-joint-edit.js";
import { invertAvatarPose } from "./avatar-model.js";

export function setupAnimationTransform({ scene, camera, controls, canvas, getSelection, onPose, onError }) {
  const transform = new TransformControls(camera, canvas), helper = transform.getHelper(), pivot = new THREE.Object3D();
  customizeLinearGizmo(helper); transform.setSize(.8); transform.setMode("rotate"); scene.add(helper, pivot);
  let edit, jointName, inverse, orbitEnabled, suppressClick = false;
  function mode(value) {
    if (transform.dragging) return;
    transform.setMode(value);
  }
  function sync() {
    if (transform.dragging) return;
    const selection = getSelection(), mesh = selection?.model && avatarPartMeshes(selection.model.object, selection.part)[0];
    const editable = selection?.model?.joints.some(joint => joint.part1 === selection.part && joint.basis && !joint.ambiguous);
    if (!mesh || !selection.enabled || !editable) { transform.detach(); return; }
    mesh.updateWorldMatrix(true, false);
    pivot.position.copy(new THREE.Box3().setFromObject(mesh).getCenter(new THREE.Vector3()));
    mesh.getWorldQuaternion(pivot.quaternion); pivot.updateMatrixWorld(true); transform.attach(pivot);
  }
  transform.addEventListener("dragging-changed", event => {
    if (event.value) {
      orbitEnabled = controls.enabled; controls.enabled = false;
      try {
        const { model, part } = getSelection(), joints = model.getJointFrames();
        jointName = joints.find(joint => joint.part1 === part && !joint.ambiguous)?.name;
        edit = beginAvatarJointEdit(model.object, joints, jointName);
        pivot.updateMatrixWorld(true); inverse = pivot.matrixWorld.clone().invert();
      } catch (error) { edit = null; onError(error); }
    } else {
      edit = null; controls.enabled = orbitEnabled; suppressClick = true;
      setTimeout(() => { suppressClick = false; }, 0); sync();
    }
  });
  transform.addEventListener("objectChange", () => {
    if (!transform.dragging || !edit) return;
    try {
      pivot.updateMatrixWorld(true);
      const pose = edit.apply(pivot.matrixWorld.clone().multiply(inverse)).poses[jointName];
      onPose(invertAvatarPose(pose));
    } catch (error) { edit = null; onError(error); }
  });
  const keydown = event => {
    if (event.ctrlKey || event.altKey || event.metaKey || event.target.closest?.("input,select,textarea,[contenteditable=true]")) return;
    const next = { f:"translate", r:"rotate" }[event.key.toLowerCase()];
    if (next && transform.object) { event.preventDefault(); mode(next); }
  };
  document.addEventListener("keydown", keydown); mode("rotate");
  return { transform, sync, isTransforming: () => transform.dragging || suppressClick || Boolean(transform.axis),
    dispose() {
      document.removeEventListener("keydown", keydown);
      transform.disconnect();
      helper.traverse(node => { node.geometry?.dispose(); for (const material of [].concat(node.material || [])) material.dispose(); });
      helper.removeFromParent(); pivot.removeFromParent();
    }
  };
}
