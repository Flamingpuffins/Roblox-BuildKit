import * as THREE from 'three';
import { addTerrain } from './terrain.js';
import { TILE_STUDS, terrainBounds, tileKey, validateTerrainStream, validateTerrainTile, decodeTerrainTile, terrainTileCore } from './terrain-stream-data.js';

async function fetchTerrain(input, signal) {
  const response=await fetch('/mirror/terrain',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(input),signal});
  const body=await response.json();
  if(!response.ok||!body.ok)throw Error(body.error||'Terrain capture failed');
  return body.result;
}

const checkedRevisions=new Map();
function validateResponse(input,response) {
  if(!response||response.version!==1||response.session!==input.session||response.revision!==input.revision||!Array.isArray(response.tiles)||response.tiles.length!==input.keys.length)throw Error('Terrain snapshot changed or incomplete response; refresh terrain');
  const expected=new Set(input.keys.map(tileKey));
  for(const packet of response.tiles){validateTerrainTile(packet);if(!expected.delete(tileKey(packet.key)))throw Error('Terrain response tile mismatch');}
  return response;
}
export async function requestTerrain(input, signal) {
  if(input.action!=='read') {
    checkedRevisions.clear();
    return fetchTerrain(input,signal);
  }
  // Check Studio once on entry. Cached packets live only in the BuildKit server.
  const identity=JSON.stringify([input.session,input.revision]);
  if(!checkedRevisions.has(identity)) {
    if(checkedRevisions.size>=4)checkedRevisions.clear();
    const check=fetchTerrain({action:'info'}).then(validateTerrainStream).then(info=>{
      if(info.session!==input.session||info.revision!==input.revision)throw Error('Terrain snapshot changed; refresh terrain');
    });
    checkedRevisions.set(identity,check);
    void check.catch(()=>{if(checkedRevisions.get(identity)===check)checkedRevisions.delete(identity);});
  }
  await checkedRevisions.get(identity);signal?.throwIfAborted();
  return fetchTerrain(input,signal);
}

