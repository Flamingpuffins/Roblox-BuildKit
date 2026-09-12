const finite = (value, fallback = 0) => Number.isFinite(Number(value)) ? Number(value) : fallback;
const vec3 = (value, fallback = [0, 0, 0]) => Array.isArray(value) && value.length === 3 ? value.map((entry, index) => finite(entry, fallback[index])) : [...fallback];
const clamp = (value, min, max, fallback) => Math.max(min, Math.min(max, finite(value, fallback)));

function copyPose(pose) {
  return { position: vec3(pose?.position), rotation: vec3(pose?.rotation) };
}

function panelBody(id) {
  const panel = document.getElementById(id);
  return panel?.querySelector(".panel-body") || null;
}

function labelledInput(label, type, value, options = {}) {
  const wrapper = document.createElement("label");
  wrapper.className = "director-inspector-field";
  const text = document.createElement("span"); text.textContent = label;
  const input = document.createElement("input");
  input.type = type; input.value = String(value ?? ""); input.setAttribute("aria-label", label);
  Object.entries(options).forEach(([key, entry]) => input[key] = entry);
  wrapper.append(text, input);
  return { wrapper, input };
}

function button(text, label, onClick) {
  const value = document.createElement("button");
  value.type = "button"; value.textContent = text; value.setAttribute("aria-label", label); value.addEventListener("click", onClick);
  return value;
}

