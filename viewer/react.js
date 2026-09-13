import { applyWorkbenchNavigation } from './workbench-nav.js';
import { setupPanelLayout } from './panel-layout.js';
import { mountUiLibrary, createUiLibrary } from './ui-library-panel.js';
import { clearPreviewAssets } from './react-visuals.js';
import { renderTree } from './react-dom.js';
const hostStyles=document.createElement('link');hostStyles.rel='stylesheet';hostStyles.href='./react-host.css';document.head.append(hostStyles);
const $=id=>document.getElementById(id);
const capture=new URLSearchParams(location.search).has('capture');
if(capture)document.body.classList.add('capture');
applyWorkbenchNavigation(document, { page: 'react' });
if (!capture) {
 const dialog=document.createElement('dialog');dialog.id='hud-builder-dialog';
 dialog.innerHTML='<div class="hud-builder-heading"><strong>Shared HUD panel builder</strong><button id="close-hud-builder">Close builder</button></div><iframe id="hud-builder-frame" title="HUD panel customization and building"></iframe>';
 document.body.append(dialog);
 $('edit-hud').addEventListener('click',()=>{if(!$('hud-builder-frame').hasAttribute('src'))$('hud-builder-frame').src='./ui.html?mode=connections&embedded=react';dialog.showModal();});
 $('close-hud-builder').addEventListener('click',()=>dialog.close());
 $('preview-hud').addEventListener('click',()=>update({source:'hud'}));
 $('export-hud-story').addEventListener('click',async()=>{
  try {
   const state=await (await fetch('/ui/state')).json();
   const response=await fetch('/ui/action',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({action:'exportReact',expectedRevision:state.snapshot?.revision,includeStory:true,includeMountExample:false})});
   const result=await response.json();
   if(!response.ok||result.ok===false||!result.files?.length)throw Error(result.error||result.diagnostics?.map(d=>d.message).join('; ')||'HUD export failed');
   $('status').textContent='HUD component + story saved to '+result.saved.directory;
  } catch(error) { $('error').hidden=false;$('error').textContent=String(error.message||error); }
 });
}
if (!capture) setupPanelLayout({
 panels: [...document.querySelectorAll('.workbench-panel[data-panel]')], toolbar: $('toolbar'), menu: $('panel-menu-list'),
 storageKey: innerWidth <= 700 ? 'buildkit.react.panels.v2.compact' : 'buildkit.react.panels.v2', defaultDock: innerWidth <= 700 ? { 'story-source': 'top', 'hud-authoring': 'top', 'story-library': 'top', 'story-controls': 'bottom', 'story-diagnostics': 'bottom' } : { 'story-source': 'left', 'hud-authoring': 'left', 'story-library': 'left', 'story-controls': 'right', 'story-diagnostics': 'right' },
 dockSizes: { left: 238, right: 286, top:220, bottom:180 }, onViewportChange: () => requestAnimationFrame(fitPreview),
});
function fitPreview() {
 if (capture) return;
 const viewport=$('preview-viewport'), canvas=$('canvas');
 const scale=$('fit-preview').checked?Math.min(1,Math.max(1,viewport.clientWidth-32)/canvas.offsetWidth,Math.max(1,viewport.clientHeight-32)/canvas.offsetHeight):1;
 $('canvas-fit').style.width=canvas.offsetWidth*scale+'px';$('canvas-fit').style.height=canvas.offsetHeight*scale+'px';
 canvas.style.transform=`scale(${scale})`;
}
if (!capture) { new ResizeObserver(fitPreview).observe($('preview-viewport'));$('fit-preview').addEventListener('change',fitPreview); }
let snapshot,worker,request=0,timer,busy=false,renderEpoch=0;
let sharedLibrary;
async function uiAction(action,args={}) {
 const stateResponse=await fetch('/ui/state');const state=await stateResponse.json();
 if(!stateResponse.ok)throw Error(state.error||'Could not read HUD state');
 const response=await fetch('/ui/action',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({action,expectedRevision:state.snapshot.revision,...args})});
 const data=await response.json();if(!response.ok||data.ok===false)throw Error(data.error||'Library request failed');return data;
}
async function libraryWork(work) {
 try { await work();$('library-status').textContent='Library updated'; }
 catch(error) { $('library-status').textContent=String(error.message||error); }
}
async function refreshLibrary() { sharedLibrary.render(await uiAction('list')); }
async function openLibrary(item,preview=false) {
 await libraryWork(async()=>{
  if(item.type==='react')load(await api('libraryLoad',{id:item.id,bucket:item.bucket,expectedRevision:snapshot?.revision}));
  else {
   if(!window.confirm('Load this saved HUD into the shared Connections document? This replaces the current HUD and can be undone in Connections.'))return;
   await uiAction('load',{id:item.id,bucket:item.bucket});
   if(preview)load(await api('select',{source:'hud',expectedRevision:(await api('state')).revision}));
   else window.location.assign('./ui.html?mode=connections');
  }
 });
}
if(!capture) {
 mountUiLibrary($('shared-ui-library'));
 sharedLibrary=createUiLibrary($('shared-ui-library'),{loadLibraryItem:item=>openLibrary(item),deleteLibraryItem:item=>libraryWork(async()=>{await uiAction('deleteLibrary',{id:item.id,bucket:item.bucket});await refreshLibrary();}),previewHud:item=>openLibrary(item,true),renderReusableImages:()=>void libraryWork(async()=>{
  const {images}=await uiAction('listImages');$('reusable-image-list').replaceChildren(...images.map(image=>{const row=document.createElement('p');row.textContent=image.name;const remove=document.createElement('button');remove.textContent='Delete';remove.onclick=()=>void libraryWork(async()=>{if(!confirm(`Delete "${image.name}" from reusable images? Saved-document references are protected; Roblox assets are unchanged.`))return;await uiAction('deleteImage',{id:image.id});row.remove();});row.append(remove);return row;}));
 })});
 $('image-file').closest('label').hidden=true;
 $('image-guidance').textContent='Reusable HUD images are shared. Add or apply images in the HUD builder.';
 $('refresh-story-library').addEventListener('click',()=>void libraryWork(refreshLibrary));
 $('save-button').addEventListener('click',()=>void libraryWork(async()=>{
  const args={name:$('save-name').value.trim()||undefined,bucket:$('save-bucket').value,category:$('save-category').value};
  if(snapshot?.source==='hud')await uiAction('save',{...args,includePreviewState:$('include-preview-state').checked});
  else await api('librarySave',{...args,expectedRevision:snapshot?.revision});
  await refreshLibrary();
 }));
 $('create-category-button').addEventListener('click',()=>void libraryWork(async()=>{await uiAction('createCategory',{name:$('new-category-name').value});await refreshLibrary();}));
 $('move-category-button').addEventListener('click',()=>void libraryWork(async()=>{const item=sharedLibrary.selected();if(!item)throw Error('Select a library item first');await uiAction('setCategory',{id:item.id,bucket:item.bucket,category:$('save-category').value});await refreshLibrary();}));
 window.addEventListener('focus',()=>void libraryWork(refreshLibrary));
 await libraryWork(refreshLibrary);
}
window.__reactPreview={ready:false};
async function api(action,args={}){
 const response=await fetch('/react/action',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({action,...args})});
 const data=await response.json();if(!response.ok||data.ok===false)throw Error(data.error||'Preview request failed');return data;
}
function fail(error){clearTimeout(timer);$('error').hidden=false;$('error').textContent=String(error?.message||error);$('status').textContent='Preview failed';window.__reactPreview={ready:true,error:String(error?.message||error),revision:snapshot?.revision};}
function send(message){window.__reactPreview={ready:false};clearTimeout(timer);timer=setTimeout(()=>{worker?.terminate();fail('Preview exceeded 12 seconds. The worker was stopped; check for loops or expensive initialization.');},12000);worker.postMessage({...message,id:++request});}
function drawControls(values){
 $('controls').replaceChildren();
 if (!Object.keys(values||{}).length) { const hint=document.createElement('p');hint.className='hint';hint.textContent='This story has no scalar controls. Interact with the preview or edit its source.';$('controls').append(hint); }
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
 const hudSupported=data.source==='hud'||data.source==='workspace';
 for(const id of ['preview-hud','export-hud-story'])$(id).disabled=!hudSupported;
 $('hud-runtime-note').hidden=hudSupported;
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
   window.__reactPreview={ready:true,revision:data.revision,story:data.story,source:data.source,hudRevision:data.hudRevision,hudLayout:data.hudLayout,diagnostics,nodeCount:result.report.nodeCount,approximation:true};
  }catch(error){fail(error);}
 };
 window.__reactPreview={ready:false};
 timer=setTimeout(()=>{worker?.terminate();fail('Luau worker failed to initialize within 12 seconds');},12000);
}
async function update(args){try{load(await api('select',{expectedRevision:snapshot?.revision,...args}));}catch(error){fail(error);}}
async function refresh(force=false){if(busy)return;busy=true;const epoch=renderEpoch;try{const response=await fetch('/react/state'+(!force&&snapshot?'?revision='+encodeURIComponent(snapshot.revision):''));const data=await response.json();if(epoch!==renderEpoch)return;if(!response.ok)throw Error(data.error);if(!data.unchanged&&(force||data.revision!==snapshot?.revision))load(data);}catch(error){if(epoch===renderEpoch)fail(error);}finally{busy=false;}}
$('connect').addEventListener('submit',event=>{event.preventDefault();update({root:$('root').value});});
$('stories').addEventListener('change',()=>update({story:$('stories').value,controls:{}}));
$('reload').addEventListener('click',()=>refresh(true));
$('apply').addEventListener('click',()=>{try{update({controls:JSON.parse($('overrides').value)});}catch(error){fail(error);}});
for(const id of ['width','height'])$(id).addEventListener('change',()=>{const size=Number($(id).value);if(size>=256&&size<=2000){$('canvas').style[id]=size+'px';fitPreview();if(snapshot)load(snapshot);}});
await refresh();
if(!capture)setInterval(()=>{if($('auto').checked)void refresh();},1500);
