import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { disposeObject } from "./viewport.js";

export function avatarOutfitQuery(outfit) {
  const bytes = new TextEncoder().encode(JSON.stringify(outfit));
  let text = "";
  for (const byte of bytes) text += String.fromCharCode(byte);
  return btoa(text).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

// RoAvatar's asset assembler has global state and a different bundled Three
// version. Isolate compilation; only the common material/geometry model crosses
// into our viewport. A live character retains its assembler until disposal.
async function openAssembler(outfit) {
  const localOnly = new URLSearchParams(location.search).get('localOnly') === '1';
  if (localOnly) {
    const response = await fetch('./avatar/local-only');
    if (!response.ok || (await response.json()).localOnly !== true) throw new Error('Reload BuildKit server to enable cache-only avatar loading');
  }
  const frame = document.createElement("iframe");
  frame.title = "Avatar asset assembler"; frame.setAttribute("aria-hidden", "true"); frame.tabIndex = -1;
  Object.assign(frame.style, { position: "fixed", left: "-10000px", width: "256px", height: "256px", pointerEvents: "none" });
  frame.src = `./avatar.html?capture=1${localOnly ? '&localOnly=1' : ''}${outfit ? `&outfit=${avatarOutfitQuery(outfit)}` : ""}`;
  document.body.append(frame);
  try {
    const deadline = performance.now() + 120000;
    while (!frame.contentWindow?.__buildkitAvatarExportModel || !frame.contentWindow?.__buildkitAvatarReady) {
      if (frame.contentWindow?.__buildkitAvatarError) throw new Error(frame.contentWindow.__buildkitAvatarError);
      if (performance.now() > deadline) throw new Error("Avatar asset assembler timed out");
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    return frame;
  } catch (error) { frame.remove(); throw error; }
}

export async function parseAvatarModel(data) {
  const gltf = await new GLTFLoader().parseAsync(data.buffer, "");
  const object = gltf.scene; object.name = "Avatar";
  object.traverse(node => { if (node.isMesh) node.userData.avatarGeometry = true; });
  object.updateMatrixWorld(true);
  const bounds = new THREE.Box3().setFromObject(object);
  if (bounds.isEmpty()) { disposeObject(object); throw new Error("Avatar exported no visible geometry"); }
  return { object, bounds, rootCFrame: data.rootCFrame, joints: data.joints || [], stageAnchor: data.stageAnchor, outfit: data.outfit };
}

// Cache serialized assets, never renderer-owned GPU resources.
const MODEL_CACHE_BYTES = 32 * 1024 * 1024;
const models = new Map(), modelLoads = new Map();
let modelBytes = 0;
let queue = Promise.resolve();
export function avatarModelCacheStats() { return { bytes:modelBytes, limitBytes:MODEL_CACHE_BYTES, entries:models.size, pending:modelLoads.size }; }
export async function loadAvatarModel(outfit, pose) {
  const key = JSON.stringify([outfit, pose || null]);
  if (models.has(key)) {
    const cached = models.get(key); models.delete(key); models.set(key, cached);
    return parseAvatarModel(cached);
  }
  let task = modelLoads.get(key);
  if (!task) {
    task = queue.then(async () => {
      const frame = await openAssembler(outfit);
      try { return structuredClone(await frame.contentWindow.__buildkitAvatarExportModel({ pose })); }
      finally { frame.contentWindow?.__buildkitAvatarDispose?.(); frame.remove(); }
    });
    // The serialization tail must not keep the last large export alive after eviction.
    queue = task.then(() => {}, () => {});
    modelLoads.set(key, task);
    task.then(data => {
      modelLoads.delete(key);
      const bytes = data.buffer.byteLength;
      if (bytes > MODEL_CACHE_BYTES) return; // still rendered at full detail, just not cached
      models.set(key, data); modelBytes += bytes;
      while (modelBytes > MODEL_CACHE_BYTES || models.size > 8) {
        const oldest = models.keys().next().value;
        modelBytes -= models.get(oldest).buffer.byteLength; models.delete(oldest);
      }
    }, () => modelLoads.delete(key));
  }
  return parseAvatarModel(await task);
}

export async function loadLiveAvatar(outfit, pose) {
  const frame = await openAssembler(outfit);
  let parsed;
  try {
    const data = structuredClone(await frame.contentWindow.__buildkitAvatarExportModel({ pose }));
    // Three checks typed arrays with instanceof. Parse in the consuming realm,
    // then let the assembler update those buffers in place (not replace them).
    parsed = await parseAvatarModel(data);
    const model = await frame.contentWindow.__buildkitAvatarCreateModel({}, parsed);
    let disposed = false;
    return {
      ...model,
      dispose() {
        if (disposed) return; disposed = true;
        model.dispose(); frame.contentWindow?.__buildkitAvatarDispose?.(); frame.remove();
      },
    };
  } catch (error) { if (parsed) disposeAvatarModel(parsed.object); frame.contentWindow?.__buildkitAvatarDispose?.(); frame.remove(); throw error; }
}

export const disposeAvatarModel = disposeObject;

export function avatarMatrix(cf) {
  if (!Array.isArray(cf) || cf.length !== 12 || !cf.every(Number.isFinite)) throw new Error("Avatar root CFrame is missing");
  return new THREE.Matrix4().set(cf[3], cf[4], cf[5], cf[0], cf[6], cf[7], cf[8], cf[1], cf[9], cf[10], cf[11], cf[2], 0, 0, 0, 1);
}

// Studio uses direct Motor6D.Transform; the asset assembler uses its inverse.
// Keep legacy Director poses unchanged, and convert only at a Studio boundary.
export function invertAvatarPose(pose) {
  const matrix = new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(...(pose.rotation || [0, 0, 0]), "XYZ")).setPosition(new THREE.Vector3(...(pose.position || [0, 0, 0]))).invert();
  const rotation = new THREE.Euler().setFromRotationMatrix(matrix, "XYZ");
  return { position: new THREE.Vector3().setFromMatrixPosition(matrix).toArray(), rotation: [rotation.x, rotation.y, rotation.z] };
}
