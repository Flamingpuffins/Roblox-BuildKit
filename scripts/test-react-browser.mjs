// Browser-only integration check; no Studio calls or plugin installation.
import { createServer } from 'node:http';
import { readFile, mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import puppeteer from 'puppeteer';
import { ReactWorkspace } from '../dist/react-workspace.js';
import { exportReactLua } from '../dist/ui-react-export.js';
import { parseUiDocument } from '../dist/ui-workbench.js';

const repo=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const fixture=await mkdtemp(path.join(os.tmpdir(),'buildkit-react-browser-'));
let browser, service;
const server=createServer(async(req,res)=>{
 try{
  const pathname=new URL(req.url,'http://localhost').pathname;
  if(pathname==='/favicon.ico'){res.writeHead(204);res.end();return;}
  if(pathname==='/react/state'){res.setHeader('content-type','application/json');res.end(JSON.stringify(await service.state()));return;}
  if(pathname.startsWith('/asset/')){res.writeHead(404);res.end();return;}
  const target=path.resolve(repo,'viewer','.'+pathname);
  if(!target.startsWith(path.join(repo,'viewer')+path.sep))throw Error('Invalid path');
  res.setHeader('content-type',target.endsWith('.js')?'text/javascript':target.endsWith('.css')?'text/css':target.endsWith('.html')?'text/html':'text/plain');res.end(await readFile(target));
 }catch(error){res.writeHead(400);res.end(String(error));}
});
try{
 await mkdir(path.join(fixture,'StarterPlayerScripts'));
 const storyFile=path.join(fixture,'StarterPlayerScripts','Counter.story.luau');
 const source=`local React=require(game.ReplicatedStorage.ReactLua.React)
return {controls={title="Counter"},story=function(props)
 local count,setCount=React.useState(0)
 local hover,setHover=React.useState(false)
 return React.createElement("TextButton",{Name="Counter",Size=UDim2.fromOffset(200,80),Text=props.controls.title..": "..count,TextSize=24,BackgroundColor3=if hover then Color3.fromRGB(50,140,100) else Color3.fromRGB(30,100,80),[React.Event.MouseEnter]=function() setHover(true) end,[React.Event.MouseLeave]=function() setHover(false) end,[React.Event.Activated]=function() setCount(count+1) end})
end}`;
 await writeFile(storyFile,source);
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 const url=`http://127.0.0.1:${server.address().port}/react.html`;
 const captureQuery='?capture=1&runtime='+encodeURIComponent(process.env.BUILDKIT_REACT_RUNTIME||'auto');
 service=new ReactWorkspace(url);
 await service.action({action:'select',root:fixture});
 browser=await puppeteer.launch({headless:true});
 const page=await browser.newPage();
 page.on('pageerror',error=>console.log('pageerror:',error.message));
 await page.setViewport({width:1100,height:720});
 async function ready(){await page.waitForFunction(()=>window.__reactPreview?.ready,{timeout:20000});const report=await page.evaluate(()=>window.__reactPreview);assert.ok(!report.error,report.error);return report;}
 await page.goto(url+captureQuery);await ready();
 assert.equal(await page.$eval('#canvas button',el=>el.textContent),'Counter: 0');
 await page.evaluate(()=>{window.retainedButton=document.querySelector('#canvas button');});
 await page.click('#canvas button');
 await page.waitForFunction(()=>document.querySelector('#canvas button')?.textContent==='Counter: 1');
 assert.equal(await page.evaluate(()=>window.retainedButton===document.querySelector('#canvas button')),true,'Hover/click renders must preserve the button node');
 await service.action({action:'select',controls:{title:'Changed'}});
 await page.reload();await ready();assert.equal(await page.$eval('#canvas button',el=>el.textContent),'Changed: 0');
 await writeFile(storyFile,source.replace('fromOffset(200,80)','fromOffset(300,80)'));
 await page.reload();await ready();assert.equal(await page.$eval('#canvas button',el=>el.getBoundingClientRect().width),300);
 const capture=await service.action({action:'render',width:700,height:500});assert.ok(capture.image.length>100);assert.equal(capture.approximation,true);
 console.log('PASS: real Luau compilation, React state, DOM click, control overrides, source refresh and agent screenshot');
 await writeFile(storyFile,'return { story = function( }');
 await page.reload();await page.waitForFunction(()=>window.__reactPreview?.ready);
 assert.match((await page.evaluate(()=>window.__reactPreview)).error,/Counter.story.luau/);
 await writeFile(storyFile,'while true do end');
 await page.reload();await page.waitForFunction(()=>window.__reactPreview?.ready,{timeout:16000});
 assert.match((await page.evaluate(()=>window.__reactPreview)).error,/worker was stopped/);
 await writeFile(storyFile,source);await page.reload();await ready();
 console.log('PASS: compilation errors identify source; runaway worker terminates and preview recovers');
 await writeFile(storyFile,`local React=require(game.ReplicatedStorage.ReactLua.React)
return {story=function() return React.createElement("Frame",{Size=UDim2.fromOffset(400,200),BackgroundTransparency=1,BorderSizePixel=0},{
 Layout=React.createElement("UIListLayout",{FillDirection=Enum.FillDirection.Horizontal,Padding=UDim.new(0.05,0)}),
 A=React.createElement("TextLabel",{Name="First",Size=UDim2.fromOffset(100,80),AnchorPoint=Vector2.new(.5,.5),LayoutOrder=1,Text="One",TextEditable=false},{Gradient=React.createElement("UIGradient",{Color=ColorSequence.new(Color3.fromRGB(255,0,0),Color3.fromRGB(0,0,255))})}),
 B=React.createElement("Frame",{Name="Second",Size=UDim2.fromOffset(100,80),LayoutOrder=2})
}) end}`);
 await page.reload();await ready();
 const layout=await page.evaluate(()=>{const a=document.querySelector('[title="First"]'),b=document.querySelector('[title="Second"]');return {a:a.getBoundingClientRect().x,b:b.getBoundingClientRect().x,gradient:a.querySelector('span').style.backgroundClip};});
 assert.equal(layout.a,0);assert.equal(layout.b,120);assert.equal(layout.gradient,'text');
 console.log('PASS: list placement ignores authored anchors, scale padding resolves on the layout axis, text gradients render');
 await writeFile(storyFile,`local React=require(game.ReplicatedStorage.ReactLua.React)
local function Stroke()
 local ref=React.useRef(nil)
 local thickness,setThickness=React.useBinding(0)
 React.useEffect(function()
  local parent=ref.current.Parent
  local function update() setThickness(parent.AbsoluteSize.Y*.05) end
  update()
  local connection=parent:GetPropertyChangedSignal("AbsoluteSize"):Connect(update)
  return function() connection:Disconnect() end
 end,{})
 return React.createElement("UIStroke",{ref=ref,Thickness=thickness,Color=Color3.new(1,1,1)},{Gradient=React.createElement("UIGradient",{Color=ColorSequence.new(Color3.new(1,0,0),Color3.new(0,0,1))})})
end
return {story=function() return React.createElement("TextLabel",{Name="Measured",Size=UDim2.fromOffset(200,80),BorderSizePixel=0,Text="Measured",TextSize=24,ClipsDescendants=true},{Stroke=React.createElement(Stroke),Gradient=React.createElement("UIGradient",{Color=ColorSequence.new(Color3.new(1,1,1),Color3.new(1,0,1))})}) end}`);
 await page.reload();await ready();
 const stroke=await page.$eval('[title="Measured"]',el=>({width:el.querySelector('[data-text-outline]').style.webkitTextStrokeWidth,fill:el.querySelector('span:not([data-text-outline])').style.webkitTextStrokeWidth}));
 assert.equal(stroke.width,'8px');assert.equal(stroke.fill,'0px');
 await writeFile(storyFile,(await readFile(storyFile,'utf8')).replace('"TextLabel"','"Frame"'));
 await page.reload();await ready();
 const ring=await page.$eval('[data-stroke]',el=>({padding:el.style.padding,mask:el.style.maskComposite,gradient:el.style.backgroundImage,inset:el.style.inset}));
 assert.equal(ring.padding,'4px');assert.equal(ring.mask,'exclude');assert.match(ring.gradient,/linear-gradient/);assert.equal(ring.inset,'0px');
 console.log('PASS: measured ref effects update bindings; gradient text keeps a separate outline; clipped frames retain gradient borders');
 await writeFile(storyFile,`local React=require(game.ReplicatedStorage.ReactLua.React)
local e=React.createElement
return {story=function() return {
 Low=e("ScreenGui",{Name="LowScreen",DisplayOrder=-2},{Parent=e("Frame",{Name="LayerParent",Size=UDim2.fromOffset(200,200),BorderSizePixel=0},{
  Stroke=e("UIStroke",{Thickness=8,ZIndex=999}),
  Back=e("TextButton",{Name="NegativeChild",ZIndex=-10,Size=UDim2.fromOffset(100,100),Text="Back"},{Nested=e("TextButton",{Name="Nested",ZIndex=1000,Size=UDim2.fromOffset(100,100),Text="Nested"})}),
  Front=e("TextButton",{Name="FrontChild",ZIndex=-5,Size=UDim2.fromOffset(100,100),Text="Front"})
 })}),
 High=e("ScreenGui",{Name="HighScreen",DisplayOrder=5},{Button=e("TextButton",{Name="HighButton",Position=UDim2.fromOffset(120,0),Size=UDim2.fromOffset(60,60),Text="High"})})
} end}`);
 await page.reload();await ready();
 const layers=await page.evaluate(()=>{const q=name=>document.querySelector('[title="'+name+'"]');return {front:document.elementFromPoint(20,20)?.title,screen:document.elementFromPoint(130,20)?.title,negative:Number(q('NegativeChild').style.zIndex),paint:q('LayerParent').querySelector(':scope > [data-paint]').style.zIndex};});
 assert.equal(layers.front,'FrontChild');assert.equal(layers.screen,'HighButton');assert.ok(layers.negative>Number(layers.paint));
 console.log('PASS: negative sibling layers stay above parent paint, nested high layers stay within siblings, ScreenGui DisplayOrder wins');
 const fidelity=await page.evaluate(async()=>{
  const {fitText,gradientImage}=await import('./react-visuals.js');
  const samples=[];
  for(const width of [75,113,180,270]){
   const label=document.createElement('span');label.style.cssText=`position:absolute;width:${width}px;height:42px;font-family:Arial;line-height:1.1;white-space:pre-wrap`;
   label.textContent='Refreshes In:';document.body.append(label);fitText(label,{Text:label.textContent,TextWrapped:true},{MaxTextSize:32});
   samples.push({wrap:label.style.whiteSpace,fits:label.scrollWidth<=label.clientWidth});label.remove();
  }
  const canvas=document.createElement('canvas');canvas.width=2;canvas.height=1;const ctx=canvas.getContext('2d');ctx.fillStyle='white';ctx.fillRect(0,0,1,1);
  const red={R:1,G:0,B:0};const url=await gradientImage(canvas.toDataURL(),{Color:{Keypoints:[{Time:0,Value:red},{Time:1,Value:red}]}},{R:.5,G:1,B:1});
  const img=new Image();img.src=url;await img.decode();ctx.clearRect(0,0,2,1);ctx.drawImage(img,0,0);
  return {samples,pixels:[...ctx.getImageData(0,0,2,1).data]};
 });
 assert.ok(fidelity.samples.every(s=>s.wrap==='pre'&&s.fits));assert.ok(Math.abs(fidelity.pixels[0]-128)<=1);assert.equal(fidelity.pixels[1],0);assert.equal(fidelity.pixels[3],255);assert.equal(fidelity.pixels[7],0);
 console.log('PASS: scaled labels fit one line across widths; image gradients multiply tint and preserve transparent pixels');
 const backgrounds=await page.evaluate(async()=>{
  const {renderTree}=await import('./react-dom.js');const host=document.createElement('div');host.style.cssText='position:absolute;width:200px;height:100px';document.body.append(host);
  const c={R:1,G:0,B:0},gradient={class:'UIGradient',props:{Color:{Keypoints:[{Time:0,Value:c},{Time:1,Value:c}]}},children:[]};
  await renderTree(host,[{class:'TextButton',id:'gradient-button',props:{Text:'',BackgroundColor3:{R:1,G:1,B:1}},children:[gradient]},{class:'TextLabel',id:'transparent-label',props:{Text:'Label',BackgroundTransparency:1},children:[gradient]}],()=>{});
  const result=[...host.querySelectorAll('[data-node]')].map(el=>el.style.backgroundImage);host.remove();return result;
 });
 assert.match(backgrounds[0],/rgb\(255, 0, 0\)/);assert.match(backgrounds[1],/rgba\(255, 0, 0, 0\)/);
 console.log('PASS: TextButton gradients color their backgrounds; transparent text backgrounds stay transparent');
 const meter=await page.evaluate(async()=>{
 const {renderTree}=await import('./react-dom.js');const host=document.createElement('div');host.style.cssText='width:200px;height:50px;position:absolute';document.body.append(host);
 await renderTree(host,[{class:'Frame',id:'meter',props:{Size:{X:{Offset:180},Y:{Offset:10}},BorderSizePixel:0},children:[{class:'UICorner',props:{CornerRadius:{Scale:10,Offset:0}}},{class:'UIStroke',id:'stroke',props:{Thickness:2}}]}],()=>{});
 const el=host.querySelector('[data-node]'),ring=host.querySelector('[data-stroke]');const result={radius:el.style.borderRadius,inset:ring.style.inset,radiusStroke:ring.style.borderRadius};host.remove();return result;
 });
 assert.equal(meter.radius,'5px');assert.equal(meter.inset,'-1px');assert.equal(meter.radiusStroke,'6px');
 console.log('PASS: thin meter radii clamp to half-height; centered strokes preserve the authored fill area');
 await mkdir(path.join(fixture,'ReplicatedStorage'),{recursive:true});
 await writeFile(path.join(fixture,'ReplicatedStorage','Unrelated.luau'),'return function( }');
 await writeFile(storyFile,`local React=require(game.ReplicatedStorage.ReactLua.React)
local ok=pcall(function() error("caught") end)
local ok2,msg=xpcall(function() error("handled") end,function() return "handler" end)
assert(not ok and not ok2 and msg=="handler")
return {story=function() return React.createElement("TextLabel",{Text="Protected calls continued"}) end}`);
 await page.reload();await ready();assert.match(await page.$eval('#canvas',el=>el.textContent),/Protected calls continued/);
 await writeFile(storyFile,'return require(game.ReplicatedStorage.Unrelated)');await page.reload();await page.waitForFunction(()=>window.__reactPreview?.ready);assert.match((await page.evaluate(()=>window.__reactPreview)).error,/Unrelated.luau/);
 await writeFile(storyFile,`local React=require(game.ReplicatedStorage.ReactLua.React)
return {story=function() local children={} for i=1,1800 do children[tostring(i)]=React.createElement("Frame",{Size=UDim2.fromOffset(1,1),Name="Node"..i}) end return React.createElement("Frame",{},children) end}`);
 await page.reload();assert.equal((await ready()).nodeCount,1801);
 console.log('PASS: pcall/xpcall continue, unrelated syntax errors are isolated, and a 1801-node tree serializes');
 await writeFile(storyFile,`local React=require(game.ReplicatedStorage.ReactLua.React)
local cleanup=0
local function Child()
 local count,setCount=React.useState(0)
 local ref=React.useRef(nil)
 React.useEffect(function() return function() cleanup+=1 end end,{})
 return React.createElement("TextButton",{Name="Child",Text="Count "..count,Size=UDim2.fromOffset(200,60),Position=UDim2.fromOffset(0,70),[React.Event.Activated]=function() setCount(count+1) end},{Stroke=React.createElement("UIStroke",{ref=ref})})
end
return {story=function() local show,setShow=React.useState(true) return React.createElement("Frame",{}, {Toggle=React.createElement("TextButton",{Name="Toggle",Text="Toggle "..cleanup,Size=UDim2.fromOffset(200,60),[React.Event.Activated]=function() setShow(not show) end}),Child=if show then React.createElement(Child) else nil}) end}`);
 await page.reload();await ready();await page.click('[title="Child"]');await page.waitForFunction(()=>document.querySelector('[title="Child"]').textContent.includes('Count 1'));
 await page.click('[title="Toggle"]');await page.waitForFunction(()=>!document.querySelector('[title="Child"]'));
 await page.click('[title="Toggle"]');await page.waitForFunction(()=>document.querySelector('[title="Child"]')?.textContent.includes('Count 0'));
 assert.match(await page.$eval('[title="Toggle"]',el=>el.textContent),/Toggle 1/);
 await writeFile(storyFile,`local React=require(game.ReplicatedStorage.ReactLua.React)
return {story=function() local submitted,setSubmitted=React.useState(false) return React.createElement("Frame",{}, {Input=React.createElement("TextBox",{Text="hello",Size=UDim2.fromOffset(200,50),[React.Event.FocusLost]=function(_,enter) if enter then setSubmitted(true) end end}),Status=React.createElement("TextButton",{Name="Status",Text=tostring(submitted),Position=UDim2.fromOffset(0,80),Size=UDim2.fromOffset(200,50)})}) end}`);
 await page.reload();await ready();await page.click('input[data-node]');await page.click('[title="Status"]');await ready();assert.equal(await page.$eval('[title="Status"]',el=>el.textContent),'false');
 await page.click('input[data-node]');await page.keyboard.press('Enter');await page.waitForFunction(()=>document.querySelector('[title="Status"]').textContent==='true');
 console.log('PASS: removed components clean up and remount fresh; TextBox blur and Enter carry distinct boolean flags');
 await writeFile(storyFile,`local React=require(game.ReplicatedStorage.ReactLua.React)
local function A() local state=React.useState("A") return React.createElement("TextLabel",{Text=state,Name="Identity",Position=UDim2.fromOffset(0,70)}) end
local function B() local state=React.useState("B") return React.createElement("TextLabel",{Text=state,Name="Identity",Position=UDim2.fromOffset(0,70)}) end
return {story=function() local swap,setSwap=React.useState(false) return React.createElement("Frame",{}, {Toggle=React.createElement("TextButton",{Text="Swap",Name="Swap",[React.Event.Activated]=function() setSwap(not swap) end}),Child=React.createElement(if swap then B else A)}) end}`);
 await page.reload();await ready();await page.click('[title="Swap"]');await page.waitForFunction(()=>document.querySelector('[title="Identity"]').textContent==='B');
 await writeFile(storyFile,`local React=require(game.ReplicatedStorage.ReactLua.React)
return {story=function() local ref=React.useRef(nil) React.useEffect(function() error("supported sizing error") end,{}) return React.createElement("Frame",{}, {Stroke=React.createElement("UIStroke",{ref=ref})}) end}`);
 await page.reload();assert.ok((await ready()).diagnostics.some(d=>d.includes('supported sizing error')));
 await writeFile(storyFile,'while true do end');await page.reload();await page.waitForFunction(()=>window.__reactPreview?.ready,{timeout:16000});
 await writeFile(storyFile,source);await page.$eval('#reload',el=>el.click());await page.waitForFunction(()=>window.__reactPreview?.ready&&!window.__reactPreview.error,{timeout:20000});
 console.log('PASS: component replacement resets state; sizing effect errors are contained; failed workers recover using Reload');
 const effectsDocument=parseUiDocument({version:1,id:'effects',name:'Effects',theme:'clean',root:{id:'root',type:'panel',manualLayout:true,size:'400,240',children:[{id:'close',type:'button',name:'Close effects',text:'Close',size:'100,40',position:'10,10'},{id:'art',name:'Effects art',type:'panel',size:'160,120',position:'150,30',shape:{kind:'diamond'},texture:{kind:'checker'},opacity:.8}]},initialState:{open:true},bindings:[{nodeId:'art',property:'visible',key:'open'}],interactions:[{nodeId:'close',event:'click',actions:[{type:'set',key:'open',value:false}]}],images:[]});
 const effectExport=exportReactLua(effectsDocument,1,{includeStory:true,includeMountExample:false});
 for(const file of effectExport.files)await writeFile(path.join(fixture,'StarterPlayerScripts',file.name),file.source);
 await service.action({action:'select',root:fixture,story:'StarterPlayerScripts/Effects.story'});
 await page.reload();await ready();
 assert.equal(await page.$eval('[title="Effects art"]',el=>el.style.opacity),'0.8');
 assert.ok(await page.$('[title="Effects art"] .ui-visual-background pattern'));
 await page.click('[title="Close effects"]');
 await page.waitForFunction(()=>document.querySelector('[title="Effects art"]').style.display==='none');
 console.log('PASS: exported effects compile, share the visual renderer, and retain React visibility bindings');
 if(process.env.BUILDKIT_REACT_TEST_ROOT){
  for (const story of (process.env.BUILDKIT_REACT_TEST_STORY||'StarterPlayerScripts/UIKit/Stories/CodesUI.story').split(',')) {
  const selected=await service.action({action:'select',root:process.env.BUILDKIT_REACT_TEST_ROOT,story});
  await page.goto(url+captureQuery);const report=await ready();
  console.log(JSON.stringify({story:selected.story,...report},null,2));
  await page.screenshot({path:path.join(repo,'output','react-preview-check.png')});
  }
 }
}finally{
 await browser?.close();await new Promise(resolve=>server.close(resolve));await rm(fixture,{recursive:true,force:true});
}

await import('./test-react-lifetime.mjs');
