import * as THREE from 'three';
import {TransformControls} from 'three/addons/controls/TransformControls.js';
import {createViewport,disposeObject} from './viewport.js';
import {setupPanelLayout} from './panel-layout.js';
import {applyWorkbenchNavigation} from './workbench-nav.js';
import {confirmDialog} from './confirm-dialog.js';
import {createLibraryCard,replaceLibraryCards} from './library-card.js';
import {loadAvatarModel} from './avatar-model.js';
import {avatarThumbnail} from './avatar-thumbnail.js';
import {GLTFExporter} from 'three/addons/exporters/GLTFExporter.js';

const $=id=>document.getElementById(id), view=createViewport({container:$('viewport'),studio:true,renderOnDemand:true});
const paintPanel=document.createElement('aside');paintPanel.id='mesh-paint';paintPanel.className='panel';paintPanel.setAttribute('aria-label','Texture Paint');paintPanel.innerHTML='<div class="panel-title">Texture Paint</div><div class="panel-body"><p>Paint in UV space. Each completed stroke is an undoable layer. Select a material slot under UV / Materials.</p><canvas id="paint-canvas" width="512" height="512" aria-label="Texture painting canvas" style="width:100%;aspect-ratio:1;touch-action:none;background:#fff"></canvas><label>Brush color<input id="paint-color" type="color" value="#db8c38"></label><label>Brush size<input id="paint-size" type="range" min="1" max="100" value="18"></label><label>Layer opacity<input id="paint-opacity" type="range" min="0" max="1" step="0.05" value="1"></label><div id="paint-layers"></div><button id="paint-download">Download baked color PNG</button><p>Up to 12 layers. Color layers are composited locally and included in GLB exports; originals remain editable.</p></div>';document.body.append(paintPanel);
const root=new THREE.Group(),overlay=new THREE.Group(),ray=new THREE.Raycaster();view.scene.add(root,overlay);
const gizmo=new TransformControls(view.camera,view.renderer.domElement);view.scene.add(gizmo.getHelper());
let state,selected,busy=false,candidate=false,selection={},meshes=new Map(),library=[],pointer,textureLoads=[];
const object=()=>state?.document.objects.find(o=>o.id===selected);
const status=text=>$('mesh-status').textContent=text;
const button=(label,fn)=>{const b=document.createElement('button');b.textContent=label;b.onclick=()=>guard(fn);return b;};
async function api(action,extra={}){const r=await fetch('./mesh-studio/api',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action,revision:state?.revision,...extra})});const data=await r.json();if(!r.ok||data.error)throw Error(data.error||'Mesh request failed');return data;}
async function guard(fn){if(busy)return;busy=true;status('Working…');try{await fn();status('Saved locally · revision '+state.revision);}catch(e){status(e.message);render();}finally{busy=false;}}
async function action(name,extra={}){const result=await api(name,extra);if(result.document){state=result;candidate=false;if(!object())selected=state.document.objects.at(-1)?.id;selection={};render();}return result;}
async function edit(op){if(candidate)throw Error('Return to Original before editing');if(!object()&&!['primitive','sweep','revolve'].includes(op.type))throw Error('Select an object');const ids=new Set(state.document.objects.map(o=>o.id));const result=await action('edit',{operations:[{objectId:selected,...(Object.keys(selection).length?{selection}:{}),...op}]});const created=state.document.objects.find(o=>!ids.has(o.id));if(created){selected=created.id;render();}return result;}
async function replace(label,change){if(candidate)throw Error('Return to Original before editing');const doc=structuredClone(state.document);change(doc);await action('replace',{document:doc,label});}
const values=(id,n=3)=>{const a=$(id).value.split(',').map(Number);if(a.length!==n||!a.every(Number.isFinite))throw Error('Enter '+n+' finite numbers for '+id);return a;};
const bind=(id,fn)=>$(id).onclick=()=>guard(fn);
const contactPanel=document.createElement('div');
contactPanel.innerHTML='<small>The separate-components checkbox only acknowledges topology; it does not silence contact warnings.</small><label>Contact exception group<input id="contact-group" placeholder="One complete named shell"></label><label>Reason<input id="contact-reason" maxlength="300" placeholder="Why this piece should be separate"></label><button id="contact-exempt">Allow separate piece</button><button id="contact-clear">Remove exception</button><div id="contact-exceptions"></div>';
$('detached').closest('details').append(contactPanel);
bind('contact-exempt',()=>replace('Allow separate shell',d=>{const o=d.objects.find(o=>o.id===selected),group=$('contact-group').value.trim(),reason=$('contact-reason').value.trim();if(!o?.groups[group]?.length||!reason)throw Error('Choose a nonempty named group and explain its separation');o.contactExceptions=[...(o.contactExceptions||[]).filter(e=>e.group!==group),{group,reason}];}));
bind('contact-clear',()=>replace('Remove contact exception',d=>{const o=d.objects.find(o=>o.id===selected);if(!o)throw Error('Select an object');o.contactExceptions=(o.contactExceptions||[]).filter(e=>e.group!==$('contact-group').value.trim());}));
function download(name,data,type='model/gltf-binary'){const bytes=typeof data==='string'?Uint8Array.from(atob(data),c=>c.charCodeAt(0)):data,url=URL.createObjectURL(new Blob([bytes],{type})),a=document.createElement('a');a.href=url;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(url),10000);}
function clear(group){for(const child of [...group.children]){group.remove(child);disposeObject(child);}}
function render(){
  if(!state)return;gizmo.detach();clear(root);clear(overlay);meshes=new Map();textureLoads=[];
  const source=candidate?state.candidate:state;
  for(const o of source.document.objects){
    const p=source.previews.find(p=>p.id===o.id);if(!p)continue;
    const positions=[],uv=[],normals=[];for(const t of p.triangles)for(let i=0;i<3;i++){positions.push(...p.vertices[t.vertices[i]]);uv.push(...t.uv[i]);if(t.normals)normals.push(...t.normals[i]);}
    const geometry=new THREE.BufferGeometry();geometry.setAttribute('position',new THREE.Float32BufferAttribute(positions,3));geometry.setAttribute('uv',new THREE.Float32BufferAttribute(uv,2));if(normals.length===positions.length)geometry.setAttribute('normal',new THREE.Float32BufferAttribute(normals,3));else geometry.computeVertexNormals();
    const materials=(o.materials.length?o.materials:[{color:'#9babc0',roughness:.6,metalness:0,maps:{}}]).map(m=>{
      const material=new THREE.MeshStandardMaterial({color:m.color,roughness:m.roughness,metalness:m.metalness,side:THREE.DoubleSide,wireframe:$('wireframe').checked,transparent:o.reference||$('xray').checked||(m.opacity??1)<1,opacity:o.reference?Number($('reference-opacity').value):$('xray').checked?.35:m.opacity??1});
      for(const [key,slot] of Object.entries({color:'map',normal:'normalMap',roughness:'roughnessMap',metalness:'metalnessMap',emissive:'emissiveMap',occlusion:'aoMap'}))if(m.maps?.[key]){let done;textureLoads.push(new Promise(resolve=>{done=resolve;}));const texture=new THREE.TextureLoader().load(m.maps[key],()=>{done(true);view.invalidate();},undefined,()=>done(false));texture.colorSpace=['color','emissive'].includes(key)?THREE.SRGBColorSpace:THREE.NoColorSpace;texture.flipY=true;material[slot]=texture;if(key==='emissive')material.emissive.set('white');}
      if($('checker').checked){const canvas=document.createElement('canvas');canvas.width=canvas.height=128;const c=canvas.getContext('2d');for(let y=0;y<8;y++)for(let x=0;x<8;x++){c.fillStyle=(x+y)%2?'#526276':'#d5e2ec';c.fillRect(x*16,y*16,16,16);}material.map?.dispose();material.map=new THREE.CanvasTexture(canvas);material.map.colorSpace=THREE.SRGBColorSpace;}
      return material;
    });
    p.triangles.forEach((t,i)=>geometry.addGroup(i*3,3,Math.min(t.material,materials.length-1)));
    const mesh=new THREE.Mesh(geometry,materials);mesh.position.fromArray(o.position);mesh.rotation.fromArray([...o.rotation,'XYZ']);mesh.scale.fromArray(o.scale);mesh.visible=o.visible;mesh.userData={id:o.id,preview:p};mesh.castShadow=mesh.receiveShadow=true;root.add(mesh);meshes.set(o.id,mesh);
  }
  root.updateMatrixWorld(true);highlight();panels();paintPreview();view.invalidate();
}
function highlight(){
  clear(overlay);gizmo.detach();const o=object(),mesh=meshes.get(selected);if(!o||!mesh)return;
  const box=new THREE.BoxHelper(mesh,0x55aaff);overlay.add(box);
  if($('selection-mode').value==='object'&&!o.locked&&!o.reference&&!candidate)gizmo.attach(mesh);
  const ids=new Set(selection.vertices||[]);for(const face of o.faces)if(selection.faces?.includes(face.id))face.vertices.forEach(id=>ids.add(id));for(const e of selection.edges||[])e.forEach(id=>ids.add(id));
  const coords=o.vertices.filter(v=>ids.has(v.id)||$('selection-mode').value==='vertex').flatMap(v=>new THREE.Vector3(...v.co).applyMatrix4(mesh.matrixWorld).toArray());
  if(coords.length){const g=new THREE.BufferGeometry();g.setAttribute('position',new THREE.Float32BufferAttribute(coords,3));overlay.add(new THREE.Points(g,new THREE.PointsMaterial({color:0x55aaff,size:7,sizeAttenuation:false,depthTest:!$('xray').checked})));}
  $('vertex-ids').value=(selection.vertices||[]).join(', ');$('face-ids').value=(selection.faces||[]).join(', ');drawUV();view.invalidate();
}
function panels(){
  const o=object();$('objects').replaceChildren(...state.document.objects.filter(o=>o.name.toLowerCase().includes($('object-search').value.toLowerCase())).map(o=>{const b=button(`${o.visible?'◉':'○'} ${o.name}${o.reference?' · reference':''}${o.locked?' · locked':''}`,()=>{selected=o.id;selection={};render();});b.setAttribute('aria-pressed',String(selected===o.id));return b;}));
  $('selection-info').textContent=o?`${o.name} · ${o.vertices.length} vertices · ${o.faces.length} faces`:'Select an object';
  for(const [id,key] of [['object-name','name'],['locked','locked'],['reference','reference'],['visible','visible'],['open-surface','intentionalOpen'],['detached','intentionalDetached'],['collision','collision']])if(o){if($(id).type==='checkbox')$(id).checked=o[key];else $(id).value=o[key];}
  $('undo').disabled=!state.canUndo;$('redo').disabled=!state.canRedo;
  $('contact-exceptions').textContent=(o?.contactExceptions||[]).map(e=>e.group+': '+e.reason).join(' · ');
  $('budget-target').value=state.document.budget.target;$('budget-hard').value=state.document.budget.hard;
  $('history').replaceChildren(...state.history.map(h=>{const row=document.createElement('div');row.textContent=h.label;if(h.current)row.setAttribute('aria-current','step');return row;}));
  $('modifiers').replaceChildren(...(o?.modifiers||[]).map(m=>{const row=document.createElement('div');row.append(m.type+' ',button('Apply',()=>edit({type:'apply_modifier',modifierId:m.id})),button('Remove',()=>edit({type:'remove_modifier',modifierId:m.id})));return row;}));
  $('modifier-target').replaceChildren(...state.document.objects.filter(v=>v.id!==selected).map(v=>{const option=document.createElement('option');option.value=v.id;option.textContent=v.name;return option;}));
  const d=(candidate?state.candidate:state).diagnostics;
  $('stats').textContent=d.stats.reduce((n,s)=>n+s.triangles,0)+' triangles · '+d.stats.reduce((n,s)=>n+s.vertices,0)+' vertices';
  $('diagnostics').replaceChildren(...d.issues.map(i=>{const b=button(`${i.rank.toUpperCase()} · ${i.message}`,()=>{selected=i.objectId;selection=i.elements.length?{[i.elementKind==='vertex'?'vertices':'faces']:i.elements}:{};render();frame();});b.dataset.rank=i.rank;return b;}));$('diagnostic-limits').textContent=d.limits.join(' ');
  $('accept').disabled=$('compare-candidate').disabled=!state.candidate;
  $('attachments').replaceChildren(...state.document.attachments.map(a=>{const row=document.createElement('div');row.textContent=a.name;return row;}));
}
function frame(){const mesh=meshes.get(selected),box=new THREE.Box3().setFromObject(mesh||root);if(box.isEmpty())return;const center=box.getCenter(new THREE.Vector3()),radius=box.getSize(new THREE.Vector3()).length()/2;view.controls.target.copy(center);view.camera.position.copy(center).add(new THREE.Vector3(1,.65,1).normalize().multiplyScalar(Math.max(2,radius/Math.sin(THREE.MathUtils.degToRad(view.camera.fov/2))*1.2)));view.controls.update();view.invalidate();}
function drawUV(){const c=$('uv-canvas').getContext('2d');c.clearRect(0,0,512,512);for(const f of object()?.faces||[]){if(!f.uv)continue;c.beginPath();f.uv.forEach(([u,v],i)=>c[i?'lineTo':'moveTo'](u*512,(1-v)*512));c.closePath();c.strokeStyle=selection.faces?.includes(f.id)?'#66b5ff':'#6c7888';c.stroke();}}
view.renderer.domElement.addEventListener('pointerdown',e=>{if(e.button===0)pointer=[e.clientX,e.clientY];});
view.renderer.domElement.addEventListener('pointerup',e=>{
  if(!pointer||Math.hypot(e.clientX-pointer[0],e.clientY-pointer[1])>4||busy||gizmo.axis){pointer=null;return;}pointer=null;
  const r=view.renderer.domElement.getBoundingClientRect();ray.setFromCamera(new THREE.Vector2((e.clientX-r.left)/r.width*2-1,1-(e.clientY-r.top)/r.height*2),view.camera);const hit=ray.intersectObjects([...meshes.values()]).find(h=>h.object.visible);if(!hit)return;
  if(selected!==hit.object.userData.id||!e.shiftKey)selection={};selected=hit.object.userData.id;const mode=$('selection-mode').value,o=object();
  if(mode!=='object'&&o.modifiers.some(m=>m.enabled)){status('Apply modifiers before selecting individual elements of the evaluated mesh.');panels();highlight();return;}
  if(mode==='face'){const id=hit.object.userData.preview.triangles[hit.faceIndex].faceId;if(!o.faces.some(f=>f.id===id)){status('Evaluated face has no editable ID');return;}const ids=new Set(selection.faces||[]);ids.has(id)?ids.delete(id):ids.add(id);selection.faces=[...ids];}
  if(mode==='vertex'||mode==='edge'){
    const local=hit.object.worldToLocal(hit.point.clone()),ordered=o.vertices.map(v=>({v,d:new THREE.Vector3(...v.co).distanceToSquared(local)})).sort((a,b)=>a.d-b.d);
    if(mode==='vertex'){const ids=new Set(selection.vertices||[]),id=ordered[0].v.id;ids.has(id)?ids.delete(id):ids.add(id);selection.vertices=[...ids];}
    else{const verts=new Map(o.vertices.map(v=>[v.id,new THREE.Vector3(...v.co)])),edges=new Map();for(const f of o.faces)f.vertices.forEach((v,i)=>{const pair=[v,f.vertices[(i+1)%f.vertices.length]].sort((a,b)=>a-b);edges.set(pair.join(','),pair);});const pair=[...edges.values()].sort((a,b)=>new THREE.Line3(verts.get(a[0]),verts.get(a[1])).closestPointToPoint(local,true,new THREE.Vector3()).distanceToSquared(local)-new THREE.Line3(verts.get(b[0]),verts.get(b[1])).closestPointToPoint(local,true,new THREE.Vector3()).distanceToSquared(local))[0];const pairs=selection.edges||[],index=pairs.findIndex(p=>String(p)===String(pair));index<0?pairs.push(pair):pairs.splice(index,1);selection.edges=pairs;}
  }
  panels();highlight();
});
gizmo.addEventListener('dragging-changed',e=>{view.controls.enabled=!e.value;});
gizmo.addEventListener('mouseUp',()=>{if(!gizmo.object)return;const mesh=gizmo.object,position=mesh.position.toArray(),rotation=[mesh.rotation.x,mesh.rotation.y,mesh.rotation.z],scale=mesh.scale.toArray();guard(()=>replace('Transform object',d=>Object.assign(d.objects.find(o=>o.id===selected),{position,rotation,scale})));});
gizmo.addEventListener('change',()=>view.invalidate());
document.querySelectorAll('[data-gizmo]').forEach(b=>b.onclick=()=>gizmo.setMode(b.dataset.gizmo));
for(const id of ['wireframe','xray','checker','reference-opacity'])$(id).onchange=render;
$('selection-mode').onchange=()=>{selection={};highlight();};$('object-search').oninput=panels;
$('snap').onchange=()=>gizmo.setTranslationSnap(Number($('snap').value)||null);
for(const [id,key] of [['object-name','name'],['locked','locked'],['reference','reference'],['visible','visible'],['open-surface','intentionalOpen'],['detached','intentionalDetached'],['collision','collision']])$(id).onchange=()=>guard(()=>replace('Update '+key,d=>{const o=d.objects.find(o=>o.id===selected);if(!o)throw Error('Select an object');o[key]=$(id).type==='checkbox'?$(id).checked:$(id).value;}));
bind('add',async()=>{await edit({type:'primitive',primitive:$('primitive').value});frame();});bind('frame',frame);
bind('undo',()=>action('undo'));bind('redo',()=>action('redo'));
bind('reset',async()=>{if(await confirmDialog('Replace the entire project with an empty scene? Undo remains available.','New project'))await replace('New project',d=>{d.objects=[];d.attachments=[];d.warnings=[];});});
bind('select-ids',()=>{const parse=id=>$(id).value.trim()?$(id).value.split(',').map(Number):[];selection={vertices:parse('vertex-ids'),faces:parse('face-ids')};if(!selection.vertices.every(id=>object()?.vertices.some(v=>v.id===id))||!selection.faces.every(id=>object()?.faces.some(f=>f.id===id)))throw Error('Unknown selection IDs');highlight();});
bind('select-all',()=>{selection={vertices:object().vertices.map(v=>v.id),faces:object().faces.map(f=>f.id)};highlight();});
bind('transform',()=>edit({type:'transform',vector:values('move-value'),rotation:values('rotate-value').map(THREE.MathUtils.degToRad),scale:values('scale-value')}));
bind('apply-operation',()=>edit({type:$('operation').value,amount:Number($('amount').value),segments:Number($('segments').value)}));
bind('save-group',()=>edit({type:'group',name:$('group-name').value}));bind('load-group',()=>{selection={vertices:object().groups[$('group-name').value]||[]};highlight();});
bind('protect',()=>edit({type:'protect',enabled:true}));bind('unprotect',()=>edit({type:'protect',enabled:false}));
for(const type of ['sweep','revolve'])bind(type,async()=>{await edit({type,profile:JSON.parse($('profile').value),points:JSON.parse($('path').value),segments:16});frame();});
bind('add-modifier',()=>edit({type:'modifier',modifier:{id:crypto.randomUUID(),type:$('modifier-type').value,amount:Number($('modifier-amount').value),segments:Number($('modifier-segments').value),axis:$('modifier-axis').value,...($('modifier-type').value==='boolean'?{target:$('modifier-target').value,mode:$('boolean-mode').value}:{})}}));
bind('unwrap',()=>edit({type:'uv',mode:$('uv-method').value}));bind('mark-seam',()=>edit({type:'seam',enabled:true}));bind('clear-seam',()=>edit({type:'seam',enabled:false}));
bind('uv-transform',()=>edit({type:'uv_transform',vector:[...values('uv-move',2),0],scale:[...values('uv-scale',2),1],amount:THREE.MathUtils.degToRad(Number($('uv-angle').value))}));
let uvStart;$('uv-canvas').onpointerdown=e=>{uvStart=[e.offsetX,e.offsetY];$('uv-canvas').setPointerCapture(e.pointerId);};$('uv-canvas').onpointerup=e=>{if(!uvStart)return;const vector=[(e.offsetX-uvStart[0])/$('uv-canvas').clientWidth,(uvStart[1]-e.offsetY)/$('uv-canvas').clientHeight,0];uvStart=null;guard(()=>edit({type:'uv_transform',vector}));};
bind('uv-template',()=>download('uv-template.png',$('uv-canvas').toDataURL().split(',')[1],'image/png'));
function material(){const prior=object()?.materials[Number($('material-index').value)];return {...prior,name:prior?.name||'Material',color:$('material-color').value,roughness:Number($('roughness').value),metalness:Number($('metalness').value),maps:{...prior?.maps}};}
const bakeSection=document.createElement('details');bakeSection.className='panel-section';
bakeSection.innerHTML='<summary>Bake texture</summary><label>Channel<select id="bake-channel"><option value="occlusion">Ambient occlusion</option><option value="normal">Tangent normals</option><option value="color">Base color</option></select></label><label>Resolution<select id="bake-resolution"><option>256</option><option selected>512</option><option>1024</option><option>2048</option></select></label><button id="bake-texture">Bake selected mesh</button><small>Uses the selected mesh and its UVs. Apply modifiers first. Baking is undoable.</small>';
$('mesh-uv').querySelector('.panel-body').append(bakeSection);
bind('bake-texture',()=>edit({type:'bake',bake:$('bake-channel').value,resolution:Number($('bake-resolution').value)}));
const occlusionOption=document.createElement('option');occlusionOption.value='occlusion';occlusionOption.textContent='occlusion';$('texture-channel').append(occlusionOption);
let paintGeneration=0,stroke,strokePrevious;
function paintPreview(){const version=++paintGeneration,canvas=$('paint-canvas'),m=object()?.materials[Number($('material-index').value)];canvas.width=canvas.height=512;const c=canvas.getContext('2d');c.fillStyle='#fff';c.fillRect(0,0,512,512);if(m?.maps?.color){const image=new Image();image.onload=()=>{if(version!==paintGeneration)return;canvas.width=image.width;canvas.height=image.height;canvas.getContext('2d').drawImage(image,0,0);};image.src=m.maps.color;}$('paint-layers').replaceChildren(...(m?.paintLayers||[]).map(layer=>{const row=document.createElement('div');row.append(layer.name+' ',button(layer.enabled?'Hide':'Show',()=>edit({type:'paint',materialIndex:Number($('material-index').value),layer:{...layer,enabled:!layer.enabled}})),button('Delete',()=>edit({type:'paint',materialIndex:Number($('material-index').value),layerId:layer.id})));return row;}));}
$('material-index').onchange=()=>{const m=object()?.materials[Number($('material-index').value)];$('material-color').value=m?.color||'#9babc0';$('roughness').value=m?.roughness??.6;$('metalness').value=m?.metalness??0;paintPreview();};
function paintPoint(e){const r=$('paint-canvas').getBoundingClientRect();return [(e.clientX-r.left)/r.width*$('paint-canvas').width,(e.clientY-r.top)/r.height*$('paint-canvas').height];}
$('paint-canvas').onpointerdown=e=>{if(busy||!object()?.materials.length)return;if(object().locked||object().reference){status('Create an editable copy before painting');return;}stroke=document.createElement('canvas');stroke.width=$('paint-canvas').width;stroke.height=$('paint-canvas').height;strokePrevious=paintPoint(e);$('paint-canvas').setPointerCapture(e.pointerId);};
$('paint-canvas').onpointermove=e=>{if(!stroke)return;const next=paintPoint(e);for(const canvas of [stroke,$('paint-canvas')]){const c=canvas.getContext('2d');c.strokeStyle=$('paint-color').value;c.lineWidth=Number($('paint-size').value);c.lineCap='round';c.beginPath();c.moveTo(...strokePrevious);c.lineTo(...next);c.stroke();}strokePrevious=next;};
$('paint-canvas').onpointerup=()=>{if(!stroke)return;const image=stroke.toDataURL();stroke=null;guard(()=>edit({type:'paint',materialIndex:Number($('material-index').value),layer:{id:crypto.randomUUID(),name:'Brush stroke',image,opacity:Number($('paint-opacity').value),enabled:true}}));};
$('paint-canvas').onpointercancel=()=>{stroke=null;paintPreview();};
bind('paint-download',()=>{const png=object()?.materials[Number($('material-index').value)]?.maps?.color;if(!png)throw Error('No color texture');download('color.png',png.split(',')[1],'image/png');});
bind('material-apply',()=>edit({type:'material',materialIndex:Number($('material-index').value),material:material()}));
$('texture-file').onchange=()=>guard(async()=>{const file=$('texture-file').files[0];if(!file)return;if(file.size>8*1024*1024)throw Error('Texture exceeds 8 MiB');const bitmap=await createImageBitmap(file);try{if(Math.max(bitmap.width,bitmap.height)>4096)throw Error('Texture exceeds 4096 pixels');const c=document.createElement('canvas');c.width=bitmap.width;c.height=bitmap.height;c.getContext('2d').drawImage(bitmap,0,0);const m=material();m.maps[$('texture-channel').value]=c.toDataURL('image/png');await edit({type:'material',materialIndex:Number($('material-index').value),material:m});}finally{bitmap.close();}});
bind('budget-save',()=>replace('Set budgets',d=>{d.budget.target=Number($('budget-target').value);d.budget.hard=Number($('budget-hard').value);}));
bind('optimize',()=>action('optimize'));bind('accept',()=>action('accept'));
bind('compare-original',()=>{candidate=false;render();});bind('compare-candidate',()=>{if(state.candidate){candidate=true;render();}});
bind('checkpoint',()=>action('checkpoint',{label:$('checkpoint-name').value||'Checkpoint'}));$('cancel').onclick=()=>api('cancel').catch(e=>status(e.message));
async function listLibrary(){library=(await api('library')).entries;drawLibrary();}
function drawLibrary(){replaceLibraryCards($('library'),library.filter(e=>e.name.toLowerCase().includes($('library-search').value.toLowerCase())).map(e=>{const image=e.preview?document.createElement('img'):null;if(image){image.src=e.preview;image.alt=e.name;}return createLibraryCard(e.name,e.objects+' objects',[button('Load',async()=>{if(await confirmDialog('Replace the current project with '+e.name+'? Undo remains available.','Load'))await action('load',{id:e.id});}),button('Overwrite',async()=>{if(await confirmDialog('Overwrite saved '+e.name+'?','Overwrite')){await api('save',{id:e.id,label:e.name,preview:capture()});await listLibrary();}}),button('Delete',async()=>{if(await confirmDialog('Delete saved '+e.name+'? This does not delete the open project.','Delete')){await api('delete',{id:e.id});await listLibrary();}})],image);}));}
function capture(){gizmo.getHelper().visible=false;overlay.visible=false;try{return view.capture({width:256,height:256}).dataUrl;}finally{gizmo.getHelper().visible=true;overlay.visible=true;}}
bind('save',async()=>{await api('save',{label:$('save-name').value||state.document.name,preview:capture()});await listLibrary();});$('library-search').oninput=drawLibrary;
for(const name of ['export','publish'])bind(name,async()=>{let expectedOwner;if(name==='publish'&&$('auto-upload').checked){const settings=await api('status');expectedOwner=settings.owner;if(!await confirmDialog('Upload this model to Roblox creator '+expectedOwner+'?','Upload'))return;}const result=await api(name,{autoUpload:$('auto-upload').checked,expectedOwner,acknowledgeWarnings:$('ack-warnings').checked});if(result.data)download(result.name,result.data);else $('uploads').textContent=JSON.stringify(result,null,2);});
bind('upload-status',async()=>{$('uploads').textContent=JSON.stringify(await api('upload_status'),null,2);});
$('import').onclick=()=>$('files').click();$('files').onchange=()=>guard(async()=>{const list=[...$('files').files],main=list.find(f=>/\.(glb|gltf|obj|fbx|stl)$/i.test(f.name));if(!main)throw Error('Select a mesh file');if(list.reduce((n,f)=>n+f.size,0)>24*1024*1024)throw Error('Import exceeds 24 MiB');const files=await Promise.all(list.map(file=>new Promise((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve({name:file.name,data:reader.result.split(',')[1]});reader.onerror=reject;reader.readAsDataURL(file);})));await action('import',{files,filename:main.name});frame();});
bind('attachment',()=>replace('Add attachment',d=>{if(!object())throw Error('Select an object');d.attachments.push({id:crypto.randomUUID(),name:$('attachment-name').value,objectId:selected,position:[0,0,0],rotation:[0,0,0]});}));
bind('editable-copy',()=>replace('Editable reference copy',d=>{const o=structuredClone(object());if(!o?.reference)throw Error('Select a reference');o.id=crypto.randomUUID();o.name+=' copy';o.reference=false;o.locked=false;d.objects.push(o);selected=o.id;}));
bind('fit-check',()=>{const mesh=meshes.get(selected);if(!mesh)throw Error('Select a cosmetic');const box=new THREE.Box3().setFromObject(mesh),overlaps=state.document.objects.filter(o=>o.reference&&o.id!==selected&&box.intersectsBox(new THREE.Box3().setFromObject(meshes.get(o.id))));$('fit-result').textContent=overlaps.length?'LOW confidence · bounds overlap with '+overlaps.map(o=>o.name).join(', ')+'. Inspect visually in several poses.':'No bounds overlap detected. This does not validate fit in motion.';});
async function importAvatar(outfit){
  status('Assembling avatar reference…');const avatar=await loadAvatarModel(outfit);
  try{const bytes=await new GLTFExporter().parseAsync(avatar.object,{binary:true,onlyVisible:true}),data=await new Promise((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(reader.result.split(',')[1]);reader.onerror=reject;reader.readAsDataURL(new Blob([bytes]));});await action('import',{filename:'avatar.glb',files:[{name:'avatar.glb',data}],reference:true});frame();}finally{disposeObject(avatar.object);}
}
bind('avatar-library',async()=>{const response=await fetch('./avatar/library'),data=await response.json();if(!response.ok)throw Error(data.error||'Avatar library unavailable');replaceLibraryCards($('avatars'),data.outfits.map(entry=>createLibraryCard(entry.name,entry.outfit.rigType,[button('Import reference',()=>importAvatar(entry.outfit))],avatarThumbnail(entry.outfit,entry.name))));});
bind('avatar-import',async()=>{const response=await fetch('./avatar/catalog/user?query='+encodeURIComponent($('avatar-user').value.trim())),data=await response.json();if(!response.ok||!data.avatar)throw Error(data.error||'Avatar lookup failed');const a=data.avatar;await importAvatar({assets:a.assets.map(({id,typeId,name,order})=>({id,typeId,name,...(order===undefined?{}:{order})})),rigType:$('avatar-rig').value,scales:a.scales,bodyColors:a.bodyColors,hideFace:false,hideHead:false});});
$('camera-view').onchange=()=>{const axes={Front:[0,0,1],Back:[0,0,-1],Left:[-1,0,0],Right:[1,0,0],Top:[0,1,.0001],Bottom:[0,-1,.0001]},axis=axes[$('camera-view').value];if(!axis){frame();return;}const distance=view.camera.position.distanceTo(view.controls.target);view.camera.position.copy(view.controls.target).add(new THREE.Vector3(...axis).multiplyScalar(distance));view.controls.update();view.invalidate();};
applyWorkbenchNavigation(document,{page:'mesh-studio'});
setupPanelLayout({panels:[...document.querySelectorAll('.panel')],toolbar:$('toolbar'),menu:$('panel-menu-list'),storageKey:'buildkit.mesh-studio.panels.v1',defaultDock:{'mesh-explorer':'left','mesh-properties':'right','mesh-modifiers':'right','mesh-uv':'right','mesh-paint':'right','mesh-fit':'right','mesh-diagnostics':'left','mesh-history':'left','mesh-library':'left'},dockSizes:{left:230,right:290},onViewportChange:({left,top,width,height})=>{Object.assign($('viewport').style,{left:left+'px',top:top+'px',width:width+'px',height:Math.max(1,height-28)+'px',right:'auto',bottom:'auto'});Object.assign($('mesh-tools').style,{left:(left+8)+'px',top:(top+8)+'px',maxWidth:Math.max(1,width-28)+'px'});view.resize();}});
if(new URLSearchParams(location.search).has('capture')){
  globalThis.__buildkitMeshCapture=async(snapshot,views,objectId)=>{state=snapshot;selected=objectId;render();frame();if((await Promise.all(textureLoads)).some(ok=>!ok))throw Error('Capture texture loading failed');await view.ready();gizmo.detach();overlay.visible=false;const images=[];for(const angle of views){$('camera-view').value=angle;$('camera-view').onchange();images.push({view:angle,...view.capture({width:960,height:720})});}return images;};
}else await guard(async()=>{state=await api('read');selected=state.document.objects[0]?.id;render();frame();await listLibrary();const availability=await api('status');if(!availability.available)throw Error('Install Blender 5.1+ to enable geometry operations.');});
