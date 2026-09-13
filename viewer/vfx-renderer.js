import * as THREE from "three";
import { DDSLoader } from "three/addons/loaders/DDSLoader.js";
import { sampleLayerParticles, sampleLayerVisual, layerPoints, VFX_LIMITS, toVfxProject } from "./vfx-model.js";
import { sampleCurve } from "./vfx-curves.js";
const linearColor = rgb => new THREE.Color().setRGB(...rgb.map(v => v / 255), THREE.SRGBColorSpace);

function fallbackTexture(kind) {
  const canvas = document.createElement("canvas"); canvas.width = canvas.height = 128;
  const ctx = canvas.getContext("2d"), gradient = ctx.createRadialGradient(64, 64, 0, 64, 64, 64);
  gradient.addColorStop(0, "white"); gradient.addColorStop(kind.includes("smoke") ? .2 : .08, "rgba(255,255,255,.8)"); gradient.addColorStop(1, "transparent");
  ctx.fillStyle = gradient; ctx.fillRect(0, 0, 128, 128);
  const texture = new THREE.CanvasTexture(canvas); texture.colorSpace = THREE.SRGBColorSpace; return texture;
}
function shapeGeometry(effect) {
  if (effect.shape === "sphere" || effect.shape === "dome") return new THREE.SphereGeometry(.5, 48, 24, 0, Math.PI * 2, 0, effect.shape === "dome" ? Math.PI / 2 : Math.PI);
  if (effect.shape === "box") return new THREE.BoxGeometry(1, 1, 1);
  if (effect.shape === "cylinder") return new THREE.CylinderGeometry(.5, .5, 1, 48);
  const positions = [], uvs = [], indices = [], segments = 96, angle = effect.arc * Math.PI / 180;
  for (let i = 0; i <= segments; i++) {
    const t = i / segments, a = t * angle, width = effect.thickness * (effect.shape === "slash" ? Math.sin(Math.PI * t) : 1);
    for (const r of [.5 - width, .5]) { positions.push(Math.cos(a) * r, Math.sin(a) * r, 0); uvs.push(t, r === .5 ? 1 : 0); }
    if (i < segments) { const n = i * 2; indices.push(n, n + 1, n + 2, n + 1, n + 3, n + 2); }
  }
  const geometry = new THREE.BufferGeometry(); geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3)); geometry.setAttribute("uv", new THREE.Float32BufferAttribute(uvs, 2)); geometry.setIndex(indices); geometry.computeVertexNormals(); return geometry;
}
function particleMesh(capacity) {
  const base = new THREE.PlaneGeometry(1, 1), geometry = new THREE.InstancedBufferGeometry();
  geometry.index = base.index; geometry.attributes.position = base.attributes.position; geometry.attributes.uv = base.attributes.uv;
  for (const [key, size] of [["offset", 3], ["tint", 4], ["sizeAngle", 2]]) geometry.setAttribute(key, new THREE.InstancedBufferAttribute(new Float32Array(capacity * size), size));
  geometry.instanceCount = 0;
  const material = new THREE.ShaderMaterial({ transparent: true, depthWrite: false, uniforms: { map: { value: null }, brightness: { value: 1 } },
    vertexShader: `attribute vec3 offset; attribute vec4 tint; attribute vec2 sizeAngle; varying vec2 vUv; varying vec4 vTint;
      void main(){vUv=uv;vTint=tint;float c=cos(sizeAngle.y),s=sin(sizeAngle.y);vec2 p=mat2(c,s,-s,c)*position.xy*sizeAngle.x;vec4 mv=modelViewMatrix*vec4(offset,1.);mv.xy+=p;gl_Position=projectionMatrix*mv;}`,
    fragmentShader: `uniform sampler2D map;uniform float brightness;varying vec2 vUv;varying vec4 vTint;void main(){vec4 tex=texture2D(map,vUv);gl_FragColor=vec4(tex.rgb*vTint.rgb*brightness,tex.a*vTint.a);if(gl_FragColor.a<.003)discard;
      #include <tonemapping_fragment>
      #include <colorspace_fragment>
    }`,
  });
  const mesh = new THREE.Mesh(geometry, material); mesh.frustumCulled = false; return mesh;
}
function ribbonMesh() {
  const geometry = new THREE.BufferGeometry(), segments = 64;
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(new Float32Array((segments + 1) * 6), 3));
  geometry.setAttribute("color", new THREE.Float32BufferAttribute(new Float32Array((segments + 1) * 8), 4));
  geometry.setAttribute("uv", new THREE.Float32BufferAttribute(new Float32Array((segments + 1) * 4), 2));
  const indices = []; for (let i = 0; i < segments; i++) { const n = i * 2; indices.push(n, n + 1, n + 2, n + 1, n + 3, n + 2); } geometry.setIndex(indices);
  const mesh = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, depthWrite: false, side: THREE.DoubleSide })); mesh.frustumCulled = false; return mesh;
}

