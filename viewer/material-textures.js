import * as THREE from 'three';
import { builtinMaterialMaps, nativeMaterialMaps } from './material-assets.js';
import { invalidateViewports } from './viewport.js';

const textureCache=new Map(), pending=new Set(), failures=new Set();
const textureUses=new WeakMap(), TEXTURE_CACHE_BYTES=32*1024*1024;
let textureBytes=0;
function trimTextures() {
  for(const [id,entry] of textureCache) {
    if(textureBytes<=TEXTURE_CACHE_BYTES&&textureCache.size<=128)break;
    // Active clones share the source image: never evict their original.
    if(!entry.texture||textureUses.get(entry.texture))continue;
    textureCache.delete(id);textureBytes-=entry.bytes;entry.texture.dispose();
  }
}
function textureSize(texture) {
  if(texture.mipmaps?.length)return texture.mipmaps.reduce((sum,mip)=>sum+(mip.data?.byteLength||0),0);
  return texture.image?.data?.byteLength||(texture.image?.width||0)*(texture.image?.height||0)*4;
}
const textureLoader=new THREE.TextureLoader();
export const localStudioTexturesOnly = typeof location!=='undefined' && new URLSearchParams(location.search).get('mirror')==='1';
export const useStudioMaterialTextures = localStudioTexturesOnly || (typeof location !== 'undefined' && /\/forge\.html$/.test(location.pathname));
export function loadAssetTexture(id) {
  const native=typeof id==='string'&&/^native:([1-9][0-9]{0,15}):([012])$/.exec(id);
  if(!native&&!['WaterNormal','Moon','Sun','PlasticColor','PlasticNormal'].includes(id)&&(!Number.isSafeInteger(id)||id<=0))return Promise.resolve(null);
  // Native cache hashes cannot currently be resolved from numeric asset IDs.
  // Missing installed content must never fall through to the download proxy.
  if(localStudioTexturesOnly&&typeof id==='number'){failures.add(id);return Promise.resolve(null);}
  if(!textureCache.has(id)) {
    const request=(native||['WaterNormal','PlasticColor','PlasticNormal'].includes(id)
      ? import('three/addons/loaders/DDSLoader.js').then(({DDSLoader})=>new DDSLoader().loadAsync(native?`/mirror/texture/${native[1]}/${native[2]}`:`/react/content/${id}`))
      : textureLoader.loadAsync(typeof id==='string'?`/react/content/${id}`:`/asset/${id}`)).catch(()=>null);
    const entry={promise:request,texture:null,bytes:0};
    textureCache.set(id,entry);pending.add(request);
    request.then(texture=>{
      pending.delete(request);
      if(!texture){failures.add(id);if(textureCache.get(id)===entry)textureCache.delete(id);}
      else {failures.delete(id);entry.texture=texture;entry.bytes=textureSize(texture);textureBytes+=entry.bytes;}
      // Let waiting materials pin their clones before trimming completed loads.
      queueMicrotask(trimTextures);
    });
  }
  const cached=textureCache.get(id);textureCache.delete(id);textureCache.set(id,cached);return cached.promise;
}
export async function materialTexturesReady(){while(pending.size)await Promise.all([...pending]);}
export function materialTextureStatus(){return {pending:pending.size,failed:failures.size,bytes:textureBytes,limit:TEXTURE_CACHE_BYTES,entries:textureCache.size};}
export function textureOwner(material) {
  const owned=new Set();let disposed=false;
  material.addEventListener('dispose',()=>{disposed=true;for(const texture of owned)texture.dispose();owned.clear();});
  return base=>{
    if(disposed)return null;
    const texture=base.clone();owned.add(texture);textureUses.set(base,(textureUses.get(base)||0)+1);
    texture.addEventListener('dispose',()=>{
      if(!owned.delete(texture))return;
      textureUses.set(base,textureUses.get(base)-1);trimTextures();
    });
    return texture;
  };
}

