import * as THREE from "three";
import { TransformControls } from "three/addons/controls/TransformControls.js";
import { customizeLinearGizmo } from "./transform-gizmo.js";
import { avatarPartMeshes, beginAvatarJointEdit } from "./avatar-joint-edit.js";

export function setupDirectorTransform({ scene, sceneState, avatars, root, camera, controls, canvas, onChange }) {
  const transform = new TransformControls(camera, canvas), helper = transform.getHelper();
  customizeLinearGizmo(helper); transform.setSize(.8); scene.add(helper);
  const pivot = new THREE.Object3D(); scene.add(pivot);
  const bounds = new THREE.Box3(), outline = new THREE.Box3Helper(bounds, 0x3d9bff);
  Object.assign(outline.material, { depthTest: false, transparent: true, toneMapped: false });
  outline.renderOrder = 20; outline.visible = false; scene.add(outline);
  let selected, entry, object, members = [], joint, avatarRoot, joints, snapshot, jointEdit, suppressClick = false, changed = false;
  const buttons = [...document.querySelectorAll("[data-transform-mode]")];
  const updateBounds = () => { bounds.makeEmpty(); for (const member of members) { member.updateWorldMatrix(true, true); bounds.expandByObject(member); } };
  function setMode(mode) {
    if (joint && mode === "scale") mode = "rotate";
    transform.setMode(mode);
    transform.showX = !(mode === "rotate" && !joint && (selected?.kind === "avatar" || object?.isSprite));
    transform.showY = true; transform.showZ = transform.showX;
    for (const button of buttons) {
      const active = button.dataset.transformMode === mode;
      button.disabled = Boolean(joint && button.dataset.transformMode === "scale");
      button.classList.toggle("active", active); button.setAttribute("aria-pressed", String(active));
    }
  }
  function select(selection) {
    if (transform.dragging) return;
    selected = selection;
    entry = selected && (selected.kind === "avatar" ? sceneState.cast : sceneState.props)[selected.index];
    object = entry && (selected.kind === "avatar" ? avatars : root).children[selected.index];
    joints = object?.userData.joints || [];
    joint = selected?.joint && joints.find(item => item.name === selected.joint);
    avatarRoot = joint ? object?.children[0] : null;
    members = joint ? avatarPartMeshes(object, joint.part1) : object ? [object] : [];
    if (joint) object = members[0];
    updateBounds();
    outline.visible = !bounds.isEmpty();
    if (object && !bounds.isEmpty() && (!joint || joint.basis)) {
      pivot.position.copy(bounds.getCenter(new THREE.Vector3()));
      object.getWorldQuaternion(pivot.quaternion); pivot.scale.set(1, 1, 1); pivot.updateMatrixWorld(true);
      transform.attach(pivot);
    } else transform.detach();
    setMode(transform.mode);
  }
  transform.addEventListener("dragging-changed", event => {
    controls.enabled = !event.value;
    if (event.value) {
      object.updateWorldMatrix(true, true); pivot.updateMatrixWorld(true);
      snapshot = { world: object.matrixWorld.clone(), parentInverse: object.parent.matrixWorld.clone().invert(), pivotInverse: pivot.matrixWorld.clone().invert(), scale: entry.scale || 1 };
      jointEdit = joint ? beginAvatarJointEdit(avatarRoot, joints, joint.name) : null;
      changed = false;
    } else {
      suppressClick = true; setTimeout(() => { suppressClick = false; }, 0);
      if (changed) onChange();
    }
  });
  transform.addEventListener("objectChange", () => {
    if (!entry || !object || !transform.dragging || !snapshot) return;
    if (transform.mode === "scale") {
      const ratio = pivot.scale.toArray().reduce((chosen, value) => Math.abs(value - 1) > Math.abs(chosen - 1) ? value : chosen, 1);
      entry.scale = THREE.MathUtils.clamp(snapshot.scale * ratio, selected.kind === "avatar" ? .1 : .01, selected.kind === "avatar" ? 3 : 100);
      pivot.scale.setScalar(entry.scale / snapshot.scale);
    }
    pivot.updateMatrixWorld(true);
    const delta = pivot.matrixWorld.clone().multiply(snapshot.pivotInverse);
    if (jointEdit) entry.pose = jointEdit.apply(delta);
    else {
      const local = snapshot.parentInverse.clone().multiply(delta).multiply(snapshot.world);
      local.decompose(object.position, object.quaternion, object.scale);
      object.position.clampScalar(-100000, 100000); entry.position = object.position.toArray();
      if (transform.mode === "rotate") {
        if (selected.kind === "avatar" || object.isSprite) {
          const forward = new THREE.Vector3(0, 0, 1).applyQuaternion(object.quaternion), yaw = Math.atan2(forward.x, forward.z);
          object.rotation.set(0, yaw, 0);
          if (selected.kind === "avatar") entry.facing = THREE.MathUtils.radToDeg(yaw);
          else { entry.rotation = [0, THREE.MathUtils.radToDeg(yaw), 0]; object.material.rotation = yaw; }
        } else entry.rotation = [object.rotation.x, object.rotation.y, object.rotation.z].map(THREE.MathUtils.radToDeg);
      }
    }
    changed = true; updateBounds();
  });
  const clickMode = event => setMode(event.currentTarget.dataset.transformMode);
  buttons.forEach(button => button.addEventListener("click", clickMode));
  const keydown = event => {
    if (event.ctrlKey || event.altKey || event.metaKey || event.target.closest?.("input,textarea,select,[contenteditable=true]")) return;
    const mode = { f: "translate", r: "rotate", g: "scale" }[event.key.toLowerCase()];
    if (mode && entry && !transform.dragging) { event.preventDefault(); setMode(mode); }
  };
  document.addEventListener("keydown", keydown); setMode("translate");
  return {
    transform, helper, outline, select, get object() { return object; },
    isTransforming: () => transform.dragging || suppressClick || Boolean(transform.axis),
    setVisible(visible) { helper.visible = visible; outline.visible = visible && !bounds.isEmpty(); },
    dispose() {
      document.removeEventListener("keydown", keydown); buttons.forEach(button => button.removeEventListener("click", clickMode));
      // Three 0.169's controls.dispose() traverses the controls, not their Object3D helper.
      transform.disconnect();
      helper.traverse(node => { node.geometry?.dispose(); for (const material of [].concat(node.material || [])) material.dispose(); });
      helper.removeFromParent(); pivot.removeFromParent(); outline.removeFromParent(); outline.geometry.dispose(); outline.material.dispose();
    },
  };
}
