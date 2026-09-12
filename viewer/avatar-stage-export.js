import * as THREE from "three";
import { GLTFExporter } from "three/addons/exporters/GLTFExporter.js";
import {hasHiddenDefaultFace} from './avatar-face.js';
import {defaultHeadShell} from './avatar-face-geometry.js';

// Clothing composites are GPU render targets, not images GLTFExporter can encode.
// Read their actual pixels without changing the Avatar renderer's texture or GL state.
function textureCanvas(texture, renderer) {
  const gl = renderer.getContext();
  const handle = renderer.properties.get(texture).__webglTexture;
  const { width, height } = texture.image || {};
  if (!handle || !width || !height) throw new Error("Avatar clothing texture is not ready");
  const read = gl.getParameter(gl.READ_FRAMEBUFFER_BINDING), draw = gl.getParameter(gl.DRAW_FRAMEBUFFER_BINDING);
  const framebuffer = gl.createFramebuffer();
  const pixels = new Uint8Array(width * height * 4);
  try {
    gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, handle, 0);
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) throw new Error("Avatar texture framebuffer is incomplete");
    gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
    if (gl.getError() !== gl.NO_ERROR) throw new Error("Avatar clothing texture readback failed");
  } finally {
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, read);
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, draw);
    gl.deleteFramebuffer(framebuffer);
  }
  const canvas = document.createElement("canvas");
  canvas.width = width; canvas.height = height;
  canvas.getContext("2d").putImageData(new ImageData(new Uint8ClampedArray(pixels.buffer), width, height), 0, 0);
  return canvas;
}

const MATERIAL_PROPERTIES = [
  "name", "color", "map", "transparent", "opacity", "side", "visible", "vertexColors", "alphaTest",
  "normalMap", "normalScale", "bumpMap", "bumpScale", "aoMap", "aoMapIntensity", "emissive", "emissiveMap",
  "emissiveIntensity", "depthWrite", "polygonOffset", "polygonOffsetFactor", "polygonOffsetUnits"
];

function copyDefinedMaterialProperties(target, source) {
  for (const key of MATERIAL_PROPERTIES) {
    const value = source[key];
    if (value === undefined || value === null || target[key] === undefined) continue;
    if (typeof target[key]?.copy === "function" && value !== target[key]) target[key].copy(value);
    else target[key] = value;
  }
  return target;
}

export function cloneExportMaterial(source) {
  if (!source?.isMeshPhongMaterial) return source.clone();
  const material = copyDefinedMaterialProperties(new THREE.MeshStandardMaterial(), source);
  material.metalness = 0;
  material.roughness = 1;
  return material;
}

export function bakeAvatarGeometry(node, geometry = node.geometry.clone()) {
  if (!node.isSkinnedMesh && !node.morphTargetInfluences?.length) return geometry;
  node.skeleton?.update();
  const vertex = new THREE.Vector3(), direction = new THREE.Vector3(), base = new THREE.Vector3(), origin = new THREE.Vector3(), morph = new THREE.Vector3();
  const positions = geometry.attributes.position;
  for (let index = 0; index < positions.count; index++) {
    const sourceIndex=geometry.userData.faceSourceIndices?.[index] ?? index;
    node.getVertexPosition(sourceIndex, vertex);
    positions.setXYZ(index, vertex.x, vertex.y, vertex.z);
    for (const name of ["normal", "tangent"]) {
      const attribute = geometry.attributes[name];
      if (!attribute) continue;
      if(name==='normal'&&geometry.userData.faceNormals)base.fromArray(geometry.userData.faceNormals,index*3);
      else base.fromBufferAttribute(node.geometry.attributes[name], sourceIndex);
      direction.copy(base);
      for (let target = 0; target < (node.morphTargetInfluences?.length || 0); target++) {
        const source = node.geometry.morphAttributes[name]?.[target], weight = node.morphTargetInfluences[target];
        if (!source || !weight) continue;
        morph.fromBufferAttribute(source, sourceIndex);
        if (!node.geometry.morphTargetsRelative) morph.sub(base);
        direction.addScaledVector(morph, weight);
      }
      if (node.isSkinnedMesh) {
        // Skin directions with w=0: subtract the transformed origin so bone
        // translations cannot tilt normals. Preserve smoothing across UV seams.
        node.applyBoneTransform(sourceIndex, direction);
        node.applyBoneTransform(sourceIndex, origin.set(0, 0, 0));
        direction.sub(origin);
      }
      direction.normalize();
      attribute.setXYZ(index, direction.x, direction.y, direction.z);
    }
  }
  geometry.morphAttributes = {};
  geometry.deleteAttribute("skinIndex"); geometry.deleteAttribute("skinWeight");
  if (!geometry.attributes.normal) geometry.computeVertexNormals();
  for (const name of ["position", "normal", "tangent"]) if (geometry.attributes[name]) geometry.attributes[name].needsUpdate = true;
  geometry.computeBoundingBox(); geometry.computeBoundingSphere();
  return geometry;
}

