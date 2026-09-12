const MODES = new Set(["free", "orbit"]);
const MOVE_KEYS = new Set(["KeyW", "KeyA", "KeyS", "KeyD", "KeyQ", "KeyE"]);
const CONTROL_KEYS = new Set([...MOVE_KEYS, "ShiftLeft", "ShiftRight"]);
const LOOK_SPEED = 0.003;
const DEFAULT_SPEED = 18;
const BOOST = 4;
const MIN_PITCH = -Math.PI / 2 + 0.01;
const MAX_PITCH = Math.PI / 2 - 0.01;

function isTextEntry(target) {
  return target instanceof Element && Boolean(target.closest("input, textarea, select, button, [contenteditable=\"true\"]"));
}

function finite(value, fallback) {
  return Number.isFinite(value) ? value : fallback;
}

export function setupDirectorCamera({ camera, controls, element, onChange, onFrame, speed = DEFAULT_SPEED, mode = "free" } = {}) {
  if (!camera?.position || typeof camera.lookAt !== "function") throw new TypeError("camera is required");
  if (!controls?.target || typeof controls.update !== "function") throw new TypeError("controls are required");
  if (!element?.addEventListener) throw new TypeError("element is required");
  if (!MODES.has(mode)) throw new Error(`unsupported camera mode: ${mode}`);

  const originalTabIndex = element.getAttribute("tabindex");
  if (element.tabIndex < 0) element.tabIndex = 0;
  let moveSpeed = Math.max(0, finite(speed, DEFAULT_SPEED));
  let frame = 0;
  let lastTime = null;
  let dragging = false;
  let pointerId = null;
  let yaw = 0;
  let pitch = 0;
  const keys = new Set();
  let boosted = false;
  const position = camera.position;
  const direction = camera.position.clone?.() || { x: 0, y: 0, z: -1 };

  const emit = () => onChange?.({ mode, camera, controls });
  const readOrientation = () => {
    camera.getWorldDirection?.(direction);
    const x = finite(direction.x, 0), y = finite(direction.y, 0), z = finite(direction.z, -1);
    yaw = Math.atan2(-x, -z);
    pitch = Math.max(MIN_PITCH, Math.min(MAX_PITCH, Math.asin(Math.max(-1, Math.min(1, y)))));
  };
  const applyOrientation = () => {
    const cosPitch = Math.cos(pitch);
    direction.x = -Math.sin(yaw) * cosPitch;
    direction.y = Math.sin(pitch);
    direction.z = -Math.cos(yaw) * cosPitch;
    camera.lookAt(position.x + direction.x, position.y + direction.y, position.z + direction.z);
  };
  const syncOrbitTarget = () => {
    if (mode !== "free") return;
    controls.target.x = position.x + direction.x;
    controls.target.y = position.y + direction.y;
    controls.target.z = position.z + direction.z;
  };
  const clearInput = () => {
    keys.clear();
    boosted = false;
    dragging = false;
    if (pointerId !== null && element.hasPointerCapture?.(pointerId)) element.releasePointerCapture(pointerId);
    pointerId = null;
  };
  const focused = () => document.activeElement === element;
  const allowedKeyboard = (event) => (focused() || dragging) && !isTextEntry(event.target) && !event.ctrlKey && !event.altKey && !event.metaKey;
  const onKeyDown = (event) => {
    if (event.code === "Escape") { clearInput(); element.blur?.(); return; }
    if (!allowedKeyboard(event) || !CONTROL_KEYS.has(event.code)) return;
    keys.add(event.code);
    boosted = event.shiftKey;
    event.preventDefault();
  };
  const onKeyUp = (event) => {
    boosted = event.shiftKey;
    if (CONTROL_KEYS.has(event.code)) keys.delete(event.code);
  };
  const onPointerDown = (event) => {
    if (isTextEntry(event.target)) return;
    element.focus({ preventScroll: true });
    if (mode !== "free" || event.button !== 2) return;
    readOrientation();
    dragging = true;
    pointerId = event.pointerId;
    element.setPointerCapture?.(pointerId);
    event.preventDefault();
  };
  const onPointerMove = (event) => {
    if (!dragging || event.pointerId !== pointerId) return;
    yaw -= event.movementX * LOOK_SPEED;
    pitch = Math.max(MIN_PITCH, Math.min(MAX_PITCH, pitch - event.movementY * LOOK_SPEED));
    applyOrientation();
    syncOrbitTarget();
    emit();
    event.preventDefault();
  };
  const releasePointer = (event) => {
    if (pointerId !== null && event.pointerId === pointerId) clearInput();
  };
  const onWheel = (event) => {
    if (mode !== "free" || isTextEntry(event.target)) return;
    readOrientation();
    const distance = -finite(event.deltaY, 0) * 0.02;
    position.x += direction.x * distance;
    position.y += direction.y * distance;
    position.z += direction.z * distance;
    syncOrbitTarget();
    emit();
    event.preventDefault();
  };
  const onBlur = () => clearInput();
  const onVisibility = () => { if (document.hidden) clearInput(); };
  const onModeChange = () => {
    if (mode === "free") {
      controls.enabled = false;
      readOrientation();
      applyOrientation();
      syncOrbitTarget();
    } else {
      clearInput();
      controls.enabled = true;
      controls.update();
    }
    emit();
  };
  if (mode === "free") {
    controls.enabled = false;
    readOrientation();
    applyOrientation();
    syncOrbitTarget();
  }
  const tick = (time) => {
    const delta = lastTime === null ? 0 : Math.min(0.1, Math.max(0, (time - lastTime) / 1000));
    lastTime = time;
    if ((mode === "free" || controls.enabled) && (focused() || dragging) && keys.size) {
      if (!dragging) readOrientation();
      const forward = { x: direction.x, y: direction.y, z: direction.z };
      const right = { x: Math.cos(yaw), y: 0, z: -Math.sin(yaw) };
      let x = 0, y = 0, z = 0;
      if (keys.has("KeyW")) { x += forward.x; z += forward.z; }
      if (keys.has("KeyS")) { x -= forward.x; z -= forward.z; }
      if (keys.has("KeyW")) y += forward.y;
      if (keys.has("KeyS")) y -= forward.y;
      if (keys.has("KeyD")) { x += right.x; z += right.z; }
      if (keys.has("KeyA")) { x -= right.x; z -= right.z; }
      if (keys.has("KeyE")) y += 1;
      if (keys.has("KeyQ")) y -= 1;
      const length = Math.hypot(x, y, z);
      if (length > 0 && delta > 0) {
        const amount = moveSpeed * (boosted ? BOOST : 1) * delta / length;
        position.x += x * amount; position.y += y * amount; position.z += z * amount;
        if (mode === "orbit") {
          controls.target.x += x * amount; controls.target.y += y * amount; controls.target.z += z * amount;
        } else syncOrbitTarget();
        emit();
      }
    }
    if (!onFrame) frame = requestAnimationFrame(tick);
  };

  element.addEventListener("pointerdown", onPointerDown);
  element.addEventListener("pointermove", onPointerMove);
  element.addEventListener("pointerup", releasePointer);
  element.addEventListener("pointercancel", releasePointer);
  element.addEventListener("wheel", onWheel, { passive: false });
  element.addEventListener("blur", onBlur);
  window.addEventListener("keydown", onKeyDown);
  window.addEventListener("keyup", onKeyUp);
  window.addEventListener("blur", onBlur);
  document.addEventListener("visibilitychange", onVisibility);
  const stopFrame = onFrame ? onFrame(tick) : null;
  if (!onFrame) frame = requestAnimationFrame(tick);

  return {
    setMode(nextMode) {
      if (!MODES.has(nextMode)) throw new Error(`unsupported camera mode: ${nextMode}`);
      mode = nextMode;
      onModeChange();
    },
    setSpeed(nextSpeed) {
      moveSpeed = Math.max(0, finite(nextSpeed, moveSpeed));
    },
    dispose() {
      cancelAnimationFrame(frame);
      stopFrame?.();
      clearInput();
      element.removeEventListener("pointerdown", onPointerDown);
      element.removeEventListener("pointermove", onPointerMove);
      element.removeEventListener("pointerup", releasePointer);
      element.removeEventListener("pointercancel", releasePointer);
      element.removeEventListener("wheel", onWheel);
      element.removeEventListener("blur", onBlur);
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("blur", onBlur);
      document.removeEventListener("visibilitychange", onVisibility);
      if (originalTabIndex === null) element.removeAttribute("tabindex");
      else element.setAttribute("tabindex", originalTabIndex);
    },
  };
}
