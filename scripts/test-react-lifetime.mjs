// Actual-worker stress regression. Instrumentation only reads the existing cache;
// it creates no extra VM references and is never served by the product server.
import {createServer} from 'node:http';
import {readFile} from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import puppeteer from 'puppeteer';
const repo=path.resolve(import.meta.dirname,'..');
const server=createServer(async(req,res)=>{try{
 const pathname=new URL(req.url,'http://localhost').pathname;
 if(pathname==='/probe'){res.setHeader('content-type','text/html');res.end('<html></html>');return;}
 const target=path.resolve(repo,'viewer','.'+pathname);
 if(!target.startsWith(path.join(repo,'viewer')+path.sep))throw Error('Invalid path');
 let source=await readFile(target);
 if(pathname==='/react-worker.js')source=Buffer.from(source.toString().replaceAll('self.postMessage({id:data.id,','self.postMessage({stats:{refs:interop.states[vm.stateIdx].luaValueCache.size},id:data.id,'));
 res.setHeader('content-type',pathname.endsWith('.js')?'text/javascript':'text/plain');res.end(source);
}catch(e){res.writeHead(404);res.end(String(e));}});
let browser;
try{
 await new Promise(r=>server.listen(0,'127.0.0.1',r));
 browser=await puppeteer.launch({headless:true,protocolTimeout:600000});
 const page=await browser.newPage();await page.goto(`http://127.0.0.1:${server.address().port}/probe`);
 const variant=process.env.BUILDKIT_REACT_RUNTIME||'auto';
 const result=await page.evaluate(async variant=>{
  const worker=new Worker('./react-worker.js?runtime='+variant,{type:'module'});
  let pending;
  const initialized=new Promise((resolve,reject)=>{worker.onerror=e=>reject(Error(e.message));worker.onmessage=({data})=>{if(data.initialized)resolve();else if(!data.log)pending?.(data);};});
  let id=0;
  const call=message=>new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(Error('Worker timeout')),30000);pending=data=>{clearTimeout(timer);resolve(data);};worker.postMessage({...message,id:++id});});
  try{
   await initialized;
   const story='StarterPlayerScripts/Lifetime.story';
   const source=`local React=require(game.ReplicatedStorage.ReactLua.React)
return {story=function()
 local count,setCount=React.useState(0)
 local children={Input=React.createElement("TextBox",{Text=tostring(count),[React.Event.FocusLost]=function(input,entered)
  if input.Text=="fail" then error("intentional event failure") end
  if entered then setCount(count+1) end
 end})}
 for i=1,1400 do children["Host"..i]=React.createElement("Frame",{Size=UDim2.fromOffset(100,100)}) end
 return React.createElement("Frame",{},children)
end}`;
   const first=await call({action:'load',bundle:{modules:{[story]:source}},story,controls:{}});
   if(first.error)throw Error(first.error);
   const baseline=first.stats.refs,geometry={};let event;
   const visit=nodes=>{for(const node of Array.isArray(nodes)?nodes:[]){geometry[node.id]={X:100,Y:100};event=node.events?.['@event:FocusLost']||event;visit(node.children||[]);}};visit(first.report.tree);
   if(!event)throw Error('Missing structured event');
   let renders=0;
   const verify=out=>{if(out.stats.refs!==baseline)throw Error(`Retained references ${baseline} -> ${out.stats.refs} after ${renders} renders`);};
   for(let i=1;i<=350;i++){
    const edited=await call({action:'event',event,value:{Text:'edit',enterPressed:true}});verify(edited);if(edited.error)throw Error(edited.error);renders++;
    const measured=await call({action:'measure',geometry});verify(measured);if(measured.error)throw Error(measured.error);renders++;
    const input=measured.report.tree[0].children.find(n=>n.class==='TextBox');
    if(input.props.Text!==String(i))throw Error('Persistent state or event callback was released');
   }
   for(const message of [
    {event,value:{Text:'fail',enterPressed:false},geometry},
    {event:'missing',value:{Text:'edit'},geometry},
    {event,value:{bad:-Infinity},geometry},
   ]){const out=await call(message);verify(out);if(!out.error)throw Error('Expected error path');}
   const recovery=await call({action:'measure',geometry});verify(recovery);if(recovery.error)throw Error(recovery.error);
   return {renders,hosts:Object.keys(geometry).length,baseline,final:recovery.stats.refs};
  }finally{worker.terminate();}
 },variant);
 assert.equal(result.renders,700);assert.equal(result.baseline,result.final);
 console.log(`PASS: ${variant} lifetime regression: ${result.renders} renders, ${result.hosts} hosts, refs ${result.baseline} -> ${result.final}; callback, conversion and stale-event errors recover`);
}finally{await browser?.close();await new Promise(r=>server.close(r));}
