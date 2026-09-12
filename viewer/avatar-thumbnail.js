import * as THREE from 'three';
import { loadAvatarModel, disposeAvatarModel } from './avatar-model.js';

const thumbnails = new Map();
let queue = Promise.resolve();
// One transient renderer at a time; cache at most 64 small PNGs, never live rigs.
async function thumbnail(outfit) {
  const key = JSON.stringify(outfit);
  if (!thumbnails.has(key)) {
    const pending = queue.then(async () => {
      const model = await loadAvatarModel(outfit);
      let renderer;
      try {
        renderer = new THREE.WebGLRenderer({alpha:true, antialias:true});
        renderer.setSize(160, 160); renderer.setPixelRatio(1);
        const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(35, 1, .01, 1000);
        scene.add(model.object, new THREE.HemisphereLight(0xffffff, 0x667788, 2));
        const light = new THREE.DirectionalLight(0xffffff, 3); light.position.set(-3, 6, -5); scene.add(light);
        const center = model.bounds.getCenter(new THREE.Vector3()), radius = model.bounds.getSize(new THREE.Vector3()).length() / 2;
        camera.position.copy(center).add(new THREE.Vector3(.25, .12, -1).normalize().multiplyScalar(radius / Math.sin(THREE.MathUtils.degToRad(17.5)) * 1.08));
        camera.lookAt(center); renderer.render(scene, camera);
        return renderer.domElement.toDataURL('image/png');
      } finally { disposeAvatarModel(model.object); renderer?.dispose(); renderer?.forceContextLoss(); }
    });
    queue = pending.then(() => {}, () => {});
    thumbnails.set(key, pending);
    pending.catch(() => thumbnails.delete(key));
    while (thumbnails.size > 64) thumbnails.delete(thumbnails.keys().next().value);
  }
  return thumbnails.get(key);
}

const pendingImages = new WeakMap();
const observer = new IntersectionObserver(entries => {
  for (const entry of entries) {
    if (!entry.isIntersecting) continue;
    const image = entry.target, data = pendingImages.get(image); observer.unobserve(image);
    if (!data) continue;
    thumbnail(data.outfit).then(url => { image.src = url; image.alt = data.name + ' avatar preview'; },
      () => { image.alt = data.name + ' — preview unavailable'; });
  }
});
export function clearAvatarThumbnails(root) {
  for (const image of root.querySelectorAll('.avatar-library-thumbnail')) observer.unobserve(image);
}
export function avatarThumbnail(outfit, name) {
  const image = document.createElement('img');
  image.className = 'avatar-library-thumbnail'; image.alt = name + ' — preview loading'; image.width = image.height = 160;
  pendingImages.set(image, {outfit, name});
  observer.observe(image);
  return image;
}
