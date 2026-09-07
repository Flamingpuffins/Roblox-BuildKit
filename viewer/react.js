import { applyWorkbenchNavigation } from './workbench-nav.js';
import { clearPreviewAssets } from './react-visuals.js';
import { renderTree } from './react-dom.js';
const hostStyles=document.createElement('link');hostStyles.rel='stylesheet';hostStyles.href='./react-host.css';document.head.append(hostStyles);
const $=id=>document.getElementById(id);
const capture=new URLSearchParams(location.search).has('capture');
if(capture)document.body.classList.add('capture');
let snapshot,worker,request=0,timer,busy=false,renderEpoch=0;
window.__reactPreview={ready:false};
async function api(action,args={}){
 const response=await fetch('/react/action',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({action,...args})});
 const data=await response.json();if(!response.ok||data.ok===false)throw Error(data.error||'Preview request failed');return data;
}
function fail(error){clearTimeout(timer);$('error').hidden=false;$('error').textContent=String(error?.message||error);$('status').textContent='Preview failed';window.__reactPreview={ready:true,error:String(error?.message||error),revision:snapshot?.revision};}
function send(message){window.__reactPreview={ready:false};clearTimeout(timer);timer=setTimeout(()=>{worker?.terminate();fail('Preview exceeded 12 seconds. The worker was stopped; check for loops or expensive initialization.');},12000);worker.postMessage({...message,id:++request});}
function drawControls(values){
 $('controls').replaceChildren();
 for(const [key,value] of Object.entries(values||{})){
  const label=document.createElement('label');label.textContent=key;
  const input=document.createElement('input');input.type=typeof value==='boolean'?'checkbox':typeof value==='number'?'number':'text';
  if(input.type==='checkbox'){input.checked=value;input.style.width='auto';}else input.value=value;
  input.addEventListener('change',()=>update({controls:{...(snapshot.controls||{}),[key]:input.type==='checkbox'?input.checked:input.type==='number'?Number(input.value):input.value}}));
  label.append(input);$('controls').append(label);
 }
}
function load(data){
 clearPreviewAssets();snapshot=data;renderEpoch++;const epoch=renderEpoch;worker?.terminate();clearTimeout(timer);$('error').hidden=true;
 $('root').value=data.bundle?.root||'';$('overrides').value=JSON.stringify(data.controls||{},null,2);
 $('stories').replaceChildren();for(const path of data.bundle?.stories||[]){const option=document.createElement('option');option.value=path;option.textContent=path.split('/').at(-1);option.title=path;option.selected=path===data.story;$('stories').append(option);}
 if(!data.bundle||!data.story)return;
 $('status').textContent='Rendering '+data.story.split('/').at(-1)+'…';
 worker=new Worker('./react-worker.js?runtime='+encodeURIComponent(new URLSearchParams(location.search).get('runtime')||'auto'),{type:'module'});
 worker.onerror=event=>fail(event.message);
 worker.onmessage=async({data:result})=>{
  if(result.initialized){send({action:'load',bundle:data.bundle,story:data.story,controls:data.controls});return;}
  if(epoch!==renderEpoch||result.log||result.id!==request)return;
  clearTimeout(timer);if(result.error){fail(result.error);return;}
  try{
   const focused=document.activeElement;const selected=focused?.dataset.node;const selection=focused instanceof HTMLInputElement?[focused.selectionStart,focused.selectionEnd]:null;
   const notes=await renderTree($('canvas'),result.report.tree,(event,value)=>send({action:'event',event,value}));
   if(epoch!==renderEpoch||result.id!==request)return;
   if(selected){const field=[...$('canvas').querySelectorAll('input')].find(el=>el.dataset.node===selected);field?.focus();if(field&&selection)field.setSelectionRange(...selection);}
   if(!result.measured){
    const geometry={};for(const el of $('canvas').querySelectorAll('[data-node]'))geometry[el.dataset.node]={X:el.clientWidth,Y:el.clientHeight};
    send({action:'measure',geometry});return;
   }
   const diagnostics=[...new Set([...(Array.isArray(result.report.diagnostics)?result.report.diagnostics:[]),...notes])];
   $('diagnostics').replaceChildren(...diagnostics.map(note=>{const li=document.createElement('li');li.textContent=note;return li;}));
   drawControls(result.report.controls);$('nodes').textContent=result.report.nodeCount+' nodes';$('status').textContent='Preview ready · '+data.revision.slice(0,12);
   window.__reactPreview={ready:true,revision:data.revision,story:data.story,diagnostics,nodeCount:result.report.nodeCount,approximation:true};
  }catch(error){fail(error);}
 };
 window.__reactPreview={ready:false};
 timer=setTimeout(()=>{worker?.terminate();fail('Luau worker failed to initialize within 12 seconds');},12000);
}
async function update(args){try{load(await api('select',{expectedRevision:snapshot?.revision,...args}));}catch(error){fail(error);}}
async function refresh(force=false){if(busy)return;busy=true;try{const response=await fetch('/react/state'+(!force&&snapshot?'?revision='+encodeURIComponent(snapshot.revision):''));const data=await response.json();if(!response.ok)throw Error(data.error);if(!data.unchanged&&(force||data.revision!==snapshot?.revision))load(data);}catch(error){fail(error);}finally{busy=false;}}
$('connect').addEventListener('submit',event=>{event.preventDefault();update({root:$('root').value});});
$('stories').addEventListener('change',()=>update({story:$('stories').value,controls:{}}));
$('reload').addEventListener('click',()=>refresh(true));
$('apply').addEventListener('click',()=>{try{update({controls:JSON.parse($('overrides').value)});}catch(error){fail(error);}});
for(const id of ['width','height'])$(id).addEventListener('change',()=>{const size=Number($(id).value);if(size>=256&&size<=2000){$('canvas').style[id]=size+'px';if(snapshot)load(snapshot);}});
await refresh();
if(!capture)setInterval(()=>{if($('auto').checked)void refresh();},1500);

// Same toolbar menus as the other workbenches, including one-at-a-time opening.
applyWorkbenchNavigation(document, {});
