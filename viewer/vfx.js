import * as THREE from "three";
import { initScene } from "./shared.js";
import { setupPanelLayout } from "./panel-layout.js";
import { applyWorkbenchNavigation } from "./workbench-nav.js";
import { normalizeCurve, sampleCurve } from "./vfx-curves.js";
import { setupDirectorCamera } from "./director-camera.js";

const $ = (id) => document.getElementById(id);
const viewport = $("viewport"), status = $("status");
const fallback = {
  fire: { rate: 28, lifetime: [.45, .9], speed: [1.5, 3.2], size: [{time:0,value:.35},{time:1,value:.08}], transparency: [{time:0,value:.05},{time:.8,value:.35},{time:1,value:1}], colors: [{time:0,color:[255,238,130]},{time:.55,color:[255,104,24]},{time:1,color:[110,24,8]}] },
  smoke: { rate: 12, lifetime: [1.2,2.4], speed: [.2,.8], size: [{time:0,value:.25},{time:1,value:1.2}], transparency: [{time:0,value:.35},{time:.7,value:.55},{time:1,value:1}], colors: [{time:0,color:[95,100,110]},{time:1,color:[35,38,48]}] },
  magic: { rate: 22, lifetime: [.7,1.5], speed: [.3,1.4], size: [{time:0,value:.12},{time:.5,value:.32},{time:1,value:0}], transparency: [{time:0,value:.15},{time:1,value:1}], colors: [{time:0,color:[140,90,255]},{time:1,color:[45,210,255]}] },
};
let presets = {...fallback}, selectedPresetId = null, valid = true, time = 0, carry = 0, seed = 0x9e3779b9;
let effect = {kind:"emitter",name:"Magic",texture:"",width:.18,attachment0:[-.8,0,0],attachment1:[.8,0,0],...presets.magic};
const particles = [], history = [];
const api = async (path, options = {}) => { const r = await fetch(path,{headers:{"content-type":"application/json"},...options}); const b=await r.json(); if(!r.ok||!b.ok) throw Error(b.error||`HTTP ${r.status}`); return b; };

const view = await initScene({container:viewport,alpha:true});
const {scene,camera,renderer,controls} = view;
renderer.domElement.id = "vfx-canvas";
scene.background = new THREE.Color(0x0b0f17);
camera.position.set(5.5,3.5,7.5); camera.fov=48; controls.target.set(0,.9,0); camera.updateProjectionMatrix();
camera.lookAt(controls.target);
const freecam = setupDirectorCamera({camera,controls,element:renderer.domElement,mode:"free",speed:6,onFrame:view.onFrame});
renderer.domElement.setAttribute("aria-label", "VFX freecam viewport. Right-drag to look; WASD move; Q/E down/up; Shift faster; wheel zoom; Escape releases camera.");
renderer.domElement.title = "Click to focus · right-drag look · WASD move · Q/E down/up · Shift faster · wheel zoom · Esc release";
addEventListener("pagehide", () => freecam.dispose(), {once:true});
const resize = () => view.resize();
const panelMenu = document.createElement('details');
panelMenu.className = 'toolbar-menu';
panelMenu.innerHTML = '<summary class="mode-button">Panels</summary><div id="panel-menu-list" class="toolbar-menu-popover"></div>';
$("toolbar").querySelector('nav').append(panelMenu);
applyWorkbenchNavigation(document,{page:"vfx"});
setupPanelLayout({panels:[$("emitter-panel"),$("library-panel")],toolbar:$("toolbar"),menu:$("panel-menu-list"),storageKey:"buildkit.vfx.layout.v3",defaultDock:{"emitter-panel":"left","library-panel":innerWidth<=600?"left":"right"},dockSizes:{left:270,right:240},onViewportChange:({left,top,width,height})=>{Object.assign(viewport.style,{left:`${left}px`,top:`${top}px`,width:`${width}px`,height:`${height}px`,right:"auto",bottom:"auto"});resize();}});

