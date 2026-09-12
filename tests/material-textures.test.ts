import {afterEach,describe,expect,it,vi} from 'vitest';
import * as THREE from 'three';
// @ts-ignore browser modules
import {builtinMaterialMaps} from '../viewer/material-assets.js';
// @ts-ignore browser modules
import {applyBuiltinTextures,materialTexturesReady,materialTextureStatus,loadAssetTexture,textureOwner,triplanar} from '../viewer/material-textures.js';
// @ts-ignore browser module
import {validateTerrain} from '../viewer/terrain-data.js';

afterEach(()=>{vi.restoreAllMocks();vi.unstubAllGlobals();});
describe('native material texture mapping',()=>{
  it('bounds idle decoded bytes without evicting active sources or duplicating pending loads',async()=>{
    const originals:THREE.Texture[]=[];
    const load=vi.spyOn(THREE.TextureLoader.prototype,'loadAsync').mockImplementation(async()=>{
      const texture=new THREE.Texture({width:2048,height:2048});originals.push(texture);return texture;
    });
    const material=new THREE.MeshStandardMaterial(),own=textureOwner(material);
    const pending=loadAssetTexture(990001);expect(loadAssetTexture(990001)).toBe(pending);
    const a=own(await pending),b=own(await loadAssetTexture(990002)),c=own(await loadAssetTexture(990003));
    await materialTexturesReady();
    expect(load).toHaveBeenCalledTimes(3);
    expect(materialTextureStatus().bytes).toBeGreaterThan(materialTextureStatus().limit);
    const dispose=vi.spyOn(originals[0],'dispose');
    expect(await loadAssetTexture(990001)).toBe(originals[0]);expect(dispose).not.toHaveBeenCalled();
    expect(a.source).toBe(originals[0].source);expect(b.image.width).toBe(2048);expect(c.image.width).toBe(2048);
    material.dispose();expect(materialTextureStatus().bytes).toBeLessThanOrEqual(materialTextureStatus().limit);
    // First released source is evicted while the others are still pinned.
    expect(dispose).toHaveBeenCalledOnce();
    await loadAssetTexture(990001);expect(load).toHaveBeenCalledTimes(4);
  });
  it('samples shared native ORM once but keeps independent maps separate',()=>{
    const orm=new THREE.Texture(),other=new THREE.Texture();
    const material=new THREE.MeshStandardMaterial({roughnessMap:orm,metalnessMap:orm.clone()});
    const compile=(metal:THREE.Texture)=>{
      material.metalnessMap=metal;
      triplanar(material,{top:[null,null,metal,orm]},8,false,true);
      const shader:any={vertexShader:THREE.ShaderLib.standard.vertexShader,fragmentShader:THREE.ShaderLib.standard.fragmentShader,uniforms:{}};
      material.onBeforeCompile(shader,null as any);return shader.fragmentShader;
    };
    expect(compile(material.metalnessMap!)).toContain('metalnessFactor*=bkRoughnessSample.b');
    expect(compile(other)).toContain('metalnessFactor*=bkSample(metalnessMap');
    material.dispose();orm.dispose();other.dispose();
  });
  it('selects published legacy/current maps, terrain faces, and rejects unsafe names/versions',()=>{
    expect(builtinMaterialMaps('Rock',2014,true).top).toEqual([7546659890,7546660701,0,7547643804]);
    expect(builtinMaterialMaps('Rock',2022,true).top).toEqual([9920587470,9439538417,0,9439545859]);
    expect(builtinMaterialMaps('Grass',2014,true).side).not.toEqual(builtinMaterialMaps('Grass',2014,true).top);
    expect(builtinMaterialMaps('Wood',2014).top[0]).toBe(7547190453);
    expect(builtinMaterialMaps('__proto__')).toBeNull();
    expect(builtinMaterialMaps('constructor')).toBeNull();
    expect(()=>validateTerrain({version:1,resolution:4,origin:[0,0,0],dimensions:[1,1,1],cells:[],palette:[{name:'Rock',color:[99,100,102],opacity:1,materialVersion:99}]})).toThrow('version');
  });
  it('coalesces originals, owns clones, uses linear data maps and preserves painted terrain tint',async()=>{
    vi.stubGlobal('document',{});
    const load=vi.spyOn(THREE.TextureLoader.prototype,'loadAsync').mockImplementation(async()=>new THREE.Texture());
    const a=new THREE.MeshStandardMaterial({vertexColors:true,roughness:.2}),b=a.clone();
    applyBuiltinTextures(a,'Rock',{terrain:true});applyBuiltinTextures(b,'Rock',{terrain:true});await materialTexturesReady();
    expect(load).toHaveBeenCalledTimes(3);
    expect(a.map).not.toBe(b.map);expect(a.map!.source).toBe(b.map!.source);
    expect(a.map!.colorSpace).toBe(THREE.SRGBColorSpace);expect(a.normalMap!.colorSpace).toBe(THREE.NoColorSpace);expect(a.roughnessMap!.colorSpace).toBe(THREE.NoColorSpace);
    expect(a.roughness).toBe(1);expect(a.metalness).toBe(0);
    const reference=new THREE.Color().setRGB(102/255,108/255,111/255,THREE.SRGBColorSpace);
    expect(a.color.r*reference.r).toBeCloseTo(1);expect(a.color.g*reference.g).toBeCloseTo(1);
    const shader:any={vertexShader:THREE.ShaderLib.standard.vertexShader,fragmentShader:THREE.ShaderLib.standard.fragmentShader,uniforms:{}};
    a.onBeforeCompile(shader,null as any);
    expect(shader.vertexShader).toContain('modelMatrix*vec4(transformed,1.0)');
    expect(shader.fragmentShader).toContain('bkSample(roughnessMap');
    expect(shader.uniforms.bk_normalMap_side.value).toBe(a.normalMap);
    const dispose=vi.spyOn(a.map!,'dispose');a.dispose();expect(dispose).toHaveBeenCalledOnce();expect(b.map!.image).toBe(a.map!.image);b.dispose();
  });
  it('does not attach late maps to a disposed material',async()=>{
    vi.stubGlobal('document',{});const finish:Array<(texture:THREE.Texture)=>void>=[];
    vi.spyOn(THREE.TextureLoader.prototype,'loadAsync').mockImplementation(()=>new Promise(resolve=>finish.push(resolve)));
    const material=new THREE.MeshStandardMaterial();applyBuiltinTextures(material,'Rock',{terrain:true,version:2022});material.dispose();
    for(const done of finish)done(new THREE.Texture());await materialTexturesReady();
    expect(material.map).toBeNull();expect(material.normalMap).toBeNull();
    const owner=new THREE.MeshStandardMaterial(),own=textureOwner(owner),base=new THREE.Texture();expect(own(base)).not.toBe(base);owner.dispose();base.dispose();
  });
  it('preserves painted diffuse response for Mirror legacy metals without changing Director PBR',async()=>{
    vi.stubGlobal('document',{});
    vi.spyOn(THREE.TextureLoader.prototype,'loadAsync').mockImplementation(async()=>new THREE.Texture());
    const mirror=new THREE.MeshStandardMaterial(),director=new THREE.MeshStandardMaterial(),reflective=new THREE.MeshStandardMaterial();
    mirror.userData.mirrorLegacyMaterial=true;
    reflective.userData.mirrorLegacyMaterial=true;reflective.userData.reflectance=.5;
    applyBuiltinTextures(mirror,'Metal');applyBuiltinTextures(director,'Metal');await materialTexturesReady();
    applyBuiltinTextures(reflective,'Metal');await materialTexturesReady();expect(reflective.metalness).toBe(.2);reflective.dispose();
    expect(mirror.metalness).toBe(0);expect(director.metalness).toBe(1);
    expect(mirror.color.equals(director.color)).toBe(true);mirror.dispose();director.dispose();
  });
  it('decodes water and cached Studio AG normals independently of published RGB maps',()=>{
    const texture=new THREE.Texture(),material=new THREE.MeshStandardMaterial({normalMap:texture});
    triplanar(material,{top:[null,texture]},8,true);
    const shader:any={vertexShader:THREE.ShaderLib.standard.vertexShader,fragmentShader:THREE.ShaderLib.standard.fragmentShader,uniforms:{}};
    material.onBeforeCompile(shader,null as any);
    expect(shader.uniforms.bkMirrorWater.value).toBe(0);material.userData.mirrorLighting=true;
    expect(shader.uniforms.bkMirrorWater.value).toBe(1);
    expect(shader.fragmentShader).toContain('if(bkMirrorWater>0.5)diffuseColor.a=');
    expect(shader.fragmentShader).toContain('texel.ag*2.0-1.0');expect(shader.fragmentShader).toContain('sqrt(max(0.0,1.0-dot(xy,xy)))');
    expect(shader.fragmentShader).toContain('bkWaterDiffuseNormal=normal;');
    expect(shader.fragmentShader).toContain('bkWaterDiffuseNormal=bkProjectNormal(n,w,nx,ny,nz);');
    expect(shader.fragmentShader).toContain('bkMirrorWater>0.5 ? bkWaterDiffuseNormal : geometryNormal');
    const packedKey=material.customProgramCacheKey();triplanar(material,{top:[null,texture]},8,false);expect(material.customProgramCacheKey()).not.toBe(packedKey);
    const compile=(native:boolean)=>{
      triplanar(material,{top:[null,texture]},8,false,native);
      const next:any={vertexShader:THREE.ShaderLib.standard.vertexShader,fragmentShader:THREE.ShaderLib.standard.fragmentShader,uniforms:{}};
      material.onBeforeCompile(next,null as any);return next;
    };
    expect(compile(false).fragmentShader).toContain('return texel.xyz*2.0-1.0');
    const cached=compile(true);
    expect(cached.fragmentShader).toContain('texel.ag*2.0-1.0');
    expect(cached.fragmentShader).not.toContain('return texel.xyz*2.0-1.0');
    expect(cached.uniforms.bkMirrorWater).toBeUndefined();
    material.dispose();texture.dispose();
  });
  it('decodes legacy diffuse only in Mirror, preserving modern maps and painted colors',async()=>{
    vi.stubGlobal('document',{});
    vi.spyOn(THREE.TextureLoader.prototype,'loadAsync').mockImplementation(async()=>new THREE.Texture());
    for(const [name,version,mirror,mode] of [['Fabric',2014,true,'fabric'],['Fabric',2022,true,null],['Fabric',2014,false,null],['Grass',2014,true,'grass'],['Metal',2014,true,'metal'],['Grass',2022,true,null],['Metal',2014,false,null]] as const){
      const material=new THREE.MeshStandardMaterial({color:0x34564a}),paint=material.color.clone();
      material.userData.mirrorLegacyMaterial=mirror;
      applyBuiltinTextures(material,name,{version});await materialTexturesReady();
      const shader:any={fragmentShader:THREE.ShaderLib.standard.fragmentShader,uniforms:{}};
      material.onBeforeCompile(shader,null as any);
      expect(shader.fragmentShader.includes('detail=vec3(detail.r*2.0)')).toBe(mode==='fabric');
      expect(shader.fragmentShader.includes('mix(vec3(1.0),paint,0.85)')).toBe(mode==='grass');
      expect(shader.fragmentShader.includes('pow(detail*paint,vec3(2.0))')).toBe(mode==='metal');
      expect(shader.fragmentShader).not.toContain('diffuseColor*=');
      expect(material.color.equals(paint)).toBe(true);
      if(mode)expect(material.customProgramCacheKey()).toBe(`buildkit-mirror-legacy-${mode}-v1`);
      material.dispose();
    }
  });
});
