import { describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { readFileSync } from 'node:fs';
// @ts-ignore browser module
import { addTerrain } from '../viewer/terrain.js';
// @ts-ignore browser module
import { addTerrainStream } from '../viewer/terrain-stream.js';
// @ts-ignore browser module
import { decodeTerrainTile, terrainBounds, validateTerrainTile } from '../viewer/terrain-stream-data.js';
import { terrainStreamRequest } from '../src/terrain-stream.js';

const palette=[{name:'Grass',color:[40,120,30],opacity:1},{name:'Water',color:[30,80,180],opacity:.6}];
const info=(patch={})=>({version:1,kind:'terrain-stream',session:'test-session',revision:1,chunkCells:32,halo:2,estimatedCells:0,autoBounds:false,region:{min:[0,0,0],max:[384,128,128]},...patch});
function packet(key:number[], sample:(x:number,y:number,z:number)=>number[]|null=()=>null) {
  const runs:number[][]=[];let coreCount=0,last:number[]|undefined,index=0;
  for(let z=0;z<36;z++)for(let y=0;y<36;y++)for(let x=0;x<36;x++,index++) {
    const cell=sample(key[0]*32+x-2,key[1]*32+y-2,key[2]*32+z-2);
    if(!cell){last=undefined;continue;}
    if(last&&last[0]+last[1]===index&&last[2]===cell[0]&&last[3]===cell[1])last[1]++;
    else {last=[index,1,...cell];runs.push(last);}
    if(x>=2&&x<34&&y>=2&&y<34&&z>=2&&z<34)coreCount++;
  }
  return {key,palette,runs,coreCount};
}
const response=(request:any,tiles:any[])=>({version:1,session:request.session,revision:request.revision,tiles});

describe('progressive lossless terrain transport',()=>{
  it('pauses hidden loading/meshing, resumes cached replies, and lets explicit captures finish',async()=>{
    let hidden=true,finish:any;
    const read=vi.fn((args:any)=>new Promise(resolve=>{finish=()=>resolve(response(args,args.keys.map((key:number[])=>packet(key,(x,y,z)=>x===0&&y===0&&z===0?[0,1]:null))));}));
    const root=addTerrainStream(new THREE.Group(),info(),{request:read,paused:()=>hidden}),c=root.userData.terrainController;
    try {
      await Promise.resolve();expect(read).not.toHaveBeenCalled();expect(c.update()).toBe(false);expect(c.stats().complete).toBe(false);
      hidden=false;c.update();await Promise.resolve();expect(read).toHaveBeenCalledOnce();
      hidden=true;finish();await new Promise(resolve=>setTimeout(resolve,0));
      expect(c.stats()).toMatchObject({resident:3,builds:0,complete:false});
      hidden=false;c.update();await c.ready();expect(c.stats()).toMatchObject({complete:true,builds:1});expect(read).toHaveBeenCalledOnce();
      hidden=true;c.setData(info({revision:2}));
      const ready=c.ready();await Promise.resolve();finish();await ready;
      expect(c.stats()).toMatchObject({complete:true,builds:1});expect(read).toHaveBeenCalledTimes(2);
    } finally {c.dispose();}
  });
  it('accepts empty tiles without scheduling per-tile paint timers',async()=>{
    const timers=vi.spyOn(globalThis,'setTimeout');
    const c=addTerrainStream(new THREE.Group(),info(),{request:async(args:any)=>response(args,args.keys.map((key:number[])=>packet(key)))}).userData.terrainController;
    try{await c.ready();expect(c.stats()).toMatchObject({complete:true,resident:3,builds:0});expect(timers).not.toHaveBeenCalled();}
    finally{c.dispose();timers.mockRestore();}
  });
  it('bounds the process cache, isolates replies, and refreshes without persistent storage',async()=>{
    const bridge={sendCommand:vi.fn(async(_action:string,args:any)=>args.action==='info'?info():response(args,args.keys.map((key:number[])=>packet(key))))};
    const read=(x:number)=>terrainStreamRequest(bridge,{action:'read',session:'test-session',revision:1,keys:[[x,0,0]]});
    const first=await read(0);first.tiles[0].palette[0].name='Mutated caller';
    expect((await read(0)).tiles[0].palette[0].name).toBe('Grass');
    expect(bridge.sendCommand).toHaveBeenCalledTimes(1);
    for(let x=1;x<=512;x++)await read(x);
    expect((await read(512)).cachedTiles).toBe(1);
    expect((await read(0)).cachedTiles).toBe(0); // oldest packet evicted
    await terrainStreamRequest(bridge,{action:'info',refresh:true});
    expect((await read(0)).cachedTiles).toBe(0);
    // Same native session/revision, new server/bridge lifetime: always cold.
    expect((await terrainStreamRequest({sendCommand:bridge.sendCommand},{action:'read',session:'test-session',revision:1,keys:[[0,0,0]]})).cachedTiles).toBe(0);
  });
  it('validates exact runs, counts, bounds, and strict request/response identity',async()=>{
    const full={key:[0,0,0],palette,runs:[[0,36**3,0,.1234567890123456]],coreCount:32**3};
    expect(validateTerrainTile(full)).toBe(full);
    expect(decodeTerrainTile(full).samples.density[123]).toBe(Math.fround(full.runs[0][3]));
    for(const patch of [{key:[NaN,0,0]},{runs:[[0,36**3+1,0,1]]},{runs:[[0,2,0,1],[1,2,0,1]]},{runs:[[0,1,99,1]]},{runs:[[0,1,0,NaN]]},{coreCount:1}])expect(()=>validateTerrainTile({...full,...patch})).toThrow();
    expect(()=>terrainBounds({min:[0,0,0],max:[100000,100000,100000]})).toThrow();
    const read={action:'read',session:'test-session',revision:1,keys:[[0,0,0]]};
    const bridge={sendCommand:vi.fn().mockResolvedValue(response(read,[full]))};
    expect(await terrainStreamRequest(bridge,read)).toEqual({...response(read,[full]),cachedTiles:0,transferredRuns:1});
    for(const patch of [{keys:[[0,0,0],[0,0,0]]},{keys:[[Infinity,0,0]]},{keys:Array(5).fill([0,0,0])},{revision:-1}])await expect(terrainStreamRequest(bridge,{...read,...patch})).rejects.toThrow();
    expect(bridge.sendCommand).toHaveBeenCalledTimes(1);
    bridge.sendCommand.mockResolvedValue({...response(read,[full]),session:'another-place'});
    await expect(terrainStreamRequest(bridge,{...read,keys:[[1,0,0]]})).rejects.toThrow();
    bridge.sendCommand.mockResolvedValue(response(read,[{...full,key:[1,0,0]}]));
    await expect(terrainStreamRequest(bridge,{...read,keys:[[2,0,0]]})).rejects.toThrow();
  });

  it('matches monolithic geometry, normals and materials across positive/negative tile seams',()=>{
    const sample=(x:number,y:number,z:number)=>x>=-2&&x<42&&y>=-1&&y<3&&z>=-2&&z<4?[x<20?0:1,y===2?.65:1]:null;
    const data={version:1,resolution:4,origin:[-128,-128,-128],dimensions:[96,64,64],palette,cells:[] as number[][]};
    for(let z=0;z<64;z++)for(let y=0;y<64;y++)for(let x=0;x<96;x++){const cell=sample(x-32,y-32,z-32);if(cell)data.cells.push([x,y,z,...cell]);}
    const original=addTerrain(new THREE.Group(),data),tiled=new THREE.Group();
    for(let z=-1;z<=0;z++)for(let y=-1;y<=0;y++)for(let x=-1;x<=1;x++) {
      const tile=decodeTerrainTile(packet([x,y,z],sample));addTerrain(tiled,tile.data,{samples:tile.samples,owned:tile.owned});
    }
    const signature=(root:any)=>{
      const triangles:string[]=[];
      root.traverse((mesh:any)=>{
        if(!mesh.geometry)return;
        const p=mesh.geometry.attributes.position,n=mesh.geometry.attributes.normal,c=mesh.geometry.attributes.color;
        const vertex=(i:number)=>[p.getX(i),p.getY(i),p.getZ(i),n.getX(i),n.getY(i),n.getZ(i),...(c?[c.getX(i),c.getY(i),c.getZ(i)]:[])].map(v=>v.toFixed(5)).join(',');
        const material=[mesh.material.userData.materialName,mesh.material.color.getHex(),mesh.material.opacity,mesh.material.transparent,mesh.material.depthWrite].join(',');
        for(let i=0;i<p.count;i+=3)triangles.push([vertex(i),vertex(i+1),vertex(i+2)].sort().join('|')+material);
      });return triangles.sort();
    };
    expect(signature(tiled)).toEqual(signature(original));
    expect(new Set(signature(tiled)).size).toBe(signature(tiled).length);
    original.userData.terrainController.dispose();for(const tile of [...tiled.children])tile.userData.terrainController.dispose();
  });

  it('loads all explicit tiles, skips empty geometry, caches reads and unloads/reloads nearby meshes',async()=>{
    const read=vi.fn(async(args:any)=>response(args,args.keys.map((key:number[])=>packet(key,(x,y,z)=>y===0&&z===0&&x>=0&&x<96?[0,1]:null))));
    const root=addTerrainStream(new THREE.Group(),info(),{request:read});const c=root.userData.terrainController;
    await c.ready();expect(c.stats()).toMatchObject({complete:true,total:3,resident:3,cells:96});
    const far=root.children.find((n:any)=>n.userData.terrainTile==='2,0,0'),geometry=far.children[0].geometry,dispose=vi.spyOn(geometry,'dispose');
    const requests=read.mock.calls.length;
    c.setChunkLoading(true,new THREE.Vector3(-100,0,0));await c.ready();
    expect(dispose).toHaveBeenCalledOnce();expect(root.children).not.toContain(far);
    c.setChunkLoading(false);await c.ready();
    expect(read.mock.calls.length).toBe(requests);expect(root.children.some((n:any)=>n.userData.terrainTile==='2,0,0')).toBe(true);
    const builds=c.stats().builds;for(let i=0;i<60;i++)expect(c.update()).toBe(false);expect(c.stats().builds).toBe(builds);
    c.dispose();expect(root.children).toHaveLength(0);
  });

  it('expands automatic bounds to find disconnected terrain and reports explicit failures',async()=>{
    const read=vi.fn(async(args:any)=>response(args,args.keys.map((key:number[])=>({key,palette,runs:(key[0]===0||key[0]===2)&&key[1]===0&&key[2]===0?[[2+36*(2+36*2),1,0,1]]:[],coreCount:(key[0]===0||key[0]===2)&&key[1]===0&&key[2]===0?1:0}))));
    const c=addTerrainStream(new THREE.Group(),info({autoBounds:true,estimatedCells:2,region:{min:[0,0,0],max:[128,128,128]}}),{request:read}).userData.terrainController;
    await c.ready();expect(c.stats()).toMatchObject({complete:true,cells:2});expect(c.stats().region.max[0]).toBeGreaterThan(256);
    c.dispose();
    const failed=addTerrainStream(new THREE.Group(),info(),{request:async()=>{throw Error('Disconnected Studio');}}).userData.terrainController;
    await expect(failed.ready()).rejects.toThrow('Disconnected Studio');expect(failed.stats().complete).toBe(false);failed.dispose();
  });

  it('ignores late packets after a snapshot revision or place changes',async()=>{
    let resolve:any;let first=true;
    const read=vi.fn(async(args:any)=>{
      if(first){first=false;return await new Promise(done=>{resolve=()=>done(response(args,args.keys.map((key:number[])=>packet(key))));});}
      return response(args,args.keys.map((key:number[])=>packet(key)));
    });
    const c=addTerrainStream(new THREE.Group(),info(),{request:read}).userData.terrainController;
    await Promise.resolve();c.setData(info({session:'new-place',revision:2}));resolve();await c.ready();
    expect(read.mock.calls.at(-1)![0]).toMatchObject({session:'new-place',revision:2});expect(c.stats().complete).toBe(true);c.dispose();
  });

  it('runs the native encoder with exact samples, caching, invalidation and pre-read validation',async()=>{
    const {LuauState}=await import('../viewer/vendor/luau-web/src/index.js?runtime=asyncify');const state=await LuauState.createAsync();
    const source=readFileSync(new URL('../plugin/src/112-terrain-stream.luau',import.meta.url),'utf8');
    try {
      const run=state.loadstring(`
        local V,mt={},{}
        function V.new(x,y,z)return setmetatable({X=x,Y=y,Z=z},mt)end
        mt.__add=function(a,b)return V.new(a.X+b.X,a.Y+b.Y,a.Z+b.Z)end
        mt.__sub=function(a,b)return V.new(a.X-b.X,a.Y-b.Y,a.Z-b.Z)end
        mt.__mul=function(a,b)return V.new(a.X*b,a.Y*b,a.Z*b)end
        local Vector3=V
        local Region3={new=function(lo,hi)return {lo=lo,hi=hi}end}
        local callbacks={}
        local signal={Connect=function(_,fn)callbacks[#callbacks+1]=fn end}
        local Enum={Material={Air={Name='Air'},Grass={Name='Grass'},Water={Name='Water'}}}
        local reads=0
        local terrain={Changed=signal}
        function terrain:CountCells()return 32768 end
        function terrain:GetMaterialColor()return {R=.2,G=.5,B=.1}end
        function terrain:ReadVoxels(region,resolution)
          reads+=1;assert(resolution==4 and region.hi.X-region.lo.X==144)
          local m,o={},{};for x=1,36 do m[x]={};o[x]={};for y=1,36 do m[x][y]={};o[x][y]={};for z=1,36 do m[x][y][z]=Enum.Material.Grass;o[x][y][z]=.1234567890123456 end end end
          return m,o
        end
        local workspace={Terrain=terrain}
        local game={GetService=function(_,name)if name=='HttpService'then return {GenerateGUID=function()return 'native-test'end}else return {OnUndo=signal,OnRedo=signal}end end}
        local throttled=false
        local task={wait=function(delay)if delay and delay>0 then throttled=true end end}
        local load=function() ${source} end
        local stream=load()
        local d=stream.info({min={0,0,0},max={128,128,128}})
        local request={action='read',session=d.session,revision=d.revision,keys={{0,0,0}}}
        local first=stream.handle(request).tiles[1]
        assert(first.coreCount==32768 and #first.runs==1 and first.runs[1][2]==36^3 and first.runs[1][4]==.1234567890123456)
        stream.handle(request);assert(reads==1 and throttled)
        callbacks[1]();assert(not pcall(stream.handle,request) and reads==1)
        d=stream.info({min={0,0,0},max={128,128,128}});request.revision=d.revision
        request.keys={{0,0,0},{1000,0,0}};assert(not pcall(stream.handle,request)and reads==1)
        request.keys={{0,0,0}};stream.handle(request);assert(reads==2)
        return true
      `,'terrain-stream-native',true);
      expect(await run()).toEqual([true]);
    }finally{state.destroy();}
  });
});
