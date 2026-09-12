import { createServer } from 'node:net';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { expect, it } from 'vitest';
import puppeteer, { type Browser } from 'puppeteer';

async function freePort() {
  const server=createServer();
  await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
  const port=(server.address() as {port:number}).port;
  await new Promise<void>(resolve=>server.close(()=>resolve()));return port;
}

// Runs built servers on private ports; never sends a command to Studio.
it('shares agent Stage writes, status, QA and renders with the viewer owner', async () => {
  const port=await freePort(), bridgePort=await freePort(), clients:Client[]=[];
    const base=`http://127.0.0.1:${port}`, session='relay-test';
    const dir=await mkdtemp(join(tmpdir(),'buildkit-relay-'));
    let browser:Browser|undefined;
  // The real MCP child creates its own Chromium. Give it the same CPU backend as
  // the test viewer without changing production launch defaults on GPU-equipped PCs.
  const browserSetup = `import puppeteer from ${JSON.stringify(import.meta.resolve('puppeteer'))};
const launch = puppeteer.launch;
puppeteer.launch = options => launch({...options, args:[...(options?.args || []),'--use-gl=angle','--use-angle=swiftshader']});`;
  const start=async()=>{
    const client=new Client({name:'relay-test',version:'1'});clients.push(client);
    const transport=new StdioClientTransport({command:process.execPath,args:['--import',`data:text/javascript,${encodeURIComponent(browserSetup)}`,fileURLToPath(new URL('../dist/index.js',import.meta.url))],
      env:{...process.env,BUILDKIT_PORT:String(bridgePort),BUILDKIT_VIEWER_PORT:String(port),BUILDKIT_CONFIG_DIR:dir, BUILDKIT_DATA_DIR: join(dir,'data'),BUILDKIT_LIBRARY_DIR:join(dir,'library')},stderr:'pipe'});
    transport.stderr?.on('data',()=>{});
    await client.connect(transport);
    const catalog:any=await client.callTool({name:'rbx_list_tools',arguments:{query:'stage',limit:100}});
    const listed=JSON.parse(catalog.content[0].text).tools;
    const sharedStageTools=['rbx_stage_inspect','rbx_stage_patch','rbx_stage_connect','rbx_stage_verify'];
    for(const name of sharedStageTools)expect(listed.some((tool:any)=>tool.name===name&&tool.enabled===false)).toBe(true);
    await client.callTool({name:'rbx_enable_tools',arguments:{names:['rbx_stage_build','rbx_stage_clear','rbx_stage_status','rbx_stage_qa','rbx_stage_render',...sharedStageTools]}});
    const visible=await client.listTools();
    for(const name of sharedStageTools)expect(visible.tools.some((tool:any)=>tool.name===name)).toBe(true);
    return client;
  };
  const post=async(path:string,args:unknown)=>fetch(base+path,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(args)});
  const snapshot=async()=>{ const body=await fetch(`${base}/stage/snapshot?session=${session}`).then(r=>r.json()) as any; expect(body.snapshot, JSON.stringify(body)).toBeDefined(); return body.snapshot; };
  const call=async(client:Client,name:string,args:Record<string,unknown>={})=>{
    const r:any=await client.callTool({name,arguments:{session,...args}},undefined,{timeout:60_000});
    expect(r.isError,JSON.stringify(r.content)).not.toBe(true);return r;
  };
  const rawCall=async(client:Client,name:string,args:Record<string,unknown>={})=>
    client.callTool({name,arguments:{session,...args}},undefined,{timeout:60_000}) as Promise<any>;
  try {
    const owner=await start(), agent=await start();
    await owner.callTool({name:'rbx_stage_invoke',arguments:{name:'rbx_stage_session',args:{session,initialization:'empty'}}});
    const initialGenerations=(await snapshot()).generations;
    const generatorItemCount=(g:any)=>g.ops.reduce((total:number,op:any)=>total+1+(Array.isArray(op.args.parts)?op.args.parts.length:0),0);
    const stageRefs=(ops:any[])=>ops.flatMap((op:any)=>[
      typeof op.args.id==='string'?op.args.id:undefined,
      ...(Array.isArray(op.args.parts)?op.args.parts.map((part:any)=>typeof part.id==='string'?part.id:undefined):[]),
    ]).filter((id:any):id is string=>typeof id==='string');
    const bulkGenerators=initialGenerations.filter((g:any)=>!g.error&&g.ops.length>0).sort((a:any,b:any)=>generatorItemCount(a)-generatorItemCount(b)).slice(0,2);
    expect(bulkGenerators).toHaveLength(2);
    for(const g of initialGenerations)await post(`/generations?session=${session}`,{name:g.name,enabled:false});
    browser=await puppeteer.launch({headless:true,args:['--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader']});
    const page=await browser.newPage();
    await page.goto(`${base}/stage.html?session=${session}`);
    await page.waitForFunction(()=>(window as any).__buildkitStageReady);
    await page.evaluate(()=>{(window as any).__relayPageMarker='no-reload';});
    const ops=[{action:'build',args:{kind:'prop',name:'RelayBox',center:[0,2,0],parts:[
      {id:'source',name:'Source',pos:[0,5,0],size:[2,2,2]},
      {id:'target',name:'Target',pos:[0,0,0],size:[8,2,8]},
    ]}}];
    const before=await snapshot();
    await call(agent,'rbx_stage_build',{ops});
    const after=await snapshot();expect(after.ops).toHaveLength(1);expect(after.ops[0].args.name).toBe('RelayBox');expect(after.ops[0].args.parts).toHaveLength(2);expect(after.revision).toBeGreaterThan(before.revision);
    await page.waitForFunction(revision=>(window as any).__buildkitStageReady.revision===revision,{},after.revision);
    expect(await page.evaluate(()=>(window as any).__relayPageMarker)).toBe('no-reload');
    const status=JSON.parse((await call(agent,'rbx_stage_status')).content[0].text);
    expect(status.ops.total).toBe(1);expect(status.instance).toEqual(expect.any(String));expect(status.revision).toBe(after.revision);
    const inspect=JSON.parse((await call(agent,'rbx_stage_inspect')).content[0].text);
    expect(inspect).toMatchObject({instance:status.instance,revision:status.revision});
    expect(inspect.inventory.some((item:any)=>item.id==='source'&&item.partIndex===0)).toBe(true);
    expect(inspect.inventory.some((item:any)=>item.id==='target'&&item.partIndex===1)).toBe(true);
    const unchangedSnapshot=await snapshot(), unchangedStatus=JSON.parse((await call(agent,'rbx_stage_status')).content[0].text);
    const stale=await rawCall(agent,'rbx_stage_patch',{instanceEpoch:unchangedStatus.instance,expectedRevision:unchangedStatus.revision+1,patches:[{id:'source',changes:{pos:[1,5,0]}}]});
    expect(stale.isError).toBe(true);expect(await snapshot()).toEqual(unchangedSnapshot);
    expect(JSON.parse((await call(agent,'rbx_stage_status')).content[0].text).history).toEqual(unchangedStatus.history);
    const malformed=await rawCall(agent,'rbx_stage_patch',{instanceEpoch:unchangedStatus.instance,expectedRevision:unchangedStatus.revision,patches:[{id:'source',changes:{pos:[1,5,0]}},{id:'missing-stage-id',changes:{pos:[1,1,1]}}]});
    expect(malformed.isError).toBe(true);expect(await snapshot()).toEqual(unchangedSnapshot);
    expect(JSON.parse((await call(agent,'rbx_stage_status')).content[0].text).history).toEqual(unchangedStatus.history);
    const patchBefore=await snapshot(), patchStatus=JSON.parse((await call(agent,'rbx_stage_status')).content[0].text);
    const patched=JSON.parse((await call(agent,'rbx_stage_patch',{instanceEpoch:patchStatus.instance,expectedRevision:patchStatus.revision,patches:[{id:'source',changes:{pos:[1,5,0]}}]})).content[0].text);
    expect(patched).toMatchObject({changed:true,changedIds:['source'],affectedOpIndices:[0],revision:patchStatus.revision+1,instance:patchStatus.instance});
    expect(patched).not.toHaveProperty('ops');
    const patchAfter=await snapshot();expect((patchAfter.ops[0].args.parts as any[]).find((part:any)=>part.id==='source').pos).toEqual([1,5,0]);
    await page.waitForFunction(revision=>(window as any).__buildkitStageReady.revision===revision,{},patchAfter.revision);
    expect(await page.evaluate(()=>(window as any).__relayPageMarker)).toBe('no-reload');
    const patchUndo=await post(`/stage/undo?session=${session}`,{});expect(patchUndo.status).toBe(200);
    const patchRestored=(await patchUndo.json() as any).snapshot;expect(patchRestored.ops).toEqual(patchBefore.ops);expect(patchRestored.generations).toEqual(patchBefore.generations);
    await page.waitForFunction(revision=>(window as any).__buildkitStageReady.revision===revision,{},patchRestored.revision);
    const qa=JSON.parse((await call(agent,'rbx_stage_qa')).content[0].text);expect(qa.coverage.parts).toBe(2);
    const render:any=await agent.callTool({name:'rbx_stage_invoke',arguments:{name:'rbx_stage_render',args:{session,width:480,height:320,opIndex:0}}},undefined,{timeout:60_000});
    expect(render.isError,JSON.stringify(render.content)).not.toBe(true);
    const png=Buffer.from(render.content.find((c:any)=>c.type==='image').data,'base64');
    expect(png.readUInt32BE(16)).toBe(480);expect(png.readUInt32BE(20)).toBe(320);
    const connectBefore=await snapshot(), connectStatus=JSON.parse((await call(agent,'rbx_stage_status')).content[0].text);
    const preview=JSON.parse((await call(agent,'rbx_stage_connect',{action:'preview',intent:'seat',source:'source',target:'target',expectedRevision:connectStatus.revision})).content[0].text);
    expect(preview).toMatchObject({ok:true,intent:'seat'});expect(preview.actions).toHaveLength(1);
    const previewAfter=await snapshot();expect(previewAfter.revision).toBe(connectBefore.revision);expect(previewAfter.ops).toEqual(connectBefore.ops);
    const applied=JSON.parse((await call(agent,'rbx_stage_connect',{action:'apply',intent:'seat',source:'source',target:'target',expectedRevision:connectStatus.revision})).content[0].text);
    expect(applied).toMatchObject({ok:true,action:'apply',changed:true,changedIds:['source'],affectedOpIndices:[0]});expect(applied).not.toHaveProperty('ops');
    const connected=await snapshot();expect(connected.revision).toBe(connectBefore.revision+1);expect(connected.ops).not.toEqual(connectBefore.ops);
    await page.waitForFunction(revision=>(window as any).__buildkitStageReady.revision===revision,{},connected.revision);
    expect(await page.evaluate(()=>(window as any).__relayPageMarker)).toBe('no-reload');
    const connectUndo=await post(`/stage/undo?session=${session}`,{});expect(connectUndo.status).toBe(200);
    expect((await connectUndo.json() as any).snapshot.ops).toEqual(connectBefore.ops);
    const denied=await post('/stage/tool',{name:'rbx_apply',args:{}});expect(denied.status).toBe(404);
    const invalid=await post('/stage/tool',{name:'rbx_stage_build',args:{session,ops:'bad'}});expect(invalid.status).toBe(400);
    const wrongPlace=await post('/stage/tool',{name:'rbx_stage_commit',place:'different-studio',args:{session}});expect(wrongPlace.status).toBe(409);
    const foreign=await fetch(base+'/stage/tool',{method:'POST',headers:{origin:'https://example.org','content-type':'application/json'},body:'{}'});expect(foreign.status).toBe(403);
    await call(agent,'rbx_stage_clear');
    for(const g of bulkGenerators){const enabled=await post(`/generations?session=${session}`,{name:g.name,enabled:true});expect(enabled.status).toBe(200);}
    const bulkBefore=await snapshot(), bulkStatusBefore=JSON.parse((await call(agent,'rbx_stage_status')).content[0].text);
    const selectedRefs=bulkBefore.generations.filter((g:any)=>bulkGenerators.some((candidate:any)=>candidate.name===g.name)).flatMap((g:any)=>stageRefs(g.ops));
    expect(selectedRefs.length).toBeGreaterThan(0);
    const bulk=await post(`/stage/detach?session=${session}`,{names:[` ${bulkGenerators[0].name} `,bulkGenerators[1].name,bulkGenerators[0].name]});
    // Add creates independent editable snapshots; their disabled sources cannot be detached.
    expect(bulk.status).toBe(400);
    const bulkAfter=await snapshot();expect(bulkAfter).toEqual(bulkBefore);
    expect(bulkAfter.generations.filter((g:any)=>bulkGenerators.some((candidate:any)=>candidate.name===g.name)).every((g:any)=>g.enabled===false)).toBe(true);
    expect(stageRefs(bulkAfter.ops)).toEqual(expect.arrayContaining(selectedRefs));
    const bulkStatusAfter=JSON.parse((await call(agent,'rbx_stage_status')).content[0].text);
    expect(bulkStatusAfter.history).toEqual(bulkStatusBefore.history);
    await call(agent,'rbx_stage_patch',{instanceEpoch:bulkStatusAfter.instance,expectedRevision:bulkStatusAfter.revision,patches:[{id:bulkAfter.ops[0].args.id,remove:true}]});
    expect((await snapshot()).ops).toHaveLength(bulkAfter.ops.length-1);
    const bulkUndo=await post(`/stage/undo?session=${session}`,{});expect(bulkUndo.status).toBe(200);
    const bulkRestored=(await bulkUndo.json() as any).snapshot;
    expect(bulkRestored.ops).toEqual(bulkBefore.ops);expect(bulkRestored.generations).toEqual(bulkBefore.generations);
    const invalidBulkBefore=await snapshot(), invalidBulkStatus=JSON.parse((await call(agent,'rbx_stage_status')).content[0].text);
    const invalidBulk=await post(`/stage/detach?session=${session}`,{names:[bulkGenerators[0].name,'missing-generator',bulkGenerators[1].name]});
    expect(invalidBulk.status).toBe(400);expect(await snapshot()).toEqual(invalidBulkBefore);
    const invalidBulkAfterStatus=JSON.parse((await call(agent,'rbx_stage_status')).content[0].text);
    expect(invalidBulkAfterStatus.revision).toBe(invalidBulkStatus.revision);expect(invalidBulkAfterStatus.history).toEqual(invalidBulkStatus.history);
    expect(invalidBulkBefore.generations.every((g:any)=>g.enabled===false)).toBe(true);
    for(const g of bulkGenerators)await post(`/generations?session=${session}`,{name:g.name,enabled:false});
    await call(agent,'rbx_stage_clear');const cleared=await snapshot();expect(cleared.ops).toHaveLength(0);
    await page.waitForFunction(revision=>(window as any).__buildkitStageReady.revision===revision,{},cleared.revision);
    expect(JSON.parse((await call(owner,'rbx_stage_status')).content[0].text).ops.total).toBe(0);
    const verify=JSON.parse((await call(agent,'rbx_stage_verify')).content[0].text);
    expect(verify).toMatchObject({clean:false,ops:{total:0},visualFidelity:'not-certified'});
    expect(verify).not.toHaveProperty('issueDetails');
  }finally{await browser?.close();for(const c of clients.reverse())await c.close();}
},90_000);
