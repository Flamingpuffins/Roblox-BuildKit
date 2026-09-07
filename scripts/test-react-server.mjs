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
 child=spawn(process.execPath,['dist/index.js'],{cwd:repo,windowsHide:true,stdio:['pipe','pipe','pipe'],env:{...process.env,BUILDKIT_PORT:String(bridge),BUILDKIT_VIEWER_PORT:String(viewer),BUILDKIT_CONFIG_DIR:path.join(root,'config'),BUILDKIT_LIBRARY_DIR:path.join(root,'library')}});
 let logs='';child.stderr.on('data',data=>logs+=String(data));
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
