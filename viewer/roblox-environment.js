import * as THREE from 'three';
import { loadAssetTexture, textureOwner, localStudioTexturesOnly } from './material-textures.js';

const number = (value, fallback, min, max) => Number.isFinite(value) ? Math.max(min, Math.min(max, value)) : fallback;
const vector = (value, fallback) => Array.isArray(value) && value.length === 3 && value.every(Number.isFinite) ? value : fallback;
const capturedColor = (value, fallback, mirror) => {
  const rgb=vector(value,fallback).map(n=>Math.max(0,Math.min(255,n))/255);
  return new THREE.Color().setRGB(...(mirror?rgb.map(n=>n*n):rgb),mirror?THREE.LinearSRGBColorSpace:THREE.SRGBColorSpace);
};
// Per-channel response calibrated on neutral native panels, checked on unseen
// paints/ambient channels. Not an exact reconstruction of Roblox's coefficients.
// Return linear sRGB because Three applies its output transfer after tone mapping.
THREE.ShaderChunk.tonemapping_pars_fragment=THREE.ShaderChunk.tonemapping_pars_fragment.replace(
  'vec3 CustomToneMapping( vec3 color ) { return color; }',
  `vec3 CustomToneMapping(vec3 color) {
    vec3 x=clamp(color*toneMappingExposure,0.0,4.0);
    vec3 encoded=clamp((x*(0.99705*x+1.32602))/(x*(x+1.25439)+0.38875),0.0,1.0);
    return mix(encoded/12.92,pow((encoded+0.055)/1.055,vec3(2.4)),step(vec3(0.04045),encoded));
  }`);
// Mirror's ambient cube reuses LightProbe's per-scene uniform upload, not its SH basis.
// Ordinary materials/probes keep Three's spherical-harmonic evaluation unchanged.
THREE.ShaderChunk.lights_pars_begin=THREE.ShaderChunk.lights_pars_begin.replace(
  'vec3 irradiance = shGetIrradianceAt( worldNormal, lightProbe );',
  `#ifdef BUILDKIT_DIFFUSE_CUBE
    vec3 w=worldNormal*worldNormal;
    vec3 irradiance=mix(lightProbe[1],lightProbe[0],step(0.0,worldNormal.x))*w.x
      +mix(lightProbe[3],lightProbe[2],step(0.0,worldNormal.y))*w.y
      +mix(lightProbe[5],lightProbe[4],step(0.0,worldNormal.z))*w.z;
    vec3 skyDirection=normalize(lightProbe[6]);
    #if BUILDKIT_DIFFUSE_CUBE == 1
      irradiance+=lightProbe[7]*dot(max(sign(worldNormal)*skyDirection,vec3(0.0)),w);
    #else
      irradiance+=lightProbe[7]*max(dot(worldNormal,skyDirection),0.0);
    #endif
  #else
    vec3 irradiance = shGetIrradianceAt( worldNormal, lightProbe );
  #endif`);
export function skyTextureUrls(faces) {
  if (!Array.isArray(faces) || faces.length !== 6) throw Error('Sky needs six faces');
  return faces.map(face => {
    const text = String(face), builtin = /^rbxasset:\/\/textures\/sky\/sky512_(rt|lf|up|dn|bk|ft)\.tex$/i.exec(text);
    if(text==='rbxasset://sky/moon.jpg')return '/react/content/Moon';
    if(text==='rbxasset://sky/sun.jpg')return '/react/content/Sun';
    if (builtin) return `/react/content/Sky${builtin[1].toLowerCase()}`;
    const id = /^(?:rbxassetid:\/\/|\/asset\/)?([1-9]\d{0,15})$/.exec(text)?.[1] || /^https?:\/\/(?:www\.)?roblox\.com\/asset\/?\?id=([1-9]\d{0,15})$/.exec(text)?.[1];
    if (!id || !Number.isSafeInteger(Number(id))) throw Error('Unsupported sky face; only Roblox assets and installed default sky textures are supported');
    if(localStudioTexturesOnly)throw Error('Custom sky texture is not resolved in the installed Studio assets; downloads are disabled');
    return `/asset/${id}`;
  });
}

