import { describe, it, expect, vi } from "vitest";
import { mkdtemp, rm, mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { loadPreviewImage, readRobloxContent } from "../src/react-assets.js";

const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==','base64');
describe('React preview assets',()=>{
 it('falls back after authentication failure, coalesces requests, and caches thumbnail bytes',async()=>{
  const cacheDir=await mkdtemp(path.join(os.tmpdir(),'react-assets-'));
  try{
   const original=vi.fn().mockRejectedValue(Error('HTTP 401'));
   const fetcher=vi.fn(async(input: any)=>String(input).includes('thumbnails.roblox.com')?new Response(JSON.stringify({data:[{targetId:123,state:'Completed',imageUrl:'https://tr.rbxcdn.com/test.png'}]})):new Response(png,{headers:{'content-type':'image/png'}})) as any;
   const [a,b]=await Promise.all([loadPreviewImage('123',{cacheDir,original,fetcher}),loadPreviewImage('123',{cacheDir,original,fetcher})]);
   expect(a.source).toBe('thumbnail');expect(a.bytes.equals(png)).toBe(true);expect(b.bytes.equals(png)).toBe(true);expect(original).toHaveBeenCalledTimes(1);expect(fetcher).toHaveBeenCalledTimes(2);
   await loadPreviewImage('123',{cacheDir,original,fetcher});expect(fetcher).toHaveBeenCalledTimes(2);
  }finally{await rm(cacheDir,{recursive:true,force:true});}
 });
 it('reports moderation and refuses foreign CDN destinations',async()=>{
  const cacheDir=await mkdtemp(path.join(os.tmpdir(),'react-assets-'));
  try{
   const original=vi.fn().mockRejectedValue(Error('HTTP 401'));
   const fetcher=vi.fn().mockResolvedValue(new Response(JSON.stringify({data:[{targetId:123,state:'Blocked'}]}))) as any;
   await expect(loadPreviewImage('123',{cacheDir,original,fetcher})).rejects.toThrow('thumbnail Blocked');
   const foreign=vi.fn().mockResolvedValue(new Response(JSON.stringify({data:[{targetId:124,state:'Completed',imageUrl:'https://evil.example/image.png'}]}))) as any;
   await expect(loadPreviewImage('124',{cacheDir,original,fetcher:foreign})).rejects.toThrow('Invalid Roblox');expect(foreign).toHaveBeenCalledTimes(1);
  }finally{await rm(cacheDir,{recursive:true,force:true});}
 });
 it('rejects arbitrary built-in file paths',async()=>{await expect(readRobloxContent('../config.json')).rejects.toThrow('Unknown');await expect(readRobloxContent('__proto__')).rejects.toThrow('Unknown');});
 it('reads installed Studio DDS files, ignores Player-only versions, and never fetches missing content',async()=>{
  const root=await mkdtemp(path.join(os.tmpdir(),'studio-content-'));
  const fetcher=vi.fn(()=>{throw Error('Network must not be used');});
  vi.stubGlobal('fetch',fetcher);vi.stubEnv('LOCALAPPDATA',root);vi.stubEnv('BUILDKIT_ROBLOX_CONTENT_DIR',path.join(root,'absent'));
  try{
   const versions=path.join(root,'Roblox','Versions'),studio=path.join(versions,'version-studio'),player=path.join(versions,'version-player');
   for(const dir of [studio,player])await mkdir(path.join(dir,'PlatformContent','pc','textures','plastic'),{recursive:true});
   await writeFile(path.join(studio,'RobloxStudioBeta.exe'),'fixture');
   const relative=path.join('PlatformContent','pc','textures','plastic','diffuse.dds');
   await writeFile(path.join(studio,relative),'DDS studio');await writeFile(path.join(player,relative),'DDS player');
   if(process.platform==='win32')expect((await readRobloxContent('PlasticColor')).bytes.toString()).toBe('DDS studio');
   await expect(readRobloxContent('PlasticNormal')).rejects.toThrow('not installed');
   expect(fetcher).not.toHaveBeenCalled();
  }finally{vi.unstubAllGlobals();vi.unstubAllEnvs();await rm(root,{recursive:true,force:true});}
 });
});

it('bounds original streams without Content-Length and refuses foreign redirects',async()=>{
 const cacheDir=await mkdtemp(path.join(os.tmpdir(),'react-original-'));
 try{
  let cancelled=false;const oversized=new Response(new ReadableStream({start(c){c.enqueue(new Uint8Array(8*1024*1024+1));},cancel(){cancelled=true;}}));
  const fetcher=vi.fn(async(input:any)=>String(input).includes('assetdelivery')?oversized:new Response(JSON.stringify({data:[{targetId:987,state:'Blocked'}]}))) as any;
  await expect(loadPreviewImage('987',{cacheDir,fetcher})).rejects.toThrow('8 MiB');expect(cancelled).toBe(true);
  const redirects=vi.fn(async(input:any)=>String(input).includes('assetdelivery')?new Response(null,{status:302,headers:{location:'https://evil.example/image'}}):new Response(JSON.stringify({data:[{targetId:988,state:'Blocked'}]}))) as any;
  await expect(loadPreviewImage('988',{cacheDir,fetcher:redirects})).rejects.toThrow('Invalid Roblox original');expect(redirects.mock.calls.some((c:any)=>String(c[0]).includes('evil.example'))).toBe(false);
 }finally{await rm(cacheDir,{recursive:true,force:true});}
});
it('limits thumbnail redirect chains',async()=>{
 const cacheDir=await mkdtemp(path.join(os.tmpdir(),'react-redirects-'));
 try{const original=vi.fn().mockRejectedValue(Error('401'));const fetcher=vi.fn(async(input:any)=>String(input).includes('thumbnails.roblox.com')?new Response(JSON.stringify({data:[{targetId:989,state:'Completed',imageUrl:'https://tr.rbxcdn.com/start'}]})):new Response(null,{status:302,headers:{location:'https://tr.rbxcdn.com/again'}})) as any;
 await expect(loadPreviewImage('989',{cacheDir,original,fetcher})).rejects.toThrow('HTTP 302');expect(fetcher).toHaveBeenCalledTimes(5);
 }finally{await rm(cacheDir,{recursive:true,force:true});}
});