const group = new THREE.Group(); scene.add(group);
const marker = new THREE.Mesh(new THREE.SphereGeometry(.07,12,8),new THREE.MeshBasicMaterial({color:0x9ccaff})); group.add(marker);
const spriteCanvas=document.createElement("canvas"); spriteCanvas.width=spriteCanvas.height=64;
const ctx=spriteCanvas.getContext("2d"), grad=ctx.createRadialGradient(32,32,1,32,32,31); grad.addColorStop(0,"#fff"); grad.addColorStop(.35,"rgba(255,255,255,.85)"); grad.addColorStop(1,"transparent"); ctx.fillStyle=grad; ctx.fillRect(0,0,64,64);
const defaultTexture=new THREE.CanvasTexture(spriteCanvas); defaultTexture.colorSpace=THREE.SRGBColorSpace; let texture=defaultTexture;
function rand(){seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed/4294967296;}
function num(v,label,min=-Infinity,max=Infinity){const n=Number(v);if(!Number.isFinite(n)||n<min||n>max)throw Error(`${label} must be between ${min} and ${max}`);return n;}
function point(id){const p=String($(id).value).split(",").map(Number);if(p.length!==3||p.some(v=>!Number.isFinite(v)))throw Error(`${id} must contain three numbers`);return p;}
function curve(id,color=false){let keys;try{keys=JSON.parse($(id).value)}catch{throw Error(`${id} must be valid JSON`)}return normalizeCurve(keys,id.replace("-curve",""),{color});}
function read(){const name=String($("name").value).trim();if(!name||name.length>80)throw Error("Effect name is required");const e={...effect,name,kind:$("kind").value,rate:num($("rate").value,"Rate",0,200),lifetime:[num($("life-min").value,"Minimum lifetime",0,60),num($("life-max").value,"Maximum lifetime",0,60)],speed:[num($("speed-min").value,"Minimum speed",0,500),num($("speed-max").value,"Maximum speed",0,500)],width:num($("width").value,"Width",.01,10),texture:String($("texture").value).trim().slice(0,512),size:curve("size-curve"),transparency:curve("transparency-curve"),colors:curve("color-curve",true),attachment0:point("a0"),attachment1:point("a1")};if(e.lifetime[1]<e.lifetime[0]||e.speed[1]<e.speed[0])throw Error("Range maximum must not be below minimum");return e;}
function sync(){try{effect=read();valid=true;$("curve-error").textContent="";status.textContent="Previewing";return true}catch(e){valid=false;$("curve-error").textContent=String(e.message||e);status.textContent="Invalid effect; fix the highlighted value";return false;}}
function write(){$("name").value=effect.name??"Effect";$("kind").value=effect.kind;$("rate").value=effect.rate;$("rate-value").value=`${effect.rate}/s`;$("life-min").value=effect.lifetime[0];$("life-max").value=effect.lifetime[1];$("speed-min").value=effect.speed[0];$("speed-max").value=effect.speed[1];$("width").value=effect.width??.18;$("texture").value=effect.texture??"";$("size-curve").value=JSON.stringify(effect.size);$("transparency-curve").value=JSON.stringify(effect.transparency);$("color-curve").value=JSON.stringify(effect.colors);$("a0").value=effect.attachment0.join(",");$("a1").value=effect.attachment1.join(",");}
function sample(a,t,field){return sampleCurve(a,t)[field];}
function color(t){const c=sample(effect.colors,t,"color");return new THREE.Color(c[0]/255,c[1]/255,c[2]/255);}
function clear(){while(particles.length){const p=particles.pop();group.remove(p.sprite);p.sprite.material.dispose();}}
function spawn(){const [lo,hi]=effect.lifetime,[s0,s1]=effect.speed,a=rand()*Math.PI*2,s=s0+rand()*(s1-s0),life=lo+rand()*(hi-lo);const m=new THREE.SpriteMaterial({map:texture,transparent:true,depthWrite:false}),sprite=new THREE.Sprite(m),p={sprite,age:0,life,origin:new THREE.Vector3(...effect.attachment0),velocity:new THREE.Vector3(Math.cos(a)*s*.35,s,Math.sin(a)*s*.35)};sprite.position.copy(p.origin);group.add(sprite);particles.push(p);}
function emit(dt){if(effect.rate>0){carry+=effect.rate*dt;const n=Math.min(64,Math.floor(carry));carry-=n;for(let i=0;i<n&&particles.length<240;i++)spawn();}else carry=0;for(let i=particles.length-1;i>=0;i--){const p=particles[i];p.age+=dt;if(p.age>=p.life){group.remove(p.sprite);p.sprite.material.dispose();particles.splice(i,1);continue;}const t=p.age/p.life;p.sprite.position.copy(p.origin).addScaledVector(p.velocity,p.age);p.sprite.position.y-=t*t*.9;p.sprite.scale.setScalar(Math.max(.01,sample(effect.size,t,"value")));p.sprite.material.color.copy(color(t));p.sprite.material.opacity=Math.max(0,Math.min(1,1-sample(effect.transparency,t,"value")));}}
let beam=null,trail=null;
function dispose(o){if(!o)return;o.geometry.dispose();o.material.dispose();group.remove(o);}
function rebuild(){dispose(beam);dispose(trail);beam=trail=null;history.length=0;if(effect.kind==="beam"){beam=new THREE.Mesh(new THREE.TubeGeometry(new THREE.LineCurve3(new THREE.Vector3(...effect.attachment0),new THREE.Vector3(...effect.attachment1)),12,Math.max(.01,effect.width/2),8),new THREE.MeshBasicMaterial({color:color(0),map:effect.texture?texture:null,transparent:true,opacity:1-sample(effect.transparency,0,"value")}));group.add(beam);}if(effect.kind==="trail"){trail=new THREE.Mesh(new THREE.TubeGeometry(new THREE.LineCurve3(new THREE.Vector3(...effect.attachment0),new THREE.Vector3(...effect.attachment1)),8,Math.max(.01,effect.width/2),6),new THREE.MeshBasicMaterial({color:color(0),map:effect.texture?texture:null,transparent:true,opacity:1-sample(effect.transparency,0,"value")}));group.add(trail);}}
function links(){const a=new THREE.Vector3(...effect.attachment0),b=new THREE.Vector3(...effect.attachment1);if(effect.kind==="beam"&&beam){b.y+=Math.sin(time*3)*.22;beam.geometry.dispose();beam.geometry=new THREE.TubeGeometry(new THREE.LineCurve3(a,b),12,Math.max(.01,effect.width/2),8);beam.material.color.copy(color((Math.sin(time)+1)/2));}if(effect.kind==="trail"&&trail){const h=b.clone().add(new THREE.Vector3(Math.sin(time*3)*.55,Math.sin(time*2)*.2,Math.cos(time*3)*.55));history.push(h);while(history.length>18)history.shift();const pts=[a,...history.slice(-12)];trail.geometry.dispose();trail.geometry=new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts),Math.max(4,pts.length*2),Math.max(.01,effect.width/2),6);trail.material.color.copy(color((Math.sin(time)+1)/2));}}
function update(dt){time+=dt;if(effect.kind==="emitter"){emit(dt);dispose(beam);dispose(trail);beam=trail=null;}else{clear();links();}}
let textureKey = null, textureGeneration = 0;
async function updateTexture(){
  const key=String(effect.texture||"");if(key===textureKey)return;textureKey=key;const ticket=++textureGeneration;
  try{
    let url=key;
    if(/^rbxassetid:\/\/\d+$/i.test(key)){
      const lookup=await fetch(`/avatar/asset?${new URLSearchParams({url:`https://assetdelivery.roblox.com/v2/asset?id=${key.split("//")[1]}`})}`);
      const data=await lookup.json();if(!lookup.ok||!data.locations?.[0]?.location)throw Error(data.error||"Roblox texture unavailable");
      url=`/avatar/asset?${new URLSearchParams({url:data.locations[0].location})}`;
    }
    if(url&&!/^https?:\/\/|^\/asset\/|^\/avatar\/asset\?/i.test(url))throw Error("Use an HTTPS, /asset/, or rbxassetid texture");
    const next=url?await new THREE.TextureLoader().loadAsync(url):defaultTexture;
    if(ticket!==textureGeneration){if(next!==defaultTexture)next.dispose();return;}
    next.colorSpace=THREE.SRGBColorSpace;const previous=texture;texture=next;
    particles.forEach(p=>{p.sprite.material.map=texture;p.sprite.material.needsUpdate=true});
    for(const mesh of [beam,trail])if(mesh){mesh.material.map=texture;mesh.material.needsUpdate=true;}
    if(previous!==defaultTexture)previous.dispose();
  }catch(error){if(ticket===textureGeneration)status.textContent=`Texture preview unavailable: ${error.message}`;}
}
function apply(){if(!sync())return false;carry=0;history.length=0;updateTexture();if(effect.kind!=="emitter")rebuild();return true;}
async function loadDefaults(){try{const b=await api("/vfx/defaults");if(b.presets&&typeof b.presets==="object")presets=b.presets;}catch{status.textContent="Using local VFX defaults";}effect={kind:"emitter",name:"Magic",texture:"",width:.18,attachment0:[-.8,0,0],attachment1:[.8,0,0],...presets.magic};write();apply();}
async function library(){try{const b=await api("/vfx/presets");$("preset-list").replaceChildren(...b.presets.map(x=>{const button=document.createElement("button");button.type="button";button.textContent=x.name;button.dataset.presetId=x.id;button.onclick=()=>{selectedPresetId=x.id;effect={...x.effect};write();apply()};return button;}));}catch(e){$("preset-list").textContent=e.message;}}
function persist(path,body,done){if(!valid||!sync())return;api(path,{method:"POST",body:JSON.stringify(body())}).then(done).catch(e=>{status.textContent=e.message});}
$("preset").onchange=()=>{const k=$("preset").value;if(presets[k]){selectedPresetId=null;effect={...effect,...presets[k],name:k[0].toUpperCase()+k.slice(1)};write();apply();}};
$("reset").onclick=()=>$("preset").dispatchEvent(new Event("change"));
["name","kind","rate","life-min","life-max","speed-min","speed-max","width","texture","size-curve","transparency-curve","color-curve","a0","a1"].forEach(id=>{$(id).addEventListener("input",()=>{if(id==="rate")$("rate-value").textContent=`${$("rate").value}/s`;apply()});$(id).addEventListener("change",apply);});
$("save").onclick=()=>persist("/vfx/presets",()=>({...selectedPresetId?{id:selectedPresetId}:{},name:effect.name,effect}),b=>{selectedPresetId=b.preset?.id??selectedPresetId;status.textContent="Preset saved";library();});
$("export").onclick=()=>persist("/vfx/export",()=>({effect}),async b=>{const json=JSON.stringify(b.request??effect,null,2);try{await navigator.clipboard?.writeText(json)}catch{}status.textContent=b.saved?.directory?`Saved in BuildKit: ${b.saved.directory}`:"Export prepared";});
$("insert").onclick=()=>persist("/vfx/insert",()=>({effect}),()=>{status.textContent="Inserted into Roblox"});
window.__buildkitVfx={getEffect:()=>structuredClone(effect),getParticleCount:()=>particles.length,getParticlePositions:()=>particles.map(p=>p.sprite.position.toArray()),getPreviewTime:()=>time,setRate:r=>{$("rate").value=String(r);apply()},setKind:k=>{$("kind").value=k;apply()},setCurve:(id,v)=>{$(id).value=JSON.stringify(v);apply()},isFormValid:()=>valid,getCanvas:()=>renderer.domElement};
await loadDefaults(); library();
window.__buildkitVfx.getTextureSize=()=>[texture.image?.width,texture.image?.height];
window.__buildkitVfx.getCamera=()=>({position:camera.position.toArray(),direction:camera.getWorldDirection(new THREE.Vector3()).toArray(),orbitEnabled:controls.enabled});
view.onFrame((now,elapsed)=>update(Math.min(.05,elapsed)));
