import { access, mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { randomUUID, createHash } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { writeAtomicFile } from './atomic-file.js';
import { meshDocument, meshOperation, emptyMeshDocument, type MeshDocument, type MeshObject } from './mesh-studio-model.js';
import {validateMeshPreview,meshOps} from './mesh-import.js';

const MAX_BYTES=64*1024*1024;
// Publication identity changes when the exported representation changes.
const MESH_EXPORT_VERSION=2;
const fileSchema=z.object({name:z.string().regex(/^[\w .-]{1,120}$/).refine(n=>!n.startsWith('.')),data:z.string().max(28*1024*1024).regex(/^[A-Za-z0-9+/]*={0,2}$/)}).strict();
export const meshStudioRequest=z.object({
  action:z.enum(['status','read','inspect','capture','edit','replace','undo','redo','checkpoint','import','export','optimize','accept','library','library_item','save','load','delete','cancel','publish','upload_status']),
  revision:z.number().int().min(0).optional(), operations:z.array(meshOperation).min(1).max(32).optional(),
  document:meshDocument.optional(),label:z.string().max(100).optional(), id:z.string().uuid().optional(),
  files:z.array(fileSchema).min(1).max(32).optional(),filename:z.string().max(120).optional(),
  preview:z.string().max(1024*1024).regex(/^data:image\/png;base64,[A-Za-z0-9+/]+=*$/).optional(),
  autoUpload:z.boolean().optional(), acknowledgeWarnings:z.boolean().optional(),reference:z.boolean().optional(),
  expectedOwner:z.string().max(100).optional(),
  objectId:z.string().regex(/^[A-Za-z0-9_-]{1,80}$/).optional(),offset:z.number().int().nonnegative().default(0),limit:z.number().int().min(1).max(1000).default(100),
  views:z.array(z.enum(['Perspective','Front','Back','Left','Right','Top','Bottom'])).min(1).max(4).optional(),
}).strict();
export type MeshRequest=z.infer<typeof meshStudioRequest>;
type Snapshot={label:string;document:MeshDocument};
type Saved={id:string;name:string;document:MeshDocument;preview?:string;savedAt:string};
type State={revision:number;index:number;history:Snapshot[];library:Saved[];uploads:Record<string,unknown>};
type MeshIssue={rank:string;code:string;objectId:string;elements:number[];elementKind:string;message:string;confidence:string;advisory?:boolean};
type WorkerResult={document:MeshDocument;previews:any[];blenderVersion:string;glb?:Buffer;contactIssues?:MeshIssue[]};
type Uploads={upload:(name:string,bytes:Uint8Array)=>Promise<any>;poll:(operation:string)=>Promise<any>;owner?:()=>string};

export async function meshStudioBuildOps(document:MeshDocument,assetId:string){
  const evaluated=await runMeshWorker(document,'evaluate'),min=[Infinity,Infinity,Infinity],max=[-Infinity,-Infinity,-Infinity];
  const meshes=evaluated.previews.filter(p=>!document.objects.find(o=>o.id===p.id)!.reference).map(p=>{
    const object=document.objects.find(o=>o.id===p.id)!,m=p.matrixWorld;
    for(const v of p.vertices)for(let axis=0;axis<3;axis++){const x=m[axis]*v[0]+m[axis+4]*v[1]+m[axis+8]*v[2]+m[axis+12];min[axis]=Math.min(min[axis],x);max[axis]=Math.max(max[axis],x);}
    const color=object.materials[0]?.color||'#9babc0';return {name:object.name,vertices:p.vertices.flat(),indices:p.triangles.flatMap((t:any)=>t.vertices),transform:m,color:[1,3,5].map(i=>parseInt(color.slice(i,i+2),16))};
  });
  const center=min.map((v,i)=>(v+max[i])/2),size=min.map((v,i)=>max[i]-v);
  const preview=validateMeshPreview({version:1,meshes,triangles:meshes.reduce((n,m)=>n+m.indices.length/3,0),bounds:{min,max,center,size},pivot:center});
  return meshOps(document.name.slice(0,80),assetId,preview);
}

export async function findMeshBlender():Promise<string|null>{
  if(process.env.BUILDKIT_BLENDER){await access(process.env.BUILDKIT_BLENDER);return process.env.BUILDKIT_BLENDER;}
  const candidates:string[]=[];
  if(process.platform==='win32'){
    const root=path.join(process.env.ProgramFiles||'C:\\Program Files','Blender Foundation');
    try{for(const name of (await readdir(root)).sort().reverse())candidates.push(path.join(root,name,'blender.exe'));}catch{}
  }else candidates.push('/usr/bin/blender','/usr/local/bin/blender','/Applications/Blender.app/Contents/MacOS/Blender');
  for(const candidate of candidates){try{await access(candidate);return candidate;}catch{}}
  return null;
}

function validateImport(files:z.infer<typeof fileSchema>[],filename:string){
  if(!files.some(f=>f.name===filename))throw Error('Main mesh file was not supplied');
  const names=new Set<string>();let total=0;
  for(const file of files){
    if(names.has(file.name.toLowerCase()))throw Error('Duplicate import filename');names.add(file.name.toLowerCase());
    const bytes=Buffer.from(file.data,'base64');total+=bytes.length;
    if(total>24*1024*1024)throw Error('Import exceeds 24 MiB');
    if(!/\.(glb|gltf|obj|fbx|stl|bin|png|jpg|jpeg|mtl)$/i.test(file.name))throw Error('Unsupported import file type');
    if(/\.(gltf|glb)$/i.test(file.name)){
      let json=bytes;
      if(/\.glb$/i.test(file.name)){
        if(bytes.length<20||bytes.toString('ascii',0,4)!=='glTF'||bytes.readUInt32LE(4)!==2||bytes.readUInt32LE(8)!==bytes.length||bytes.readUInt32LE(16)!==0x4e4f534a||bytes.readUInt32LE(12)>bytes.length-20)throw Error('Invalid GLB container');
        json=bytes.subarray(20,20+bytes.readUInt32LE(12));
      }
      const doc=JSON.parse(json.toString('utf8'));
      for(const item of [...(doc.buffers||[]),...(doc.images||[])])if(item.uri&&!/^data:(?:application\/octet-stream|application\/gltf-buffer|image\/(?:png|jpeg));base64,/.test(item.uri)&&!files.some(f=>f.name===item.uri))throw Error('glTF references a file not supplied; URLs and paths are not allowed');
    }
    if(/\.(obj|mtl)$/i.test(file.name)){
      for(const line of bytes.toString('utf8').split(/\r?\n/))if(/^(mtllib|map_\w+|bump|disp|decal)\s/i.test(line.trim())){
        const target=line.trim().split(/\s+/).slice(1).join(' ');if(!files.some(f=>f.name===target))throw Error('OBJ material/texture references must name a supplied companion file');
      }
    }
  }
  if(!/\.(glb|gltf|obj|fbx|stl)$/i.test(filename))throw Error('Choose a GLB, glTF, OBJ, FBX or STL mesh');
}

export async function runMeshWorker(document:MeshDocument,action:string,operations:unknown[]=[],files:z.infer<typeof fileSchema>[]=[],filename='',signal?:AbortSignal):Promise<WorkerResult>{
  document=meshDocument.parse(document);
  action=z.enum(['evaluate','edit','import','export']).parse(action);
  operations=z.array(meshOperation).max(32).parse(operations);
  files=z.array(fileSchema).max(32).parse(files);
  const executable=await findMeshBlender();if(!executable)throw Error('Blender is required. Install Blender 5.1+ or set BUILDKIT_BLENDER to its executable.');
  const job=await mkdtemp(path.join(os.tmpdir(),'buildkit-mesh-'));
  try{
    if(files.length)validateImport(files,filename);
    for(const file of files)await writeFile(path.join(job,file.name),Buffer.from(file.data,'base64'),{mode:0o600});
    await writeFile(path.join(job,'request.json'),JSON.stringify({document,action,operations,filename}),{mode:0o600});
    const script=fileURLToPath(new URL('../scripts/mesh-studio-worker.py',import.meta.url));
    await new Promise<void>((resolve,reject)=>{
      const child=spawn(executable,['--background','--factory-startup','--disable-autoexec','--threads','2','--python',script,'--',job],{windowsHide:true,stdio:['ignore','pipe','pipe']});
      let bytes=0,failure:Error|undefined;const stop=(message:string)=>{failure=Error(message);child.kill();};
      const timer=setTimeout(()=>stop('Mesh operation timed out (90 seconds)'),90000);
      const abort=()=>stop('Mesh operation cancelled');signal?.addEventListener('abort',abort,{once:true});if(signal?.aborted)abort();
      const consume=(chunk:Buffer)=>{bytes+=chunk.length;if(bytes>2*1024*1024)stop('Geometry worker output limit exceeded');};
      child.stdout.on('data',consume);child.stderr.on('data',consume);
      child.on('error',error=>{failure=error;});child.on('close',()=>{clearTimeout(timer);signal?.removeEventListener('abort',abort);failure?reject(failure):resolve();});
    });
    if((await stat(path.join(job,'result.json'))).size>MAX_BYTES)throw Error('Worker output exceeds 64 MiB');
    const result=JSON.parse(await readFile(path.join(job,'result.json'),'utf8'));if(result.error)throw Error(result.error);
    result.document=meshDocument.parse(result.document);
    if(action==='export')result.glb=await readFile(path.join(job,'model.glb'));
    return result;
  }finally{await rm(job,{recursive:true,force:true});}
}

export function meshDiagnostics(document:MeshDocument,contactIssues?:MeshIssue[]){
  const issues:MeshIssue[]=[...(contactIssues||[])];
  const add=(o:MeshObject,rank:string,code:string,elements:number[],message:string,confidence='certain',elementKind='face')=>issues.push({rank,code,objectId:o.id,elements:elements.slice(0,200),elementKind,message,confidence});
  const stats=document.objects.map(o=>{
    const used=new Set<number>(),edges=new Map<string,number[]>(),adj=new Map<number,Set<number>>(),directions=new Map<string,number[]>(),faceKeys=new Map<string,number>(),duplicates:number[]=[],uvDensity:number[]=[];let degenerate=0;
    const verts=new Map(o.vertices.map(v=>[v.id,v.co]));
    for(const f of o.faces){
      const faceKey=[...f.vertices].sort((a,b)=>a-b).join(':');if(faceKeys.has(faceKey))duplicates.push(f.id);else faceKeys.set(faceKey,f.id);
      for(let i=0;i<f.vertices.length;i++){
        const a=f.vertices[i],b=f.vertices[(i+1)%f.vertices.length];used.add(a);const key=[a,b].sort((a,b)=>a-b).join(':');edges.set(key,[...(edges.get(key)||[]),f.id]);
        directions.set(key,[...(directions.get(key)||[]),a<b?1:-1]);
        if(!adj.has(a))adj.set(a,new Set());adj.get(a)!.add(b);if(!adj.has(b))adj.set(b,new Set());adj.get(b)!.add(a);
      }
      const a=verts.get(f.vertices[0])!,b=verts.get(f.vertices[1])!,c=verts.get(f.vertices[2])!;
      const u=b.map((x,i)=>x-a[i]),v=c.map((x,i)=>x-a[i]);if(Math.hypot(u[1]*v[2]-u[2]*v[1],u[2]*v[0]-u[0]*v[2],u[0]*v[1]-u[1]*v[0])<1e-9)degenerate++;
      const area=Math.hypot(u[1]*v[2]-u[2]*v[1],u[2]*v[0]-u[0]*v[2],u[0]*v[1]-u[1]*v[0]);
      if(f.uv&&area>1e-9){const [a,b,c]=f.uv,uvArea=Math.abs((b[0]-a[0])*(c[1]-a[1])-(b[1]-a[1])*(c[0]-a[0]));if(uvArea>1e-9)uvDensity.push(uvArea/area);}
    }
    const loose=o.vertices.filter(v=>!used.has(v.id)).map(v=>v.id);if(loose.length)add(o,'low','unused-vertices',loose,`${loose.length} unused vertices; these do not by themselves create holes.`,'certain','vertex');
    const boundary=[...edges].filter(([,f])=>f.length===1).map(([e])=>Number(e.split(':')[0]));if(boundary.length&&!o.intentionalOpen)add(o,'high','open-boundary',boundary,`${boundary.length} open boundary edges. Review before filling; openings may be intentional.`,'certain','vertex');
    const winding=[...directions].filter(([,d])=>d.length===2&&d[0]===d[1]).flatMap(([key])=>edges.get(key)!);if(winding.length)add(o,'high','inconsistent-winding',winding,'Adjacent faces use the same directed edge; review or recalculate normals.');
    if(duplicates.length)add(o,'high','duplicate-face',duplicates,'Duplicate faces share the same vertices.');
    if(uvDensity.length>1&&Math.max(...uvDensity)/Math.min(...uvDensity)>20)add(o,'medium','uv-density',[],'UV area density varies by more than 20×; inspect for stretching or intentional emphasis.','heuristic');
    const nonmanifold=[...edges].filter(([,f])=>f.length>2).flatMap(([,f])=>f);if(nonmanifold.length)add(o,'high','non-manifold',nonmanifold,'Edges shared by more than two faces.');
    if(degenerate)add(o,'high','degenerate',[],`${degenerate} faces have a degenerate leading triangle; inspect their area.`,'heuristic');
    const visited=new Set<number>();let components=0;
    for(const start of used)if(!visited.has(start)){components++;const stack=[start];visited.add(start);while(stack.length){const v=stack.pop()!;for(const n of adj.get(v)||[])if(!visited.has(n)){visited.add(n);stack.push(n);}}}
    if(components>1&&!o.intentionalDetached)add(o,'medium','disconnected',[],`${components} disconnected components; intentional buttons/details are allowed.`);
    if(components>1&&!o.reference&&contactIssues===undefined)add(o,'low','contact-unverified',[],'Surface contact has not been evaluated; topology alone cannot certify contact.','unverified');
    if(o.uvStale)add(o,'medium','uv-stale',[],'Topology changed after UV creation; inspect stretching and texture alignment.');
    if(o.faces.some(f=>!f.uv||f.uv.some(p=>p.some(v=>v<0||v>1))))add(o,'medium','uv-range',[],'Missing UVs or coordinates outside 0–1.');
    const triangles=o.faces.reduce((n,f)=>n+f.vertices.length-2,0);
    if(!o.reference&&triangles>document.budget.hard)add(o,'critical','hard-budget',[],`${triangles} triangles exceeds the per-mesh hard budget ${document.budget.hard}.`);
    else if(!o.reference&&triangles>document.budget.target)add(o,'medium','target-budget',[],`${triangles} triangles exceeds the target ${document.budget.target}.`);
    if(o.collision==='precise'&&triangles>2000)add(o,'medium','collision-cost',[],'Detailed collision may be expensive. Test a simpler proxy in Studio.','heuristic');
    if(o.materials.length>1)add(o,'medium','material-split',[],'Multiple materials may split this object into multiple MeshParts during Roblox import.');
    return {id:o.id,name:o.name,vertices:o.vertices.length,triangles,components,materials:o.materials.length,reference:o.reference};
  });
  return {issues,stats,limits:[...document.warnings,'Fit/collision warnings are not native Roblox physics validation.','Self-intersection, internal faces and UV-overlap detection are not yet exhaustive.'],exportable:!issues.some(i=>i.rank==='critical')};
}

export class MeshStudio {
  private state?:State;private tail:Promise<unknown>=Promise.resolve();private abort?:AbortController;
  private evaluated?:WorkerResult;private candidate?:{revision:number;result:WorkerResult};
  constructor(private root:string,private uploads?:Uploads,private worker=runMeshWorker,private viewerUrl='http://127.0.0.1:8642/mesh-studio.html'){}
  private async load(){if(this.state)return this.state;try{const raw=JSON.parse(await readFile(path.join(this.root,'project.json'),'utf8'));const snapshot=z.object({label:z.string().max(100),document:meshDocument});this.state=z.object({revision:z.number().int().nonnegative(),index:z.number().int().nonnegative(),history:z.array(snapshot).min(1).max(40),library:z.array(z.object({id:z.string().uuid(),name:z.string().max(100),document:meshDocument,preview:meshStudioRequest.shape.preview,savedAt:z.string()})).max(50),uploads:z.record(z.string(),z.unknown())}).refine(s=>s.index<s.history.length,'Invalid history index').parse(raw);}catch(e:any){if(e.code!=='ENOENT')throw e;this.state={revision:0,index:0,history:[{label:'New project',document:emptyMeshDocument()}],library:[],uploads:{}};}return this.state!;}
  private async persist(next:State){const bytes=JSON.stringify(next);if(Buffer.byteLength(bytes)>128*1024*1024)throw Error('Project/history/library exceeds 128 MiB; save separate projects before continuing');await mkdir(this.root,{recursive:true});await writeAtomicFile(path.join(this.root,'project.json'),bytes,{mode:0o600});this.state=next;}
  private async commit(document:MeshDocument,label:string){const state=await this.load();const history=state.history.slice(0,state.index+1);history.push({label,document});if(history.length>40)history.shift();await this.persist({...state,revision:state.revision+1,index:history.length-1,history});this.candidate=undefined;}
  private async result(){const s=await this.load(),document=s.history[s.index].document;return {revision:s.revision,document,history:s.history.map((h,index)=>({index,label:h.label,current:index===s.index})),canUndo:s.index>0,canRedo:s.index<s.history.length-1,diagnostics:meshDiagnostics(document,this.evaluated?.contactIssues),previews:this.evaluated?.previews||[],candidate:this.candidate?{revision:this.candidate.revision,document:this.candidate.result.document,previews:this.candidate.result.previews,diagnostics:meshDiagnostics(this.candidate.result.document,this.candidate.result.contactIssues)}:null};}
  private uploadFor(document:MeshDocument,state:State){const hash=createHash('sha256').update(JSON.stringify([MESH_EXPORT_VERSION,this.uploads?.owner?.()||'',document])).digest('hex');return state.uploads[hash] as any;}
  async request(input:unknown):Promise<any>{
    const req=meshStudioRequest.parse(input);
    if(req.action==='cancel'){this.abort?.abort();return {ok:true};}
    if(req.action==='status')return {available:!!(await findMeshBlender()),busy:!!this.abort,owner:this.uploads?.owner?.()||'not configured',formats:['glb','gltf','obj','fbx','stl']};
    const run=this.tail.then(()=>this.execute(req));this.tail=run.then(()=>undefined,()=>undefined);return run;
  }
  private async evaluate(doc:MeshDocument,action='evaluate',ops:unknown[]=[],files:z.infer<typeof fileSchema>[]=[],filename=''){
    this.abort=new AbortController();try{return await this.worker(doc,action,ops,files,filename,this.abort.signal);}finally{this.abort=undefined;}
  }
  private async execute(req:MeshRequest){
    const s=await this.load(),doc=s.history[s.index].document;
    if(req.action==='read'){if(!this.evaluated&&doc.objects.length)this.evaluated=await this.evaluate(doc);return this.result();}
    if(req.action==='inspect'){
      if(!this.evaluated&&doc.objects.length)this.evaluated=await this.evaluate(doc);
      const selected=doc.objects.find(o=>o.id===req.objectId);if(req.objectId&&!selected)throw Error('Object not found');
      return {revision:s.revision,diagnostics:meshDiagnostics(doc,this.evaluated?.contactIssues),objects:doc.objects.map(o=>({id:o.id,name:o.name,reference:o.reference,locked:o.locked,vertices:o.vertices.length,faces:o.faces.length,position:o.position,rotation:o.rotation,scale:o.scale})),...(selected?{selection:{vertices:selected.vertices.slice(req.offset,req.offset+req.limit),faces:selected.faces.slice(req.offset,req.offset+req.limit),offset:req.offset,limit:req.limit,groups:selected.groups,modifiers:selected.modifiers,contactExceptions:selected.contactExceptions||[]}}:{})};
    }
    if(req.action==='capture'){
      if(!this.evaluated&&doc.objects.length)this.evaluated=await this.evaluate(doc);
      const {default:puppeteer}=await import('puppeteer'),browser=await puppeteer.launch({headless:true,handleSIGINT:false,handleSIGTERM:false,handleSIGHUP:false});
      try{const page=await browser.newPage();await page.setViewport({width:960,height:720,deviceScaleFactor:1});await page.goto(this.viewerUrl+'?capture=1',{waitUntil:'domcontentloaded'});await page.waitForFunction(()=>typeof(globalThis as any).__buildkitMeshCapture==='function');
        const images=await page.evaluate(async({snapshot,views,objectId})=>(globalThis as any).__buildkitMeshCapture(snapshot,views,objectId),{snapshot:await this.result(),views:req.views||['Perspective'],objectId:req.objectId});return {revision:s.revision,images};
      }finally{await browser.close();}
    }
    if(req.action==='library')return {entries:s.library.map(({document,...entry})=>({...entry,objects:document.objects.length,assetId:this.uploadFor(document,s)?.status==='ready'?this.uploadFor(document,s).assetId:undefined}))};
    if(req.action==='library_item'){const entry=s.library.find(e=>e.id===req.id);if(!entry)throw Error('Library item not found');return {...entry,assetId:this.uploadFor(entry.document,s)?.status==='ready'?this.uploadFor(entry.document,s).assetId:undefined};}
    if(req.revision!==s.revision)throw Error(`Revision conflict: expected ${s.revision}; reload before editing`);
    if(req.action==='edit'||req.action==='import'){
      if(req.action==='edit'&&!req.operations)throw Error('Operations are required');if(req.action==='import'&&(!req.files||!req.filename))throw Error('Import files and main filename are required');
      const result=await this.evaluate(structuredClone(doc),req.action,req.operations,req.files,req.filename);
      if(req.action==='import'&&req.reference)for(const object of result.document.objects)if(!doc.objects.some(o=>o.id===object.id)){object.reference=true;object.locked=true;}
      await this.commit(result.document,req.label||req.action);this.evaluated=result;return this.result();
    }
    if(req.action==='replace'){
      if(!req.document)throw Error('Document required');
      for(const prior of doc.objects){const next=req.document.objects.find(o=>o.id===prior.id);if(!next)continue;
        if((prior.locked||prior.reference)&&['vertices','faces','modifiers','materials','position','rotation','scale'].some(key=>JSON.stringify(prior[key as keyof MeshObject])!==JSON.stringify(next[key as keyof MeshObject])))throw Error('Unlock the reference/object in a separate edit before changing it');
        for(const id of prior.protectedVertices){const before=prior.vertices.find(v=>v.id===id),after=next.vertices.find(v=>v.id===id);if(JSON.stringify(before)!==JSON.stringify(after))throw Error('Unprotect vertices in a separate edit before changing geometry');}
      }
      const result=await this.evaluate(req.document);await this.commit(result.document,req.label||'Manual edit');this.evaluated=result;return this.result();
    }
    if(req.action==='undo'||req.action==='redo'){
      const index=s.index+(req.action==='undo'?-1:1);if(index<0||index>=s.history.length)throw Error('History boundary');
      const result=await this.evaluate(s.history[index].document);await this.persist({...s,index,revision:s.revision+1});this.evaluated=result;this.candidate=undefined;return this.result();
    }
    if(req.action==='checkpoint'){await this.commit(structuredClone(doc),req.label||'Checkpoint');return this.result();}
    if(req.action==='optimize'){
      const objects=doc.objects.filter(o=>!o.locked&&!o.reference&&!o.protectedVertices.length&&!o.modifiers.length);
      const result=await this.evaluate(structuredClone(doc),'edit',objects.map(o=>({type:'optimize',objectId:o.id,amount:0})));
      const before=meshDiagnostics(doc),after=meshDiagnostics(result.document);
      if(after.issues.filter(i=>i.rank==='high').length>before.issues.filter(i=>i.rank==='high').length)throw Error('Optimization introduced topology risks; original retained');
      this.candidate={revision:s.revision,result};return this.result();
    }
    if(req.action==='accept'){
      if(!this.candidate||this.candidate.revision!==s.revision)throw Error('No current optimization candidate');
      const result=this.candidate.result;await this.commit(result.document,'Accept optimization');this.evaluated=result;return this.result();
    }
    if(req.action==='save'){
      const entry:Saved={id:req.id||randomUUID(),name:req.label||doc.name,document:structuredClone(doc),preview:req.preview,savedAt:new Date().toISOString()};
      if(req.id&&!s.library.some(e=>e.id===req.id))throw Error('Library entry not found');
      const library=[entry,...s.library.filter(e=>e.id!==entry.id)];if(library.length>50)throw Error('Library limit is 50 projects');await this.persist({...s,library});return {entry};
    }
    if(req.action==='load'){
      const entry=s.library.find(e=>e.id===req.id);if(!entry)throw Error('Library entry not found');const result=await this.evaluate(entry.document);await this.commit(structuredClone(entry.document),'Load '+entry.name);this.evaluated=result;return this.result();
    }
    if(req.action==='delete'){await this.persist({...s,library:s.library.filter(e=>e.id!==req.id)});return {ok:true};}
    if(req.action==='upload_status'){
      const records=Object.entries(s.uploads) as [string,any][];for(const [hash,record] of records)if(record.status==='pending'&&record.operationPath&&this.uploads)s.uploads[hash]=await this.uploads.poll(record.operationPath);
      await this.persist({...s});return {uploads:s.uploads};
    }
    const diagnostics=meshDiagnostics(doc,this.evaluated?.contactIssues);if(!diagnostics.exportable)throw Error('Critical diagnostics block export');
    if(diagnostics.issues.some(i=>i.rank==='high'&&!i.advisory&&!doc.objects.find(o=>o.id===i.objectId)?.reference)&&!req.acknowledgeWarnings)throw Error('Review high geometry warnings before export; explicitly acknowledge intentional openings');
    const exported=await this.evaluate(doc,'export');const bytes=exported.glb!;
    if(bytes.length>20*1024*1024)throw Error('Export exceeds Roblox 20 MiB upload limit');
    if(req.action==='export'||(req.action==='publish'&&!req.autoUpload))return {name:doc.name+'.glb',data:bytes.toString('base64'),triangles:exported.previews.reduce((n,p)=>n+p.triangles.length,0)};
    if(!this.uploads)throw Error('Roblox uploads unavailable');
    if(this.uploads.owner&&req.expectedOwner!==this.uploads.owner())throw Error('Confirm the current Roblox owner from status before publishing');
    // Export encoders may vary image names/metadata between identical exports.
    // Hash canonical source plus creator, not those incidental output bytes.
    const hash=createHash('sha256').update(JSON.stringify([MESH_EXPORT_VERSION,this.uploads.owner?.()||'',doc])).digest('hex'),prior=s.uploads[hash] as any;
    if(prior)return {upload:prior,duplicate:true};
    // Persist intent first. An interrupted upload must not be blindly retried.
    await this.persist({...s,uploads:{...s.uploads,[hash]:{status:'uncertain',reason:'Upload started; do not retry without checking Roblox'}}});
    const upload=await this.uploads.upload(doc.name+'.glb',bytes);await this.persist({...this.state!,uploads:{...this.state!.uploads,[hash]:upload}});return {upload};
  }
}