// Geometry remains at full resolution. Only transport scheduling/residency changes.
export function addTerrainStream(parent, initial, {chunkLoading=false,focus=new THREE.Vector3(),invalidate=()=>{},request=requestTerrain,paused=()=>false}={}) {
  const root=new THREE.Group();root.name='Captured terrain';
  root.userData.terrainPreview=true;root.userData.path=root.userData.fullPath='Workspace.Terrain';
  const records=new Map(),bounds=new THREE.Box3(),point=focus.clone();
  let info,region,wanted=new Map(),loading=chunkLoading,dead=false,serial=0,abort=null,running=null,error=null,dirty=true,settled=false,meshWork=false;
  let requests=0,transferredRuns=0,cachedTiles=0,builds=0,coreCells=0;
  let preparing=0;
  const isPaused=()=>!preparing&&paused();
  const distance=key=>Math.hypot(...key.map((n,a)=>Math.max(n*TILE_STUDS-point.getComponent(a),0,point.getComponent(a)-(n+1)*TILE_STUDS)));
  const release=record=>{if(record.root){record.root.userData.terrainController.dispose();root.remove(record.root);record.root=null;}};
  const report=()=>{invalidate();};
  function makePlan() {
    const next=new Map();
    const min=loading?point.toArray().map(n=>Math.floor((n-128)/TILE_STUDS)):region.min.map(n=>n/TILE_STUDS);
    const max=loading?point.toArray().map(n=>Math.floor((n+128)/TILE_STUDS)+1):region.max.map(n=>n/TILE_STUDS);
    for(let z=min[2];z<max[2];z++)for(let y=min[1];y<max[1];y++)for(let x=min[0];x<max[0];x++) {
      const key=[x,y,z];
      if(key.some(n=>Math.abs(n)>772)||(!info.autoBounds&&key.some((n,a)=>n*TILE_STUDS<region.min[a]||n*TILE_STUDS>=region.max[a])))continue;
      const d=distance(key);if(!loading||d<=128)next.set(tileKey(key),{key,distance:d});
    }
    wanted=new Map([...next].sort((a,b)=>a[1].distance-b[1].distance));
    bounds.min.fromArray(region.min);bounds.max.fromArray(region.max);
    dirty=false;
  }
  function build(record) {
    if(record.root||!record.packet.runs.length)return;
    const decoded=decodeTerrainTile(record.packet);
    record.root=addTerrain(root,decoded.data,{samples:decoded.samples,owned:decoded.owned});
    record.root.userData.terrainTile=record.packet.key.join(',');builds++;
  }
  function trim() {
    if(!loading)return;
    for(const record of records.values())if(distance(record.packet.key)>192)release(record);
    // ponytail: 64 compressed offscreen tiles; increase only for measured backtracking.
    for(const [id,record] of records)if(records.size>64&&!wanted.has(id)&&!record.root)records.delete(id);
  }
  function expand() {
    if(loading||!info.autoBounds)return false;
    coreCells=0;for(const id of wanted.keys())coreCells+=records.get(id)?.packet.coreCount||0;
    if(coreCells>=info.estimatedCells)return false;
    const low=[false,false,false],high=[false,false,false];
    for(const id of wanted.keys()) {
      const occupied=records.get(id)?.occupied;
      if(occupied)for(let a=0;a<3;a++){low[a] ||= occupied.min[a]<=region.min[a];high[a] ||= occupied.max[a]>=region.max[a];}
    }
    // Grow touched faces first. If nothing touches, search outward for disconnected islands.
    const disconnected=![...low,...high].some(Boolean);
    const padding=region.max.map((n,a)=>Math.max(TILE_STUDS,(n-region.min[a])/2));
    region=terrainBounds({min:region.min.map((n,a)=>n-(low[a]||disconnected?padding[a]:0)),max:region.max.map((n,a)=>n+(high[a]||disconnected?padding[a]:0))});
    makePlan();return true;
  }
  function occupiedBounds() {
    bounds.makeEmpty();
    for(const id of wanted.keys()){const occupied=records.get(id)?.occupied;if(occupied){bounds.expandByPoint(new THREE.Vector3(...occupied.min));bounds.expandByPoint(new THREE.Vector3(...occupied.max));}}
    if(bounds.isEmpty()){bounds.min.fromArray(region.min);bounds.max.fromArray(region.max);}
  }
  async function pump(generation) {
    while(!dead&&generation===serial&&!isPaused()) {
      if(dirty)makePlan();
      const batch=[];for(const entry of wanted)if(!records.has(entry[0])){batch.push(entry);if(batch.length===4)break;}
      if(!batch.length){if(expand())continue;occupiedBounds();settled=true;return;}
      abort=new AbortController();
      const response=await request({action:'read',session:info.session,revision:info.revision,keys:batch.map(([,item])=>item.key)},abort.signal);
      if(dead||generation!==serial)return;
      validateResponse({session:info.session,revision:info.revision,keys:batch.map(([,item])=>item.key)},response);
      if(response.cachedTiles!==batch.length)requests++;
      cachedTiles+=response.cachedTiles||0;
      transferredRuns+=response.transferredRuns??response.tiles.reduce((sum,packet)=>sum+packet.runs.length,0);
      for(const packet of response.tiles) {
        if(dead||generation!==serial)return;
        const record={packet,root:null,occupied:terrainTileCore(packet).bounds};records.set(tileKey(packet.key),record);
        if(isPaused())meshWork=true;
        else if(!loading||wanted.has(tileKey(packet.key)))build(record);
        if(record.root){
          report();
          // Yield after geometry work; empty packets have nothing to paint.
          await new Promise(resolve=>setTimeout(resolve,0));
        }
      }
      trim();
    }
  }
  function schedule() {
    if(running||dead||error||isPaused())return;
    const generation=serial;
    const pending=Promise.resolve().then(()=>pump(generation)).catch(cause=>{
      if(!dead&&generation===serial){error=cause instanceof Error?cause.message:String(cause);report();}
    }).finally(()=>{if(running===pending){running=null;abort=null;if(generation!==serial&&!dead)schedule();report();}});
    running=pending;
  }
  const controller={
    stream:true,bounds,
    get disposed(){return dead;},
    setData(next) {
      validateTerrainStream(next);
      if(info&&JSON.stringify(info)===JSON.stringify(next))return controller;
      const reset=!info||info.session!==next.session||info.revision!==next.revision;
      serial++;abort?.abort();
      if(reset){records.forEach(release);records.clear();requests=transferredRuns=cachedTiles=builds=coreCells=0;}
      info=structuredClone(next);region=structuredClone(next.region);error=null;dirty=true;settled=false;report();return controller;
    },
    setChunkLoading(value,nextPoint=point) {
      if(typeof value!=='boolean')throw Error('chunkLoading must be boolean');
      loading=value;dirty=true;settled=false;error=null;return controller.update(nextPoint);
    },
    update(nextPoint=point,budget=2) {
      if(dead||isPaused())return false;
      if(point.distanceToSquared(nextPoint)>.000001){point.copy(nextPoint);dirty=true;settled=false;}
      const changedPlan=dirty;if(dirty)makePlan();
      let built=0;
      if(changedPlan||meshWork) {
        meshWork=false;
        for(const id of wanted.keys()){const record=records.get(id);if(record&&!record.root&&record.packet.runs.length){if(built>=budget){meshWork=true;break;}build(record);built++;}}
        trim();
      }
      if(!running&&!error&&!settled)schedule();
      return built>0;
    },
    async ready() {
      // Explicit captures still finish while an interactive tab is hidden.
      preparing++;
      try {
        controller.update(point,Infinity);
        while(running){await running;controller.update(point,Infinity);}
        if(error)throw Error(error);
      } finally {preparing--;}
    },
    stats() {
      let loaded=0,cells=0;for(const id of wanted.keys()){const record=records.get(id);if(record){loaded++;cells+=record.packet.coreCount;}}
      return {stream:true,total:wanted.size,resident:loaded,meshes:root.children.reduce((sum,tile)=>sum+tile.children.length,0),builds,chunkLoading:loading,loading:Boolean(running),complete:!running&&!error&&settled&&!meshWork&&loaded===wanted.size,cells,estimatedCells:info.estimatedCells,coverage:loading?'near camera':info.autoBounds?'native cell-count estimate':'explicit bounds',region:structuredClone(region),requests,transferredRuns,cachedTiles,error};
    },
    dispose(){if(dead)return;dead=true;serial++;abort?.abort();records.forEach(release);records.clear();},
  };
  root.userData.terrainController=controller;
  controller.setData(initial);parent.add(root);controller.update(point);return root;
}
