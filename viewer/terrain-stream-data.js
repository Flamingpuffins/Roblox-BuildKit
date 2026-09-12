import { validateTerrain } from './terrain-data.js';

export const TILE_CELLS = 32, TILE_STUDS = 128, TILE_HALO = 2, TILE_SIDE = 36, MAX_TERRAIN_TILES = 4096;
const vector = value => Array.isArray(value) && value.length === 3 && value.every(Number.isFinite);
export function tileKey(value) {
  if (!vector(value) || value.some(n => !Number.isInteger(n) || Math.abs(n) > 772)) throw Error('Invalid terrain tile key');
  return value.join(',');
}
export function terrainBounds(value) {
  if (!value || !vector(value.min) || !vector(value.max) || value.min.some((n,a) => n >= value.max[a] || Math.abs(n)>99000 || Math.abs(value.max[a])>99000)) throw Error('Invalid terrain bounds');
  const min=value.min.map(n=>Math.floor(n/TILE_STUDS)*TILE_STUDS),max=value.max.map(n=>Math.ceil(n/TILE_STUDS)*TILE_STUDS);
  if(max.reduce((n,v,a)=>n*(v-min[a])/TILE_STUDS,1)>MAX_TERRAIN_TILES) throw Error('Terrain bounds exceed 4096 tiles; narrow bounds or use nearby loading');
  return {min,max};
}
export function validateTerrainStream(info) {
  if (!info || info.kind!=='terrain-stream' || info.version!==1 || typeof info.session!=='string' || !info.session.length || info.session.length>128 || !Number.isSafeInteger(info.revision) || info.revision<0 || info.chunkCells!==TILE_CELLS || info.halo!==TILE_HALO || typeof info.autoBounds!=='boolean' || !Number.isSafeInteger(info.estimatedCells) || info.estimatedCells<0) throw Error('Invalid terrain stream descriptor; reload the Studio plugin');
  const region=terrainBounds(info.region);
  if(region.min.some((n,a)=>n!==info.region.min[a]||region.max[a]!==info.region.max[a]))throw Error('Terrain stream bounds are not tile-aligned');
  return info;
}
export function validateTerrainTile(packet) {
  tileKey(packet?.key);
  validateTerrain({version:1,resolution:4,origin:[0,0,0],dimensions:[TILE_SIDE,TILE_SIDE,TILE_SIDE],palette:packet.palette,cells:[]});
  if(!Array.isArray(packet.runs)||packet.runs.length>TILE_SIDE**3||!Number.isInteger(packet.coreCount)||packet.coreCount<0||packet.coreCount>TILE_CELLS**3)throw Error('Invalid terrain tile samples');
  let end=0;
  for(const run of packet.runs) {
    if(!Array.isArray(run)||run.length!==4||!Number.isInteger(run[0])||!Number.isInteger(run[1])||run[0]<end||run[1]<1||run[0]+run[1]>TILE_SIDE**3||!Number.isInteger(run[2])||!packet.palette[run[2]]||!Number.isFinite(run[3])||run[3]<=0||run[3]>1)throw Error('Invalid terrain tile run');
    end=run[0]+run[1];
  }
  if(terrainTileCore(packet).count!==packet.coreCount)throw Error('Terrain tile occupancy count mismatch');
  return packet;
}
export function terrainTileCore(packet) {
  let count=0;const min=[Infinity,Infinity,Infinity],max=[-Infinity,-Infinity,-Infinity];
  // Count intersections by x-row, not voxel (uniform runs stay cheap).
  for(const run of packet.runs) {
    const end=run[0]+run[1];
    for(let row=Math.floor(run[0]/TILE_SIDE);row<=Math.floor((end-1)/TILE_SIDE);row++) {
      const y=row%TILE_SIDE,z=Math.floor(row/TILE_SIDE);
      if(y<TILE_HALO||y>=TILE_HALO+TILE_CELLS||z<TILE_HALO||z>=TILE_HALO+TILE_CELLS)continue;
      const start=Math.max(run[0]-row*TILE_SIDE,TILE_HALO),stop=Math.min(end-row*TILE_SIDE,TILE_HALO+TILE_CELLS);
      if(stop<=start)continue;
      count+=stop-start;
      min[0]=Math.min(min[0],start);min[1]=Math.min(min[1],y);min[2]=Math.min(min[2],z);
      max[0]=Math.max(max[0],stop);max[1]=Math.max(max[1],y+1);max[2]=Math.max(max[2],z+1);
    }
  }
  return {count,bounds:count?{min:min.map((n,a)=>packet.key[a]*TILE_STUDS+(n-TILE_HALO)*4),max:max.map((n,a)=>packet.key[a]*TILE_STUDS+(n-TILE_HALO)*4)}:null};
}
export function decodeTerrainTile(packet) {
  validateTerrainTile(packet);
  const density=new Float32Array(TILE_SIDE**3),paletteIds=new Uint8Array(TILE_SIDE**3);
  for(const [start,length,material,amount] of packet.runs) {density.fill(amount,start,start+length);paletteIds.fill(material+1,start,start+length);}
  return {
    data:{version:1,resolution:4,origin:packet.key.map(n=>n*TILE_STUDS-TILE_HALO*4),dimensions:[TILE_SIDE,TILE_SIDE,TILE_SIDE],palette:packet.palette,cells:[]},
    samples:{density,paletteIds},owned:{offset:[TILE_HALO,TILE_HALO,TILE_HALO],dimensions:[TILE_CELLS,TILE_CELLS,TILE_CELLS]},
  };
}
