// Shared validators keep the bridge and browser transport contract identical.
// @ts-ignore browser module
import { terrainBounds, tileKey, validateTerrainStream, validateTerrainTile } from '../viewer/terrain-stream-data.js';

type Bridge = { sendCommand(action: string, args: unknown, timeout: number): Promise<any> };
// Process-owned only: no browser/disk persistence; exit/crash starts the next server cold.
const caches=new WeakMap<Bridge,{identity:string; packets:Map<string,any>}>();
const CACHE_TILES=512, CACHE_TILE_BYTES=128*1024;
function cacheFor(bridge:Bridge,session:string,revision:number) {
  const identity=JSON.stringify([session,revision]);
  let cache=caches.get(bridge);
  if(!cache||cache.identity!==identity){cache={identity,packets:new Map()};caches.set(bridge,cache);}
  return cache;
}
export async function terrainStreamRequest(bridge: Bridge, input: any) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Invalid terrain stream request');
  if (input.action === 'info') {
    if (input.refresh !== undefined && typeof input.refresh !== 'boolean') throw new Error('Invalid terrain refresh flag');
    const region = input.region == null ? undefined : terrainBounds(input.region);
    const info=validateTerrainStream(await bridge.sendCommand('terrain_stream', { action:'info', ...(region ? {region} : {}), refresh:input.refresh === true }, 30_000));
    if(input.refresh)caches.delete(bridge);
    cacheFor(bridge,info.session,info.revision);
    return info;
  }
  if (input.action !== 'read' || typeof input.session !== 'string' || !input.session.length || input.session.length>128 || !Number.isSafeInteger(input.revision) || input.revision<0 || !Array.isArray(input.keys) || input.keys.length<1 || input.keys.length>4) throw new Error('Invalid terrain read request');
  const ids = input.keys.map(tileKey);
  if (new Set(ids).size !== ids.length) throw new Error('Duplicate terrain tile key');
  const cache=cacheFor(bridge,input.session,input.revision), tiles=new Map<string,any>();
  for(const id of ids)if(cache.packets.has(id)){
    const packet=cache.packets.get(id);tiles.set(id,packet);
    cache.packets.delete(id);cache.packets.set(id,packet);
  }
  const cachedTiles=tiles.size,missing=input.keys.filter((key:number[])=>!tiles.has(tileKey(key)));
  const result=missing.length?await bridge.sendCommand('terrain_stream', { action:'read', session:input.session, revision:input.revision, keys:missing }, 30_000):{version:1,session:input.session,revision:input.revision,tiles:[]};
  if (!result || result.version!==1 || result.session!==input.session || result.revision!==input.revision || !Array.isArray(result.tiles) || result.tiles.length!==missing.length) throw new Error('Terrain snapshot changed or incomplete response; refresh terrain');
  if(caches.get(bridge)!==cache)throw new Error('Terrain snapshot changed; refresh terrain');
  const returned=new Set<string>();
  for (const packet of result.tiles) {
    validateTerrainTile(packet);
    const id=tileKey(packet.key);
    if (!missing.some((key:number[])=>tileKey(key)===id) || returned.has(id)) throw new Error('Terrain response tile mismatch');
    returned.add(id);
  }
  // Validate the entire response before admitting any packet into the cache.
  for(const packet of result.tiles){
    const id=tileKey(packet.key);tiles.set(id,packet);
    // ponytail: 512 x 128 KiB encoded payloads; oversized tiles bypass this bounded LRU.
    if(Buffer.byteLength(JSON.stringify(packet))<=CACHE_TILE_BYTES)cache.packets.set(id,structuredClone(packet));
    while(cache.packets.size>CACHE_TILES)cache.packets.delete(cache.packets.keys().next().value!);
  }
  return {...result,tiles:ids.map((id:string)=>structuredClone(tiles.get(id))),cachedTiles,transferredRuns:result.tiles.reduce((sum:number,packet:any)=>sum+packet.runs.length,0)};
}
