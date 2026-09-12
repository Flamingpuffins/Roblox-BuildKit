import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import * as THREE from 'three';
// @ts-ignore browser module
import { addTerrain } from '../viewer/terrain.js';
import { DEFAULT_DIRECTOR_SCENE, directorSceneSchema, terrainRegionSchema, terrainSchema } from '../src/director.js';
import { DirectorStudioStore } from '../src/director-studio.js';

const fixture = () => ({ version: 1, resolution: 4, origin: [-4,0,8], dimensions: [2,1,1], palette: [{ name:'Grass', color:[40,120,30], opacity:1 }], cells: [[0,0,0,0,1],[1,0,0,0,1]] });
describe('bounded Director terrain', () => {
  it('matches the native plaza surface without translating terrain or raising water', () => {
    // Studio raycasts: full Ground cells below Y=0 produce a surface at Y=2;
    // the same full-cell Water boundary stays at Y=0 (2026-09-09).
    const terrain={...fixture(),origin:[-16,-32,-16],dimensions:[8,8,8],cells:[] as number[][]};
    for(let z=0;z<8;z++)for(let y=0;y<8;y++)for(let x=0;x<8;x++)terrain.cells.push([x,y,z,0,1]);
    terrain.palette[0]={name:'Ground',color:[80,65,40],opacity:1};
    const solid=addTerrain(new THREE.Group(),terrain);
    solid.updateMatrixWorld(true);
    const hit=new THREE.Raycaster(new THREE.Vector3(0,100,0),new THREE.Vector3(0,-1,0)).intersectObject(solid,true)[0];
    expect(hit.point.y).toBeCloseTo(2,4);
    expect(1.7-hit.point.y).toBeCloseTo(-.3,4); // native path underside
    const bounds=new THREE.Box3().setFromObject(solid);
    expect(bounds.min.x).toBeCloseTo(-18,4);expect(bounds.max.x).toBeCloseTo(18,4);
    expect(bounds.min.y).toBeCloseTo(-34,4); // expand outward, do not translate upward
    terrain.palette[0]={name:'Water',color:[10,90,190],opacity:.6};
    const water=addTerrain(new THREE.Group(),terrain);
    expect(new THREE.Box3().setFromObject(water).max.y).toBeCloseTo(0,4);
    solid.userData.terrainController.dispose();water.userData.terrainController.dispose();
  });
  it('reconstructs smooth occupancy surfaces at world coordinates and persists in shots', () => {
    const terrain = fixture(), group = addTerrain(new THREE.Group(), terrain);
    expect(group.children).toHaveLength(1);
    expect(group.children[0].geometry.getAttribute('position').count).toBeGreaterThan(0);
    const bounds = new THREE.Box3().setFromObject(group);
    // The two-cell fixture has diagonal Y/Z normals: outward displacement is sqrt(2) there.
    bounds.min.toArray().forEach((n, i) => expect(n).toBeCloseTo([-6,-Math.SQRT2,8-Math.SQRT2][i], 4));
    bounds.max.toArray().forEach((n, i) => expect(n).toBeCloseTo([6,4+Math.SQRT2,12+Math.SQRT2][i], 4));
    expect(directorSceneSchema.parse({ ...DEFAULT_DIRECTOR_SCENE, terrain }).terrain).toEqual(terrain);
    const geometry = group.children[0].geometry;
    const normals = geometry.getAttribute('normal');
    expect(Array.from({ length:normals.count }, (_, i) => Math.abs(normals.getX(i)) > .01 && Math.abs(normals.getY(i)) > .01).some(Boolean)).toBe(true);
  });
  it('retains partial occupancy, transparent water, and empty regions', () => {
    const terrain = fixture(); terrain.cells = [[0,0,0,0,.75]]; terrain.palette[0] = { name:'Water', color:[10,90,190], opacity:.6 };
    const group = addTerrain(new THREE.Group(), terrain);
    expect(new THREE.Box3().setFromObject(group).max.y).toBeCloseTo(2 + 4 / 3, 4);
    expect(group.children[0].material.opacity).toBe(.6); expect(group.children[0].material.depthWrite).toBe(false);
    const scene=new THREE.Scene(),water=group.children[0];scene.userData.mirrorLighting=true;
    water.onBeforeRender(null,scene);expect(water.material.roughness).toBe(.65);
    expect(water.material.specularIntensity).toBe(.08);
    scene.userData.mirrorLighting=false;water.onBeforeRender(null,scene);expect(water.material.roughness).toBe(.25);
    expect(water.material.specularIntensity).toBe(1);
    expect(addTerrain(new THREE.Group(), { ...terrain, cells:[], palette:[] }).children).toHaveLength(0);
  });
  it('joins chunk borders without duplicate faces or normal seams and preserves distant terrain', () => {
    const terrain = fixture(); terrain.origin = [0,0,0]; terrain.dimensions = [40,4,4]; terrain.cells = [];
    for (let x=0; x<40; x++) for (let y=0; y<3; y++) for (let z=0; z<4; z++) terrain.cells.push([x,y,z,0,y===2 ? .65 : 1]);
    const group = addTerrain(new THREE.Group(), terrain), triangles = new Set(), edges = new Map<string, number>(), seam = new Map<string, number[]>();
    expect(new THREE.Box3().setFromObject(group).max.x).toBeCloseTo(160+2/Math.hypot(1,(1-.65)/2), 4);
    expect(group.children.length).toBeGreaterThan(1);
    for (const mesh of group.children) {
      const p = mesh.geometry.attributes.position, n = mesh.geometry.attributes.normal;
      const point = (i:number) => [p.getX(i),p.getY(i),p.getZ(i)].map(v=>v.toFixed(4)).join(',');
      for (let i=0; i<p.count; i+=3) {
        const points = [point(i),point(i+1),point(i+2)];
        const triangle = [...points].sort().join('|'); expect(triangles.has(triangle)).toBe(false); triangles.add(triangle);
        for (let e=0;e<3;e++) { const edge=[points[e],points[(e+1)%3]].sort().join('|'); edges.set(edge,(edges.get(edge)||0)+1); }
      }
      for (let i=0; i<p.count; i++) if (Math.abs(p.getX(i)-62)<.0001) {
        const key=point(i), normal=[n.getX(i),n.getY(i),n.getZ(i)];
        if (seam.has(key)) normal.forEach((v,a)=>expect(v).toBeCloseTo(seam.get(key)![a],5)); else seam.set(key,normal);
      }
    }
    expect(seam.size).toBeGreaterThan(0);
    expect([...edges.values()].every(count=>count===2)).toBe(true);
    expect(terrainRegionSchema.safeParse({min:[0,0,0],max:[512,128,512]}).success).toBe(true);
  });
  it('fails closed on malformed, duplicate, out-of-bounds, or oversized captures', () => {
    for (const patch of [{ resolution:8 }, { origin:[NaN,0,0] }, { dimensions:[256,256,256] }, { cells:[[2,0,0,0,1]] }, { cells:[[0,0,0,1,1]] }, { cells:[[0,0,0,0,0]] }, { cells:[[0,0,0,0,1],[0,0,0,0,1]] }]) expect(terrainSchema.safeParse({ ...fixture(), ...patch }).success).toBe(false);
    expect(terrainRegionSchema.safeParse({ min:[0,0,0], max:[0,4,4] }).success).toBe(false);
    expect(terrainRegionSchema.safeParse({ min:[0,0,0], max:[1024,1024,1024] }).success).toBe(false);
    expect(terrainRegionSchema.parse({ min:[-1,-1,-1], max:[1,1,1] }).min).toEqual([-1,-1,-1]);
  });
  it('uses read-only scene_dump and rejects a stale plugin without altering Studio', async () => {
    const sendCommand = vi.fn().mockResolvedValue({ terrain: fixture() });
    const store = new DirectorStudioStore({ sendCommand, captureView: vi.fn() });
    const region = { min:[-4,0,8], max:[4,4,12] };
    expect(await store.captureTerrain(region)).toEqual(fixture());
    expect(sendCommand).toHaveBeenCalledExactlyOnceWith('scene_dump', { target:'Workspace.Terrain', terrainRegion:region });
    sendCommand.mockResolvedValue({ parts:[], omittedTerrain:1 });
    await expect(store.captureTerrain(region)).rejects.toThrow();
  });
  it('reuses unchanged chunks, invalidates halo neighbors, and releases actual geometry when streaming', () => {
    const terrain=fixture();terrain.origin=[0,0,0];terrain.dimensions=[128,4,4];terrain.cells=[];
    for(let x=0;x<128;x++)for(let y=0;y<3;y++)for(let z=0;z<4;z++)terrain.cells.push([x,y,z,0,y===2?.65:1]);
    const group=addTerrain(new THREE.Group(),terrain),controller=group.userData.terrainController;
    const original=new Map(group.children.map(mesh=>[mesh.userData.terrainChunk,mesh.geometry.uuid]));
    const builds=controller.stats().builds;
    controller.setData(structuredClone(terrain));controller.ready();
    expect(controller.stats().builds).toBe(builds);
    expect(group.children.every(mesh=>original.get(mesh.userData.terrainChunk)===mesh.geometry.uuid)).toBe(true);
    terrain.cells.find(cell=>cell[0]===15&&cell[1]===2&&cell[2]===2)![4]=.9;
    controller.setData(terrain);controller.ready();
    expect(controller.stats().builds-builds).toBe(2); // shared density/normal halo
    expect(group.children.find(mesh=>mesh.userData.terrainChunk==='31,-1,-1').geometry.uuid).toBe(original.get('31,-1,-1'));
    const far=group.children.find(mesh=>mesh.userData.terrainChunk==='111,-1,-1'), disposed=vi.spyOn(far.geometry,'dispose');
    controller.setChunkLoading(true,new THREE.Vector3(0,0,0));controller.ready();
    expect(disposed).toHaveBeenCalledOnce();expect(group.children).not.toContain(far);
    const streamed=controller.stats();expect(streamed.resident).toBeLessThan(streamed.total);
    controller.update(new THREE.Vector3(500,0,0));
    expect(group.children.some(mesh=>mesh.userData.terrainChunk==='111,-1,-1')).toBe(true);
    controller.setChunkLoading(false);expect(controller.stats().resident).toBe(controller.stats().total);
    const restored=group.children.find(mesh=>mesh.userData.terrainChunk==='111,-1,-1');
    expect(restored.geometry.uuid).not.toBe(far.geometry.uuid);
    controller.dispose();expect(group.children).toHaveLength(0);expect(controller.disposed).toBe(true);
  });
  it('captures native chunks with global indices and rejects oversized requests before reading', async () => {
    const { LuauState } = await import('../viewer/vendor/luau-web/src/index.js?runtime=asyncify');
    const state = await LuauState.createAsync();
    const source = readFileSync(new URL('../plugin/src/110-poll.luau', import.meta.url), 'utf8');
    const capture = source.slice(source.indexOf('local function captureTerrain('), source.indexOf('local function captureEnvironment('));
    try {
      const run = state.loadstring(`
        local Vector3, mt = {}, {}
        function Vector3.new(x,y,z) return setmetatable({X=x,Y=y,Z=z},mt) end
        mt.__add=function(a,b) return Vector3.new(a.X+b.X,a.Y+b.Y,a.Z+b.Z) end
        mt.__mul=function(a,b) return Vector3.new(a.X*b,a.Y*b,a.Z*b) end
        local Region3={new=function(lo,hi) return {lo=lo,hi=hi} end}
        local Enum={Material={Air={Name='Air'},Grass={Name='Grass'},Water={Name='Water'}}}
        local function vector3Table(v) return {v[1],v[2],v[3]} end
        local reads, workspace = 0, {Terrain={}}
        function workspace.Terrain:GetMaterialColor() return {R=.2,G=.5,B=.1} end
        function workspace.Terrain:ReadVoxels(region,resolution)
          reads+=1; assert(resolution==4)
          local sx,sy,sz=(region.hi.X-region.lo.X)/4,(region.hi.Y-region.lo.Y)/4,(region.hi.Z-region.lo.Z)/4
          assert(sx<=32 and sy<=32 and sz<=32)
          local m,o={},{}
          for x=1,sx do m[x]={};o[x]={}; for y=1,sy do m[x][y]={};o[x][y]={}; for z=1,sz do
            local gx=region.lo.X/4+x-1
            local full=gx==31 or gx==32 or gx==64
            m[x][y][z]=full and Enum.Material.Grass or Enum.Material.Air; o[x][y][z]=full and .75 or 0
          end end end
          return m,o
        end
        ${capture}
        local result=captureTerrain({min={0,0,0},max={260,4,4}})
        assert(reads==3 and #result.cells==3 and #result.palette==1)
        assert(result.cells[1][1]==31 and result.cells[2][1]==32 and result.cells[3][1]==64)
        assert(result.cells[2][4]==0 and result.cells[2][5]==.75)
        assert(not pcall(captureTerrain,{min={0,0,0},max={1024,1024,1024}}) and reads==3)
        return true
      `, 'chunked-terrain-capture', true);
      expect(await run()).toEqual([true]);
    } finally { state.destroy(); }
  });
});
