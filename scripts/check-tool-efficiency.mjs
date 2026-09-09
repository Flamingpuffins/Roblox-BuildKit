// Real MCP payload measurements in disposable stores; never connects to Studio.
// Run: npx tsc && node scripts/check-tool-efficiency.mjs [--baseline]
import assert from 'node:assert/strict';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js';
import {ToolListChangedNotificationSchema} from '@modelcontextprotocol/sdk/types.js';
import {createServer} from 'node:net';
import {mkdtemp,mkdir,readFile,writeFile,rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {defaultAnimation} from '../viewer/animation-model.js';
import {toAnimationProject} from '../viewer/animation-project.js';

const repo=fileURLToPath(new URL('..',import.meta.url)),baseline=process.argv.includes('--baseline');
const temp=await mkdtemp(path.join(os.tmpdir(),'buildkit-tool-efficiency-'));
const port=async()=>{const server=createServer();await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));const value=server.address().port;await new Promise(resolve=>server.close(resolve));return value;};
const client=new Client({name:'tool-efficiency-check',version:'1.0'}),measurements={};
let listNotifications=0;client.setNotificationHandler(ToolListChangedNotificationSchema,()=>{listNotifications++;});
try {
  await client.connect(new StdioClientTransport({command:process.execPath,args:['dist/index.js'],cwd:repo,stderr:'pipe',env:{...process.env,BUILDKIT_PORT:String(await port()),BUILDKIT_VIEWER_PORT:String(await port()),BUILDKIT_CONFIG_DIR:path.join(temp,'config'),BUILDKIT_DATA_DIR:path.join(temp,'data'),BUILDKIT_UI_DIR:path.join(temp,'ui'),BUILDKIT_LIBRARY_DIR:path.join(temp,'library')}}));
  const measure=(label,text)=>{measurements[label]={characters:text.length,utf8Bytes:Buffer.byteLength(text)};};
  const call=async(label,name,args)=>{
    const result=await client.callTool({name,arguments:args},undefined,{timeout:120000});assert.ok(!result.isError,JSON.stringify(result));
    const text=result.content.filter(c=>c.type==='text').map(c=>c.text).join('\n');measure(label,text);
    try{return JSON.parse(text);}catch{return text;}
  };
  const startup=await client.listTools();measure('startupSchemas',JSON.stringify(startup));
  const catalog=await call('catalog','rbx_list_tools',{});
  if(!baseline){
    const names=catalog.tools.map(tool=>tool.name);let offset=catalog.nextOffset;
    while(offset!==null){const page=await call('catalogPage','rbx_list_tools',{offset});names.push(...page.tools.map(tool=>tool.name));offset=page.nextOffset;}
    assert.equal(names.length,catalog.total);assert.equal(new Set(names).size,catalog.total);
    const exact=await call('catalogExact','rbx_list_tools',{query:'rbx_animation',details:true});
    assert.equal(exact.tools[0].name,'rbx_animation');assert.ok(exact.tools[0].description);
    assert.equal((await call('catalogEmpty','rbx_list_tools',{query:'no-such-tool-xyz'})).total,0);
    for(const args of [{limit:0},{limit:101},{offset:-1},{offset:0.5}])assert.ok((await client.callTool({name:'rbx_list_tools',arguments:args})).isError);
  }
  await call('discoveryAnimation','rbx_list_tools',{query:'animation'});
  await call('guidanceIndex','rbx_guidance',{});
  await call('enable','rbx_enable_tools',{names:['rbx_animation','rbx_ui']});
  measure('enabledSchemas',JSON.stringify(await client.listTools()));
  const document=toAnimationProject(defaultAnimation('R15'));
  await call('animationSave','rbx_animation',{action:'save',document});
  const exported=await call('animationExport','rbx_animation',{action:'export',document});
  if(!baseline)assert.ok(measurements.animationExport.characters<5000,'default animation export must return artifact metadata, not baked pose trees');
  assert.ok(exported.saved.paths.some(p=>p.endsWith('.rbxmx')));
  for(const file of exported.saved.paths){assert.ok(path.resolve(file).startsWith(temp+path.sep));assert.ok((await readFile(file)).length>0);}
  if(!baseline){
    const full=await call('animationExportDetails','rbx_animation',{action:'export',document,details:true});
    assert.ok(measurements.animationExportDetails.characters>measurements.animationExport.characters*10);
    assert.deepEqual((await call('animationState','rbx_animation',{action:'state'})).document,document);
    for(const file of full.saved.paths)assert.ok((await readFile(file)).length>0);
  }
  const ui={version:1,id:'efficiency-ui',name:'Efficiency fixture',root:{type:'panel',id:'root',children:Array.from({length:100},(_,i)=>({type:'label',id:`text-${i}`,text:`Counter ${i}`,size:'100,24'}))},initialState:{count:0},interactions:[],bindings:[],images:[]};
  const saved=await call('uiSetDocument','rbx_ui',{action:'setDocument',expectedRevision:0,document:ui});
  await call('uiState','rbx_ui',{action:'state'});
  const changed=await call('uiSetState','rbx_ui',{action:'setState',expectedRevision:saved.snapshot.revision,state:{count:1}});
  if(!baseline){
    const full=await call('uiStateDetails','rbx_ui',{action:'state',details:true});
    assert.deepEqual(full.snapshot.state,changed.snapshot.state);assert.deepEqual(full.snapshot.document,ui);
    assert.equal(changed.snapshot.document,undefined);assert.equal(full.snapshot.revision,changed.snapshot.revision);
    assert.ok((await client.callTool({name:'rbx_ui',arguments:{action:'setState',expectedRevision:saved.snapshot.revision,state:{count:2}}})).isError);
  }
  const report={baseline,units:'Exact characters and UTF-8 bytes; not tokenizer counts.',registeredTools:catalog.total??catalog.tools.length,startupTools:startup.tools.length,listNotifications,measurements};
  const output=path.join(repo,'output','tool-efficiency');await mkdir(output,{recursive:true});
  await writeFile(path.join(output,baseline?'baseline.json':'checks.json'),JSON.stringify(report,null,2));console.log(JSON.stringify(report,null,2));
} finally {
  await client.close();assert.equal(path.dirname(temp),os.tmpdir());assert.ok(path.basename(temp).startsWith('buildkit-tool-efficiency-'));
  await rm(temp,{recursive:true,force:true});
}
