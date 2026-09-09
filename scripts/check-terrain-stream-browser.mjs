// npm run build first. Normally uses the installed viewer/plugin. --native-proxy
// verifies the same encoder/relay/browser against Studio without restarting it.
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {randomUUID} from 'node:crypto';
import {readFile,mkdir,writeFile} from 'node:fs/promises';
import path from 'node:path';
import puppeteer from 'puppeteer';
import {terrainStreamRequest} from '../dist/terrain-stream.js';

const viewer=path.resolve('viewer'),output=path.resolve('output/terrain-stream'),upstream=process.env.BUILDKIT_VIEWER_URL||'http://127.0.0.1:8642/';
const nativeProxy=process.argv.includes('--native-proxy'),token=randomUUID(),queue=[],pending=new Map(),packets=new Map();
let server,browser,sequence=0,base=upstream,wireBytes=0,nativeMetrics;
const bridge={sendCommand(action,args,timeout){return new Promise((resolve,reject)=>{
  assert.equal(action,'terrain_stream');const id=String(++sequence);
  const timer=setTimeout(()=>{pending.delete(id);reject(Error('Native terrain verification timed out'));},timeout);
  pending.set(id,{resolve,reject,timer});queue.push({id,args});
});}};
const json=(res,status,body)=>{res.writeHead(status,{'content-type':'application/json'});res.end(JSON.stringify(body));};
async function body(req){const chunks=[];let size=0;for await(const chunk of req){size+=chunk.length;if(size>16*1024*1024)throw Error('Body limit');chunks.push(chunk);}return JSON.parse(Buffer.concat(chunks).toString());}
try {
  if(nativeProxy){
    server=createServer((req,res)=>{void(async()=>{
      const url=new URL(req.url,'http://localhost');
      if(url.pathname.startsWith('/native/')){
        if(url.searchParams.get('token')!==token){json(res,403,{error:'token'});return;}
        if(url.pathname==='/native/poll'){json(res,200,queue.shift()||{});return;}
        if(url.pathname==='/native/result'){
          const reply=await body(req),entry=pending.get(reply.id);
          if(entry){pending.delete(reply.id);clearTimeout(entry.timer);if(reply.ok)entry.resolve(reply.result);else entry.reject(Error(reply.error));}
          json(res,200,{ok:true});return;
        }
      }
      if(url.pathname==='/mirror/terrain'&&req.method==='POST'){
        const result=await terrainStreamRequest(bridge,await body(req));
        if(result.tiles){wireBytes+=Buffer.byteLength(JSON.stringify(result));nativeMetrics=result.metrics;for(const tile of result.tiles)packets.set(tile.key.join(','),tile);}
        json(res,200,{ok:true,result});return;
      }
      if(req.method!=='GET'){json(res,405,{error:'read-only verification'});return;}
      const filename=path.resolve(viewer,'.'+decodeURIComponent(url.pathname));
      if(path.relative(viewer,filename).startsWith('..')){json(res,403,{});return;}
      try {const data=await readFile(filename);res.writeHead(200,{'content-type':filename.endsWith('.html')?'text/html':filename.endsWith('.css')?'text/css':filename.endsWith('.js')?'text/javascript':'application/json'});res.end(data);}
      catch {const response=await fetch(new URL(url.pathname+url.search,upstream));res.writeHead(response.status,{'content-type':response.headers.get('content-type')||'application/octet-stream'});res.end(Buffer.from(await response.arrayBuffer()));}
    })().catch(error=>json(res,400,{ok:false,error:error.message}));});
    await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));base=`http://127.0.0.1:${server.address().port}/`;
    console.log(JSON.stringify({nativeProxy:base,token}));
  }
  browser=await puppeteer.launch({headless:true,protocolTimeout:600_000,args:['--enable-unsafe-swiftshader']});
  const page=await browser.newPage();await page.setViewport({width:1000,height:700});
  await page.goto(new URL('stage.html?mirror=1&capture=1',base).href,{waitUntil:'domcontentloaded'});
  await page.waitForFunction(()=>Boolean(window.__buildkitSetMirrorSnapshot));
  const snapshot=JSON.parse(await readFile(path.join(viewer,'scene.json'),'utf8'));delete snapshot.terrain;delete snapshot.terrainError;
  const result=await page.evaluate(async snapshot=>{
    const {requestTerrain}=await import('./terrain-stream.js');
    const info=await requestTerrain({action:'info'}),view=document.getElementById('stage-viewport').buildkitViewport;
    snapshot.terrainStream=info;
    const start=performance.now();window.__buildkitSetMirrorSnapshot(snapshot);await view.ready();
    const firstMs=performance.now()-start,first=view.terrainStats()[0];
    await window.__buildkitCapture({azimuth:45,elevation:28});
    const occupied=view.scene.getObjectByName('Captured terrain').userData.terrainController.bounds;
    const occupiedBounds={min:occupied.min.toArray(),max:occupied.max.toArray()};
    const png=view.renderer.domElement.toDataURL();
    const firstRoot=view.scene.getObjectByName('Captured terrain');firstRoot.userData.terrainController.dispose();
    const warmStart=performance.now();window.__buildkitSetMirrorSnapshot({...snapshot,terrainStream:{...info,_verificationWarm:true}});await view.ready();
    const warmMs=performance.now()-warmStart,warm=view.terrainStats()[0];
    const geometryBefore=warm.meshes;
    view.controls.target.fromArray(occupiedBounds.min);view.setTerrainChunkLoading(true);await view.ready();
    const nearby=view.terrainStats()[0];
    view.setTerrainChunkLoading(false);await view.ready();const restored=view.terrainStats()[0];
    return {firstMs,warmMs,first,warm,nearby,restored,geometryBefore,occupiedBounds,png};
  },snapshot);
  assert.equal(result.first.complete,true);assert.equal(result.first.error,null);
  assert.ok(result.first.cells>=result.first.estimatedCells,'automatic discovery did not find Studio-reported terrain');
  assert.equal(result.warm.cells,result.first.cells);assert.equal(result.restored.cells,result.first.cells);
  if(result.geometryBefore>0)assert.ok(result.nearby.meshes<result.geometryBefore,'nearby mode did not unload terrain geometry');
  await mkdir(output,{recursive:true});
  await writeFile(path.join(output,'full-terrain.png'),Buffer.from(result.png.split(',')[1],'base64'));delete result.png;
  let legacyTupleBytes=2,coreCells=0;
  for(const tile of packets.values())for(const [start,length,material,amount]of tile.runs)for(let i=start;i<start+length;i++){
    const x=i%36,y=Math.floor(i/36)%36,z=Math.floor(i/1296);
    if(x<2||x>=34||y<2||y>=34||z<2||z>=34)continue;
    coreCells++;legacyTupleBytes+=JSON.stringify([tile.key[0]*32+x-2,tile.key[1]*32+y-2,tile.key[2]*32+z-2,material,amount]).length+1;
  }
  const uniquePacketBytes=Buffer.byteLength(JSON.stringify([...packets.values()]));
  Object.assign(result,{nativeMetrics,wireBytes,uniquePacketBytes,legacyTupleBytes,coreCells});
  await writeFile(path.join(output,'checks.json'),JSON.stringify(result,null,2));
  if(packets.size)await writeFile(path.join(output,'native-tiles.json'),JSON.stringify([...packets.values()]));
  console.log(JSON.stringify({passed:true,...result},null,2));
} finally {
  await browser?.close();for(const entry of pending.values()){clearTimeout(entry.timer);entry.reject(Error('Verification closed'));}
  if(server)await new Promise(resolve=>server.close(resolve));
}
