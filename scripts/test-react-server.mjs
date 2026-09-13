// End-to-end HTTP + MCP relay check with isolated ports, no Studio connection.
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { request as httpRequest } from 'node:http';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { once } from 'node:events';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import puppeteer from 'puppeteer';
const repo=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const root=await mkdtemp(path.join(os.tmpdir(),'buildkit-react-server-'));
async function port(){const s=createServer();await new Promise(resolve=>s.listen(0,'127.0.0.1',resolve));const n=s.address().port;await new Promise(resolve=>s.close(resolve));return n;}
let child;
try{
 await mkdir(path.join(root,'StarterPlayerScripts'));
 await writeFile(path.join(root,'StarterPlayerScripts','Hello.story.luau'),`local React=require(game.ReplicatedStorage.ReactLua.React)
return {controls={title="Browser preview"},story=function(props) return React.createElement("TextLabel",{Text=props.controls.title,Size=UDim2.fromScale(1,1),TextSize=32}) end}`);
 const viewer=await port(),bridge=await port();
 child=spawn(process.execPath,['dist/index.js'],{cwd:repo,windowsHide:true,stdio:['pipe','pipe','pipe'],env:{...process.env,BUILDKIT_PORT:String(bridge),BUILDKIT_VIEWER_PORT:String(viewer),BUILDKIT_CONFIG_DIR:path.join(root,'config'), BUILDKIT_DATA_DIR: path.join(root,'data'),BUILDKIT_LIBRARY_DIR:path.join(root,'library')}});
 let logs='';child.stderr.on('data',data=>logs+=String(data));
 let rpcId=0, rpcBuffer='';const pending=new Map();
 child.stdout.on('data',chunk=>{rpcBuffer+=chunk;let end;while((end=rpcBuffer.indexOf('\n'))>=0){const line=rpcBuffer.slice(0,end);rpcBuffer=rpcBuffer.slice(end+1);if(!line.trim())continue;const message=JSON.parse(line);pending.get(message.id)?.(message);}});
 const rpc=(method,params)=>new Promise((resolve,reject)=>{const id=++rpcId;const timeout=setTimeout(()=>{pending.delete(id);reject(Error('MCP request timed out: '+method));},15000);pending.set(id,message=>{clearTimeout(timeout);pending.delete(id);message.error?reject(Error(JSON.stringify(message.error))):resolve(message.result);});child.stdin.write(JSON.stringify({jsonrpc:'2.0',id,method,params})+'\n');});
 const base=`http://127.0.0.1:${viewer}`;
 for(let i=0;i<100&&!logs.includes('MCP server ready');i++)await new Promise(resolve=>setTimeout(resolve,100));
 assert.match(logs,/MCP server ready/);
 const post=(route,data,headers={})=>fetch(base+route,{method:'POST',headers:{'content-type':'application/json',...headers},body:JSON.stringify(data),signal:AbortSignal.timeout(30000)});
 const response=await post('/react/action',{action:'select',root});assert.equal(response.status,200);
 const selected=await response.json();assert.equal(selected.story,'StarterPlayerScripts/Hello.story');
 const unchanged=await (await fetch(base+'/react/state?revision='+encodeURIComponent(selected.revision))).json();assert.equal(unchanged.unchanged,true);
 assert.equal((await post('/react/action',{action:'select',controls:{title:'stale'},expectedRevision:'old'})).status,400);
 assert.equal((await post('/react/action',{action:'state'},{origin:'https://example.com'})).status,403);
 const foreignHostStatus=await new Promise((resolve,reject)=>{const req=httpRequest(base+'/react/state',{headers:{host:'evil.example'}},res=>{res.resume();resolve(res.statusCode);});req.on('error',reject);req.end();});
 assert.equal(foreignHostStatus,403);
 const capture=await post('/ui/tool',{name:'rbx_react_preview',args:{action:'render',width:640,height:400}});
 const result=await capture.json();assert.equal(capture.status,200);assert.equal(result.isError,undefined,JSON.stringify(result));assert.equal(result.content[0].type,'image');assert.ok(result.content[0].data.length>100);
 console.log('PASS: real server routes, guarded controls, origin checks, local worker resources and MCP image response; no Studio commands');
 await rpc('initialize',{protocolVersion:'2024-11-05',capabilities:{},clientInfo:{name:'workbench-test',version:'1'}});
 const catalogResult=await rpc('tools/call',{name:'rbx_list_tools',arguments:{limit:100}});
 const catalog=JSON.parse(catalogResult.content[0].text);
 assert.deepEqual(catalog.workbenches.map(page=>page.page).sort(),['analytics','animation','avatar','connections','director','forge','mesh-studio','mirror','positioning','react','stage','vfx']);
 for(const page of catalog.workbenches)for(const name of page.tools)assert.ok(catalog.tools.some(tool=>tool.name===name),page.page+': '+name);
 assert.ok(!catalog.tools.some(tool=>tool.name==='rbx_npc_behavior'));
 const positioning=JSON.parse((await rpc('tools/call',{name:'rbx_list_tools',arguments:{query:'positioning'}})).content[0].text);
 assert.ok(positioning.tools.some(tool=>tool.name==='rbx_ui'));
 assert.equal((await post('/npc/action',{action:'generate'})).status,404);
 const tool=async(name,args)=>{const response=await post('/ui/tool',{name,args});assert.equal(response.status,200);const result=await response.json();assert.ok(!result.isError,JSON.stringify(result));return JSON.parse(result.content.find(item=>item.type==='text').text);};
 const animation=(await import('../dist/animation.js')).defaultAnimation();
 await tool('rbx_animation',{action:'save',document:animation});assert.deepEqual((await tool('rbx_animation',{action:'state'})).document,animation);
 const outfit={assets:[],rigType:'R15'};
 const avatar=await tool('rbx_avatar_library',{action:'save',name:'HUD test outfit',outfit});
 assert.ok((await tool('rbx_avatar_library',{action:'list'})).outfits.some(entry=>entry.id===avatar.saved.id));
 const hud={version:1,id:'react-hud-test',name:'React HUD test',root:{id:'hud-root',type:'panel',size:'fill',padding:0,transparency:1,children:[{id:'message',type:'label',text:'Ready',position:'300,100',size:'220,40'},{id:'launch',type:'button',text:'Launch',position:'300,160',size:'180,40'}]},initialState:{message:'Ready'},interactions:[{nodeId:'launch',event:'click',actions:[{type:'set',key:'message',value:'Launched'}]}],bindings:[{nodeId:'message',property:'text',key:'message'}],images:[]};
 const uiState=await tool('rbx_ui',{action:'state'});
 assert.equal(uiState.hudLayout.avoidDefaultHud,true);
 await tool('rbx_ui',{action:'setDocument',document:hud,expectedRevision:uiState.snapshot.revision});
 await tool('rbx_ui',{action:'save',name:'Shared HUD',expectedRevision:(await tool('rbx_ui',{action:'state'})).snapshot.revision});
 await tool('rbx_react_preview',{action:'select',controls:{title:'Shared story controls'}});
 const guide=await tool('rbx_ui',{action:'hudLayout',device:'mobile',placements:[{id:'bad',x:0,y:0,width:20,height:20}]});
 assert.ok(guide.hudLayout.overlaps.some(hit=>hit.nodeId==='bad'));
 assert.deepEqual((await tool('rbx_ui',{action:'hudLayout',avoidDefaultHud:false})).hudLayout.reserved,[]);
 const browser=await puppeteer.launch({headless:true});
 try{
  const page=await browser.newPage();const errors=[];page.on('pageerror',error=>errors.push(error.message));
  await page.setViewport({width:1500,height:950});await page.goto(base+'/react.html');
  await page.waitForFunction(()=>window.__reactPreview?.ready,{timeout:25000});
  await page.evaluate(()=>[...document.querySelectorAll('.dock-stack[data-slot="left"] .dock-tab')].find(button=>button.textContent==='Library').click());
  await page.type('#save-name','Shared React story');await page.click('#save-button');
  await page.waitForFunction(()=>document.querySelector('[data-library-type="react"]')?.textContent.includes('Shared React story'));
  const library=await tool('rbx_ui',{action:'list'});
  assert.ok(library.items.some(item=>item.type==='hud'));assert.ok(library.items.some(item=>item.type==='react'));
  const linked=library.items.find(item=>item.type==='react');
  await page.select('#library-type','hud');assert.equal(await page.$$eval('[data-library-type="react"]',rows=>rows.length),0);
  await page.select('#library-type','');
  const connections=await browser.newPage();connections.on('pageerror',error=>errors.push(error.message));
  await connections.goto(base+'/ui.html?mode=connections');await connections.waitForFunction(()=>window.__buildkitUiReady);
  await connections.evaluate(()=>{const input=[...document.querySelectorAll('#panel-menu input')].find(input=>input.dataset.panel==='library');if(input&&!input.checked)input.click();});
  await connections.waitForSelector('[data-library-type="react"] button',{visible:true});
  await Promise.all([connections.waitForNavigation(),connections.click('[data-library-type="react"] button')]);
  await connections.waitForFunction(()=>window.__reactPreview?.ready&&document.querySelector('#canvas')?.textContent.includes('Shared story controls'));
  assert.ok(connections.url().endsWith('/react.html'));
  assert.equal((await tool('rbx_react_preview',{action:'libraryList'})).items.find(item=>item.id===linked.id).type,'react');
  await connections.close();
  await mkdir(path.join(repo,'output','playwright'),{recursive:true});
  await page.screenshot({path:path.join(repo,'output','playwright','shared-ui-library.png')});
  await page.evaluate(()=>[...document.querySelectorAll('.dock-stack[data-slot="left"] .dock-tab')].find(button=>button.textContent==='HUD builder').click());
  await page.click('#edit-hud');await page.waitForSelector('#hud-builder-dialog[open]');
  const frame=await (await page.$('#hud-builder-frame')).contentFrame();
  await frame.waitForSelector('[data-node-id="launch"]');
  await frame.select('#add-node-type','panel');await frame.click('#add-panel-button');
  await frame.waitForSelector('[data-explorer-node-id="panel"]');
  await frame.waitForFunction(()=>document.querySelector('#status-message')?.textContent.includes('Panel added'));
  await frame.focus('#inspector-size');await page.keyboard.down('Control');await page.keyboard.press('A');await page.keyboard.up('Control');await page.keyboard.type('180,90');
  assert.equal(await frame.$eval('#inspector-size',el=>el.value),'180,90');await page.keyboard.press('Tab');
  try { await frame.waitForFunction(async()=>{const s=await(await fetch('/ui/state')).json();const walk=n=>n?.id==='panel'?n:(n?.children||[]).map(walk).find(Boolean);return walk(s.snapshot?.document?.root)?.size==='180,90';}); }
  catch(error){console.log('HUD size edit diagnostic',await frame.evaluate(async()=>({input:document.querySelector('#inspector-size')?.value,error:document.querySelector('#inspector-errors')?.textContent,status:document.querySelector('#status-message')?.textContent,state:await(await fetch('/ui/state')).json()})));throw error;}
  await page.click('#close-hud-builder');
  // Hold a workspace poll until the new HUD is ready: a late response must not replace it.
  const oldPreview=await (await fetch(base+'/react/state')).text();
  await page.evaluate(()=>[...document.querySelectorAll('.dock-stack[data-slot="left"] .dock-tab')].find(button=>button.textContent==='Stories').click());
  await page.click('#reload');
  await page.waitForFunction(revision=>window.__reactPreview?.ready&&window.__reactPreview.revision===revision,{timeout:25000},JSON.parse(oldPreview).revision);
  await page.evaluate(()=>[...document.querySelectorAll('.dock-stack[data-slot="left"] .dock-tab')].find(button=>button.textContent==='HUD builder').click());
  await page.evaluate(oldPreview=>{
   const fetch=window.fetch;
   window.fetch=async(...args)=>{
    if(new URL(args[0],location.href).pathname!=='/react/state')return fetch(...args);
    window.fetch=fetch;
    await fetch(...args);
    await new Promise(resolve=>{window.__releaseOldPoll=resolve;});
    return new Response(oldPreview,{headers:{'content-type':'application/json'}});
   };
  },oldPreview);
  await page.$eval('#auto',el=>{el.checked=true;});
  await page.waitForFunction(()=>typeof window.__releaseOldPoll==='function');
  await page.$eval('#auto',el=>{el.checked=false;});
  await page.click('#preview-hud');
  try { await page.waitForFunction(()=>window.__reactPreview?.ready&&window.__reactPreview.source==='hud',{timeout:25000}); }
  catch(error){console.log('HUD selection diagnostic',await page.evaluate(()=>({report:window.__reactPreview,error:document.querySelector('#error')?.textContent,canvas:document.querySelector('#canvas')?.textContent})));throw error;}
  assert.ok(!(await page.evaluate(()=>window.__reactPreview)).error);
  const hudReady=await page.evaluate(()=>({report:window.__reactPreview,text:document.querySelector('#canvas')?.textContent,html:document.querySelector('#canvas')?.innerHTML}));
  assert.ok(hudReady.text.includes('Ready'),JSON.stringify(hudReady));
  await page.evaluate(()=>window.__releaseOldPoll());
  await page.evaluate(async()=>{await new Promise(requestAnimationFrame);await new Promise(requestAnimationFrame);});
  assert.deepEqual(await page.evaluate(()=>window.__reactPreview),hudReady.report,'Late workspace poll must preserve the ready HUD');
  assert.equal(await page.$eval('#canvas',el=>el.textContent),hudReady.text);
  const clickTarget=await page.$eval('#canvas button',el=>{const r=el.getBoundingClientRect();return {button:el.outerHTML,hit:document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)?.outerHTML,clickable:el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2))};});
  assert.equal(clickTarget.clickable,true,'Docked panels must not cover the story renderer');
  await mkdir(path.join(repo,'output','playwright'),{recursive:true});await page.screenshot({path:path.join(repo,'output','playwright','hud-react-story.png')});
  await page.click('#canvas button');
  try { await page.waitForFunction(()=>document.querySelector('#canvas')?.textContent.includes('Launched')); }
  catch(error){console.log('HUD click diagnostic',JSON.stringify({clickTarget,page:await page.evaluate(()=>({report:window.__reactPreview,canvas:document.querySelector('#canvas')?.innerHTML,error:document.querySelector('#error')?.textContent})),state:await tool('rbx_ui',{action:'state'})}));throw error;}
  const state=await tool('rbx_ui',{action:'state'});assert.equal(state.snapshot.state.message,'Ready','React demo state must not mutate canonical preview state');
  assert.equal((await fetch(base+'/react/state').then(r=>r.json())).source,'hud');
  await page.setViewport({width:390,height:844});await page.click('#edit-hud');
  const bounds=await page.$eval('#hud-builder-dialog',el=>{const r=el.getBoundingClientRect();return {left:r.left,right:r.right,top:r.top,bottom:r.bottom};});
  assert.ok(bounds.left>=0&&bounds.right<=390&&bounds.top>=0&&bounds.bottom<=844,JSON.stringify(bounds));
  await page.click('#close-hud-builder');await page.click('#export-hud-story');
  await page.waitForFunction(()=>document.querySelector('#status')?.textContent.startsWith('HUD component + story saved to '));
  const exported=await tool('rbx_ui',{action:'exportReact',includeStory:true,includeMountExample:false});
  assert.ok(exported.files.some(file=>file.name.endsWith('.story.luau')));
  assert.deepEqual(errors,[]);
 }finally{await browser.close();}
 const hudCapture=await post('/ui/tool',{name:'rbx_react_preview',args:{action:'render',source:'hud',device:'mobile',width:736,height:414}});
 const captured=await hudCapture.json();assert.ok(!captured.isError,JSON.stringify(captured));assert.equal(captured.content[0].type,'image');
 assert.equal(JSON.parse(captured.content[1].text).source,'hud');
 assert.equal(JSON.parse(captured.content[1].text).hudLayout.width,736);
 assert.equal(JSON.parse(captured.content[1].text).hudLayout.device,'mobile');
 assert.match(await (await fetch(base+'/stage.html')).text(),/setupPanelLayout/);
 assert.ok(!(await (await fetch(base+'/stage.html')).text()).includes('npc-behavior'));
 console.log('PASS: shared HUD/React library, cross-page story loading with saved controls, all twelve page tool mappings, Avatar/Animation shared state, NPC removal, mobile HUD guidance, embedded HUD creation/customization, React demo interaction, narrow dialog and model capture');
 if(process.env.BUILDKIT_REACT_TEST_ROOT){
  const stories=(process.env.BUILDKIT_REACT_TEST_STORY||'StarterPlayerScripts/UIKit/Stories/BattlepassUI.story').split(',');
  const failures=[];
  for(const story of stories){
  const selected=await post('/react/action',{action:'select',root:process.env.BUILDKIT_REACT_TEST_ROOT,story,controls:JSON.parse(process.env.BUILDKIT_REACT_TEST_CONTROLS||'{}')});
  assert.equal(selected.status,200);
  if(story.endsWith('/BattlepassUI.story')){
   const browser=await puppeteer.launch({headless:true});
   try{
    const page=await browser.newPage();await page.setViewport({width:1500,height:900});await page.goto(base+'/react.html');
    await page.waitForFunction(()=>window.__reactPreview?.ready,{timeout:25000});
    assert.ok(await page.$eval('#controls',el=>el.textContent.includes('progress')&&el.textContent.includes('owned')));
    const scroll=await page.$('.rbx-scroll');assert.ok(scroll,'Battlepass has a scroll viewport');
    const bounds=await scroll.boundingBox();await page.mouse.move(bounds.x+bounds.width/2,bounds.y+bounds.height/2);await page.mouse.wheel({deltaY:300});
    await page.waitForFunction(()=>document.querySelector('.rbx-scroll')?.scrollLeft>0);
    const before=await scroll.evaluate(el=>el.scrollLeft);assert.ok(before>0);
    // Changing a scalar control through the actual sidebar rebuilds the story.
    await page.$eval('#controls',el=>{const label=[...el.querySelectorAll('label')].find(l=>l.textContent==='tier');const input=label.querySelector('input');input.value='Tier 7';input.dispatchEvent(new Event('change',{bubbles:true}));});
    await page.waitForFunction(()=>window.__reactPreview?.ready&&document.querySelector('#canvas')?.textContent.includes('Tier 7'),{timeout:25000});
    console.log('PASS: Battlepass mouse-wheel horizontal scrolling and live story-control edit');
   }finally{await browser.close();}
  }

  for(const dimensions of (process.env.BUILDKIT_REACT_TEST_SIZES||'1100x720').split(',')){
  const [width,height]=dimensions.split('x').map(Number);
  const response=await post('/ui/tool',{name:'rbx_react_preview',args:{action:'render',width,height}});
  const result=await response.json();if(result.isError){failures.push({story,error:result.content});console.log('FAIL',story,JSON.stringify(result));continue;}
  await mkdir(path.join(repo,'output'),{recursive:true});await writeFile(path.join(repo,'output','react-live-assets-check.png'),Buffer.from(result.content[0].data,'base64'));
  await writeFile(path.join(repo,'output',`react-live-${width}x${height}.png`),Buffer.from(result.content[0].data,'base64'));
  await writeFile(path.join(repo,'output',story.split('/').at(-1)+'.png'),Buffer.from(result.content[0].data,'base64'));
  console.log(dimensions,result.content[1].text);
  }
  }
  assert.deepEqual(failures,[],JSON.stringify(failures));
 }
}finally{
 if(child){const exited=once(child,'exit');child.stdin.end();await Promise.race([exited,new Promise(resolve=>setTimeout(resolve,7000))]);if(child.exitCode===null)child.kill();}
 await rm(root,{recursive:true,force:true});
}
