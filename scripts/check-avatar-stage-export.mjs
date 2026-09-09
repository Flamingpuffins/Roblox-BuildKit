import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import puppeteer from "puppeteer";

const base = process.env.BUILDKIT_VIEWER_URL || "http://127.0.0.1:8642/";
const browser = await puppeteer.launch({ headless: true, args: ["--no-sandbox", "--use-angle=swiftshader"] });
try {
  const page = await browser.newPage();
  page.on("pageerror", (error) => console.error(error.message));
  await page.goto(new URL("avatar.html?capture=1", base).href, { waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => window.__buildkitAvatarReady && window.__buildkitAvatarExportModel, { timeout: 120000 });
  const result = await page.evaluate(async () => {
    const { RBXRenderer } = await import("./avatar/vendor/renderer.js");
    const THREE = await import("three");
    const { GLTFLoader } = await import("three/addons/loaders/GLTFLoader.js");
    const { cloneExportMaterial, bakeAvatarGeometry } = await import("./avatar-stage-export.js");
    const check = (condition, message) => { if (!condition) throw new Error(message); };
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.Float32BufferAttribute([0,0,0,1,0,0,0,1,0],3));
    geometry.setAttribute("normal", new THREE.Float32BufferAttribute([0,1,0,0,1,0,0,1,0],3));
    geometry.setAttribute("tangent", new THREE.Float32BufferAttribute([1,0,0,-1,1,0,0,-1,1,0,0,-1],4));
    geometry.setAttribute("skinIndex", new THREE.Uint16BufferAttribute([0,0,0,0,0,0,0,0,0,0,0,0],4));
    geometry.setAttribute("skinWeight", new THREE.Float32BufferAttribute([1,0,0,0,1,0,0,0,1,0,0,0],4));
    const skinned = new THREE.SkinnedMesh(geometry, new THREE.MeshStandardMaterial()), bone = new THREE.Bone();
    skinned.add(bone); skinned.bind(new THREE.Skeleton([bone]));
    bone.position.set(5,7,9); bone.rotation.z = Math.PI/2; skinned.updateMatrixWorld(true);
    const baked = bakeAvatarGeometry(skinned);
    check(new THREE.Vector3().fromBufferAttribute(baked.attributes.normal,0).distanceTo(new THREE.Vector3(-1,0,0))<1e-6,"posed normal must rotate without bone translation or face-normal recomputation");
    check(new THREE.Vector3().fromBufferAttribute(baked.attributes.tangent,0).distanceTo(new THREE.Vector3(0,1,0))<1e-6 && baked.attributes.tangent.getW(0)===-1,"posed tangent and handedness must survive");
    check(new THREE.Vector3().fromBufferAttribute(baked.attributes.position,0).distanceTo(new THREE.Vector3(5,7,9))<1e-6,"posed vertices must retain bone translation");
    check(geometry.attributes.normal.getY(0)===1&&!baked.attributes.skinWeight,"baking must not mutate the source or retain skin attributes");
    for(const relative of [false,true]) {
      const morphGeometry=geometry.clone(); morphGeometry.morphTargetsRelative=relative;
      morphGeometry.morphAttributes.normal=[new THREE.Float32BufferAttribute(relative?[1,-1,0,1,-1,0,1,-1,0]:[1,0,0,1,0,0,1,0,0],3)];
      const mesh=new THREE.Mesh(morphGeometry,skinned.material); mesh.morphTargetInfluences=[.5];
      const morphed=bakeAvatarGeometry(mesh);
      check(new THREE.Vector3().fromBufferAttribute(morphed.attributes.normal,0).distanceTo(new THREE.Vector3(1,1,0).normalize())<1e-6,"relative and absolute morph normals must blend correctly");
      morphed.dispose();morphGeometry.dispose();
    }
    baked.dispose();geometry.dispose();skinned.material.dispose();
    const pbrSource = new THREE.MeshStandardMaterial({ color: 0x6a7b8c, metalness: .73, roughness: .27, transparent: true, opacity: .61 });
    pbrSource.normalMap = new THREE.Texture();
    pbrSource.normalScale.set(.35, .65);
    const pbrClone = cloneExportMaterial(pbrSource);
    check(pbrClone !== pbrSource && pbrClone.isMeshStandardMaterial && pbrClone.metalness === .73 && pbrClone.roughness === .27 && pbrClone.normalMap === pbrSource.normalMap && pbrClone.normalScale.x === .35 && pbrClone.normalScale.y === .65 && pbrClone.opacity === .61, "authored Standard PBR properties must survive export cloning");
    const physicalSource = new THREE.MeshPhysicalMaterial({ metalness: .81, roughness: .19, transmission: .44, clearcoat: .37 });
    const physicalClone = cloneExportMaterial(physicalSource);
    check(physicalClone !== physicalSource && physicalClone.isMeshPhysicalMaterial && physicalClone.metalness === .81 && physicalClone.roughness === .19 && physicalClone.transmission === .44 && physicalClone.clearcoat === .37, "authored Physical PBR factors must survive export cloning");
    const phongFallback = cloneExportMaterial(new THREE.MeshPhongMaterial({ color: 0x8f6a55 }));
    check(phongFallback.isMeshStandardMaterial && !phongFallback.isMeshPhongMaterial && phongFallback.metalness === 0 && phongFallback.roughness === 1, "Phong fallback must be a real matte Standard material");
    pbrSource.dispose(); pbrClone.dispose(); physicalSource.dispose(); physicalClone.dispose(); phongFallback.dispose();
    const scene = RBXRenderer.firstScene;
    const info = [...scene.renderDescs].slice(0, 8).map(([instance, desc]) => ({ name: instance.Name, props: Object.keys(desc), results: desc.results?.map((node) => ({ name: node.name, type: node.type, image: node.material?.map?.image && Object.keys(node.material.map.image), texture: node.material?.map?.isRenderTargetTexture })) }));
    try {
      const data = await window.__buildkitAvatarExportModel({});
      const sourceHead = [...scene.renderDescs].find(([instance]) => instance.PropOrDefault?.("Name", "") === "Head")?.[1];
      const sourceMesh = sourceHead?.results?.[0];
      const sourceMaterial = sourceMesh?.material;
      const sourceTexture = sourceMaterial?.map;
      check(sourceMesh && sourceMaterial?.type === "MeshPhongMaterial" && sourceTexture?.renderTarget, "source Head must remain the live RoAvatar Phong material");
      const sourcePixels = new Uint8Array(sourceTexture.image.width * sourceTexture.image.height * 4);
      await RBXRenderer.renderer.readRenderTargetPixelsAsync(sourceTexture.renderTarget, 0, 0, sourceTexture.image.width, sourceTexture.image.height, sourcePixels);
      const gltf = await new GLTFLoader().parseAsync(data.buffer, "");
      let exportedHead;
      gltf.scene.traverse((node) => { if (node.isMesh && node.userData.avatarPartName === "Head") exportedHead = node; });
      check(exportedHead?.material?.map?.image, "exported GLB must contain a textured Head mesh");
      const image = exportedHead.material.map.image;
      const canvas = document.createElement("canvas"); canvas.width = image.width; canvas.height = image.height;
      const context = canvas.getContext("2d"); context.drawImage(image, 0, 0);
      const exportedPixels = context.getImageData(0, 0, image.width, image.height).data;
      check(sourcePixels.length === exportedPixels.length, "source/export Head texture dimensions differ");
      let identityMse = 0, maxDelta = 0;
      for (let index = 0; index < sourcePixels.length; index++) { const delta = sourcePixels[index] - exportedPixels[index]; identityMse += delta * delta; maxDelta = Math.max(maxDelta, Math.abs(delta)); }
      identityMse /= sourcePixels.length;
      const patch = (pixels, width, x0, y0, x1, y1) => {
        const sum = [0, 0, 0, 0]; let count = 0;
        for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) { const offset = (y * width + x) * 4; for (let channel = 0; channel < 4; channel++) sum[channel] += pixels[offset + channel]; count++; }
        return sum.map(value => value / count);
      };
      const width = sourceTexture.image.width, height = sourceTexture.image.height;
      const sourcePatch = { face: patch(sourcePixels, width, width * .375, height * .375, width * .625, height * .625), skinBackground: patch(sourcePixels, width, 0, 0, width * .25, height * .25) };
      const exportedPatch = { face: patch(exportedPixels, width, width * .375, height * .375, width * .625, height * .625), skinBackground: patch(exportedPixels, width, 0, 0, width * .25, height * .25) };
      const uniformCanvas = document.createElement("canvas"); uniformCanvas.width = width * 2; uniformCanvas.height = height;
      const uniformContext = uniformCanvas.getContext("2d");
      uniformContext.putImageData(new ImageData(new Uint8ClampedArray(sourcePixels), width, height), 0, 0);
      uniformContext.putImageData(new ImageData(new Uint8ClampedArray(exportedPixels), width, height), width, 0);
      const uniformPixels = uniformContext.getImageData(0, 0, uniformCanvas.width, uniformCanvas.height).data;
      let uniformMse = 0;
      for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) for (let channel = 0; channel < 4; channel++) { const left = uniformPixels[(y * uniformCanvas.width + x) * 4 + channel]; const right = uniformPixels[(y * uniformCanvas.width + x + width) * 4 + channel]; uniformMse += (left - right) ** 2; }
      uniformMse /= sourcePixels.length;
      const gltfMaterial = gltf.parser.json.materials?.[gltf.parser.json.meshes?.find(mesh => mesh.primitives?.some(primitive => primitive.material !== undefined && gltf.parser.json.materials[primitive.material]?.pbrMetallicRoughness?.baseColorTexture?.index !== undefined))?.primitives?.[0]?.material];
      check(gltfMaterial?.pbrMetallicRoughness?.metallicFactor === 0, "GLB Head metallic factor must be 0");
      check(gltfMaterial?.pbrMetallicRoughness?.roughnessFactor === 1, "GLB Head roughness factor must be 1");
      check(identityMse === 0, "exported Head map differs from source map");
      check(uniformMse === 0, "uniform unlit source/export Head image pixels differ");
      const sourceImageCanvas = document.createElement("canvas"); sourceImageCanvas.width = width; sourceImageCanvas.height = height;
      sourceImageCanvas.getContext("2d").putImageData(new ImageData(new Uint8ClampedArray(sourcePixels), width, height), 0, 0);
      return { bytes: data.buffer.byteLength, rootCFrame: data.rootCFrame || data.rootCFrame12, joints: data.joints?.length, info, sourceMaterial: { type: sourceMaterial.type, isMeshPhongMaterial: sourceMaterial.isMeshPhongMaterial, specular: sourceMaterial.specular?.toArray?.(), shininess: sourceMaterial.shininess }, gltfMaterial, identityMse, maxDelta, uniformMse, sourcePatch, exportedPatch, uniformImage: { width: uniformCanvas.width, height: uniformCanvas.height }, sourceHeadMap: sourceImageCanvas.toDataURL("image/png") };
    } catch (error) { return { error: error.stack, info }; }
  });
  console.log(JSON.stringify({ ...result, sourceHeadMap: "output/playwright/head-map-source.png" }));
  assert.equal(result.error, undefined);
  assert.ok(result.bytes > 10000);
  assert.equal(result.rootCFrame.length, 12);
  assert.equal(result.joints, 15);
  assert.equal(result.sourceMaterial.type, "MeshPhongMaterial");
  assert.equal(result.identityMse, 0);
  assert.equal(result.uniformMse, 0);
  await mkdir(new URL("../output/playwright/", import.meta.url), { recursive: true });
  await writeFile(new URL("../output/playwright/head-map-source.png", import.meta.url), Buffer.from(result.sourceHeadMap.split(",")[1], "base64"));
} finally { await browser.close(); }
