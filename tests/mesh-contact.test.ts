import {it,expect} from 'vitest';
import {findMeshBlender,runMeshWorker,MeshStudio} from '../src/mesh-studio.js';
import {meshDocument} from '../src/mesh-studio-model.js';
import {mkdtemp,rm} from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';

function boxes(gap:number){
  const vertices:any[]=[],faces:any[]=[],groups:Record<string,number[]>={};
  for(let b=0;b<3;b++){
    const offset=b===0?0:1+gap+(b-1)*.5,base=vertices.length;
    for(const [x,y,z] of [[0,0,0],[1,0,0],[1,1,0],[0,1,0],[0,0,1],[1,0,1],[1,1,1],[0,1,1]])vertices.push({id:vertices.length+1,co:[x+offset,y,z]});
    groups['piece'+b]=vertices.slice(base).map(v=>v.id);
    for(const indices of [[1,4,3,2],[5,6,7,8],[1,2,6,5],[4,8,7,3],[1,5,8,4],[2,3,7,6]])faces.push({id:faces.length+1,vertices:indices.map(i=>i+base)});
  }
  return meshDocument.parse({version:1,objects:[{id:'assembly',name:'Assembly',vertices,faces,groups,intentionalDetached:true}]});
}

it('ranks physical gaps even with topology exempted, joins contacting shells and scopes exceptions',async ctx=>{
  if(!await findMeshBlender()){ctx.skip();return;}
  for(const [gap,rank] of [[.0005,'low'],[.01,'medium'],[.15,'high']] as const){
    const r=await runMeshWorker(boxes(gap),'evaluate');const warning:any=r.contactIssues?.find(i=>i.code==='contact-gap');
    expect(warning?.rank).toBe(rank);expect(warning.gap).toBeCloseTo(gap,5);expect(warning.elements.length).toBeGreaterThan(0);
  }
  const touching=await runMeshWorker(boxes(0),'evaluate');expect(touching.contactIssues?.some(i=>i.code==='contact-gap')).toBe(false);
  const corner=boxes(-.005);for(const v of corner.objects[0].vertices)if(v.id>8){v.co[1]+=.995;v.co[2]+=.995;}
  const narrow=await runMeshWorker(corner,'evaluate');expect(narrow.contactIssues?.some(i=>i.code==='contact-narrow'&&i.rank==='high')).toBe(true);
  const doc=boxes(.15);doc.objects[0].contactExceptions=[{group:'piece0',reason:'Intentional exploded display'}];
  const exempt=await runMeshWorker(doc,'evaluate');expect(exempt.contactIssues?.some(i=>i.code==='contact-exempt'&&i.rank==='low')).toBe(true);
  doc.objects[0].groups.piece0=[1];const stale=await runMeshWorker(doc,'evaluate');expect(stale.contactIssues?.some(i=>i.code==='contact-exception-stale')).toBe(true);expect(stale.contactIssues?.some(i=>i.code==='contact-gap')).toBe(true);
  const modifier=boxes(.15);modifier.objects[0].modifiers=[{id:'bevel',type:'bevel',enabled:true,amount:.01,segments:1,axis:'X',mode:'DIFFERENCE'}];
  const unverified=await runMeshWorker(modifier,'evaluate');expect(unverified.contactIssues?.some(i=>i.code==='contact-unverified'&&i.confidence==='unverified')).toBe(true);
},120000);

it('contact advisories remain visible through inspect and do not prohibit exports',async()=>{
  const root=await mkdtemp(path.join(os.tmpdir(),'bk-contact-'));
  const worker:any=async(document:any)=>({document,previews:[],blenderVersion:'fixture',glb:Buffer.from('GLB'),contactIssues:[{objectId:'assembly',rank:'high',code:'contact-gap',message:'Gap',elements:[1],elementKind:'face',confidence:'measured-advisory',advisory:true}]});
  try{const service=new MeshStudio(root,undefined,worker);await service.request({action:'replace',revision:0,document:boxes(.15)});expect((await service.request({action:'inspect'})).diagnostics.issues.some((i:any)=>i.code==='contact-gap')).toBe(true);expect((await service.request({action:'export',revision:1})).data).toBeTruthy();}finally{await rm(root,{recursive:true,force:true});}
});
