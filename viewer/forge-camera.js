import * as THREE from 'three';

export function forgeCamera(view, centered = () => false) {
  const canvas = view.renderer.domElement, keys = new Set();
  canvas.tabIndex = 0;
  canvas.setAttribute('aria-label', 'Forge camera: WASD move, Q/E down/up, Shift boost, right-drag orbit');
  const focus = () => canvas.focus({ preventScroll: true });
  const clear = () => keys.clear();
  const down = event => {
    if (centered() || document.activeElement !== canvas || event.ctrlKey || event.altKey || event.metaKey) return;
    const key = event.key.toLowerCase();
    if (!['w','a','s','d','q','e','shift'].includes(key)) return;
    event.preventDefault(); keys.add(key); view.invalidate(false);
  };
  const up = event => keys.delete(event.key.toLowerCase());
  canvas.addEventListener('pointerdown', focus);
  canvas.addEventListener('blur', clear);
  document.addEventListener('keydown', down);
  document.addEventListener('keyup', up);
  document.addEventListener('visibilitychange', clear);
  window.addEventListener('blur', clear);
  const stop = view.onFrame((_now, elapsed) => {
    if (centered()) { clear(); return; }
    if (document.activeElement !== canvas || document.hidden || !keys.size) return;
    const forward = new THREE.Vector3(); view.camera.getWorldDirection(forward);
    const right = new THREE.Vector3(1,0,0).applyQuaternion(view.camera.quaternion);
    const move = new THREE.Vector3();
    if (keys.has('w')) move.add(forward);
    if (keys.has('s')) move.sub(forward);
    if (keys.has('d')) move.add(right);
    if (keys.has('a')) move.sub(right);
    if (keys.has('q')) move.y -= 1;
    if (keys.has('e')) move.y += 1;
    if (!move.lengthSq()) return;
    move.normalize().multiplyScalar((keys.has('shift') ? 72 : 18) * Math.min(elapsed, 0.1));
    view.camera.position.add(move); view.controls.target.add(move); view.controls.update();
    return true;
  });
  return () => {
    stop(); clear(); canvas.removeEventListener('pointerdown', focus); canvas.removeEventListener('blur', clear);
    document.removeEventListener('keydown', down); document.removeEventListener('keyup', up);
    document.removeEventListener('visibilitychange', clear); window.removeEventListener('blur', clear);
  };
}
