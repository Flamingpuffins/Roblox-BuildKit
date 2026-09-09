import * as THREE from 'three';
import { MarchingCubes } from 'three/addons/objects/MarchingCubes.js';
import { validateTerrain } from './terrain-data.js';
import { applyBuiltinTextures, localStudioTexturesOnly } from './material-textures.js';

// The owned 16-cube region has a shared occupancy/normal halo on each side.
const CORE = 16, SIZE = CORE + 3;
// Builds are synchronous; finished meshes copy their attributes out of this scratch space.
let sharedMarcher = null, terrainUsers = 0;
export function addTerrain(parent, initial, { chunkLoading = false, focus = new THREE.Vector3(), radius = 128, samples = null, owned = null } = {}) {
  const group = new THREE.Group(); group.name = 'Captured terrain';
  const tag = object => { object.userData.path = object.userData.fullPath = 'Workspace.Terrain'; object.userData.terrainPreview = true; };
  tag(group);
  let data, density, paletteIds, colors, materials, records = [], counts, dead = false, builds = 0;
  let currentFocus = focus.clone(), loading = chunkLoading, pendingWork = true;
  const bounds = new THREE.Box3();
  const release = record => {
    for (const mesh of record.meshes) { group.remove(mesh); mesh.geometry.dispose(); }
    record.meshes = []; record.loaded = false;
  };
  function setData(next, packed = null) {
    validateTerrain(next);
    pendingWork = true;
    const sameLayout = data && data.origin.every((v,i) => v === next.origin[i]) && data.dimensions.every((v,i) => v === next.dimensions[i]);
    const samePalette = sameLayout && JSON.stringify(data.palette) === JSON.stringify(next.palette);
    const [nx,ny,nz] = next.dimensions, volume = nx*ny*nz;
    if (packed && (!(packed.density instanceof Float32Array) || !(packed.paletteIds instanceof Uint8Array) || packed.density.length !== volume || packed.paletteIds.length !== volume)) throw Error('Invalid packed terrain samples');
    const nextDensity = packed ? packed.density : new Float32Array(volume), nextIds = packed ? packed.paletteIds : new Uint8Array(volume);
    for (const cell of next.cells) {
      const index = cell[0] + nx*(cell[1]+ny*cell[2]);
      nextDensity[index] = cell[4]; nextIds[index] = cell[3]+1;
    }
    if (!sameLayout) {
      records.forEach(release);
      counts = owned ? owned.dimensions.map(n=>n/CORE) : next.dimensions.map(n => Math.ceil((n+1)/CORE));
      records = [];
      for(let z=0;z<counts[2];z++) for(let y=0;y<counts[1];y++) for(let x=0;x<counts[0];x++) {
        const base = [x,y,z].map((n,a) => n*CORE-1+(owned?.offset[a]||0));
        const lo = base.map((n,a)=>next.origin[a]+(n+.5)*4);
        records.push({base,box:new THREE.Box3(new THREE.Vector3(...lo),new THREE.Vector3(...lo.map(n=>n+CORE*4))).expandByScalar(2),meshes:[],loaded:false,dirty:true});
      }
    } else if (samePalette) {
      for(let index=0;index<volume;index++) {
        if(density[index]===nextDensity[index] && paletteIds[index]===nextIds[index]) continue;
        const x=index%nx-(owned?.offset[0]||0), y=Math.floor(index/nx)%ny-(owned?.offset[1]||0), z=Math.floor(index/(nx*ny))-(owned?.offset[2]||0);
        // A voxel also influences normals in neighboring chunks through the halo.
        for(let cz=Math.max(0,Math.ceil((z-16)/16));cz<=Math.min(counts[2]-1,Math.floor((z+2)/16));cz++)
        for(let cy=Math.max(0,Math.ceil((y-16)/16));cy<=Math.min(counts[1]-1,Math.floor((y+2)/16));cy++)
        for(let cx=Math.max(0,Math.ceil((x-16)/16));cx<=Math.min(counts[0]-1,Math.floor((x+2)/16));cx++)
          records[cx+counts[0]*(cy+counts[1]*cz)].dirty = true;
      }
    }
    if (!samePalette) {
      records.forEach(record=>{release(record);record.dirty=true;});
      materials?.forEach(material=>material.dispose());
      colors = next.palette.map(entry=>new THREE.Color().setRGB(...entry.color.map(n=>localStudioTexturesOnly?(n/255)**2:n/255),localStudioTexturesOnly?THREE.LinearSRGBColorSpace:THREE.SRGBColorSpace));
      materials=next.palette.map((entry,index)=>{
        const water=entry.name==='Water';
        const material=new THREE.MeshPhysicalMaterial(water
          ? {color:colors[index],opacity:entry.opacity,transparent:true,depthWrite:false,roughness:.25}
          : {vertexColors:true,roughness:1});
        applyBuiltinTextures(material,entry.name,{version:entry.materialVersion,terrain:true});
        return material;
      });
    }
    density=nextDensity;paletteIds=nextIds;
    // Keep only immutable metadata: callers can mutate/reuse their wire snapshot.
    data={origin:[...next.origin],dimensions:[...next.dimensions],palette:next.palette.map(entry=>({...entry,color:[...entry.color]}))};
    bounds.min.fromArray(data.origin.map((n,a)=>n+(owned?.offset[a]||0)*4));bounds.max.fromArray(bounds.min.toArray().map((n,a)=>n+(owned?.dimensions[a]||data.dimensions[a])*4));
    bounds.expandByScalar(2);
    return controller;
  }
  function build(record) {
    release(record); builds++;
    const marcher = sharedMarcher ||= new MarchingCubes(SIZE, undefined, false, false, CORE ** 3 * 5);
    marcher.isolation = .5;
    const [nx,ny,nz]=data.dimensions, [bx,by,bz]=record.base;
    const at=(x,y,z)=>x>=0&&y>=0&&z>=0&&x<nx&&y<ny&&z<nz?x+nx*(y+ny*z):-1;
    for(let water=0;water<2;water++) {
      const waterIndex=water?data.palette.findIndex(entry=>entry.name==='Water'):-1;
      marcher.reset(); let peak=0;
      for(let z=0;z<SIZE;z++) for(let y=0;y<SIZE;y++) for(let x=0;x<SIZE;x++) {
        const index=at(bx+x-1,by+y-1,bz+z-1), id=paletteIds[index];
        if(!id || Number(data.palette[id-1].name==='Water')!==water) continue;
        const value=density[index];marcher.field[x+SIZE*(y+SIZE*z)]=value;peak=Math.max(peak,value);
      }
      if(peak<.5) continue;
      marcher.update(); if(!marcher.count) continue;
      const positions=marcher.positionArray.slice(0,marcher.count*3);
      const normals=marcher.normalArray.slice(0,marcher.count*3),vertexIds=new Uint8Array(marcher.count);
      const vertexColors=water?null:new Float32Array(positions.length);
      for(let i=0;i<positions.length;i+=3) {
        const gx=positions[i]*SIZE/2+bx-1+SIZE/2, gy=positions[i+1]*SIZE/2+by-1+SIZE/2, gz=positions[i+2]*SIZE/2+bz-1+SIZE/2;
        if(vertexColors) {
          let nearest=0,distance=Infinity;
          for(let z=Math.floor(gz);z<=Math.ceil(gz);z++) for(let y=Math.floor(gy);y<=Math.ceil(gy);y++) for(let x=Math.floor(gx);x<=Math.ceil(gx);x++) {
            const id=paletteIds[at(x,y,z)], d=(x-gx)**2+(y-gy)**2+(z-gz)**2;
            if(id && data.palette[id-1].name!=='Water' && d<distance){nearest=id;distance=d;}
          }
          const color=colors[nearest-1];
          vertexIds[i/3]=nearest?nearest-1:0;
          vertexColors[i]=color?.r??1;vertexColors[i+1]=color?.g??1;vertexColors[i+2]=color?.b??1;
        }
        // Native solids overflow their occupied cells; water stays on the voxel boundary.
        // ponytail: half-voxel normal expansion matches flat native surfaces; material-specific shaping remains approximate.
        const expansion=water?0:2/(Math.hypot(normals[i],normals[i+1],normals[i+2])||1);
        positions[i]=data.origin[0]+(gx+.5)*4+normals[i]*expansion;
        positions[i+1]=data.origin[1]+(gy+.5)*4+normals[i+1]*expansion;
        positions[i+2]=data.origin[2]+(gz+.5)*4+normals[i+2]*expansion;
      }
      const buckets=new Map();
      for(let i=0;i<marcher.count;i+=3) {
        const a=vertexIds[i],b=vertexIds[i+1],c=vertexIds[i+2];
        // Stable majority choice, independent of each streamed tile's palette order.
        const id=water?waterIndex:a===b||a===c?a:b===c?b:[a,b,c].reduce((best,value)=>data.palette[value].name<data.palette[best].name?value:best);
        if(!buckets.has(id))buckets.set(id,[]);buckets.get(id).push(i,i+1,i+2);
      }
      for(const [id,vertices] of buckets) {
        const subset=values=>buckets.size===1?values:Float32Array.from(vertices.flatMap(i=>[values[i*3],values[i*3+1],values[i*3+2]]));
        const geometry=new THREE.BufferGeometry();
        geometry.setAttribute('position',new THREE.BufferAttribute(subset(positions),3));
        geometry.setAttribute('normal',new THREE.BufferAttribute(subset(normals),3));
        if(vertexColors)geometry.setAttribute('color',new THREE.BufferAttribute(subset(vertexColors),3));
        geometry.computeBoundingBox();geometry.computeBoundingSphere();
        const mesh=new THREE.Mesh(geometry,materials[id]);mesh.name=water?'Water':'Smooth terrain';
        // Mirror's broad wave highlights; Director keeps its existing material response.
        mesh.onBeforeRender=(_renderer,scene)=>{
          const mirror=scene.userData.mirrorLighting===true;
          if(Boolean(mesh.material.defines.BUILDKIT_DIFFUSE_CUBE)!==mirror){
            if(mirror)mesh.material.defines.BUILDKIT_DIFFUSE_CUBE=1;else delete mesh.material.defines.BUILDKIT_DIFFUSE_CUBE;
            mesh.material.needsUpdate=true;
          }
          mesh.material.userData.mirrorLighting=mirror;
          // Native terrain's grazing response is weaker than the default PBR dielectric.
          mesh.material.specularIntensity=mirror ? .08 : 1;
          if(water)mesh.material.roughness=mirror ? .65 : .25;
        };
        mesh.castShadow=!water;mesh.receiveShadow=true;tag(mesh);mesh.userData.terrainChunk=record.base.join(',');
        group.add(mesh);record.meshes.push(mesh);
      }
    }
    record.loaded=true;record.dirty=false;
  }
  function update(point=currentFocus,budget=Infinity) {
    if(dead)return false;
    if(!pendingWork && (!loading || currentFocus.distanceToSquared(point)<.000001))return false;
    currentFocus.copy(point);
    const pending=[];let changed=false;
    for(const record of records) {
      const distance=loading?record.box.distanceToPoint(currentFocus):0;
      if(loading && distance>radius+64) {
        if(record.loaded){release(record);changed=true;} continue;
      }
      if(record.dirty && record.loaded){release(record);changed=true;}
      if(!record.loaded && (!loading || distance<=radius))pending.push({record,distance});
    }
    if(loading)pending.sort((a,b)=>a.distance-b.distance);
    for(let i=0;i<Math.min(budget,pending.length);i++){build(pending[i].record);changed=true;}
    pendingWork=pending.length>budget;
    return changed;
  }
  const controller={
    get disposed(){return dead;},
    bounds,
    setData,
    setChunkLoading(value,point=currentFocus){if(typeof value!=='boolean')throw Error('chunkLoading must be boolean');loading=value;pendingWork=true;return update(point,loading?2:Infinity);},
    update,
    ready(){return update(currentFocus);},
    stats(){return {total:records.length,resident:records.filter(r=>r.loaded).length,meshes:group.children.length,builds,chunkLoading:loading};},
    dispose(){
      if(dead)return;dead=true;records.forEach(release);records=[];materials?.forEach(material=>material.dispose());density=paletteIds=null;
      if(--terrainUsers===0 && sharedMarcher){sharedMarcher.geometry.dispose();sharedMarcher.material.dispose();sharedMarcher=null;}
    },
  };
  group.userData.terrainController=controller;
  terrainUsers++;
  try { setData(initial,samples);update(currentFocus,loading?2:Infinity); }
  catch(error){controller.dispose();throw error;}
  parent.add(group);return group;
}
