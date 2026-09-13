import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";
import { videoOptions } from "./video-options.js";
import { createRobloxEnvironment } from './roblox-environment.js';
import { addTerrain } from './terrain.js';
import { addTerrainStream } from './terrain-stream.js';
import { materialTexturesReady } from './material-textures.js';
export { addTerrain } from './terrain.js';

const invalidators = new Set();
export function invalidateViewports() { invalidators.forEach(invalidate => invalidate()); }

// Director's existing look is the shared character/studio baseline. Tools can
// change light values without owning another renderer or material conversion.
export const STUDIO_LIGHTING = {
  key: { colour: "fff0d0", intensity: 1.8, azimuth: 40, elevation: 55 },
  fill: { colour: "d8e5ff", intensity: .8, azimuth: -45, elevation: 25 },
  rim: { colour: "ffd8b0", intensity: 1.2, azimuth: 160, elevation: 35 },
  ambient: { colour: "fff1df", intensity: .8 },
  background: "121722", backgroundMode: "solid", gradientTop: "1c2740",
  transparent: false, ground: false, grid: false, shadows: true, exposure: 1,
};

export function applyStudioLighting(view, lighting = STUDIO_LIGHTING) {
  for (const [name, light] of Object.entries({ key: view.lights.sun, fill: view.lights.fill, rim: view.lights.rim, ambient: view.lights.hemisphere })) {
    if (!light) continue;
    const data = lighting[name] || STUDIO_LIGHTING[name];
    light.color.set(`#${data.colour}`); light.intensity = data.intensity;
    const azimuth = (data.azimuth || 0) * Math.PI / 180, elevation = (data.elevation || 0) * Math.PI / 180;
    light.position.set(Math.cos(azimuth) * Math.cos(elevation) * 50, Math.sin(elevation) * 50, Math.sin(azimuth) * Math.cos(elevation) * 50);
  }
  view.scene.environmentIntensity = (lighting.ambient || STUDIO_LIGHTING.ambient).intensity * .5;
  view.renderer.toneMappingExposure = lighting.exposure ?? 1;
  view.renderer.shadowMap.enabled = lighting.shadows !== false;
  view.grid.visible = lighting.grid === true;
}

export function disposeObject(root) {
  const resources = new Set();
  root.traverse(node => {
    node.userData.terrainController?.dispose();
    if (node.geometry) resources.add(node.geometry);
    for (const material of [].concat(node.material || [])) {
      resources.add(material);
      for (const value of Object.values(material)) if (value?.isTexture) resources.add(value);
    }
  });
  resources.forEach(resource => resource.dispose());
}