export function avatarMeshSources({ RBXRenderer, renderer }) {
  const rig = new Set(renderer.currentRig.GetDescendants()), seen = new Set(), sources = [];
  RBXRenderer.firstScene.scene.updateMatrixWorld(true);
  for (const [instance, desc] of RBXRenderer.firstScene.renderDescs) {
    if (!rig.has(instance)) continue;
    for (const result of desc.results || []) result.traverse(node => {
      if (!node.isMesh || !node.visible || seen.has(node)) return;
      seen.add(node);
      const materials = Array.isArray(node.material) ? node.material : [node.material];
      if (materials.every(material => !material.visible || material.opacity === 0)) return;
      let part = instance;
      while (part && !part.HasProperty?.("CFrame")) part = part.parent;
      sources.push({ node, partName: part ? String(part.PropOrDefault("Name", "")) : "", cleanFace: part?.PropOrDefault('Name','') === 'Head' && hasHiddenDefaultFace(part) });
    });
  }
  return sources;
}

// Both frozen Director models and live Avatar/Animation meshes use the same GLB
// material conversion. Update only geometry/transforms; never repaint clothing.
export function bindLiveAvatarModel(object, sources) {
  const bindings = [];
  object.traverse(target => {
    const index = target.userData.avatarMeshIndex;
    if (!Number.isInteger(index)) return;
    const source = sources[index]?.node;
    if (!source) throw new Error("Avatar live geometry does not match its exported model");
    const meshes = [];
    target.traverse(node => { if (node.isMesh) meshes.push(node); });
    if(sources[index].cleanFace){
      const shell=defaultHeadShell(source.geometry);
      for(const mesh of meshes){mesh.geometry.userData.faceSourceIndices=shell.userData.faceSourceIndices;mesh.geometry.userData.faceNormals=shell.userData.faceNormals;}
      shell.dispose();
    }
    bindings.push({ target, source, meshes });
  });
  if (bindings.length !== sources.length) throw new Error("Avatar live model is missing mesh bindings");
  return () => {
    for (const { target, source, meshes } of bindings) {
      source.updateWorldMatrix(true, false);
      target.matrix.copy(source.matrixWorld);
      target.matrix.decompose(target.position, target.quaternion, target.scale);
      // ponytail: CPU skin baking preserves the proven normals/clothing path;
      // retain GPU skeletons if profiling shows this limits live playback.
      if (source.isSkinnedMesh || source.morphTargetInfluences?.length) {
        for (const mesh of meshes) bakeAvatarGeometry(source, mesh.geometry);
      }
    }
    object.updateWorldMatrix(true, true);
  };
}

export async function exportAvatarStageModel({ RBXRenderer, renderer }) {
  const root = new THREE.Group();
  root.name = "Avatar";
  const textures = new Map(), materials = new Map();
  const materialFor = (source) => {
    if (materials.has(source)) return materials.get(source);
    // glTF has no Phong material. GLTFExporter only serializes metallic/roughness
    // when it sees a real Standard material; unsupported materials otherwise fall
    // back to glTF loader defaults (.5/.5). Keep authored Standard/Physical PBR
    // materials on their own cloned type and adapt only Phong materials.
    const material = cloneExportMaterial(source);
    materials.set(source, material);
    for (const [key, texture] of Object.entries(source)) {
      if (!texture?.isTexture || !texture.isRenderTargetTexture) continue;
      if (!textures.has(texture)) {
        const copy = texture.clone();
        copy.source = new THREE.Source(textureCanvas(texture, RBXRenderer.renderer));
        copy.isRenderTargetTexture = false;
        textures.set(texture, copy);
      }
      material[key] = textures.get(texture);
    }
    return material;
  };
  try {
    for (const [index, { node, partName, cleanFace }] of avatarMeshSources({ RBXRenderer, renderer }).entries()) {
        const sourceMaterials = Array.isArray(node.material) ? node.material : [node.material];
        const geometry = bakeAvatarGeometry(node, cleanFace ? defaultHeadShell(node.geometry) : undefined);
        const material = sourceMaterials.map(materialFor);
        const mesh = new THREE.Mesh(geometry, Array.isArray(node.material) ? material : material[0]);
        mesh.name = node.name;
        mesh.userData.avatarPartName = partName;
        mesh.userData.avatarMeshIndex = index;
        mesh.applyMatrix4(node.matrixWorld);
        root.add(mesh);
    }
    if (!root.children.length) throw new Error("Avatar exported no visible geometry");
    return await new GLTFExporter().parseAsync(root, { binary: true, onlyVisible: true });
  } finally {
    root.traverse((node) => node.geometry?.dispose());
    materials.forEach((material) => material.dispose());
    textures.forEach((texture) => texture.dispose());
  }
}