// Shared originals, per-material owned clones. Captures await the same pending set.
export function applyBuiltinTextures(material,name,{version=useStudioMaterialTextures?0:2014,terrain=false,repeat=1,clone=textureOwner(material)}={}) {
  const installedPlastic=useStudioMaterialTextures&&name==='Plastic';
  const maps=installedPlastic?{top:['PlasticColor','PlasticNormal',0,0]}:(useStudioMaterialTextures&&nativeMaterialMaps(name,version,terrain))||builtinMaterialMaps(name,version,terrain);
  material.userData.materialName=name;
  if(typeof document==='undefined')return;
  let disposed=false;material.addEventListener('dispose',()=>{disposed=true;});
  if(name==='Water') {
    const work=loadAssetTexture('WaterNormal').then(base=>{
      if(!base||disposed)return;const texture=clone(base);if(!texture)return;
      texture.wrapS=texture.wrapT=THREE.RepeatWrapping;texture.needsUpdate=true;
      material.normalMap=texture;material.normalScale.set(.18,.18);
      // Roblox's DDS packs normal X/Y in alpha/green; blue is not normal Z.
      triplanar(material,{top:[null,texture],side:[null,texture],bottom:[null,texture]},8,true);
      material.userData.normalEncoding='ag';
      material.userData.materialTextureSource='Roblox water normal';material.needsUpdate=true;invalidateViewports();
    });
    pending.add(work);void work.finally(()=>pending.delete(work));return;
  }
  if(!maps||!maps.top?.some(Boolean)){
    if(version===0&&!['SmoothPlastic','Neon','ForceField'].includes(name)){
      failures.add(`material:${name}`);material.userData.materialTextureSource='unavailable: Studio material version is restricted';
    }
    return;
  }
  material.userData.materialTextureSource='loading Roblox maps';
  const work=(async()=>{
    const faces={};
    const faceLoads=new Map();
    await Promise.all((terrain?['top','side','bottom']:['top']).map(async face=>{
      if(!faceLoads.has(maps[face]))faceLoads.set(maps[face],Promise.all(maps[face].map(async(id,index)=>{
        if(!id)return null;const base=await loadAssetTexture(id);if(!base)return null;
        const texture=clone(base);if(!texture)return null;
        texture.colorSpace=index===0&&!maps.native?THREE.SRGBColorSpace:THREE.NoColorSpace;
        texture.wrapS=texture.wrapT=THREE.RepeatWrapping;texture.repeat.set(repeat,repeat);texture.needsUpdate=true;return texture;
      })));
      faces[face]=await faceLoads.get(maps[face]);
    }));
    const top=faces.top;
    if(disposed)return;
    // No late resurrection of disposed materials, or replacement of explicit maps.
    if(!top.some(Boolean)){material.userData.materialTextureSource='fallback: Roblox maps unavailable';return;}
    for(const [index,key] of ['map','normalMap','metalnessMap','roughnessMap'].entries())if(top[index])material[key]=top[index];
    if(top[0]||top[1])material.bumpMap=null;
    if(top[2])material.metalness=material.userData.mirrorLegacyMaterial ? (material.userData.reflectance > 0 ? .2 : 0) : 1;
    if(top[3])material.roughness=1; // roughness maps are values, not gloss multipliers
    const legacyMode=!terrain&&material.userData.mirrorLegacyMaterial&&top[0]
      ? ({7547100606:'fabric',7547167347:'grass',7547178395:'metal'})[maps.top[0]] : null;
    if(legacyMode){
      // Native legacy shaders use encoded detail/tint before lighting, not PBR albedo.
      // ponytail: Grass uses a calibrated mean tint mask; use the native per-texel
      // mask if it becomes available (the published PBR color map omits it).
      material.onBeforeCompile=shader=>{
        shader.fragmentShader=shader.fragmentShader.replace('#include <map_fragment>',`
          #ifdef USE_MAP
            vec3 detail=sRGBTransferOETF(texture2D(map,vMapUv)).rgb;
            ${legacyMode==='fabric'?`
              detail=vec3(detail.r*2.0);
              detail=mix(detail/12.92,pow((detail+.055)/1.055,vec3(2.4)),step(vec3(.04045),detail));
              diffuseColor.rgb*=detail;
            `:`
              vec3 paint=sRGBTransferOETF(vec4(diffuseColor.rgb,1.0)).rgb;
              diffuseColor.rgb=pow(detail*${legacyMode==='grass'?'mix(vec3(1.0),paint,0.85)':'paint'},vec3(2.0));
            `}
          #endif`);
      };
      material.customProgramCacheKey=()=> `buildkit-mirror-legacy-${legacyMode}-v1`;
    }
    if(maps.native){
      faces.side??=top;faces.bottom??=faces.side;
      triplanar(material,faces,8,false,true);
      material.userData.materialVersionAssumed=version===0?2022:undefined;
    }else if(terrain){
      if(top[0]&&maps.baseColor){const tint=new THREE.Color().setRGB(...maps.baseColor.map(n=>n/255),THREE.SRGBColorSpace);material.color.setRGB(...[tint.r,tint.g,tint.b].map(n=>n>0?1/n:1));}
      triplanar(material,faces,8);
    }
    material.userData.materialTextureSource=Object.entries(faces).some(([face,values])=>values.some((value,i)=>(maps[face]||maps.top)[i]&&!value))?'partial Roblox maps':maps.native?'Studio local cache':'Roblox maps';
    material.needsUpdate=true;invalidateViewports();
  })();
  pending.add(work);void work.finally(()=>pending.delete(work));
}