export function createViewport({ container = document.body, canvas, alpha = false, studio = false, orbit = true, animate = true, autoResize = true, renderOnDemand = false, aspect } = {}) {
  const scene = new THREE.Scene(); scene.background = new THREE.Color(studio ? 0x121722 : 0x1b1b1f);
  const hemisphere = new THREE.HemisphereLight(0xa9c9ff, 0x6a6a78, 1.05);
  const sun = new THREE.DirectionalLight(0xfff2dc, 1.15); sun.position.set(40, 80, 30);
  const fill = new THREE.DirectionalLight(0xbcd2ff, .28); fill.position.set(-50, 30, -40);
  const grid = new THREE.GridHelper(200, 40, 0x444455, 0x2a2a30);
  scene.add(hemisphere, sun, fill, grid);
  const camera = new THREE.PerspectiveCamera(60, 1, .1, 5000); camera.position.set(30, 25, 30);
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha });
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.domElement.dataset.renderer = "buildkit";
  container?.append(renderer.domElement);
  const controls = orbit ? new OrbitControls(camera, renderer.domElement) : null;
  if (controls) { controls.target.set(0, 5, 0); controls.mouseButtons.LEFT = null; controls.mouseButtons.RIGHT = THREE.MOUSE.ROTATE; }
  const contextMenu = event => event.preventDefault();
  renderer.domElement.addEventListener("contextmenu", contextMenu);
  const frames = new Set(), resized = new Set(), lights = { hemisphere, sun, fill };
  const terrains = new Set();
  let dirty = true, terrainChunkLoading = false;
  const invalidate = (shadows = true) => { dirty = true; if (shadows) renderer.shadowMap.needsUpdate = true; };
  invalidators.add(invalidate);
  if (renderOnDemand) renderer.shadowMap.autoUpdate = false;
  const cameraChanged = () => invalidate(false);
  controls?.addEventListener('change', cameraChanged);
  const interaction = event => { if (event.type !== 'pointermove' || event.buttons) invalidate(event.type !== 'pointermove'); };
  const interactions = ['pointerdown', 'pointermove', 'pointerup', 'input', 'change', 'keydown', 'keyup', 'click', 'visibilitychange'];
  if (renderOnDemand) interactions.forEach(name => document.addEventListener(name, interaction, true));
  let frame, disposed = false, last = performance.now(), environment, composer, bloomPass, bloomLoad, colorPass, colorLoad, correctionEnabled = false, capturing = false, captureSource = {}, capturedEnvironment;
  const capturePage = new URLSearchParams(location.search).get('capture') === '1';
  const backgroundPaused = () => document.hidden && !capturePage && !capturing;
  const visibilityChanged = () => { last = performance.now(); invalidate(); };
  document.addEventListener('visibilitychange', visibilityChanged);
  const ensureComposer = () => {
    if (!bloomLoad) bloomLoad = Promise.all([import('three/addons/postprocessing/EffectComposer.js'), import('three/addons/postprocessing/RenderPass.js'), import('three/addons/postprocessing/UnrealBloomPass.js'), import('three/addons/postprocessing/OutputPass.js')]).then(([{ EffectComposer }, { RenderPass }, { UnrealBloomPass }, { OutputPass }]) => {
      if (disposed) return;
      composer = new EffectComposer(renderer);
      // Canvas MSAA does not reach offscreen postprocessing buffers. Keep the
      // sample budget small and retain the composer's HDR format and resolution.
      const samples = Math.min(2, renderer.capabilities.maxSamples);
      composer.renderTarget1.samples = samples; composer.renderTarget2.samples = samples;
      composer.addPass(new RenderPass(scene, camera)); bloomPass = new UnrealBloomPass(renderer.getSize(new THREE.Vector2()), 0, .35, .8); bloomPass.enabled = false; composer.addPass(bloomPass);
      // r169's bloom has opaque alpha even where no glow exists. Derive coverage
      // from the glow so transparent item captures retain transparent corners.
      bloomPass.blendMaterial.fragmentShader = bloomPass.blendMaterial.fragmentShader.replace(/}\s*$/, 'gl_FragColor.a=clamp(max(gl_FragColor.r,max(gl_FragColor.g,gl_FragColor.b)),0.0,1.0); }');
      Object.assign(bloomPass.blendMaterial,{blending:THREE.CustomBlending,blendSrc:THREE.OneFactor,blendDst:THREE.OneFactor,blendSrcAlpha:THREE.OneFactor,blendDstAlpha:THREE.OneMinusSrcAlphaFactor});
      const output = new OutputPass();
      // The pinned browser Three r169 OutputPass predates CustomToneMapping support.
      if(!output.material.fragmentShader.includes('CUSTOM_TONE_MAPPING')){
        output.uniforms.bkMirrorTone={get value(){return renderer.toneMapping===THREE.CustomToneMapping;}};
        output.material.fragmentShader='uniform bool bkMirrorTone;\n'+output.material.fragmentShader;
        output.material.fragmentShader=output.material.fragmentShader.replace('// color space','if(bkMirrorTone)gl_FragColor.rgb=CustomToneMapping(gl_FragColor.rgb);\n// color space');
      }
      composer.addPass(output);
    }).catch(error => { bloomLoad = null; throw error; });
    return bloomLoad;
  };
  const view = {
    scene, camera, renderer, controls, lights, grid,
    invalidate,
    addTerrain(parent, data) {
      const create = data?.kind === 'terrain-stream' ? addTerrainStream : addTerrain;
      const root = create(parent, data, { chunkLoading:terrainChunkLoading, focus:controls?.target || camera.position, invalidate, paused:backgroundPaused });
      terrains.add(root); invalidate(); return root;
    },
    updateTerrain(root, data) {
      const controller = root.userData.terrainController;
      controller.setData(data); controller.update(controls?.target || camera.position, terrainChunkLoading ? 2 : Infinity);
      invalidate(); return root;
    },
    setTerrainChunkLoading(enabled) {
      if (typeof enabled !== 'boolean') throw Error('chunkLoading must be boolean');
      terrainChunkLoading = enabled;
      for (const root of terrains) if (!root.userData.terrainController.disposed) root.userData.terrainController.setChunkLoading(enabled, controls?.target || camera.position);
      invalidate();
    },
    terrainStats() { return [...terrains].filter(root => !root.userData.terrainController.disposed).map(root => root.userData.terrainController.stats()); },
    bounds(root) {
      const bounds = new THREE.Box3().setFromObject(root);
      root.traverse(node => { if (node.userData.terrainController) bounds.union(node.userData.terrainController.bounds); });
      return bounds;
    },
    environmentWarnings: [],
    async setEnvironment(data, bounds, options) {
      capturedEnvironment ||= createRobloxEnvironment(view);
      const warnings = await capturedEnvironment.apply(data, bounds, options); view.environmentWarnings = warnings; invalidate(); return warnings;
    },
    async ready() {
      await capturedEnvironment?.ready(); await bloomLoad; await colorLoad;
      for (const root of terrains) if (!root.userData.terrainController.disposed) {
        const controller=root.userData.terrainController;
        if(controller.update(controls?.target || camera.position))invalidate();
        if(controller.stream)await controller.ready();
      }
      await materialTexturesReady();
    },
    onFrame(callback) { frames.add(callback); return () => frames.delete(callback); },
    onResize(callback) { resized.add(callback); return () => resized.delete(callback); },
    setCaptureSource(source) { if (capturing) throw Error("Video capture is running"); captureSource = source; },
    getCaptureDuration() { return captureSource.duration?.() ?? 3; },
    // Sink is awaited one frame at a time: no wall-clock drift or unbounded PNG queue.
    async captureFrames(options = {}, writeFrame) {
      if (disposed) throw Error("Viewport is disposed");
      if (capturing) throw Error("Video capture is already running");
      if (typeof writeFrame !== "function") throw Error("A video frame sink is required");
      const settings = videoOptions(options, view.getCaptureDuration()), source = captureSource;
      const previous = renderer.getSize(new THREE.Vector2()), pixelRatio = renderer.getPixelRatio();
      const cameraState = { position: camera.position.clone(), quaternion: camera.quaternion.clone(), fov: camera.fov, target: controls?.target.clone(), enabled: controls?.enabled };
      const hidden = new Set(), state = source.snapshot?.();
      capturing = true;
      try {
        if (controls) controls.enabled = false;
        renderer.setPixelRatio(1); composer?.setPixelRatio(1);
        view.resize(settings);
        await source.ready?.();
        for (let index = 0; index < settings.frames; index++) {
          if (disposed || options.signal?.aborted) throw Error("Video capture cancelled");
          const time = settings.start + index / settings.fps;
          await (options.renderAt || source.renderAt)?.(time);
          await source.ready?.(); await view.ready();
          if (settings.turntable) {
            const target = cameraState.target || new THREE.Vector3();
            camera.position.copy(cameraState.position).sub(target).applyAxisAngle(new THREE.Vector3(0, 1, 0), index / settings.frames * Math.PI * 2).add(target); camera.lookAt(target);
          }
          // Helpers can be recreated or made visible by a tool's time sampler.
          if (!settings.helpers) scene.traverse(object => {
            if (object.visible && (object === grid || object.userData.captureExclude || /^(BoxHelper|AxesHelper|SkeletonHelper|TransformControlsRoot)$/.test(object.type))) { hidden.add(object); object.visible = false; }
          });
          view.render();
          await writeFrame({ index, time, width: settings.width, height: settings.height, dataUrl: renderer.domElement.toDataURL("image/png") });
        }
        return settings;
      } finally {
        hidden.forEach(object => object.visible = true);
        try { await source.restore?.(state); }
        finally {
          camera.position.copy(cameraState.position); camera.quaternion.copy(cameraState.quaternion); camera.fov = cameraState.fov;
          if (controls) { controls.target.copy(cameraState.target); controls.enabled = cameraState.enabled; }
          if (!disposed) { renderer.setPixelRatio(pixelRatio); composer?.setPixelRatio(pixelRatio); view.resize({ width: previous.x, height: previous.y }); view.render(); }
          capturing = false; last = performance.now();
        }
      }
    },
    async setBloom({ strength = 0, radius = .35, threshold = .8 } = {}) {
      if (![strength, radius, threshold].every(Number.isFinite) || strength < 0 || strength > 3 || radius < 0 || radius > 1 || threshold < 0 || threshold > 4) throw new Error("Invalid viewport bloom");
      if (disposed || (!strength && !composer && !bloomLoad)) return;
      await ensureComposer();
      if (disposed) return;
      bloomPass.strength = strength; bloomPass.radius = radius; bloomPass.threshold = threshold;
      bloomPass.enabled = strength > 0; invalidate(false);
    },
    async setColorCorrection(data) {
      correctionEnabled = Boolean(data);
      if (!data) { if (colorPass) colorPass.enabled = false; invalidate(false); return; }
      if (!colorLoad) colorLoad = Promise.all([ensureComposer(), import('three/addons/postprocessing/ShaderPass.js')]).then(([, { ShaderPass }]) => {
        if (disposed) return;
        colorPass = new ShaderPass({ uniforms:{ tDiffuse:{ value:null }, brightness:{ value:0 }, contrast:{ value:0 }, saturation:{ value:0 }, shadows:{value:0}, highlights:{value:0}, temperature:{value:0}, vibrance:{value:0}, vignette:{value:0}, tint:{ value:new THREE.Vector3(1,1,1) } },
          vertexShader:'varying vec2 vUv; void main(){vUv=uv;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0);}',
          fragmentShader:`uniform sampler2D tDiffuse; uniform float brightness,contrast,saturation,shadows,highlights,temperature,vibrance,vignette; uniform vec3 tint; varying vec2 vUv;
            void main(){
              vec4 c=texture2D(tDiffuse,vUv); float gray=dot(c.rgb,vec3(.2126,.7152,.0722));
              float low=1.0-smoothstep(0.0,.65,gray), high=smoothstep(.35,1.0,gray);
              c.rgb+=vec3(shadows*low*.35+highlights*high*.35);
              c.rgb*=vec3(1.0+temperature*.2,1.0,1.0-temperature*.2);
              gray=dot(c.rgb,vec3(.2126,.7152,.0722));
              float spread=max(c.r,max(c.g,c.b))-min(c.r,min(c.g,c.b));
              c.rgb=mix(vec3(gray),c.rgb,1.0+saturation+vibrance*(1.0-clamp(spread,0.0,1.0)));
              c.rgb=((c.rgb-.5)*(1.0+contrast)+.5+brightness)*tint;
              c.rgb*=1.0-vignette*smoothstep(.18,.72,length(vUv-.5));
              gl_FragColor=vec4(max(c.rgb,vec3(0.0)),c.a);
            }` });
        composer.insertPass(colorPass,composer.passes.length-1);
      }).catch(error => { colorLoad = null; throw error; });
      await colorLoad; if (disposed) return;
      const bounded = value => Number.isFinite(value) ? Math.max(-1,Math.min(1,value)) : 0;
      for (const name of ['brightness','contrast','saturation','shadows','highlights','temperature','vibrance','vignette']) colorPass.uniforms[name].value = bounded(data[name]);
      colorPass.uniforms.tint.value.fromArray(Array.isArray(data.tint) && data.tint.length === 3 ? data.tint.map(value => Number.isFinite(value) ? Math.max(0,Math.min(255,value))/255 : 1) : [1,1,1]);
      colorPass.enabled = correctionEnabled;
      invalidate(false);
    },
    resize({ width, height } = {}) {
      if (disposed) return;
      const box = container?.getBoundingClientRect() || { width: innerWidth, height: innerHeight };
      const ratio = typeof aspect === "function" ? aspect() : aspect;
      const w = Math.max(1, Math.floor(width ?? (ratio ? Math.min(box.width, box.height * ratio) : box.width)));
      const h = Math.max(1, Math.round(height ?? (ratio ? w / ratio : box.height)));
      if (!Number.isFinite(w) || !Number.isFinite(h)) throw new Error("Viewport size must be finite");
      camera.aspect = w / h; camera.updateProjectionMatrix();
      if (renderer.getSize(new THREE.Vector2()).equals(new THREE.Vector2(w,h))) return;
      renderer.setSize(w, h); composer?.setSize(w, h);
      resized.forEach(callback => callback({ width: w, height: h }));
      invalidate(false);
    },
    render({ updateShadows = true } = {}) { if (!disposed) { if (updateShadows) renderer.shadowMap.needsUpdate = true; if (composer && (bloomPass.strength > 0 || correctionEnabled)) composer.render(); else renderer.render(scene, camera); dirty = false; } },
    capture({ width, height } = {}) {
      if (disposed) throw new Error("Viewport is disposed");
      const previous = renderer.getSize(new THREE.Vector2());
      try {
        if (width !== undefined || height !== undefined) view.resize({ width: width ?? previous.x, height: height ?? previous.y });
        view.render();
        return { width: renderer.domElement.width, height: renderer.domElement.height, dataUrl: renderer.domElement.toDataURL("image/png") };
      } finally { view.resize({ width: previous.x, height: previous.y }); }
    },
    dispose() {
      if (disposed) return;
      disposed = true; cancelAnimationFrame(frame); observer?.disconnect();
      frames.clear(); resized.clear(); controls?.dispose();
      controls?.removeEventListener('change', cameraChanged); invalidators.delete(invalidate);
      document.removeEventListener('visibilitychange', visibilityChanged);
      if (renderOnDemand) interactions.forEach(name => document.removeEventListener(name, interaction, true));
      terrains.forEach(root => root.userData.terrainController.dispose()); terrains.clear();
      renderer.domElement.removeEventListener("contextmenu", contextMenu);
      window.removeEventListener("pagehide", onPageHide);
      capturedEnvironment?.dispose(); environment?.dispose(); disposeObject(grid); composer?.passes.forEach(pass => pass.dispose?.()); composer?.dispose(); renderer.dispose(); renderer.domElement.remove();
      // Content belongs to its tool/asset loader; never dispose another viewport's cached meshes here.
    },
  };
  // Canvas-local discovery also works for tools with several independent viewports.
  renderer.domElement.buildkitViewport = view;
  if (studio) {
    lights.rim = new THREE.DirectionalLight(); scene.add(lights.rim);
    hemisphere.groundColor.set(0xb7b7b7);
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    sun.castShadow = true; sun.shadow.mapSize.set(2048, 2048);
    Object.assign(sun.shadow.camera, { left: -24, right: 24, top: 24, bottom: -24, near: .5, far: 120 });
    sun.shadow.camera.updateProjectionMatrix(); sun.shadow.normalBias = .03;
    const room = new RoomEnvironment(), pmrem = new THREE.PMREMGenerator(renderer);
    try { environment = pmrem.fromScene(room, .04); scene.environment = environment.texture; }
    finally { room.dispose(); pmrem.dispose(); }
    applyStudioLighting(view);
  }
  const observer = autoResize && container ? new ResizeObserver(() => { if (!capturing) view.resize(); }) : null;
  observer?.observe(container);
  const onPageHide = event => { if (!event.persisted) view.dispose(); };
  window.addEventListener("pagehide", onPageHide);
  view.resize();
  const tick = now => {
    if (disposed) return;
    if (capturing || backgroundPaused()) { last = now; frame = requestAnimationFrame(tick); return; }
    const elapsed = Math.min(.1, Math.max(0, (now - last) / 1000)); last = now;
    frames.forEach(callback => { if (callback(now, elapsed) === true) invalidate(false); });
    if (controls?.enabled) controls.update();
    for (const root of terrains) {
      const controller = root.userData.terrainController;
      if (controller.disposed) { terrains.delete(root); continue; }
      if (controller.update(controls?.target || camera.position, 2)) invalidate();
    }
    if (!document.hidden && (!renderOnDemand || dirty)) view.render({ updateShadows:false });
    frame = requestAnimationFrame(tick);
  };
  if (animate) frame = requestAnimationFrame(tick);
  return view;
}
