import { it, expect } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { MeshStudio, runMeshWorker, findMeshBlender, meshDiagnostics } from '../src/mesh-studio.js';
import { meshDocument, emptyMeshDocument } from '../src/mesh-studio-model.js';

it('validates topology IDs and reports loose vertices separately from holes',()=>{
  const doc=meshDocument.parse({version:1,objects:[{id:'test',name:'Test',vertices:[{id:1,co:[0,0,0]},{id:2,co:[1,0,0]},{id:3,co:[0,1,0]},{id:4,co:[0,0,1]}],faces:[{id:1,vertices:[1,2,3]}]}]});
  expect(meshDiagnostics(doc).issues.map(i=>i.code)).toEqual(expect.arrayContaining(['unused-vertices','open-boundary','uv-range']));
  doc.objects[0].faces[0].vertices[0]=999;expect(()=>meshDocument.parse(doc)).toThrow('Invalid face');
});

it('persists history and library, rejects stale/failed edits atomically, and keeps candidates separate',async()=>{
  const root=await mkdtemp(path.join(os.tmpdir(),'bk-mesh-test-'));
  const worker:any=async(doc:any,_action:any,ops:any[])=>{if(ops?.[0]?.name==='fail')throw Error('failed operation');return{document:{...doc,name:ops?.[0]?.name||doc.name},previews:[],blenderVersion:'fixture'};};
  try{
    const service=new MeshStudio(root,undefined,worker);let state=await service.request({action:'read'});
    state=await service.request({action:'edit',revision:state.revision,operations:[{type:'primitive',name:'Cube'}]});
    expect(state.document.name).toBe('Cube');await expect(service.request({action:'edit',revision:0,operations:[{type:'primitive'}]})).rejects.toThrow('Revision conflict');
    await expect(service.request({action:'edit',revision:1,operations:[{type:'primitive',name:'fail'}]})).rejects.toThrow();
    expect((await service.request({action:'read'})).revision).toBe(1);
    const saved=await service.request({action:'save',revision:1,label:'Saved'});expect(saved.entry.document.name).toBe('Cube');
    state=await service.request({action:'undo',revision:1});expect(state.document.name).toBe('Untitled mesh');
    state=await service.request({action:'redo',revision:state.revision});expect(state.document.name).toBe('Cube');
    await service.request({action:'optimize',revision:state.revision});expect((await service.request({action:'read'})).revision).toBe(state.revision);
    const reopened=new MeshStudio(root,undefined,worker);expect((await reopened.request({action:'read'})).revision).toBe(state.revision);
    expect((await reopened.request({action:'library'})).entries).toHaveLength(1);
  }finally{await rm(root,{recursive:true,force:true});}
});

it('Blender creates, edits, unwraps, exports and reimports real geometry',async(ctx)=>{
  if(!await findMeshBlender()){ctx.skip();return;}
  let result=await runMeshWorker(emptyMeshDocument(),'edit',[{type:'primitive',primitive:'cube'}]);
  expect(result.document.objects[0].vertices).toHaveLength(8);expect(result.previews[0].triangles).toHaveLength(12);
  let object=result.document.objects[0];
  result=await runMeshWorker(result.document,'edit',[{type:'extrude',objectId:object.id,selection:{faces:[object.faces[0].id]},vector:[0,0,-1]},{type:'uv',objectId:object.id,mode:'smart'}]);
  expect(result.document.objects[0].vertices.length).toBeGreaterThan(8);
  expect(meshDiagnostics(result.document).issues.some(i=>i.code==='open-boundary')).toBe(false);
  const exported=await runMeshWorker(result.document,'export');expect(exported.glb!.subarray(0,4).toString()).toBe('glTF');
  const imported=await runMeshWorker(emptyMeshDocument(),'import',[],[{name:'test.glb',data:exported.glb!.toString('base64')}],'test.glb');
  expect(imported.document.objects).toHaveLength(1);expect(imported.previews[0].triangles.length).toBe(exported.previews[0].triangles.length);
  const bounds=(doc:any)=>[0,1,2].map(i=>Math.max(...doc.objects[0].vertices.map((v:any)=>v.co[i]))-Math.min(...doc.objects[0].vertices.map((v:any)=>v.co[i])));
  bounds(imported.document).forEach((size,i)=>expect(size).toBeCloseTo(bounds(result.document)[i],4));
},120000);

it('rejects external GLB resources and retains protected geometry on document replacement',async(ctx)=>{
  if(!await findMeshBlender()){ctx.skip();return;}
  const json=Buffer.from(JSON.stringify({asset:{version:'2.0'},buffers:[{uri:'C:/private.bin',byteLength:4}]}));const bytes=Buffer.alloc(20+json.length);bytes.write('glTF');bytes.writeUInt32LE(2,4);bytes.writeUInt32LE(bytes.length,8);bytes.writeUInt32LE(json.length,12);bytes.writeUInt32LE(0x4e4f534a,16);json.copy(bytes,20);
  await expect(runMeshWorker(emptyMeshDocument(),'import',[],[{name:'bad.glb',data:bytes.toString('base64')}],'bad.glb')).rejects.toThrow('not supplied');
  const root=await mkdtemp(path.join(os.tmpdir(),'bk-mesh-guard-'));
  try{const service=new MeshStudio(root);let state=await service.request({action:'edit',revision:0,operations:[{type:'primitive'}]});const id=state.document.objects[0].id,vertex=state.document.objects[0].vertices[0].id;
    state=await service.request({action:'edit',revision:state.revision,operations:[{type:'protect',objectId:id,selection:{vertices:[vertex]}}]});
    const doc=structuredClone(state.document);doc.objects[0].vertices[0].co[0]+=1;
    await expect(service.request({action:'replace',revision:state.revision,document:doc})).rejects.toThrow('Unprotect');
    expect((await service.request({action:'read'})).revision).toBe(state.revision);
  }finally{await rm(root,{recursive:true,force:true});}
},120000);