// World-space projection makes texture scale independent of tile origin and avoids
// stretched cliff UVs. Native detiling/material-boundary blending remains approximate.
export function triplanar(material,faces,studsPerTile=8,packedWater=false,nativeTint=false) {
  const sharedOrm=nativeTint&&Boolean(material.roughnessMap&&material.metalnessMap)&&['top','side','bottom'].every(face=>{
    const maps=faces[face]||faces.top;return maps[2]?.source===maps[3]?.source;
  });
  material.onBeforeCompile=shader=>{
    shader.uniforms.bkTileSize={value:studsPerTile};
    if(packedWater)shader.uniforms.bkMirrorWater={get value(){return material.userData.mirrorLighting ? 1 : 0;}};
    const varyings='varying vec3 bkPosition; varying vec3 bkNormal;\n';
    shader.vertexShader=varyings+shader.vertexShader;
    shader.vertexShader=shader.vertexShader.replace('#include <worldpos_vertex>',`#include <worldpos_vertex>
      bkPosition=(modelMatrix*vec4(transformed,1.0)).xyz;
      bkNormal=normalize((vec4(transformedNormal,0.0)*viewMatrix).xyz);`);
    let declarations=varyings+'uniform float bkTileSize;\n'+(packedWater?'uniform float bkMirrorWater;\nvec3 bkWaterDiffuseNormal;\n':'');
    for(const [index,key] of ['map','normalMap','metalnessMap','roughnessMap'].entries()) {
      if(!material[key])continue;
      for(const face of ['side','bottom']) {
        const uniform=`bk_${key}_${face}`;
        declarations+=`uniform sampler2D ${uniform};\n`;
        shader.uniforms[uniform]={value:faces[face]?.[index]||faces.top[index]};
      }
    }
    declarations+=`
      vec3 bkUnpack(vec4 texel){${packedWater||nativeTint?'vec2 xy=texel.ag*2.0-1.0;return vec3(xy,sqrt(max(0.0,1.0-dot(xy,xy))));':'return texel.xyz*2.0-1.0;'}}
      vec3 bkWeights(){vec3 w=pow(abs(normalize(bkNormal)),vec3(4.0));return w/max(w.x+w.y+w.z,0.0001);}
      vec3 bkProjectNormal(vec3 n,vec3 w,vec3 nx,vec3 ny,vec3 nz){
        nx=vec3(nx.xy+n.zy,abs(nx.z)*n.x);
        ny=vec3(ny.xy+n.xz,abs(ny.z)*n.y);
        nz=vec3(nz.xy+n.xy,abs(nz.z)*n.z);
        return normalize(mat3(viewMatrix)*normalize(nx.zyx*w.x+ny.xzy*w.y+nz.xyz*w.z));
      }
      vec4 bkSample(sampler2D topTex,sampler2D sideTex,sampler2D bottomTex){
        vec3 p=bkPosition/bkTileSize,w=bkWeights();
        vec4 vertical=bkNormal.y>=0.0?texture2D(topTex,p.xz):texture2D(bottomTex,p.xz);
        return texture2D(sideTex,p.zy)*w.x+vertical*w.y+texture2D(sideTex,p.xy)*w.z;
      }
    `;
    shader.fragmentShader=declarations+shader.fragmentShader;
    if(packedWater)shader.fragmentShader=shader.fragmentShader.replace('#include <normal_fragment_begin>','#include <normal_fragment_begin>\nbkWaterDiffuseNormal=normal;');
    // Grazing water reflects/absorbs the sky instead of transmitting a purple backdrop.
    if(packedWater)shader.fragmentShader=shader.fragmentShader.replace('#include <opaque_fragment>',`if(bkMirrorWater>0.5)diffuseColor.a=1.0-(1.0-diffuseColor.a)*pow(abs(dot(normal,normalize(vViewPosition))),4.0);
      #include <opaque_fragment>`);
    if(packedWater)shader.fragmentShader=shader.fragmentShader.replace('#include <lights_fragment_begin>',THREE.ShaderChunk.lights_fragment_begin.replace(
      'getLightProbeIrradiance( lightProbe, geometryNormal )',
      'getLightProbeIrradiance( lightProbe, bkMirrorWater>0.5 ? bkWaterDiffuseNormal : geometryNormal )'));
    shader.fragmentShader=shader.fragmentShader.replace('#include <map_fragment>',`
      #ifdef USE_MAP
        ${nativeTint?`vec4 detail=bkSample(map,bk_map_side,bk_map_bottom);
        vec3 paint=sqrt(max(diffuseColor.rgb,vec3(0.0)));
        diffuseColor.rgb=pow(detail.rgb*mix(vec3(1.0),paint,detail.a),vec3(2.0));`:'diffuseColor*=bkSample(map,bk_map_side,bk_map_bottom);'}
      #endif`);
    shader.fragmentShader=shader.fragmentShader.replace('#include <roughnessmap_fragment>',`
      float roughnessFactor=roughness;
      #ifdef USE_ROUGHNESSMAP
        vec4 bkRoughnessSample=bkSample(roughnessMap,bk_roughnessMap_side,bk_roughnessMap_bottom);
        roughnessFactor*=bkRoughnessSample.g;
      #endif`);
    shader.fragmentShader=shader.fragmentShader.replace('#include <metalnessmap_fragment>',`
      float metalnessFactor=metalness;
      #ifdef USE_METALNESSMAP
        metalnessFactor*=${sharedOrm?'bkRoughnessSample':'bkSample(metalnessMap,bk_metalnessMap_side,bk_metalnessMap_bottom)'}.b;
      #endif`);
    shader.fragmentShader=shader.fragmentShader.replace('#include <normal_fragment_maps>',`
      #ifdef USE_NORMALMAP
        vec3 p=bkPosition/bkTileSize,w=bkWeights(),n=normalize(bkNormal);
        vec3 nx=bkUnpack(texture2D(bk_normalMap_side,p.zy));
        vec3 ny=bkUnpack(n.y>=0.0?texture2D(normalMap,p.xz):texture2D(bk_normalMap_bottom,p.xz));
        vec3 nz=bkUnpack(texture2D(bk_normalMap_side,p.xy));
        ${packedWater?'bkWaterDiffuseNormal=bkProjectNormal(n,w,nx,ny,nz);':''}
        nx.xy*=normalScale;ny.xy*=normalScale;nz.xy*=normalScale;
        normal=bkProjectNormal(n,w,nx,ny,nz);
        #ifdef DOUBLE_SIDED
          normal*=faceDirection;
          ${packedWater?'bkWaterDiffuseNormal*=faceDirection;':''}
        #endif
      #endif`);
  };
  material.customProgramCacheKey=()=>`buildkit-triplanar-v5:${packedWater}:${nativeTint}:${sharedOrm}:${['map','normalMap','metalnessMap','roughnessMap'].map(key=>Boolean(material[key])).join(',')}`;
}
