// Isolated real-worker UI check. Never uses the user's project or uploads assets.
import http from 'node:http';
import {readFile,mkdtemp,mkdir,rm} from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import assert from 'node:assert/strict';
import puppeteer from 'puppeteer';
import {MeshStudio,runMeshWorker} from '../dist/mesh-studio.js';
import {emptyMeshDocument} from '../dist/mesh-studio-model.js';
const temp=await mkdtemp(path.join(os.tmpdir(),'bk-mesh-browser-')),viewer=path.resolve('viewer');let service;
const server=http.createServer(async(req,res)=>{try{const url=new URL(req.url,'http://localhost');if(url.pathname==='/mesh-studio/api'){const chunks=[];for await(const chunk of req)chunks.push(chunk);res.setHeader('content-type','application/json');res.end(JSON.stringify(await service.request(JSON.parse(Buffer.concat(chunks).toString()))));return;}const file=path.resolve(viewer,'.'+decodeURIComponent(url.pathname));if(!file.startsWith(viewer+path.sep))throw Error('Invalid path');const bytes=await readFile(file);res.setHeader('content-type',({'.js':'text/javascript','.css':'text/css','.html':'text/html','.png':'image/png'})[path.extname(file)]||'application/octet-stream');res.end(bytes);}catch(e){res.statusCode=400;res.setHeader('content-type','application/json');res.end(JSON.stringify({error:e.message}));}});
let browser;
try{
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));service=new MeshStudio(temp,undefined,undefined,`http://127.0.0.1:${server.address().port}/mesh-studio.html`);browser=await puppeteer.launch({headless:true,args:['--no-sandbox','--enable-unsafe-swiftshader']});const page=await browser.newPage(),errors=[];page.on('pageerror',e=>errors.push(e.message));await page.setViewport({width:1440,height:1000});
  await page.goto(`http://127.0.0.1:${server.address().port}/mesh-studio.html`);await page.waitForFunction(()=>document.getElementById('mesh-status')?.textContent.includes('revision 0'),{timeout:60000});
  await page.click('#add');await page.waitForFunction(()=>document.getElementById('mesh-status').textContent.includes('revision 1'),{timeout:60000});
  assert.equal((await service.request({action:'read'})).document.objects.length,1);
  assert.equal(await page.$eval('#viewport canvas',c=>c.dataset.renderer),'buildkit');
  // The panel layout uses tabs. Exercise actions through their actual handlers.
  await page.$eval('#save',b=>b.click());await page.waitForFunction(()=>document.querySelector('#library .bk-library-card'),{timeout:60000});
  await page.click('#undo');await page.waitForFunction(()=>document.getElementById('mesh-status').textContent.includes('revision 2'),{timeout:60000});assert.equal((await service.request({action:'read'})).document.objects.length,0);
  await page.click('#redo');await page.waitForFunction(()=>document.getElementById('mesh-status').textContent.includes('revision 3'),{timeout:60000});
  await page.$eval('#material-apply',b=>b.click());await page.waitForFunction(()=>document.getElementById('mesh-status').textContent.includes('revision 4'),{timeout:60000});
  const paint=await page.$eval('#paint-canvas',canvas=>{const c=canvas.getContext('2d');c.fillStyle='#e34b31';c.fillRect(0,0,canvas.width,canvas.height);return canvas.toDataURL();});
  let s=await service.request({action:'read'});await service.request({action:'edit',revision:s.revision,operations:[{type:'paint',objectId:s.document.objects[0].id,materialIndex:0,layer:{id:'paint-test',name:'Test color',image:paint}}]});
  await page.reload();await page.waitForFunction(()=>document.getElementById('mesh-status').textContent.includes('revision 5'),{timeout:60000});
  s=await service.request({action:'read'});assert.equal(s.document.objects[0].materials[0].paintLayers.length,1);assert.match(s.document.objects[0].materials[0].maps.color,/^data:image\/png/);
  const glb=await service.request({action:'export',revision:s.revision});assert.ok(glb.data.length>100);
  const imported=await runMeshWorker(emptyMeshDocument(),'import',[],[{name:'painted.glb',data:glb.data}],'painted.glb');
  const source=s.document.objects[0].materials[0].maps.color,target=imported.document.objects[0].materials[0].maps.color;assert.ok(target,JSON.stringify({materials:imported.document.objects[0].materials,warnings:imported.warnings}));
  const colors=await page.evaluate(async images=>{const results=[];for(const src of images){const image=new Image();image.src=src;await image.decode();const c=document.createElement('canvas');c.width=c.height=1;c.getContext('2d').drawImage(image,0,0,1,1);results.push([...c.getContext('2d').getImageData(0,0,1,1).data]);}return results;},[source,target]);
  // Compare the rendered color, not just raw texture pixels: export bakes the
  // original linear-space tint into pixels and must leave a white material tint.
  const linear=v=>v<=.04045?v/12.92:((v+.055)/1.055)**2.4,srgb=v=>v<=.0031308?v*12.92:1.055*v**(1/2.4)-.055;
  const mat=s.document.objects[0].materials[0];
  colors[0].forEach((value,i)=>{const expected=i===3?value*mat.opacity:255*srgb(linear(value/255)*linear(parseInt(mat.color.slice(1+2*i,3+2*i),16)/255));assert.ok(Math.abs(expected-colors[1][i])<=2,JSON.stringify({colors,expected,i}));});
  assert.equal(imported.document.objects[0].materials[0].color,'#ffffff');
  const importedMat=imported.document.objects[0].materials[0];
  assert.ok(importedMat.maps.roughness&&importedMat.maps.metalness,'Packed PBR channels must survive round-trip');
  assert.equal(importedMat.roughness,1);assert.equal(importedMat.metalness,1);
  const captured=await service.request({action:'capture',views:['Perspective','Front']});assert.equal(captured.images.length,2);assert.ok(captured.images.every(i=>i.dataUrl.startsWith('data:image/png;base64,')));
  await mkdir('.buildkit',{recursive:true});await page.screenshot({path:'.buildkit/mesh-studio-check.png'});
  const dimensions=await page.$eval('#viewport canvas',c=>({width:c.clientWidth,height:c.clientHeight}));assert.ok(dimensions.width>300&&dimensions.height>300,JSON.stringify(dimensions));
  await page.setViewport({width:600,height:800});assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
  assert.deepEqual(errors,[]);console.log('PASS: real Blender create, BuildKit renderer, library preview, undo/redo, paint layers, baked GLB export, reload, responsive containment');
}finally{await browser?.close();await new Promise(resolve=>server.close(resolve));await rm(temp,{recursive:true,force:true});}