export function createRobloxEnvironment(view) {
  const { scene, renderer, lights } = view, local = new THREE.Group(); local.name = 'Roblox lights'; scene.add(local);
  const original = { background:scene.background, environment:scene.environment, exposure:renderer.toneMappingExposure, toneMapping:renderer.toneMapping,
    sun:lights.sun.clone(), hemisphere:lights.hemisphere.clone(), fill:lights.fill.intensity, rim:lights.rim?.intensity, fog:scene.fog, shadowEnabled:renderer.shadowMap.enabled, shadowType:renderer.shadowMap.type, backgroundIntensity:scene.backgroundIntensity, environmentIntensity:scene.environmentIntensity, backgroundRotation:scene.backgroundRotation.clone(), environmentRotation:scene.environmentRotation.clone() };
  let revision = 0, key, texture, pending = Promise.resolve([]), dead = false;
  const lightDirection = new THREE.Vector3();
  const fitSun = bounds => {
    const center = bounds && !bounds.isEmpty() ? bounds.getCenter(new THREE.Vector3()) : new THREE.Vector3();
    const span = bounds && !bounds.isEmpty() ? Math.min(2048, Math.max(24, bounds.getSize(new THREE.Vector3()).length() / 2)) : 100;
    lights.sun.target.position.copy(center);
    lights.sun.position.copy(center).addScaledVector(lightDirection, span * 2);
    Object.assign(lights.sun.shadow.camera, { left:-span, right:span, top:span, bottom:-span, near:.1, far:span*4 }); lights.sun.shadow.camera.updateProjectionMatrix();
  };
  const clear = () => {
    local.traverse(node => { if(node.isLight)node.dispose?.();node.geometry?.dispose();node.material?.dispose(); }); local.clear();
    texture?.dispose(); texture = null; scene.environment = original.environment;
  };
  return {
    apply(data, bounds, { mirror = false } = {}) {
      const color=(value,fallback)=>capturedColor(value,fallback,mirror);
      const nextKey = JSON.stringify([data, mirror]);
      // Moving parts only refits the shadow camera; keep sky textures/lights alive.
      if (nextKey === key) { if (data?.version === 1) fitSun(bounds); return pending; }
      key = nextKey; const current = ++revision; clear();
      scene.backgroundIntensity = original.backgroundIntensity;
      scene.userData.mirrorLighting = mirror && data?.version === 1;
      const warnings = [...(Array.isArray(data?.warnings) ? data.warnings.filter(v => typeof v === 'string').slice(0,32) : [])];
      if(localStudioTexturesOnly)warnings.push('Studio cache textures; metadata lookup only, no texture downloads. Unresolved maps use plain color; unknown material versions assume 2022');
      if (!data || data.version !== 1) {
        scene.background = original.background; scene.fog = original.fog; lights.sun.copy(original.sun); lights.hemisphere.copy(original.hemisphere); lights.fill.intensity = original.fill;
        if (lights.rim) lights.rim.intensity = original.rim;
        renderer.shadowMap.enabled = original.shadowEnabled; renderer.shadowMap.type = original.shadowType;
        scene.environmentIntensity = original.environmentIntensity; scene.backgroundRotation.copy(original.backgroundRotation); scene.environmentRotation.copy(original.environmentRotation);
        renderer.toneMappingExposure = original.exposure; renderer.toneMapping = original.toneMapping;
        pending = Promise.all([view.setBloom({ strength:0 }), view.setColorCorrection(null)]).then(() => ['Snapshot has no captured Roblox lighting']); return pending;
      }
      lights.fill.intensity = 0; if (lights.rim) lights.rim.intensity = 0;
      lights.hemisphere.color.copy(color(data.outdoorAmbient, [127,127,127])); lights.hemisphere.groundColor.copy(color(data.ambient, [0,0,0]));
      if (data.globalShadows === false) lights.hemisphere.color.copy(lights.hemisphere.groundColor);
      const sun = vector(data.sunDirection,[0,1,0]), moon = vector(data.moonDirection,[0,1,0]);
      // Native panel captures retain a weak sun-facing light below the visible horizon.
      // ponytail: fitted twilight handover, not native sky scattering; one shadowed source.
      const useSun = sun[1] >= (mirror ? -.32 : 0), direction = useSun ? sun : moon;
      // ponytail: bounded twilight/radiance curve, not Roblox's proprietary sky/GI.
      // Sun direction already incorporates ClockTime and geographic latitude.
      const daylight = THREE.MathUtils.smoothstep(sun[1], -.04, .12);
      const skyRadiance = mirror ? .04 + .96 * daylight : 1;
      // Ambient is a color-valued floor; Three's diffuse BRDF divides irradiance by PI.
      // EnvironmentDiffuseScale must not multiply that floor a second time.
      lights.hemisphere.intensity = mirror ? Math.PI : 1 + number(data.diffuseScale,0,0,1);
      lights.sun.color.set(0xffffff); lights.sun.intensity = number(data.brightness,2,0,10) * (sun[1] >= 0 ? 1 : .25);
      if(mirror){
        const solar=THREE.MathUtils.smoothstep(sun[1],0,.12),night=THREE.MathUtils.smoothstep(-sun[1],.08,.3);
        const moonArc=Math.atan2(Math.max(0,moon[1]),Math.abs(moon[0]));
        lights.sun.intensity=number(data.brightness,2,0,10)*(useSun ? .028+.008*night+1.572*solar : (.016+.06*moonArc)*THREE.MathUtils.smoothstep(moon[1],0,.05));
        // Neutral-panel response: warm twilight, neutral deep-night moon, no blue gain.
        const warmth=useSun ? (1-solar)*(1-night) : 0;
        lights.sun.color.setRGB(1,1-.38*warmth,1-.38*warmth);
      }
      lightDirection.fromArray(direction).normalize(); fitSun(bounds); scene.add(lights.sun.target);
      const diffuse = mirror ? number(data.diffuseScale,0,0,1)*number(data.brightness,2,0,10) : 0;
      if(diffuse>0){
        // ponytail: one six-face probe per Mirror scene; no spatial GI or custom-sky capture.
        const sky=new THREE.LightProbe(undefined,Math.PI*diffuse/2);sky.name='Roblox diffuse sky';local.add(sky);
        const solar=THREE.MathUtils.smoothstep(sun[1],0,.12),night=THREE.MathUtils.smoothstep(-sun[1],.08,.3);
        const dir=new THREE.Vector3(...direction).normalize().toArray();
        sky.sh.coefficients[6].fromArray(dir);
        sky.sh.coefficients[7].set(...(useSun?[.224,.234,.235]:[.170,.172,.177])).multiplyScalar((1-solar)*(useSun?1-.07*night:1));
        for(let face=0;face<6;face++){
          const top=face===2,bottom=face===3;
          const base=top?[.0016,.0033,.0066]:bottom?[.022,.011,.018]:useSun?[.0167,.0116,.0291]:[.0082,.0099,.0167];
          const day=top?[.057,.195,.586]:bottom?[.488,.604,.661]:[.272,.400,.623];
          sky.sh.coefficients[face].set(...base.map((v,i)=>v+(day[i]-v)*solar));
        }
      }
      renderer.toneMapping = mirror ? THREE.CustomToneMapping : THREE.ACESFilmicToneMapping; renderer.toneMappingExposure = 2 ** number(data.exposure,0,-5,5);
      renderer.shadowMap.enabled = data.globalShadows !== false; renderer.shadowMap.type = mirror ? THREE.PCFShadowMap : THREE.PCFSoftShadowMap;
      // PCFSoft ignores radius. PCF permits captured softness without a blur pass.
      lights.sun.shadow.radius = mirror ? .5 + 4 * number(data.shadowSoftness,.2,0,1) : original.sun.shadow.radius;
      lights.sun.castShadow = renderer.shadowMap.enabled; lights.sun.shadow.mapSize.set(2048,2048);
      lights.sun.shadow.normalBias = .03;
      scene.background = color(data.fogColor,[140,170,200]); scene.environmentIntensity = number(data.specularScale,0,0,1) * skyRadiance;
      if(mirror){scene.background.multiplyScalar(skyRadiance);scene.backgroundIntensity=skyRadiance;}
      const fogStart = number(data.fogStart,0,0,100000), fogEnd = number(data.fogEnd,100000,0,100000);
      scene.fog = fogEnd > fogStart ? new THREE.Fog(color(data.fogColor,[140,170,200]),fogStart,fogEnd) : null;
      // ponytail: density/haze use distance fog, not Roblox's atmospheric scattering.
      if (data.atmosphere) scene.fog = new THREE.FogExp2(color(data.atmosphere.color,[190,200,210]), number(data.atmosphere.density,0,0,1)*.004 + number(data.atmosphere.haze,0,0,10)*.0002);
      if(mirror && data.atmosphere)scene.fog.color.multiplyScalar(skyRadiance);
      if(mirror && data.atmosphere && daylight<1){
        // ponytail: bounded dusk gradient, not native atmospheric scattering.
        const horizon=new THREE.Color(.044,.025,.063),zenith=new THREE.Color(.005,.007,.026);
        const material=new THREE.ShaderMaterial({side:THREE.BackSide,transparent:true,depthWrite:false,fog:false,
          uniforms:{horizon:{value:horizon},zenith:{value:zenith},opacity:{value:(1-daylight)*.95},falloff:{value:7+4*number(data.atmosphere.offset,.25,-.4,1)}},
          vertexShader:'varying vec3 direction;void main(){direction=position;gl_Position=projectionMatrix*vec4(mat3(viewMatrix)*position,1.0);gl_Position.z=gl_Position.w;}',
          fragmentShader:`uniform vec3 horizon,zenith;uniform float opacity,falloff;varying vec3 direction;void main(){float t=pow(1.0-clamp(normalize(direction).y,0.0,1.0),falloff);gl_FragColor=vec4(mix(zenith,horizon,t),opacity);
            #include <tonemapping_fragment>
            #include <colorspace_fragment>
          }`,
        });
        const sky=new THREE.Mesh(new THREE.BoxGeometry(2,2,2),material);sky.name='Roblox dusk sky';sky.frustumCulled=false;sky.renderOrder=-2000;sky.raycast=()=>{};local.add(sky);
      }
      const celestial=[];
      if(mirror && data.celestialBodiesShown===true)for(const [name,direction] of [['moon',moon],['sun',sun]]){
        const body=data[name],size=number(body?.angularSize,0,0,60);
        if(!size||!body?.texture)continue;
        celestial.push((async()=>{try{
          let url;
          try { url=skyTextureUrls(Array(6).fill(body.texture))[0]; }
          catch(error) {
            if(!localStudioTexturesOnly)throw error;
            warnings.push(`${name}: custom texture unresolved locally; using installed default disc`);
            url=`/react/content/${name==='moon'?'Moon':'Sun'}`;
          }
          const id=url.startsWith('/asset/')?Number(url.slice(7)):url.split('/').pop();
          const base=await loadAssetTexture(id);if(current!==revision||dead)return;
          if(!base)throw Error('texture unavailable');
          const material=new THREE.ShaderMaterial({transparent:true,blending:THREE.AdditiveBlending,depthWrite:false,fog:false,
            uniforms:{direction:{value:new THREE.Vector3(...direction).normalize()},radius:{value:Math.tan(size*Math.PI/360)},map:{value:null},tint:{value:new THREE.Color(...(name==='moon'?[.82,.80,1]:[1,1,1]))}},
            vertexShader:'uniform vec3 direction;uniform float radius;varying vec2 texcoord;varying float height;void main(){texcoord=uv;vec3 p=mat3(viewMatrix)*direction+vec3(position.xy*radius,0.0);height=(p*mat3(viewMatrix)).y;gl_Position=projectionMatrix*vec4(p,1.0);gl_Position.z=gl_Position.w;}',
            fragmentShader:`uniform sampler2D map;uniform vec3 tint;varying vec2 texcoord;varying float height;void main(){gl_FragColor=texture2D(map,texcoord);gl_FragColor.rgb*=tint;
              #include <tonemapping_fragment>
              #include <colorspace_fragment>
            }`,
          });
          const owned=textureOwner(material)(base);owned.colorSpace=THREE.SRGBColorSpace;owned.needsUpdate=true;material.uniforms.map.value=owned;
          const disc=new THREE.Mesh(new THREE.PlaneGeometry(2,2),material);disc.name=`Roblox ${name}`;disc.frustumCulled=false;disc.renderOrder=-900;disc.raycast=()=>{};local.add(disc);
        }catch(error){if(current===revision)warnings.push(`${name} unavailable: ${error.message}`);}})());
      }
      const starCount=Math.floor(number(data.starCount,0,0,10000));
      if(mirror && data.celestialBodiesShown===true && starCount && daylight<1) {
        // ponytail: seeded full-sphere scatter, not Roblox's exact constellation.
        const positions=new Float32Array(starCount*3),brightness=new Float32Array(starCount);
        let seed=0x51a7;
        const random=()=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed/4294967296;};
        for(let i=0;i<starCount;i++){
          const y=random()*2-1, radius=Math.sqrt(1-y*y), angle=random()*Math.PI*2;
          positions.set([Math.cos(angle)*radius,y,Math.sin(angle)*radius],i*3);
          brightness[i]=.4+.6*random()**3;
        }
        const geometry=new THREE.BufferGeometry().setAttribute('position',new THREE.BufferAttribute(positions,3)).setAttribute('brightness',new THREE.BufferAttribute(brightness,1));
        const material=new THREE.ShaderMaterial({
          uniforms:{opacity:{value:(1-daylight)*.1}},transparent:true,depthWrite:false,fog:false,toneMapped:false,
          vertexShader:'attribute float brightness;varying float height,intensity; void main(){height=position.y;intensity=brightness;gl_Position=projectionMatrix*vec4(mat3(viewMatrix)*position,1.0);gl_Position.z=gl_Position.w;gl_PointSize=1.0;}',
          fragmentShader:'uniform float opacity; varying float height,intensity; void main(){if(height<=0.0)discard;gl_FragColor=vec4(.3,.5,1.0,opacity*intensity*smoothstep(0.0,0.12,height));}',
        });
        const stars=new THREE.Points(geometry,material);stars.name='Roblox stars';stars.frustumCulled=false;stars.renderOrder=-1000;stars.raycast=()=>{};local.add(stars);
        if(data.starCount>10000)warnings.push('Star preview limited to 10,000 points');
      }
      let shadows = 0;
      for (const entry of (Array.isArray(data.lights) ? data.lights : []).slice(0,32)) {
        if (!['PointLight','SpotLight','SurfaceLight'].includes(entry?.kind)) continue;
        const point = entry.kind === 'PointLight';
        const light = point ? new THREE.PointLight() : new THREE.SpotLight();
        light.color.copy(color(entry.color,[255,255,255])); light.intensity = number(entry.brightness,1,0,100); light.distance = number(entry.range,16,.01,120); light.decay = 0;
        // Bounded preview calibration: Lambert conversion plus native lamp-response gain.
        if(mirror)light.intensity*=2*Math.PI;
        light.position.fromArray(vector(entry.position,[0,0,0]));
        if (!point) {
          light.angle = THREE.MathUtils.degToRad(number(entry.angle,90,1,179) / 2); light.penumbra = .15;
          light.target.position.copy(light.position).add(new THREE.Vector3(...vector(entry.direction,[0,0,-1])).normalize()); local.add(light.target);
        }
        if (entry.kind === 'SurfaceLight') warnings.push('SurfaceLight is approximated with a cone light');
        light.castShadow = entry.shadows === true && shadows++ < 4; light.shadow.mapSize.set(512,512); light.shadow.normalBias = .03;
        local.add(light);
      }
      if (shadows > 4) warnings.push('Local shadow maps limited to four lights');
      const bloom = data.bloom;
      pending = Promise.all([...celestial,view.setBloom({ strength:number(bloom?.strength,0,0,3), radius:number(bloom?.radius,.35,0,1), threshold:number(bloom?.threshold,.8,0,4) }), view.setColorCorrection(data.colorCorrection), (async () => {
        if (!data.skybox) return;
        try {
          const urls = skyTextureUrls(data.skybox), builtin = urls.every(url => url.startsWith('/react/content/'));
          if (!builtin && urls.some(url => url.startsWith('/react/content/'))) throw Error('Mixed default/custom sky faces are not supported');
          const loader = builtin ? new (await import('three/addons/loaders/DDSLoader.js')).DDSLoader() : new THREE.CubeTextureLoader();
          const loaded = await loader.loadAsync(urls);
          if (current !== revision || dead) { loaded.dispose(); return; }
          if (builtin) { loaded.isCubeTexture = true; loaded.mapping = THREE.CubeReflectionMapping; }
          loaded.colorSpace = THREE.SRGBColorSpace; texture = loaded; scene.background = loaded; scene.environment = loaded;
          const rotation = vector(data.skyOrientation,[0,0,0]).map(THREE.MathUtils.degToRad);
          scene.backgroundRotation.set(...rotation,'YXZ'); scene.environmentRotation.copy(scene.backgroundRotation);
        } catch (error) { if (current === revision) warnings.push(`Skybox unavailable: ${error.message}`); }
      })()]).then(() => [...new Set(warnings)]);
      return pending;
    },
    ready: () => pending,
    dispose() { dead = true; revision++; clear(); scene.remove(local); },
  };
}
