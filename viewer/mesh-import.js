import { FBXLoader } from "three/addons/loaders/FBXLoader.js";

const MAX_BYTES = 20 * 1024 * 1024;
const MAX_TRIANGLES = 20_000;

function colorOf(material) {
  const color = material?.color;
  return color ? [Math.round(color.r * 255), Math.round(color.g * 255), Math.round(color.b * 255)] : undefined;
}

export function parseFbxPreview(arrayBuffer, name = "mesh.fbx") {
  if (!(arrayBuffer instanceof ArrayBuffer) || arrayBuffer.byteLength === 0 || arrayBuffer.byteLength > MAX_BYTES) throw new Error("FBX must be between 1 byte and 20 MiB");
  if (!/\.fbx$/i.test(name)) throw new Error("Choose an FBX file");
  const object = new FBXLoader().parse(arrayBuffer, "");
  const meshes = [];
  let triangles = 0;
  let pivot = null;
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  object.updateWorldMatrix(true, true);
  object.traverse((node) => {
    if (!node.isMesh || !node.geometry?.attributes?.position) return;
    const geometry = node.geometry;
    if (!pivot) pivot = node.getWorldPosition(node.position.clone()).toArray().map(Number);
    const positions = Array.from(geometry.attributes.position.array, Number);
    const sourceIndices = geometry.index ? Array.from(geometry.index.array, Number) : Array.from({ length: positions.length / 3 }, (_, index) => index);
    if (sourceIndices.length % 3 !== 0) throw new Error(`FBX mesh ${node.name || meshes.length + 1} has incomplete triangles`);
    triangles += sourceIndices.length / 3;
    if (triangles > MAX_TRIANGLES) throw new Error(`FBX exceeds ${MAX_TRIANGLES} triangles`);
    const transform = node.matrixWorld.toArray().map(Number);
    if (transform.some((value) => !Number.isFinite(value))) throw new Error(`FBX mesh ${node.name || meshes.length + 1} has a non-finite transform`);
    for (let vertexIndex = 0; vertexIndex < positions.length; vertexIndex += 3) {
      const x = positions[vertexIndex], y = positions[vertexIndex + 1], z = positions[vertexIndex + 2];
      const world = [transform[0] * x + transform[4] * y + transform[8] * z + transform[12], transform[1] * x + transform[5] * y + transform[9] * z + transform[13], transform[2] * x + transform[6] * y + transform[10] * z + transform[14]];
      for (let axis = 0; axis < 3; axis += 1) {
        if (!Number.isFinite(world[axis])) throw new Error(`FBX mesh ${node.name || meshes.length + 1} has non-finite geometry`);
        min[axis] = Math.min(min[axis], world[axis]);
        max[axis] = Math.max(max[axis], world[axis]);
      }
    }
    const material = Array.isArray(node.material) ? node.material[0] : node.material;
    meshes.push({ name: String(node.name || `Mesh${meshes.length + 1}`).slice(0, 200), vertices: positions, indices: sourceIndices, transform, ...(colorOf(material) ? { color: colorOf(material) } : {}) });
  });
  if (!meshes.length) throw new Error("FBX contains no renderable meshes");
  if (!pivot || pivot.some((value) => !Number.isFinite(value))) throw new Error("FBX pivot is non-finite");
  const bounds = {
    min,
    max,
    center: min.map((value, axis) => (value + max[axis]) / 2),
    size: min.map((value, axis) => max[axis] - value),
  };
  return { version: 1, triangles, meshes, bounds, pivot };
}

export function mountMeshImport({ root, onImport, onStatus = () => {}, onPreview = () => {} }) {
  if (!(root instanceof HTMLElement)) throw new Error("mesh import root is required");
  if (typeof onImport !== "function") throw new Error("mesh import onImport callback is required");
  const picker = document.createElement("input");
  picker.type = "file";
  picker.accept = ".fbx,model/fbx";
  picker.hidden = true;
  const button = document.createElement("button");
  button.type = "button";
  button.textContent = "Import FBX";
  const drop = document.createElement("span");
  drop.textContent = " or drop a file";
  drop.setAttribute("aria-hidden", "true");
  root.append(button, drop, picker);
  const handle = async (file) => {
    if (!file) return;
    try {
      if (!/\.fbx$/i.test(file.name)) throw new Error("Choose an FBX file");
      if (file.size > MAX_BYTES) throw new Error("FBX exceeds the 20 MiB limit");
      onStatus("Parsing FBX…");
      const buffer = await file.arrayBuffer();
      const preview = parseFbxPreview(buffer, file.name);
      onPreview(preview);
      onStatus(`${preview.meshes.length} mesh${preview.meshes.length === 1 ? "" : "es"}, ${preview.triangles.toLocaleString()} triangles`);
      await onImport({ name: file.name, bytes: new Uint8Array(buffer), preview });
      onStatus("FBX imported");
    } catch (error) { onStatus(error instanceof Error ? error.message : String(error), true); }
  };
  button.addEventListener("click", () => picker.click());
  picker.addEventListener("change", () => handle(picker.files?.[0]));
  root.addEventListener("dragover", (event) => { event.preventDefault(); root.classList.add("mesh-import-dragover"); });
  root.addEventListener("dragleave", () => root.classList.remove("mesh-import-dragover"));
  root.addEventListener("drop", (event) => { event.preventDefault(); root.classList.remove("mesh-import-dragover"); void handle(event.dataTransfer?.files?.[0]); });
  return { input: picker, button, dispose: () => { button.remove(); drop.remove(); picker.remove(); } };
}
