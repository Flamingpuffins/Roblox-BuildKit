import { expect, it, vi } from 'vitest';
import * as THREE from 'three';
// @ts-ignore browser module
import { createRobloxEnvironment, skyTextureUrls } from '../viewer/roblox-environment.js';
// @ts-ignore browser module
import { applyBuiltinTextures } from '../viewer/material-textures.js';
import { readFileSync } from 'node:fs';

it('gives Neon an emissive material, preserving explicit surface emission', () => {
  const part = { shape:'Block', size:[2,2,2], material:'Neon', color:[20,220,120] };
  const source = readFileSync(new URL('../viewer/shared.js',import.meta.url),'utf8');
  const body = source.slice(source.indexOf('function materialForPart('),source.indexOf('function faceSpec('));
  const build = new Function('THREE','ROBLOX_MATERIALS','clampNumber','assetColor','assetNumber','textureOwner','applyMaterialDetail','applyBuiltinTextures','useStudioMaterialTextures',`${body};return materialForPart;`)(THREE,{neon:{roughness:1,metalness:0},rock:{roughness:1,metalness:0}},(v,a,b,f)=>v??f,(v,f)=>v??f,(v,f)=>v??f,()=>()=>{},()=>{},applyBuiltinTextures,false);
  const material=build(part);
  expect(material.emissiveIntensity).toBe(2); expect(material.emissive.g).toBeGreaterThan(0);
  material.dispose();
  const rock=build({...part,material:'Rock',reflectance:.8});
  expect(rock.metalness).toBe(0);expect(rock.userData.reflectance).toBe(.8);
  rock.dispose();
});
it('maps sky faces only to local allowlisted routes', () => {
  expect(skyTextureUrls(Array(6).fill('rbxassetid://123'))).toEqual(Array(6).fill('/asset/123'));
  expect(skyTextureUrls(['rt','lf','up','dn','bk','ft'].map(f=>`rbxasset://textures/sky/sky512_${f}.tex`))).toEqual(['rt','lf','up','dn','bk','ft'].map(f=>`/react/content/Sky${f}`));
  expect(skyTextureUrls(Array(6).fill('rbxasset://sky/moon.jpg'))).toEqual(Array(6).fill('/react/content/Moon'));
  expect(()=>skyTextureUrls(Array(6).fill('https://example.com/private'))).toThrow();
});
it('uses night sky radiance only in Mirror, keeps lamps and painted colors, and restores the original view', async () => {
  const scene = new THREE.Scene(), sun = new THREE.DirectionalLight(), hemisphere = new THREE.HemisphereLight();
  scene.backgroundIntensity = .8;
  const ground = new THREE.Mesh(new THREE.PlaneGeometry(),new THREE.MeshStandardMaterial({color:0x6f7e3e}));scene.add(ground);
  const painted = ground.material.color.clone();
  const view = {scene,renderer:{toneMapping:THREE.NoToneMapping,toneMappingExposure:1,shadowMap:{}},lights:{sun,hemisphere,fill:new THREE.DirectionalLight()},setBloom:vi.fn().mockResolvedValue(undefined),setColorCorrection:vi.fn().mockResolvedValue(undefined)};
  const controller = createRobloxEnvironment(view), texture = new THREE.CubeTexture();
  const loader = vi.spyOn(THREE.CubeTextureLoader.prototype,'loadAsync').mockResolvedValue(texture);
  const moonTexture = new THREE.Texture(), imageLoader=vi.spyOn(THREE.TextureLoader.prototype,'loadAsync').mockResolvedValue(moonTexture);
  const env = {version:1,sunDirection:[-.9,-.072,-.4],moonDirection:[.9,.072,-.4],brightness:2,diffuseScale:1,specularScale:1,skybox:Array(6).fill('123'),celestialBodiesShown:true,starCount:3000,moon:{texture:'rbxassetid://6444320592',angularSize:11},atmosphere:{color:[139,172,183],decay:[106,112,125],density:.34,offset:.25},lights:[{kind:'PointLight',brightness:1.5,color:[86,203,221],position:[0,20,0],range:32}]};
  try {
    await controller.apply(env,undefined,{mirror:true});
    expect(scene.background).toBe(texture);
    expect(scene.backgroundIntensity).toBeLessThan(.05);
    expect(scene.environmentIntensity).toBeLessThan(.05);
    expect(hemisphere.intensity).toBeCloseTo(Math.PI);
    expect(sun.intensity).toBeCloseTo(.056);
    const diffuseSky=scene.getObjectByName('Roblox diffuse sky');
    expect(diffuseSky).toBeDefined();
    expect(diffuseSky.isLightProbe).toBe(true);
    expect(diffuseSky.intensity).toBeCloseTo(Math.PI);
    expect(diffuseSky.castShadow).toBe(false);
    expect(diffuseSky.sh.coefficients[6].x).toBeLessThan(0);
    expect(diffuseSky.sh.coefficients[7].x).toBeGreaterThan(0);
    expect(THREE.ShaderChunk.lights_pars_begin).toContain('#ifdef BUILDKIT_DIFFUSE_CUBE');
    expect(sun.position.clone().sub(sun.target.position).normalize().distanceTo(new THREE.Vector3(...env.sunDirection).normalize())).toBeLessThan(1e-12);
    expect(sun.color.r).toBeGreaterThan(sun.color.b);
    expect(view.lights.fill.intensity).toBe(0);
    expect((scene.fog as THREE.FogExp2).color.g).toBeLessThan(.02);
    expect(scene.getObjectByName('Roblox lights').children.find(n=>n.type==='PointLight').intensity).toBeCloseTo(3*Math.PI);
    const stars = scene.getObjectByName('Roblox stars') as THREE.Points;
    expect(stars.geometry.attributes.position.count).toBe(3000);
    expect(stars.material.uniforms.opacity.value).toBeCloseTo(.1);
    const positions=Array.from(stars.geometry.attributes.position.array);
    const heights=positions.filter((_,i)=>i%3===1);
    expect(heights.some(y=>y<0)).toBe(true);
    expect(heights.some((y,i)=>i>0&&y<heights[i-1])).toBe(true);
    const brightness=Array.from(stars.geometry.attributes.brightness.array);
    expect(Math.max(...brightness)-Math.min(...brightness)).toBeGreaterThan(.5);
    const moon=scene.getObjectByName('Roblox moon') as THREE.Mesh;
    expect(moon.material.uniforms.direction.value.toArray()).toEqual(new THREE.Vector3(...env.moonDirection).normalize().toArray());
    expect(moon.material.uniforms.radius.value).toBeCloseTo(Math.tan(11*Math.PI/360));
    expect(moon.material.uniforms.map.value.source).toBe(moonTexture.source);
    expect(moon.material.fragmentShader).not.toContain('discard'); // Terrain occludes discs, not an artificial y=0 cut.
    const loads=loader.mock.calls.length,bloomCalls=view.setBloom.mock.calls.length;
    const movedBounds=new THREE.Box3(new THREE.Vector3(20,0,0),new THREE.Vector3(80,40,20));
    await controller.apply(structuredClone(env),movedBounds,{mirror:true});
    expect(scene.getObjectByName('Roblox stars')).toBe(stars);expect(scene.getObjectByName('Roblox moon')).toBe(moon);
    expect(loader).toHaveBeenCalledTimes(loads);expect(view.setBloom).toHaveBeenCalledTimes(bloomCalls);
    expect(sun.target.position.toArray()).toEqual([50,20,10]);
    expect(sun.shadow.camera.right).toBeCloseTo(Math.sqrt(60**2+40**2+20**2)/2);
    expect(sun.position.clone().sub(sun.target.position).length()).toBeCloseTo(sun.shadow.camera.right*2);
    await controller.apply({...env,sun:{texture:'rbxassetid://6196665106',angularSize:11}},undefined,{mirror:true});
    expect(Array.from((scene.getObjectByName('Roblox stars') as THREE.Points).geometry.attributes.position.array)).toEqual(positions);
    const sunDisc=scene.getObjectByName('Roblox sun') as THREE.Mesh;
    expect(sunDisc.material.uniforms.direction.value.toArray()).toEqual(new THREE.Vector3(...env.sunDirection).normalize().toArray());
    expect(sunDisc.material.uniforms.radius.value).toBeCloseTo(Math.tan(11*Math.PI/360));
    const dusk=scene.getObjectByName('Roblox dusk sky') as THREE.Mesh;
    expect(dusk.material.uniforms.horizon.value.r).toBeGreaterThan(dusk.material.uniforms.horizon.value.g);
    expect(dusk.material.uniforms.horizon.value.b).toBeGreaterThan(dusk.material.uniforms.horizon.value.g);
    expect(ground.material.color.equals(painted)).toBe(true);
    const disposed = vi.spyOn((scene.getObjectByName('Roblox stars') as THREE.Points).geometry,'dispose');
    await controller.apply({...env,sunDirection:[0,1,0]},undefined,{mirror:true});
    expect(scene.backgroundIntensity).toBe(1);
    expect(scene.environmentIntensity).toBe(1);
    expect(sun.intensity).toBeCloseTo(3.2);
    expect(scene.getObjectByName('Roblox stars')).toBeUndefined();
    expect(scene.getObjectByName('Roblox dusk sky')).toBeUndefined();
    expect(disposed).toHaveBeenCalledOnce();
    await controller.apply({...env,sunDirection:[-.85,-.35,-.4],moonDirection:[.85,.35,-.4]},undefined,{mirror:true});
    expect(sun.position.x).toBeGreaterThan(0);
    expect(sun.intensity).toBeCloseTo(2*(.016+.06*Math.atan2(.35,.85)));
    expect(sun.color.r).toBe(sun.color.b);
    await controller.apply({...env,sunDirection:[0,-1,0],moonDirection:[0,-1,0]},undefined,{mirror:true});
    expect(sun.intensity).toBe(0);
    await controller.apply({...env,celestialBodiesShown:false},undefined,{mirror:true});
    expect(scene.getObjectByName('Roblox stars')).toBeUndefined();
    expect(scene.getObjectByName('Roblox moon')).toBeUndefined();
    expect(sun.intensity).toBeCloseTo(.056); // Discs do not emit or disable illumination.
    await controller.apply({...env,diffuseScale:0},undefined,{mirror:true});
    expect(scene.getObjectByName('Roblox diffuse sky')).toBeUndefined();
    expect(hemisphere.intensity).toBeCloseTo(Math.PI);
    expect(sun.intensity).toBeCloseTo(.056);
    await controller.apply({...env,brightness:0},undefined,{mirror:true});
    expect(scene.getObjectByName('Roblox diffuse sky')).toBeUndefined();
    expect(hemisphere.intensity).toBeCloseTo(Math.PI);
    await controller.apply({...env,specularScale:0},undefined,{mirror:true});
    expect(scene.getObjectByName('Roblox diffuse sky')).toBeDefined();
    await controller.apply(env);
    expect(scene.getObjectByName('Roblox diffuse sky')).toBeUndefined();
    expect(scene.backgroundIntensity).toBe(.8); // Director/default callers keep their previous behavior.
    expect(scene.environmentIntensity).toBe(1);
    expect(hemisphere.intensity).toBe(2);
    expect(sun.intensity).toBe(.5);
    expect(scene.getObjectByName('Roblox stars')).toBeUndefined();
    await controller.apply(undefined);
    expect(scene.backgroundIntensity).toBe(.8);
    expect(scene.background).toBeNull();
  } finally {loader.mockRestore();imageLoader.mockRestore();controller.dispose();ground.geometry.dispose();ground.material.dispose();}
});
it('applies and clears captured lighting, local lights and effects without leaking old sky loads', async () => {
  const scene = new THREE.Scene(), sun = new THREE.DirectionalLight(), hemisphere = new THREE.HemisphereLight();
  const view = { scene, renderer:{ toneMapping:THREE.NoToneMapping, toneMappingExposure:1, shadowMap:{} }, lights:{sun,hemisphere,fill:new THREE.DirectionalLight()}, setBloom:vi.fn().mockResolvedValue(undefined), setColorCorrection:vi.fn().mockResolvedValue(undefined) };
  const controller = createRobloxEnvironment(view), env = {version:1,exposure:1,sunDirection:[1,1,0],brightness:3,fogStart:10,fogEnd:100,lights:[{kind:'SpotLight',position:[10,20,30],direction:[1,0,0],brightness:4,range:24,angle:60}],bloom:{strength:.5,threshold:1},colorCorrection:{saturation:-.5}};
  await controller.apply(env);
  expect(view.renderer.toneMappingExposure).toBe(2); expect(sun.intensity).toBe(3);
  const spot = scene.getObjectByName('Roblox lights').children.find(n=>n.isSpotLight);
  expect(spot.position.toArray()).toEqual([10,20,30]); expect(spot.target.position.toArray()).toEqual([11,20,30]);
  expect(spot.angle).toBeCloseTo(Math.PI/6); expect(view.setBloom).toHaveBeenLastCalledWith({strength:.5,radius:.35,threshold:1});
  const texture = new THREE.CubeTexture(), dispose=vi.spyOn(texture,'dispose'); let release:any;
  const loader = vi.spyOn(THREE.CubeTextureLoader.prototype,'loadAsync').mockImplementation(()=>new Promise(resolve=>{release=resolve;}));
  try {
    const old = controller.apply({...env,skybox:Array(6).fill('123')});
    await controller.apply(undefined); release(texture); await old;
    expect(dispose).toHaveBeenCalledOnce(); expect(scene.background).toBeNull(); expect(scene.fog).toBeNull();
    expect(scene.getObjectByName('Roblox lights').children).toHaveLength(0);
  } finally { loader.mockRestore();controller.dispose(); }
});