export function mountDirectorInspector({ THREE, sceneState, avatars, root, camera, controls, canvas, onChange, onSelectionChange, getAvatarPresets = () => [], isTransforming = () => false } = {}) {
  if (!THREE || !sceneState || !avatars || !root || !camera || !controls || !canvas) throw new TypeError("Director inspector requires scene, groups, camera, controls, and canvas");
  const explorer = panelBody("explorer"), inspector = panelBody("inspector");
  if (!explorer || !inspector) throw new Error("Director inspector panels are unavailable");
  const raycaster = new THREE.Raycaster();
  const pointer = new THREE.Vector2();
  let selected = null;
  let disposed = false;
  const drafts = new Map();
  const poseDrafts = new Map();
  const posePending = new Map();
  const collapsed = new Set();
  const collapsedBodies = new WeakSet();

  function section(key, label) {
    const details = document.createElement("details"), summary = document.createElement("summary");
    const state = typeof key === "object" ? collapsedBodies : collapsed;
    summary.textContent = label; details.open = !state.has(key); details.append(summary);
    details.addEventListener("toggle", () => { if (details.isConnected) details.open ? state.delete(key) : state.add(key); });
    return details;
  }

  const castEntry = (index) => Array.isArray(sceneState.cast) ? sceneState.cast[index] : null;
  const avatarGroup = (index) => avatars.children[index] || null;
  const avatarJoints = (index) => {
    const joints = avatarGroup(index)?.userData?.joints;
    return Array.isArray(joints) ? joints.filter((joint) => joint && typeof joint.name === "string") : [];
  };
  const selectedJoint = () => selected?.kind === "avatar" && selected.joint ? avatarJoints(selected.index).find((joint) => joint.name === selected.joint) : null;

  function emit(change) {
    const index = selected?.kind === "avatar" ? selected.index : null, ticket = posePending.get(index);
    const result = onChange?.(change);
    if (ticket && change.geometry) Promise.resolve(result).finally(() => { if (posePending.get(index) === ticket) posePending.delete(index); refresh(); }).catch(() => {});
  }

  const draft = (key, value) => drafts.has(key) ? drafts.get(key) : value;
  const poseDraftKey = (index, name) => `avatar:${index}:joint:${name}`;
  function currentPoseDraft(index, joint) {
    const key = poseDraftKey(index, joint.name);
    if (!poseDrafts.has(key)) poseDrafts.set(key, copyPose(joint.pose));
    return poseDrafts.get(key);
  }

  function poseLoading(index) { const pending = posePending.get(index); return Boolean(pending && avatarGroup(index) === pending.group); }
  function markPosePending(index) { posePending.set(index, { group: avatarGroup(index) }); }

  function select(next) {
    selected = next;
    refresh();
  }

  function clearSelection() { selected = null; drafts.clear(); poseDrafts.clear(); posePending.clear(); refresh(); }

  function objectForSelection() {
    if (!selected) return null;
    if (selected.kind === "prop") return root.children[selected.index] || null;
    const group = avatarGroup(selected.index);
    if (!group || !selected.joint) return group;
    const joint = selectedJoint();
    if (!joint) return group;
    let found = null;
    group.traverse((node) => { if (!found && node.userData?.avatarPartName === joint.part1) found = node; });
    return found || group;
  }

  function frameSelected() {
    const object = objectForSelection();
    if (!object) return;
    object.updateWorldMatrix?.(true, true);
    const bounds = new THREE.Box3().setFromObject(object);
    if (bounds.isEmpty()) return;
    const center = bounds.getCenter(new THREE.Vector3());
    const radius = Math.max(bounds.getSize(new THREE.Vector3()).length() / 2, 0.1);
    const direction = camera.position.clone().sub(controls.target).normalize();
    if (!Number.isFinite(direction.length()) || direction.length() < 0.01) direction.set(0, 0, 1);
    const fov = THREE.MathUtils.degToRad(Number(camera.fov) || 45);
    const distance = Math.max(radius * 1.6, radius / Math.tan(fov / 2) * 1.35);
    camera.position.copy(center).addScaledVector(direction, distance);
    controls.target.copy(center); controls.update(); camera.lookAt(center); camera.updateProjectionMatrix?.();
  }

  function renderExplorer() {
    explorer.replaceChildren();
    const cast = section("cast", "Cast"); explorer.append(cast);
    (sceneState.cast || []).forEach((entry, index) => {
      const row = document.createElement("div"); row.className = "director-inspector-row";
      const avatarButton = button(entry.name || `Avatar ${index + 1}`, `Select ${entry.name || "avatar"}`, () => select({ kind: "avatar", index }));
      avatarButton.classList.toggle("selected", selected?.kind === "avatar" && selected.index === index && !selected.joint);
      row.append(avatarButton, button("Remove", `Remove ${entry.name || "avatar"}`, () => { collapsed.delete(entry); sceneState.cast.splice(index, 1); clearSelection(); emit({ geometry: true }); })); cast.append(row);
      const parts = section(entry, "Body parts"); cast.append(parts);
      for (const joint of avatarJoints(index)) {
        const jointRow = document.createElement("div"); jointRow.className = "director-inspector-joint";
        const name = joint.part1 || joint.name;
        const jointButton = button(name, `Select ${name} (joint ${joint.name})`, () => select({ kind: "avatar", index, joint: joint.name }));
        const secondary = document.createElement("small"); secondary.textContent = `Joint: ${joint.name}`;
        jointButton.append(document.createElement("br"), secondary);
        jointButton.classList.toggle("selected", selected?.kind === "avatar" && selected.index === index && selected.joint === joint.name); jointRow.append(jointButton); parts.append(jointRow);
      }
    });
    const props = section("props", "Props"); explorer.append(props);
    (sceneState.props || []).forEach((entry, index) => {
      const row = document.createElement("div"); row.className = "director-inspector-row";
      const propButton = button(entry.name || entry.presetId || `Prop ${index + 1}`, `Select ${entry.name || "prop"}`, () => select({ kind: "prop", index }));
      propButton.classList.toggle("selected", selected?.kind === "prop" && selected.index === index);
      row.append(propButton, button("Remove", `Remove ${entry.name || "prop"}`, () => { sceneState.props.splice(index, 1); clearSelection(); emit({ geometry: false }); })); props.append(row);
    });
  }

  function numericRow(parent, label, values, onCommit, keyPrefix, min = -100000, max = 100000) {
    const row = document.createElement("div"); row.className = "director-inspector-vector";
    const heading = document.createElement("span"); heading.textContent = label; row.append(heading);
    ["X", "Y", "Z"].forEach((axis, index) => {
      const key = `${keyPrefix}:${index}`;
      const field = labelledInput(`${label} ${axis}`, "number", draft(key, Number(values[index].toFixed(4))), { step: "0.01", min, max });
      field.wrapper.firstElementChild.textContent = axis;
      field.input.addEventListener("input", () => drafts.set(key, field.input.value));
      field.input.addEventListener("change", () => { drafts.delete(key); onCommit(index, clamp(field.input.value, min, max, values[index])); });
      row.append(field.wrapper);
    });
    parent.append(row);
  }

  function renderPoseEditor(parent, index, joint) {
    const title = document.createElement("div"); title.className = "director-inspector-heading"; title.textContent = `Joint: ${joint.name}`; parent.append(title);
    const pose = currentPoseDraft(index, joint);
    const loading = poseLoading(index);
    const commitPose = () => { joint.pose = copyPose(pose); poseDrafts.delete(poseDraftKey(index, joint.name)); const entry = castEntry(index); entry.pose = { poses: Object.fromEntries(avatarJoints(index).map((item) => [item.name, copyPose(item.pose)])) }; markPosePending(index); emit({ geometry: true }); };
    numericRow(parent, "Joint position", pose.position, (axis, value) => { pose.position[axis] = value; commitPose(); }, poseDraftKey(index, joint.name) + ":position", -100, 100);
    parent.querySelectorAll(".director-inspector-vector input").forEach(input => input.disabled = loading);
    ["X", "Y", "Z"].forEach((axis, axisIndex) => {
      const row = document.createElement("div"); row.className = "director-inspector-slider";
      const label = document.createElement("label"); label.textContent = `${axis} rotation`; label.htmlFor = `director-joint-${axis.toLowerCase()}`;
      const slider = document.createElement("input"); slider.id = `director-joint-${axis.toLowerCase()}`; slider.type = "range"; slider.min = "-360"; slider.max = "360"; slider.step = "1"; slider.value = String(Math.round(pose.rotation[axisIndex] * 180 / Math.PI)); slider.setAttribute("aria-label", `${axis} rotation degrees`);
      const number = document.createElement("input"); number.type = "number"; number.min = "-360"; number.max = "360"; number.step = "1"; number.value = slider.value; number.setAttribute("aria-label", `${axis} rotation degrees value`);
      slider.disabled = loading; number.disabled = loading;
      const output = document.createElement("output"); output.textContent = `${slider.value}°`;
      const update = (value) => { const next = clamp(value, -360, 360, 0); slider.value = String(next); number.value = String(next); output.textContent = `${next}°`; pose.rotation[axisIndex] = next * Math.PI / 180; };
      slider.addEventListener("input", () => update(slider.value)); number.addEventListener("input", () => update(number.value));
      slider.addEventListener("change", commitPose); number.addEventListener("change", commitPose);
      row.append(label, slider, number, output); parent.append(row);
    });
    const reset = button("Reset joint", "Reset selected joint rotation", () => { pose.rotation = [0, 0, 0]; pose.position = [0, 0, 0]; commitPose(); refresh(); });
    reset.disabled = loading; parent.append(reset);
  }

  function renderJointSelect(parent, index) {
    const jointSelect = document.createElement("select"); jointSelect.setAttribute("aria-label", "Avatar joint");
    jointSelect.append(new Option("Whole avatar", ""));
    for (const joint of avatarJoints(index)) jointSelect.append(new Option(joint.part1 || joint.name, joint.name, false, selected.joint === joint.name));
    jointSelect.disabled = poseLoading(index);
    jointSelect.addEventListener("change", () => select(jointSelect.value ? { kind: "avatar", index, joint: jointSelect.value } : { kind: "avatar", index }));
    parent.append(jointSelect);
  }

  function renderInspector() {
    inspector.replaceChildren();
    if (!selected) { inspector.append(Object.assign(document.createElement("div"), { textContent: "Select a cast member or prop." })); return; }
    const entry = selected.kind === "avatar" ? castEntry(selected.index) : sceneState.props[selected.index];
    if (!entry) { selected = null; renderInspector(); return; }
    if (selectedJoint()) {
      renderJointSelect(inspector, selected.index);
      renderPoseEditor(inspector, selected.index, selectedJoint());
      inspector.append(Object.assign(document.createElement("small"), { textContent: "Move or rotate this joint. Attached child parts follow the joint; the avatar root stays fixed." }));
      inspector.append(button("Select whole avatar", "Select whole avatar", () => select({ kind: "avatar", index: selected.index })));
      inspector.append(button("Frame selected", "Frame selected object in camera", frameSelected));
      return;
    }
    const nameKey = `${selected.kind}:${selected.index}:name`;
    const name = labelledInput("Name", "text", draft(nameKey, entry.name || (selected.kind === "avatar" ? "Avatar" : "Prop")), { maxLength: selected.kind === "avatar" ? 80 : 200 });
    name.input.addEventListener("input", () => drafts.set(nameKey, name.input.value));
    name.input.addEventListener("change", () => { drafts.delete(nameKey); entry.name = name.input.value.trim().slice(0, selected.kind === "avatar" ? 80 : 200) || (selected.kind === "avatar" ? "Avatar" : "Prop"); const object = selected.kind === "avatar" ? avatarGroup(selected.index) : root.children[selected.index]; if (object) object.name = entry.name; emit({ geometry: false }); refresh(); });
    inspector.append(name.wrapper);
    numericRow(inspector, "Position", vec3(entry.position), (axis, value) => { entry.position = vec3(entry.position); entry.position[axis] = value; emit({ geometry: false }); }, `${selected.kind}:${selected.index}:position`);
    if (selected.kind === "avatar") {
      const replace = document.createElement('select'); replace.setAttribute('aria-label', 'Replace avatar from Avatar Library');
      replace.append(new Option('Replace avatar…', ''), ...getAvatarPresets().map(preset => new Option(preset.name, preset.id)));
      replace.disabled = getAvatarPresets().length === 0 || poseLoading(selected.index);
      replace.onchange = () => {
        const preset = getAvatarPresets().find(preset => preset.id === replace.value); if (!preset) return;
        const rigType = entry.outfit?.rigType || avatarGroup(selected.index)?.userData.rigType || 'R15';
        entry.outfit = { ...structuredClone(preset.outfit), rigType }; delete entry.outfitId;
        for (const key of poseDrafts.keys()) if (key.startsWith(`avatar:${selected.index}:`)) poseDrafts.delete(key);
        markPosePending(selected.index); emit({ geometry: true }); refresh();
      };
      inspector.append(replace, Object.assign(document.createElement('small'), { textContent: 'Replacement preserves this rig, pose, placement and scale.' }));
      const facingKey = `avatar:${selected.index}:facing`;
      const facing = labelledInput("Facing", "number", draft(facingKey, finite(entry.facing, 0)), { min: "-360", max: "360", step: "1" });
      facing.input.addEventListener("input", () => drafts.set(facingKey, facing.input.value));
      facing.input.addEventListener("change", () => { drafts.delete(facingKey); entry.facing = clamp(facing.input.value, -360, 360, 0); emit({ geometry: false }); }); inspector.append(facing.wrapper);
      const scaleKey = `avatar:${selected.index}:scale`;
      const scale = labelledInput("Scale", "number", draft(scaleKey, finite(entry.scale, 1)), { min: "0.1", max: "3", step: "0.01" });
      scale.input.addEventListener("input", () => drafts.set(scaleKey, scale.input.value));
      scale.input.addEventListener("change", () => { drafts.delete(scaleKey); entry.scale = clamp(scale.input.value, 0.1, 3, 1); emit({ geometry: false }); }); inspector.append(scale.wrapper);
      renderJointSelect(inspector, selected.index);
      const resetPose = button("Reset pose", "Reset avatar pose to idle", () => { entry.pose = "idle"; for (const key of poseDrafts.keys()) if (key.startsWith(`avatar:${selected.index}:`)) poseDrafts.delete(key); markPosePending(selected.index); emit({ geometry: true }); refresh(); });
      resetPose.disabled = poseLoading(selected.index); inspector.append(resetPose);
    } else {
      numericRow(inspector, "Rotation", vec3(entry.rotation), (axis, value) => { entry.rotation = vec3(entry.rotation); entry.rotation[axis] = value; emit({ geometry: false }); }, `prop:${selected.index}:rotation`, -360, 360);
      const scaleKey = `prop:${selected.index}:scale`;
      const scale = labelledInput("Scale", "number", draft(scaleKey, finite(entry.scale, 1)), { min: "0.01", max: "100", step: "0.01" });
      scale.input.addEventListener("input", () => drafts.set(scaleKey, scale.input.value));
      scale.input.addEventListener("change", () => { drafts.delete(scaleKey); entry.scale = clamp(scale.input.value, 0.01, 100, 1); emit({ geometry: false }); }); inspector.append(scale.wrapper);
      if (entry.ops?.length) {
        const colour = String(entry.colour || "7aa2d8").replace(/^#/, "");
        const colourField = labelledInput("Colour", "color", /^[0-9a-f]{6}$/i.test(colour) ? `#${colour}` : "#7aa2d8");
        colourField.input.addEventListener("change", () => {
          const value = colourField.input.value.slice(1).toLowerCase(); if (!/^[0-9a-f]{6}$/.test(value)) return;
          entry.colour = value;
          const rgb = value.match(/../g).map(channel => parseInt(channel, 16));
          for (const operation of entry.ops) for (const part of operation.args?.parts || []) part.color = [...rgb];
          emit({ geometry: false });
        }); inspector.append(colourField.wrapper);
      }
    }
    inspector.append(button("Frame selected", "Frame selected object in camera", frameSelected));
  }

  function refresh() {
    if (disposed) return;
    for (const [index, pending] of posePending) if (avatarGroup(index) !== pending.group) posePending.delete(index);
    renderExplorer(); renderInspector();
    onSelectionChange?.(selected, objectForSelection());
  }

  function onCanvasClick(event) {
    if (isTransforming()) return;
    const rect = canvas.getBoundingClientRect(); pointer.x = ((event.clientX - rect.left) / rect.width) * 2 - 1; pointer.y = -((event.clientY - rect.top) / rect.height) * 2 + 1;
    raycaster.setFromCamera(pointer, camera);
    const hits = raycaster.intersectObjects([avatars, root], true); const hit = hits[0]?.object; if (!hit) return clearSelection();
    let current = hit, avatarIndex = -1, propIndex = -1;
    while (current?.parent) { if (current.parent === avatars) avatarIndex = avatars.children.indexOf(current); if (current.parent === root) propIndex = root.children.indexOf(current); current = current.parent; }
    if (avatarIndex >= 0) {
      const part = hit.userData?.avatarPartName; const joint = part && avatarJoints(avatarIndex).find((item) => item.part1 === part || item.name === part);
      select({ kind: "avatar", index: avatarIndex, ...(joint ? { joint: joint.name } : {}) });
    } else if (propIndex >= 0) select({ kind: "prop", index: propIndex });
  }

  canvas.addEventListener("click", onCanvasClick); refresh();
  return { refresh, clearSelection, clearDrafts() { drafts.clear(); poseDrafts.clear(); }, frameSelected, selectionHelper: null, dispose() { disposed = true; canvas.removeEventListener("click", onCanvasClick); explorer.replaceChildren(); inspector.replaceChildren(); } };
}
