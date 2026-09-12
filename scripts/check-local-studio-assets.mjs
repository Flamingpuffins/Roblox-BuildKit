// Local-only smoke check, not a native material/lighting parity gate.
import assert from 'node:assert/strict';
import puppeteer from 'puppeteer';
import {spawn} from 'node:child_process';
import {createServer} from 'node:net';
import {mkdtemp,rm} from 'node:fs/promises';
import {once} from 'node:events';
import os from 'node:os';
import path from 'node:path';
import {builtinMaterialMaps} from '../viewer/material-assets.js';
import {validateTerrain} from '../viewer/terrain-data.js';

assert.equal(builtinMaterialMaps('Grass',0),null);
assert.ok(builtinMaterialMaps('Grass',2014).top[0]);
assert.notEqual(builtinMaterialMaps('Grass',2014).top[0],builtinMaterialMaps('Grass',2022).top[0]);
validateTerrain({version:1,resolution:4,origin:[0,0,0],dimensions:[1,1,1],palette:[{name:'Grass',color:[100,100,100],opacity:1,materialVersion:0}],cells:[]});
const root=await mkdtemp(path.join(os.tmpdir(),'buildkit-local-assets-'));
async function port(){const server=createServer();await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));const value=server.address().port;await new Promise(resolve=>server.close(resolve));return value;}
let browser,child;
try {
  const viewer=await port(),bridge=await port();
  child=spawn(process.execPath,['dist/index.js'],{windowsHide:true,stdio:['pipe','ignore','pipe'],env:{...process.env,BUILDKIT_PORT:String(bridge),BUILDKIT_VIEWER_PORT:String(viewer),BUILDKIT_CONFIG_DIR:path.join(root,'config'),BUILDKIT_DATA_DIR:path.join(root,'data'),BUILDKIT_LIBRARY_DIR:path.join(root,'library')}});
  let logs='';child.stderr.on('data',chunk=>logs+=chunk);
  for(let i=0;i<100&&!logs.includes('MCP server ready');i++)await new Promise(resolve=>setTimeout(resolve,100));
  assert.match(logs,/MCP server ready/);
  browser=await puppeteer.launch({headless:true,args:['--enable-unsafe-swiftshader']});
  const page=await browser.newPage(),downloads=[],errors=[];
  page.on('pageerror',error=>errors.push(String(error)));
  await page.setRequestInterception(true);
  const base=`http://127.0.0.1:${viewer}`;
  page.on('request',request=>{
    const url=new URL(request.url());
    const rendererModule=url.hostname==='unpkg.com'&&/^\/(?:three@|three-bvh-csg@|three-mesh-bvh@)/.test(url.pathname);
    if(url.protocol.startsWith('http')&&((url.origin!==new URL(base).origin&&!rendererModule)||/^\/(?:asset\/|avatar\/asset(?:\/|$))/.test(url.pathname))){downloads.push(url.origin+url.pathname);void request.abort();}
    else void request.continue();
  });
  await page.goto(base+'/stage.html?mirror=1&capture=1',{waitUntil:'domcontentloaded'});
  try{await page.waitForFunction(()=>Boolean(window.__buildkitSetMirrorSnapshot));}
  catch(error){console.error(JSON.stringify({errors,downloads,logs}));throw error;}
  const result=await page.evaluate(async()=>{
    const {meshForPart}=await import('./shared.js');
    const {loadAssetTexture,materialTexturesReady,localStudioTexturesOnly}=await import('./material-textures.js');
    const {skyTextureUrls}=await import('./roblox-environment.js');
    const {loadAvatarModel}=await import('./avatar-model.js');
    const assets={};
    for(const id of ['Moon','Sun','WaterNormal','PlasticColor','PlasticNormal'])assets[id]=!!(await loadAssetTexture(id));
    const missing=await loadAssetTexture(9920551868);
    let skyBlocked=false,avatarBlocked=false;
    try{skyTextureUrls(Array(6).fill('rbxassetid://9920551868'));}catch{skyBlocked=true;}
    try{await loadAvatarModel({});}catch{avatarBlocked=true;}
    const grass=meshForPart({material:'Grass',materialVersion:0,mirrorMaterial:true,color:[100,150,80],size:[4,4,4],pos:[0,0,0],rot:[0,0,0]});
    const plastic=meshForPart({material:'Plastic',materialVersion:0,mirrorMaterial:true,color:[100,100,100],size:[4,4,4],pos:[0,0,0],rot:[0,0,0]});
    await materialTexturesReady();
    const shader={uniforms:{},vertexShader:'#include <worldpos_vertex>',fragmentShader:'#include <map_fragment>'};grass.material.onBeforeCompile(shader);
    const result={localStudioTexturesOnly,assets,missing:missing===null,skyBlocked,avatarBlocked,grassNative:grass.material.userData.materialTextureSource==='Studio local cache'&&grass.material.map?.image?.width===1024&&!!grass.material.normalMap&&!!grass.material.roughnessMap&&!grass.material.bumpMap,nativeTint:shader.fragmentShader.includes('paint,detail.a')&&!shader.fragmentShader.includes('diffuseColor*=bkSample'),unknownVersionDisclosed:grass.material.userData.materialVersionAssumed===2022,unknownIsNotLegacy:!grass.material.userData.mirrorLegacyMaterial,plasticMaps:!!plastic.material.map&&!!plastic.material.normalMap};
    for(const mesh of [grass,plastic]){mesh.geometry.dispose();mesh.material.dispose();}
    return result;
  });
  assert.deepEqual(downloads,[],'Mirror tried a download route');
  assert.deepEqual(errors,[]);
  for(const [key,value] of Object.entries(result))if(key!=='assets')assert.equal(value,true,key);
  for(const [key,value] of Object.entries(result.assets))assert.equal(value,true,`${key} installed content missing`);
  console.log(JSON.stringify({passed:true,downloads, ...result},null,2));
}finally{
  await browser?.close();
  if(child&&child.exitCode===null){const exited=once(child,'exit');child.stdin.end();await Promise.race([exited,new Promise(resolve=>setTimeout(resolve,3000))]);if(child.exitCode===null){child.kill();await exited;}}
  await rm(root,{recursive:true,force:true});
}
