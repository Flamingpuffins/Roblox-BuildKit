import {expect, it} from 'vitest';
import {textResult, mapToolResult, animationSummary, compactUiToolResult, compactMeshToolResult} from '../src/tool-results.js';
import {defaultAnimation} from '../src/animation.js';
import {toAnimationProject} from '../viewer/animation-project.js';

it('compacts mesh copies without losing diagnostic evidence, exports or source state', () => {
  const document = {name:'Test',version:1,objects:[{id:'mesh',name:'Blade',position:[0,1,2],vertices:Array(1000).fill({id:'v',position:[1,2,3]}),faces:Array(1000).fill({vertices:['a','b','c']}),materials:[{texture:'x'.repeat(10000)}]}]};
  const diagnostics={warnings:[{rank:'high',message:'Gap',elements:['f1'],confidence:'limited'}],coverage:'partial'};
  const value={revision:4,document,previews:['x'.repeat(10000)],diagnostics,history:[{label:'Edit'}],canUndo:true,candidate:{revision:4,document,diagnostics},entry:{id:'saved',document,preview:'x'.repeat(10000)},entries:[{id:'saved',preview:'x'.repeat(10000)}]};
  const original=JSON.stringify(value), compact=compactMeshToolResult(value);
  expect(JSON.stringify(value)).toBe(original);
  expect(compactMeshToolResult(value,true)).toBe(value);
  expect(compact.document).toBeUndefined();
  expect(compact.documentSummary.objects[0]).toMatchObject({id:'mesh',vertices:1000,faces:1000,materials:1});
  expect(compact.diagnostics).toEqual(diagnostics);
  expect(compact.candidate.diagnostics).toEqual(diagnostics);
  expect(compact).toMatchObject({revision:4,canUndo:true,history:value.history,detailsOmitted:true});
  expect(compact.entry.document).toBeUndefined();
  expect(compact.entries[0]).toEqual({id:'saved',previewAvailable:true,detailsOmitted:true});
  expect(JSON.stringify(compact).length).toBeLessThan(original.length/10);
  const exported={data:'binary-base64',triangles:5,owner:'owner',operationId:'pending'};
  expect(compactMeshToolResult(exported)).toEqual(exported);
  const inspected={revision:4,selection:{vertices:[{id:'a'}]},diagnostics};
  expect(compactMeshToolResult(inspected)).toEqual(inspected);
});

it('compacts JSON losslessly and leaves source-code and Markdown strings untouched', () => {
  const source='  -- Keep indentation\n  print("hello 世界")\n';
  const value={ok:false,revision:0,missing:null,empty:[],source,nested:{zero:0,visible:false},warnings:['truncated']};
  const text=textResult(value).content[0].text!;
  expect(JSON.parse(text)).toEqual(value);
  expect(text.length).toBeLessThan(JSON.stringify(value,null,2).length);
  expect(textResult(source).content[0].text).toBe(source);
});

it('bounds map summaries without hiding coverage, errors, identity or explicit detail', () => {
  const parts=Array.from({length:25},(_,i)=>({path:`Workspace.Duplicate${i}.Part`,name:'Part',class:'Part',material:'Plastic',pos:[i+.000001,0,0],size:[1,2,3],buildkitId:`id-${i}`}));
  const value={parts,tree:{path:'Workspace',children:parts},scope:{target:'Workspace'},totalParts:100,matchedParts:25,coverage:'truncated',truncated:true,warnings:['cap reached']};
  const summary=mapToolResult(value);
  expect(summary).toMatchObject({coverage:'truncated',truncated:true,totalParts:100,matchedParts:25,warnings:['cap reached']});
  expect(summary.sample).toHaveLength(20);expect(summary.tree).toBeUndefined();expect(summary.parts).toBeUndefined();
  expect(summary.sample[0].path).toBe(parts[0].path);expect(summary.sample[0].pos).toEqual(parts[0].pos);
  const detailed=mapToolResult(value,'parts',true);
  expect(detailed.parts).toBe(parts);expect(detailed.tree).toBe(value.tree);expect(detailed.sample).toBeUndefined();
  expect(value.parts).toHaveLength(25);
});

it('reports animation counts without echoing authored or baked pose trees', () => {
  const legacy=defaultAnimation('R15'),project=toAnimationProject(legacy);
  expect(animationSummary(legacy)).toMatchObject({version:1,rig:'R15',keyframes:3});
  const summary=animationSummary(project);
  expect(summary).toMatchObject({name:project.name,duration:project.duration,actors:[{id:project.actors[0].id,rig:'R15'}]});
  expect(summary.actors![0].keys).toBe(Object.values(project.actors[0].tracks).reduce((n,keys)=>n+keys.length,0));
  expect(JSON.stringify(summary).length).toBeLessThan(JSON.stringify(project).length/10);
});

it('keeps UI revisions/state/history and failure metadata without mutating browser snapshots', () => {
  const document={id:'hud',name:'HUD',root:{id:'root',children:[{id:'label',text:'Coins'}]}};
  const snapshot={revision:7,document,state:{coins:2,__panel_visible:true},history:{entries:[{index:0,label:'Initial'}],index:0,canUndo:false,canRedo:false},runtime:{bindings:[]}};
  const value={result:snapshot,snapshot,warnings:['approximate']},before=structuredClone(value);
  const compact=compactUiToolResult('setState',value);
  expect(compact.snapshot).toEqual({revision:7,state:snapshot.state,history:snapshot.history,documentSummary:{id:'hud',name:'HUD'}});
  expect(compact.result).toBeUndefined();expect(compact.warnings).toEqual(value.warnings);expect(compact.detailsOmitted).toBe(true);
  expect(value).toEqual(before);expect(compactUiToolResult('setState',value,true)).toBe(value);
  const upload=compactUiToolResult('importImage',{snapshot,upload:{status:'rejected',reason:'moderation',snapshot}});
  expect(upload.upload).toMatchObject({status:'rejected',reason:'moderation',snapshot:{revision:7}});expect(upload.upload.snapshot.document).toBeUndefined();
  const read={document,revision:7};expect(compactUiToolResult('document',read)).toEqual(read);
  const render={revision:7,imageBase64:'image payload'};expect(compactUiToolResult('render',render)).toEqual(render);
});

it('returns complete export paths and diagnostics; unsaved and explicit source remain available', () => {
  const document={id:'hud',name:'HUD',images:[{dataBase64:'source bytes'}]},saved={paths:['/exports/Hud.luau']};
  const json=compactUiToolResult('export',{document,saved});expect(json.document).toBeUndefined();expect(json.saved).toBe(saved);
  const react={files:[{name:'Hud.luau',source:'return "世界"'}],diagnostics:[{level:'warning',message:'browser approximation'}],saved};
  const compact=compactUiToolResult('exportReact',react);
  expect(compact.files).toEqual([{name:'Hud.luau',bytes:Buffer.byteLength(react.files[0].source)}]);expect(compact.diagnostics).toBe(react.diagnostics);
  expect(compactUiToolResult('exportReact',react,true)).toBe(react);
  expect(compactUiToolResult('exportReact',{...react,saved:undefined}).files).toBe(react.files);
});