it('bakes newly assigned materials in the same batch and exports ambient occlusion',async(ctx)=>{
  if(!await findMeshBlender()){ctx.skip();return;}
  let result=await runMeshWorker(emptyMeshDocument(),'edit',[{type:'primitive'}]);
  const objectId=result.document.objects[0].id;
  result=await runMeshWorker(result.document,'edit',[
    {type:'material',objectId,material:{name:'Blue',color:'#2468af'}},
    {type:'uv',objectId,mode:'smart'},
    {type:'bake',objectId,bake:'occlusion',resolution:256},
  ]);
  expect(result.document.objects[0].materials[0].maps.occlusion).toMatch(/^data:image\/png;base64,/);
  const {glb}=await runMeshWorker(result.document,'export');
  const json=JSON.parse(glb!.subarray(20,20+glb!.readUInt32LE(12)).toString());
  expect(json.materials[0].occlusionTexture.index).toBeGreaterThanOrEqual(0);
},120000);

it('embeds constant PBR textures without changing editable material data',async(ctx)=>{
  if(!await findMeshBlender()){ctx.skip();return;}
  let result=await runMeshWorker(emptyMeshDocument(),'edit',[{type:'primitive'}]);
  const objectId=result.document.objects[0].id;
  result=await runMeshWorker(result.document,'edit',[{type:'material',objectId,material:{name:'Enamel',color:'#357db8',roughness:.35,metalness:.65}}]);
  const before=structuredClone(result.document);
  const exported=await runMeshWorker(before,'export');
  expect(exported.document.objects[0].materials).toEqual(before.objects[0].materials);
  const glb=exported.glb!,json=JSON.parse(glb.subarray(20,20+glb.readUInt32LE(12)).toString());
  const pbr=json.materials[0].pbrMetallicRoughness;
  expect(pbr.baseColorTexture.index).toBeGreaterThanOrEqual(0);
  expect(pbr.metallicRoughnessTexture.index).toBeGreaterThanOrEqual(0);
  expect(pbr.baseColorFactor??[1,1,1,1]).toEqual([1,1,1,1]);
  expect(pbr.roughnessFactor??1).toBe(1);expect(pbr.metallicFactor??1).toBe(1);
  expect(json.images.every((image:any)=>Number.isInteger(image.bufferView)&&!image.uri)).toBe(true);
},120000);

it('real worker supports modifiers, join/separate, profile sweeps and budget rejection',async(ctx)=>{
  if(!await findMeshBlender()){ctx.skip();return;}
  let result=await runMeshWorker(emptyMeshDocument(),'edit',[{type:'primitive'},{type:'primitive',vector:[3,0,0]}]);
  const [a,b]=result.document.objects;
  result=await runMeshWorker(result.document,'edit',[{type:'join',objectId:a.id,target:b.id}]);expect(result.document.objects).toHaveLength(1);
  result=await runMeshWorker(result.document,'edit',[{type:'separate',objectId:a.id,selection:{faces:result.document.objects[0].faces.slice(0,6).map(f=>f.id)}}]);expect(result.document.objects).toHaveLength(2);
  result=await runMeshWorker(result.document,'edit',[{type:'modifier',objectId:a.id,modifier:{id:'bevel',type:'bevel',enabled:true,amount:.1,segments:2,axis:'X',mode:'DIFFERENCE'}}]);expect(result.previews[0].triangles.length).toBeGreaterThan(12);
  const exported=await runMeshWorker(result.document,'export');expect(exported.glb!.length).toBeGreaterThan(100);
  result.document.objects[0].rotation=[Math.PI/2,Math.PI/2,0];
  const rotated=await runMeshWorker(result.document,'evaluate');expect(rotated.previews[0].matrixWorld[0]).toBeCloseTo(0,5);expect(rotated.previews[0].matrixWorld[1]).toBeCloseTo(1,5);expect(rotated.previews[0].matrixWorld[2]).toBeCloseTo(0,5);
  result=await runMeshWorker(emptyMeshDocument(),'edit',[{type:'sweep',profile:[[.2,.2],[-.2,.2],[-.2,-.2],[.2,-.2]],points:[[0,0,0],[0,1,0],[1,2,0]]}]);expect(meshDiagnostics(result.document).issues.some(i=>i.code==='open-boundary')).toBe(false);
  result.document.budget={target:12,hard:12,autoClean:true};await expect(runMeshWorker(result.document,'edit',[{type:'subdivide',objectId:result.document.objects[0].id,segments:8}])).rejects.toThrow('budget');
},120000);

it('only explicit Publish uploads, records intent before failure, and polls despite geometry warnings',async()=>{
  const root=await mkdtemp(path.join(os.tmpdir(),'bk-mesh-publish-'));let uploads=0;
  const worker:any=async(document:any)=>({document,previews:[],blenderVersion:'fixture',glb:Buffer.from('same asset')});
  try{const service=new MeshStudio(root,{upload:async()=>{uploads++;throw Error('connection lost');},poll:async()=>({status:'pending'})},worker);
    await service.request({action:'export',revision:0});await service.request({action:'publish',revision:0,autoUpload:false});expect(uploads).toBe(0);
    await expect(service.request({action:'publish',revision:0,autoUpload:true})).rejects.toThrow('connection lost');
    expect((await service.request({action:'publish',revision:0,autoUpload:true})).duplicate).toBe(true);expect(uploads).toBe(1);
    expect(Object.values((await service.request({action:'upload_status',revision:0})).uploads)[0]).toMatchObject({status:'uncertain'});
  }finally{await rm(root,{recursive:true,force:true});}
});
