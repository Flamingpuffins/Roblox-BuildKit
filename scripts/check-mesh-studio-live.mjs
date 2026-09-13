// Explicit local integration check. --publish --owner <type:id> authorizes one upload.
import assert from 'node:assert/strict';
import {mkdir,writeFile} from 'node:fs/promises';
const base=process.env.BUILDKIT_VIEWER_URL||'http://127.0.0.1:8642',name='BuildKit_MeshStudio_Test_20260913';
let state;
async function request(action,extra={}){const response=await fetch(base+'/mesh-studio/api',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({action,revision:state?.revision,...extra})});const result=await response.json();if(!response.ok||result.error)throw Error(result.error||'Request failed');if(result.document)state=result;return result;}
const status=await request('status');assert.equal(status.available,true);await request('read');
assert.ok(state.document.objects.length===0||state.document.name===name,'Preserve the current user project; run this check in an empty Mesh Studio project');
if(!state.document.objects.length){
  const document={...state.document,name};await request('replace',{document,label:'Start isolated mesh check'});
  await request('edit',{operations:[{type:'primitive',primitive:'cube',name:'Test body'},{type:'sweep',name:'Test handle',profile:[[.1,.1],[-.1,.1],[-.1,-.1],[.1,-.1]],points:[[-.7,1,0],[-.7,1.7,0],[0,2,0],[.7,1.7,0],[.7,1,0]]}]});
  const [body,handle]=state.document.objects;
  await request('edit',{operations:[{type:'transform',objectId:body.id,scale:[1,.75,.65]},{type:'material',objectId:body.id,materialIndex:0,material:{name:'Blue enamel',color:'#357db8',roughness:.35,metalness:.35}},{type:'modifier',objectId:body.id,modifier:{id:'rim-bevel',type:'bevel',amount:.09,segments:2}},{type:'material',objectId:handle.id,materialIndex:0,material:{name:'Brass handle',color:'#c89342',roughness:.35,metalness:.65}},{type:'uv',objectId:body.id,mode:'smart'},{type:'uv',objectId:handle.id,mode:'smart'}]});
}
const report=await request('inspect');assert.ok(!report.diagnostics.issues.some(i=>['critical','high'].includes(i.rank)),JSON.stringify(report.diagnostics.issues));
await mkdir('.buildkit/mesh-studio-verification',{recursive:true});
const captures=await request('capture',{views:['Perspective','Front','Top']});for(const image of captures.images)await writeFile('.buildkit/mesh-studio-verification/'+image.view+'.png',Buffer.from(image.dataUrl.split(',')[1],'base64'));
const saved=await request('save',{label:name,preview:captures.images[0].dataUrl.length<1024*1024?captures.images[0].dataUrl:undefined});
const exported=await request('export');await writeFile('.buildkit/mesh-studio-verification/test.glb',Buffer.from(exported.data,'base64'));
let receipt;
if(process.argv.includes('--publish')){const expectedOwner=process.argv[process.argv.indexOf('--owner')+1];assert.equal(expectedOwner,status.owner,'Explicit creator owner must match status');receipt=await request('publish',{autoUpload:true,expectedOwner});await writeFile('.buildkit/mesh-studio-verification/upload.json',JSON.stringify(receipt,null,2));}
console.log(JSON.stringify({revision:state.revision,name,stats:report.diagnostics.stats,saved:saved.entry.id,exportBytes:Buffer.from(exported.data,'base64').length,receipt},null,2));
