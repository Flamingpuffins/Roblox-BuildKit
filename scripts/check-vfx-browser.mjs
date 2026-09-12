import { mkdir, readFile } from "node:fs/promises";
import { createServer } from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import puppeteer from "puppeteer";
import { validateVfxEffect, toRobloxInsert } from "../dist/vfx.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "viewer");
const mime = { ".html":"text/html", ".js":"text/javascript", ".css":"text/css", ".json":"application/json" };
const requests = [];
let textureBytes;
const server = createServer(async (req,res) => {
  const url = new URL(req.url || "/", "http://127.0.0.1");
  const pathname = decodeURIComponent(url.pathname);
  if (pathname === "/avatar/asset" && url.searchParams.get("url")?.includes("assetdelivery.roblox.com")) { res.writeHead(200,{"content-type":"application/json"});res.end(JSON.stringify({locations:[{location:"https://tr.rbxcdn.com/fixture.png"}]}));return; }
  if (textureBytes && (pathname === "/asset/fixture.png" || pathname === "/avatar/asset")) { res.writeHead(200,{"content-type":"image/png"});res.end(textureBytes);return; }
  if (pathname === "/vfx/presets" && req.method === "GET") { res.writeHead(200,{"content-type":"application/json"});res.end(JSON.stringify({ok:true,presets:[]}));return; }
  if (pathname === "/vfx/defaults" && req.method === "GET") { res.writeHead(200,{"content-type":"application/json"}); res.end(JSON.stringify({ok:true,presets:{fire:{rate:31,lifetime:[.35,.7],speed:[1,2],size:[{time:0,value:.3},{time:1,value:.05}],transparency:[{time:0,value:0},{time:1,value:1}],colors:[{time:0,color:[255,120,20]},{time:1,color:[80,10,2]}]},smoke:{rate:8,lifetime:[1,2],speed:[.2,.5],size:[{time:0,value:.2},{time:1,value:1}],transparency:[{time:0,value:.2},{time:1,value:1}],colors:[{time:0,color:[150,150,150]},{time:1,color:[30,30,30]}]},magic:{rate:24,lifetime:[.5,1],speed:[.3,1],size:[{time:0,value:.1},{time:1,value:0}],transparency:[{time:0,value:0},{time:1,value:1}],colors:[{time:0,color:[140,90,255]},{time:1,color:[45,210,255]}]}}})); return; }
  if (pathname.startsWith("/vfx/") && req.method === "POST") { let body=""; req.setEncoding("utf8"); req.on("data",c=>body+=c); req.on("end",()=>{try{const parsed=JSON.parse(body), effect=validateVfxEffect(parsed.effect);requests.push({path:pathname,body:parsed});res.writeHead(200,{"content-type":"application/json"});res.end(JSON.stringify({ok:true,preset:{id:"preset-1",name:"Test",effect},request:toRobloxInsert(effect)}));}catch(error){res.writeHead(400,{"content-type":"application/json"});res.end(JSON.stringify({ok:false,error:error.message}));}}); return; }
  const file=path.resolve(root,"."+pathname);
  if(path.relative(root,file).startsWith("..")){res.writeHead(403);res.end();return;}
  try{const data=await readFile(file);res.writeHead(200,{"content-type":mime[path.extname(file)]||"application/octet-stream"});res.end(data);}catch{res.writeHead(404);res.end();}
});
await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));
const port=server.address().port, outputDir=path.resolve("output","playwright");
await mkdir(outputDir,{recursive:true});
const browser=await puppeteer.launch({headless:true,args:["--no-sandbox","--disable-dev-shm-usage","--use-angle=swiftshader"]});
const errors=[];
try{
  const page=await browser.newPage();
  page.on("pageerror",e=>errors.push(String(e)));
  page.on("console",m=>{if(m.type()==="error") errors.push("console: "+m.text())});
  page.on("requestfailed",r=>errors.push("request: "+r.url()+" "+r.failure()?.errorText));
  await page.setViewport({width:1280,height:900});
  await page.goto(`http://127.0.0.1:${port}/vfx.html`,{waitUntil:"domcontentloaded",timeout:30000});
  await page.waitForFunction(()=>Boolean(globalThis.__buildkitVfx));
  await page.waitForFunction(()=>document.querySelector("#vfx-canvas"));
  const initialCamera=await page.evaluate(()=>__buildkitVfx.getCamera());
  if(initialCamera.orbitEnabled)throw Error("VFX must default to freecam");
  await page.click("#vfx-canvas"); await page.keyboard.down("w");
  await page.waitForFunction(before=>__buildkitVfx.getCamera().position.some((v,i)=>Math.abs(v-before[i])>.05),{},initialCamera.position);
  await page.keyboard.up("w"); await page.keyboard.press("Escape");
  const releasedCamera=await page.evaluate(()=>__buildkitVfx.getCamera());
  await page.focus("#name"); await page.keyboard.down("w"); await new Promise(r=>setTimeout(r,150)); await page.keyboard.up("w");
  if(JSON.stringify((await page.evaluate(()=>__buildkitVfx.getCamera())).position)!==JSON.stringify(releasedCamera.position))throw Error("typing moved the VFX camera");
  await page.$eval("#name",node=>{node.value="Magic";node.dispatchEvent(new Event("input",{bubbles:true}))});
  const initial=await page.evaluate(()=>({canvas:document.querySelector("#vfx-canvas").parentElement.id,viewport:document.querySelector("#viewport").getBoundingClientRect().toJSON(),toolbar:document.querySelector("#toolbar").getBoundingClientRect().toJSON(),effect:__buildkitVfx.getEffect()}));
  textureBytes=Buffer.from((await page.evaluate(()=>{const c=document.createElement("canvas");c.width=c.height=2;c.getContext("2d").fillRect(0,0,2,2);return c.toDataURL("image/png").split(",")[1]})),"base64");
  for(const value of ["/asset/fixture.png","rbxassetid://123"]){
    await page.$eval("#texture",(node,value)=>{node.value=value;node.dispatchEvent(new Event("input",{bubbles:true}))},value);
    await page.waitForFunction(()=>__buildkitVfx.getTextureSize()[0]===2);
  }
  if(initial.canvas!=="viewport"||initial.viewport.width<400||initial.viewport.width>=1280||initial.viewport.top<initial.toolbar.bottom)throw Error(`viewport contract failed: ${JSON.stringify(initial)}`);
  await page.screenshot({path:path.join(outputDir,"vfx-initial-desktop.png")});
  await new Promise(r=>setTimeout(r,500));
  const moving=await page.evaluate(()=>({count:__buildkitVfx.getParticleCount(),positions:__buildkitVfx.getParticlePositions(),time:__buildkitVfx.getPreviewTime()}));
  if(moving.count<2||moving.time<=0||moving.positions.length<2)throw Error(`emitter did not animate: ${JSON.stringify(moving)}`);
  const before=moving.positions[0];
  await new Promise(r=>setTimeout(r,120));
  const after=await page.evaluate(()=>__buildkitVfx.getParticlePositions());
  if(!after.some((p,i)=>p[0]!==before?.[0]||p[1]!==before?.[1]||p[2]!==before?.[2]))throw Error("particle positions did not move");
  await page.evaluate(()=>__buildkitVfx.setRate(0));
  await new Promise(r=>setTimeout(r,1800));
  const stopped=await page.evaluate(()=>__buildkitVfx.getParticleCount());
  if(stopped!==0)throw Error(`rate zero retained particles: ${stopped}`);
  await page.evaluate(()=>__buildkitVfx.setKind("beam"));
  const beam=await page.evaluate(()=>__buildkitVfx.getEffect().kind);
  if(beam!=="beam")throw Error("beam mode failed");
  await page.evaluate(()=>__buildkitVfx.setKind("trail"));
  await new Promise(r=>setTimeout(r,180));
  await page.click("#export");
  await page.waitForFunction(()=>document.querySelector("#status").textContent.includes("Export prepared"));
  await page.evaluate(()=>__buildkitVfx.setCurve("size-curve",{bad:true}));
  if(await page.evaluate(()=>__buildkitVfx.isFormValid()))throw Error("invalid JSON accepted");
  const beforeSave=requests.length;
  await page.click("#save");
  await new Promise(r=>setTimeout(r,100));
  if(requests.length!==beforeSave)throw Error("invalid JSON was saved");
  await page.evaluate(()=>__buildkitVfx.setCurve("size-curve",[{time:0,value:.1},{time:1,value:.2}]));
  if(!(await page.evaluate(()=>__buildkitVfx.isFormValid())))throw Error("valid JSON was not restored");
  for(const keys of [[{time:0,value:1}],[{time:0,value:1},{time:0,value:2},{time:1,value:0}],[{time:.1,value:1},{time:1,value:0}]]) {
    await page.evaluate(keys=>__buildkitVfx.setCurve("size-curve",keys),keys);
    if(await page.evaluate(()=>__buildkitVfx.isFormValid()))throw Error("invalid curve contract accepted");
  }
  await page.evaluate(()=>__buildkitVfx.setCurve("size-curve",Array.from({length:32},(_,i)=>({time:i/31,value:1}))));
  if(!(await page.evaluate(()=>__buildkitVfx.isFormValid())))throw Error("server-valid 32-key curve rejected");
  await page.click("#export");
  await page.screenshot({path:path.join(outputDir,"vfx-final-desktop.png")});
  const narrow=await browser.newPage(); narrow.on("pageerror",e=>errors.push(String(e)));
  await narrow.setViewport({width:390,height:700});
  await narrow.goto(`http://127.0.0.1:${port}/vfx.html`,{waitUntil:"domcontentloaded",timeout:30000});
  await narrow.waitForFunction(()=>Boolean(globalThis.__buildkitVfx));
  const fields=await narrow.$$eval('#life-min,#life-max,#speed-min,#speed-max', inputs=>inputs.map(input=>{const r=input.getBoundingClientRect(),p=input.closest('.panel-body').getBoundingClientRect();return r.width>=50&&r.left>=p.left&&r.right<=p.right}));
  if(fields.some(value=>!value))throw Error('VFX paired inputs are clipped or too narrow');
  await narrow.click('#emitter-panel .panel-close');
  await narrow.$eval('#panel-menu-list',node=>{node.closest('details').open=true});
  await narrow.click('#panel-menu-list input[data-panel="emitter-panel"]');
  if(await narrow.$eval('#emitter-panel',node=>node.hidden))throw Error('VFX effect panel did not reopen');
  const layout=await narrow.evaluate(()=>{const b=e=>{const r=e.getBoundingClientRect();return{left:r.left,top:r.top,right:r.right,bottom:r.bottom,width:r.width,height:r.height}},v=b(document.querySelector("#viewport")),panels=[...document.querySelectorAll(".workbench-panel")].map(b);return{v,panels,scrollWidth:document.body.scrollWidth,scrollHeight:document.body.scrollHeight}});
  if(layout.v.width<40||layout.v.right>390||layout.scrollWidth>390||layout.panels.some(p=>p.left<0||p.right>390))throw Error(`narrow layout failed: ${JSON.stringify(layout)}`);
  await narrow.screenshot({path:path.join(outputDir,"vfx-narrow.png")});
  await narrow.close();
  if(errors.length)throw Error(`browser errors: ${errors.join("; ")}`);
  console.log(JSON.stringify({initial,moving,stopped,beam,requests:requests.map(r=>r.path),layout,screenshots:["vfx-initial-desktop.png","vfx-final-desktop.png","vfx-narrow.png"]}));
}finally{await browser.close();server.close();}
