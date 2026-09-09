import {readFileSync} from 'node:fs';
import puppeteer from 'puppeteer';
import {expect,it} from 'vitest';
import {terrainStreamRequest} from '../src/terrain-stream.js';

it('reuses terrain across renderer navigation, validates freshness and falls back safely',async()=>{
  const browser=await puppeteer.launch({headless:true});
  const page=await browser.newPage();
  const viewer=new URL('../viewer/',import.meta.url);
  const source=readFileSync(new URL('terrain-stream.js',viewer),'utf8');
  // Real page navigation and production server cache, with Studio transport mocked.
  const transport=source.slice(source.indexOf('async function fetchTerrain'),source.indexOf('// Geometry remains'));
  let info={version:1,kind:'terrain-stream',session:'cache-test',revision:1,chunkCells:32,halo:2,estimatedCells:1,autoBounds:false,region:{min:[0,0,0],max:[128,128,128]}};
  const packet={key:[0,0,0],palette:[{name:'Ground',color:[80,65,40],opacity:1}],runs:[[2666,1,0,1]],coreCount:1};
  let reads=0,checks=0,offline=false,badResponse=false;
  const newServer=()=>({sendCommand:async(_action:string,input:any)=>{
    if(offline)throw Error('Disconnected Studio');
    if(input.action==='info'){checks++;return info;}
    reads++;
    return {version:1,session:badResponse?'wrong-session':info.session,revision:info.revision,tiles:input.keys.map((key:number[])=>({...packet,key}))};
  }});
  let bridge=newServer();
  await page.setRequestInterception(true);
  page.on('request',request=>{
    const url=new URL(request.url());
    if(url.pathname==='/renderer.html')return void request.respond({status:200,contentType:'text/html',body:`<script type="module">import {tileKey,validateTerrainStream,validateTerrainTile} from '/terrain-stream-data.js';${transport}\nwindow.requestTerrain=requestTerrain;</script>`});
    if(['/terrain-stream-data.js','/terrain-data.js'].includes(url.pathname))return void request.respond({status:200,contentType:'text/javascript',body:readFileSync(new URL(url.pathname.slice(1),viewer),'utf8')});
    if(url.pathname!=='/mirror/terrain')return void request.respond({status:200,contentType:'text/html',body:'Other renderer'});
    const input=JSON.parse(request.postData()!);
    void terrainStreamRequest(bridge,input).then(result=>request.respond({status:200,contentType:'application/json',body:JSON.stringify({ok:true,result})}),error=>request.respond({status:503,contentType:'application/json',body:JSON.stringify({ok:false,error:String(error)})}));
  });
  const enter=async()=>{await page.goto('http://localhost:41989/renderer.html');await page.waitForFunction(()=>typeof (window as any).requestTerrain==='function');};
  const read=async(descriptor=info)=>page.evaluate(async descriptor=>{
    try{return await (window as any).requestTerrain({action:'read',session:descriptor.session,revision:descriptor.revision,keys:[[0,0,0]]});}
    catch(error){return {error:String(error)};}
  },descriptor);
  try {
    await enter();
    expect(await read()).toMatchObject({cachedTiles:0,transferredRuns:1,tiles:[packet]});
    expect([reads,checks]).toEqual([1,1]);
    await page.goto('http://localhost:41989/other.html');await enter();
    expect(await read()).toMatchObject({cachedTiles:1,transferredRuns:0,tiles:[packet]});
    expect([reads,checks]).toEqual([1,2]); // no Studio tile transfer on return

    const old=info;info={...info,revision:2};
    await enter();expect((await read(old)).error).toContain('snapshot changed');
    expect(reads).toBe(1);
    expect(await read()).toMatchObject({cachedTiles:0});expect(reads).toBe(2);
    info={...info,session:'restarted-studio'};await enter();
    expect(await read()).toMatchObject({cachedTiles:0});expect(reads).toBe(3);

    bridge=newServer(); // new BuildKit process/bridge, same Studio session and revision
    await enter();
    expect(await read()).toMatchObject({cachedTiles:0});expect(reads).toBe(4);
    offline=true;await enter();expect((await read()).error).toContain('Disconnected Studio');expect(reads).toBe(4);offline=false;

    // A malformed live response must never poison the process cache.
    info={...info,revision:3};badResponse=true;await enter();
    expect((await read()).error).toContain('snapshot changed');badResponse=false;
    expect(await read()).toMatchObject({cachedTiles:0});expect(reads).toBe(6);
    expect(await read()).toMatchObject({cachedTiles:1});expect(reads).toBe(6);
    expect(await page.evaluate(()=>caches.keys())).toEqual([]);
  } finally {await browser.close();}
},60_000);