// One effect implementation for VFX Studio, animation scrubbing, and other shared viewports.
// Sampling is stateless: seeking backwards never leaves stale particles or trails.
export function createVfxRenderer(view, { parent = view.scene, onWarning = () => {} } = {}) {
  const root = new THREE.Group(); root.name = "BuildKitVFX"; parent.add(root);
  let project, disposed = false, records = [], generation = 0, stats = { particles: 0, clipped: false, layers: 0 };
  const loader = new THREE.TextureLoader();
  function clear() { generation++; for (const r of records) { root.remove(r.object); r.object.geometry?.dispose(); r.object.material?.dispose(); r.texture?.dispose(); r.fallback?.dispose(); } records = []; }
  async function texture(record, key, ticket) {
    if (!key) return;
    try {
      let url = key;
      const builtin = /^rbxasset:\/\/textures\/particles\/(sparkles|smoke|fire)_main\.dds$/.exec(key);
      if (builtin) {
        const response = await fetch(`/vfx/builtin-texture?${new URLSearchParams({ name: builtin[1] })}`), data = await response.json();
        if (!response.ok || !data.ok || !data.data) throw Error("Built-in texture is unavailable");
        url = `data:application/octet-stream;base64,${data.data}`;
      }
      if (/^rbxassetid:\/\/\d+$/.test(key)) {
        const response = await fetch(`/avatar/asset?${new URLSearchParams({ url: `https://assetdelivery.roblox.com/v2/asset?id=${key.slice(13)}` })}`), data = await response.json();
        if (!response.ok || !data.locations?.[0]?.location) throw Error("Roblox texture is unavailable");
        url = `/avatar/asset?${new URLSearchParams({ url: data.locations[0].location })}`;
      }
      if (!builtin && !/^https:\/\/|^\/asset\/|^\/avatar\/asset\?/.test(url)) throw Error("Texture must use an asset ID or HTTPS");
      const loaded = await (builtin ? new DDSLoader() : loader).loadAsync(url);
      if (disposed || ticket !== generation) { loaded.dispose(); return; }
      loaded.colorSpace = THREE.SRGBColorSpace; loaded.wrapS = loaded.wrapT = THREE.RepeatWrapping; record.texture = loaded;
      if (record.object.material.uniforms) record.object.material.uniforms.map.value = loaded;
      else { record.object.material.map = loaded; record.object.material.needsUpdate = true; }
      view.invalidate?.(false);
    } catch (error) { if (!disposed && ticket === generation) { record.error = `${record.layer.effect.name}: ${error.message}`; onWarning(`${record.error}; using approximate preview texture`); } }
  }
  function setProject(input) {
    const next = toVfxProject(input); clear(); project = next;
    for (const layer of project.layers) {
      const e = layer.effect;
      let object;
      if (e.kind === "emitter") object = particleMesh(Math.min(VFX_LIMITS.previewParticles, layer.mode === "burst" ? layer.emitCount : Math.ceil(e.rate * e.lifetime[1]) + 1));
      else if (e.kind === "beam" || e.kind === "trail") object = ribbonMesh();
      else if (e.kind === "light") object = new THREE.PointLight(0xffffff, 1, e.lightRange);
      else if (e.kind === "screen") { object = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.ShaderMaterial({ transparent: true, depthTest: false, depthWrite: false, uniforms: { tint: { value: new THREE.Color() }, opacity: { value: 0 }, vignette: { value: e.screenMode === "vignette" ? 1 : 0 } }, vertexShader: "varying vec2 vUv;void main(){vUv=uv;gl_Position=vec4(position.xy,0.,1.);}", fragmentShader: "varying vec2 vUv;uniform vec3 tint;uniform float opacity;uniform float vignette;void main(){float a=mix(1.,smoothstep(.15,.7,length(vUv-.5)),vignette);gl_FragColor=vec4(tint,a*opacity);}" })); object.renderOrder = 1000; object.frustumCulled = false; }
      else object = new THREE.Mesh(shapeGeometry(e), new THREE.MeshBasicMaterial({ transparent: true, depthWrite: false, side: THREE.DoubleSide }));
      const record = { layer, object, fallback: null, texture: null }; root.add(object); records.push(record);
      if (e.kind === "emitter") { record.fallback = fallbackTexture(e.texture); object.material.uniforms.map.value = record.fallback; object.material.uniforms.brightness.value = e.brightness; }
      if (object.material && e.kind !== "screen") object.material.blending = e.lightEmission > .5 ? THREE.AdditiveBlending : THREE.NormalBlending;
      if (["emitter", "beam", "trail", "shape"].includes(e.kind)) record.ready = texture(record, e.texture, generation);
    }
    return api;
  }
  function sample(time, { solo = null, origin = null } = {}) {
    if (!Number.isFinite(time)) throw Error("VFX sample time must be finite");
    stats = { particles: 0, clipped: false, layers: 0 }; if (!project || disposed) return stats;
    if (origin) { root.matrixAutoUpdate = false; root.matrix.copy(origin); } else { root.matrixAutoUpdate = true; root.position.set(0, 0, 0); root.quaternion.identity(); root.scale.setScalar(1); }
    root.updateMatrixWorld(true);
    const cameraLocal = root.worldToLocal(view.camera.getWorldPosition(new THREE.Vector3()));
    for (const record of records) {
      const { layer, object } = record, e = layer.effect, visual = sampleLayerVisual(layer, time);
      object.visible = layer.enabled && (!solo || solo === layer.id);
      if (!object.visible) continue;
      if (e.kind === "emitter") {
        const sampled = sampleLayerParticles(layer, time, project.seed, VFX_LIMITS.previewParticles - stats.particles), attributes = object.geometry.attributes;
        sampled.particles.forEach((p, i) => { attributes.offset.setXYZ(i, ...p.position); const c = linearColor(p.color); attributes.tint.setXYZW(i, c.r, c.g, c.b, p.opacity); attributes.sizeAngle.setXY(i, p.size, p.rotation); });
        for (const key of ["offset", "tint", "sizeAngle"]) attributes[key].needsUpdate = true;
        object.geometry.instanceCount = sampled.particles.length; stats.particles += sampled.particles.length; stats.clipped ||= sampled.clipped; object.visible = sampled.particles.length > 0;
      } else if (e.kind === "beam" || e.kind === "trail") {
        const tail = e.kind === "trail" ? e.lifetime[1] : 0; object.visible = time >= layer.start && time < layer.start + layer.duration + tail;
        if (!object.visible) continue;
        const points = layerPoints(layer, time), a = new THREE.Vector3(...points.a), b = new THREE.Vector3(...points.b), axis = new THREE.Vector3(1, 0, 0).applyEuler(new THREE.Euler(...layer.orientation.map(v => v * Math.PI / 180)));
        const curve = new THREE.CubicBezierCurve3(a, e.control0 ? new THREE.Vector3(...e.control0) : a.clone().addScaledVector(axis, e.curve0), e.control1 ? new THREE.Vector3(...e.control1) : b.clone().addScaledVector(axis, -e.curve1), b), attributes = object.geometry.attributes;
        for (let i = 0; i <= 64; i++) {
          const t = i / 64; let left, right;
          if (e.kind === "beam") {
            const center = curve.getPoint(t), tangent = curve.getTangent(t), side = new THREE.Vector3().crossVectors(tangent, cameraLocal.clone().sub(center)).normalize().multiplyScalar((e.width + (e.width1 - e.width) * t) / 2);
            left = center.clone().sub(side); right = center.clone().add(side);
          } else { const historyTime = time - t * e.lifetime[1], p = layerPoints(layer, historyTime); left = new THREE.Vector3(...p.a); right = new THREE.Vector3(...p.b); const center = left.clone().add(right).multiplyScalar(.5); left.lerp(center, 1 - Math.min(1, e.width)); right.lerp(center, 1 - Math.min(1, e.width)); }
          if(e.kind==='trail' && e.trailSamples) { const center=left.clone().add(right).multiplyScalar(.5),scale=Math.max(0,sampleCurve(e.size,t).value);left.sub(center).multiplyScalar(scale).add(center);right.sub(center).multiplyScalar(scale).add(center); }
          const c = linearColor(sampleCurve(e.colors, t).color), color = [c.r, c.g, c.b]; let opacity = 1 - sampleCurve(e.transparency, t).value;
          if (e.kind === "trail" && (time - t * e.lifetime[1] < layer.start || time - t * e.lifetime[1] > layer.start + layer.duration)) opacity = 0;
          attributes.position.setXYZ(i * 2, ...left.toArray()); attributes.position.setXYZ(i * 2 + 1, ...right.toArray());
          for (let j = 0; j < 2; j++) { attributes.color.setXYZW(i * 2 + j, ...color, opacity); attributes.uv.setXY(i * 2 + j, t * a.distanceTo(b) / e.textureLength - time * e.textureSpeed, j); }
        }
        for (const key of ["position", "color", "uv"]) attributes[key].needsUpdate = true;
      } else {
        object.visible = visual.visible; if (!object.visible) continue;
        const color = linearColor(visual.color);
        if (e.kind === "screen") { object.material.uniforms.tint.value.copy(color); object.material.uniforms.opacity.value = visual.opacity; }
        else { object.position.fromArray(visual.position); object.rotation.set(...visual.rotation);
          if (e.kind === "light") { object.color.copy(color); object.intensity = e.brightness * visual.opacity; }
          else { object.scale.set(...e.dimensions.map(v => Math.max(.00001, v * visual.scale))); object.material.color.copy(color).multiplyScalar(e.brightness); object.material.opacity = visual.opacity; }
        }
      }
      if (object.visible) stats.layers++;
    }
    return stats;
  }
  const api = { root, setProject, sample, async ready() { await Promise.all(records.map(r => r.ready)); const failed = records.filter(r => r.error); if (failed.length) throw Error(failed.map(r => r.error).join("; ")); }, getStats: () => ({ ...stats }), getRecords: () => records, dispose() { if (disposed) return; clear(); root.removeFromParent(); disposed = true; } };
  return api;
}
