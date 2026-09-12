import { mkdir, readFile, readdir, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { loadAsset, parseAssetId } from "./assets.js";
import { writeAtomicFile } from "./atomic-file.js";

type PreviewImage = { bytes: Buffer; contentType: string; source: "original" | "thumbnail" };
type Options = { cacheDir: string; fetcher?: typeof fetch; original?: typeof loadAsset };
const inFlight = new Map<string, Promise<PreviewImage>>();
let activeDownloads=0;
const downloadQueue: Array<()=>void>=[];
async function acquireDownload(){if(activeDownloads>=6)await new Promise<void>(resolve=>downloadQueue.push(resolve));else activeDownloads++;}
function releaseDownload(){const next=downloadQueue.shift();if(next)next();else activeDownloads--;}
const MAX_IMAGE_BYTES = 8 * 1024 * 1024;

function imageType(bytes: Buffer): string | null {
  if (bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]))) return "image/png";
  if (bytes[0]===255 && bytes[1]===216 && bytes[2]===255) return "image/jpeg";
  if (bytes.toString("ascii",0,4)==="RIFF" && bytes.toString("ascii",8,12)==="WEBP") return "image/webp";
  if (["GIF87a","GIF89a"].includes(bytes.toString("ascii",0,6))) return "image/gif";
  return null;
}
async function bounded(response: Response) {
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  if (Number(response.headers.get("content-length")) > MAX_IMAGE_BYTES) throw new Error("Image exceeds 8 MiB");
  const reader=response.body?.getReader();
  if (!reader) throw new Error("Empty image response");
  const chunks: Uint8Array[]=[]; let size=0;
  try { for (;;) { const {done,value}=await reader.read(); if(done)break; size+=value.byteLength; if(size>MAX_IMAGE_BYTES)throw new Error("Image exceeds 8 MiB"); chunks.push(value); } }
  finally { await reader.cancel().catch(()=>{}); }
  return Buffer.concat(chunks);
}
function allowedCdn(raw: string) {
  const url=new URL(raw);
  if(url.protocol!=="https:" || !url.hostname.endsWith(".rbxcdn.com") || url.username || url.password || url.port) throw new Error("Invalid Roblox thumbnail CDN URL");
  return url.href;
}

export function loadPreviewImage(value: string, options: Options): Promise<PreviewImage> {
  const id=parseAssetId(value);
  if(id===null)return Promise.reject(new Error("Invalid image id"));
  const key=path.join(options.cacheDir,String(id));
  const current=inFlight.get(key);if(current)return current;
  if(inFlight.size>=256)return Promise.reject(new Error("Preview image queue is full; retry later"));
  const pending=(async (): Promise<PreviewImage> => {
    await acquireDownload();
    try {
    const file=key+".png";
    try { if(Date.now()-(await stat(file)).mtimeMs<24*60*60*1000) {const bytes=await readFile(file);const type=imageType(bytes);if(type&&bytes.length<=MAX_IMAGE_BYTES)return {bytes,contentType:type,source:"thumbnail"};} } catch { /* no preview cache */ }
    const fetcher=options.fetcher??fetch;
    let originalFailure="";
    try {
      const original=await (options.original??loadAsset)(id,{cacheDir:path.join(options.cacheDir,"original"),maxBytes:MAX_IMAGE_BYTES,fetcher:async raw=>{
        let url=new URL(raw);
        for(let hop=0;hop<=4;hop++){
          if(url.protocol!=="https:"||url.username||url.password||url.port||!(url.hostname==="assetdelivery.roblox.com"||url.hostname.endsWith(".rbxcdn.com")))throw new Error("Invalid Roblox original image URL");
          const response=await fetcher(url.href,{signal:AbortSignal.timeout(6000),redirect:"manual"});
          if(response.status>=300&&response.status<400){const location=response.headers.get("location");await response.body?.cancel();if(!location||hop===4)throw new Error("Original image redirect limit");url=new URL(location,url);continue;}
          const bytes=await bounded(response);
          return {ok:true,status:response.status,headers:response.headers,arrayBuffer:async()=>bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.byteLength) as ArrayBuffer};
        }
        throw new Error("Original image redirect limit");
      }});
      const type=imageType(original.bytes);
      if(type)return {bytes:original.bytes,contentType:type,source:"original"};
      originalFailure="Asset response was not a browser image";
    } catch(error) { originalFailure=error instanceof Error?error.message:String(error); }
    const response=await fetcher(`https://thumbnails.roblox.com/v1/assets?assetIds=${id}&size=420x420&format=Png&isCircular=false`,{signal:AbortSignal.timeout(6000),redirect:"error"});
    if(!response.ok)throw new Error(`${originalFailure}; thumbnail HTTP ${response.status}`);
    const payload=JSON.parse((await bounded(response)).toString("utf8"));
    const item=payload.data?.find((entry: any)=>entry.targetId===id);
    if(item?.state!=="Completed" || typeof item.imageUrl!=="string")throw new Error(`${originalFailure}; thumbnail ${item?.state??"missing"}`);
    let url=allowedCdn(item.imageUrl), imageResponse: Response | undefined;
    for(let redirects=0;redirects<4;redirects++) {
      imageResponse=await fetcher(url,{signal:AbortSignal.timeout(6000),redirect:"manual"});
      if(imageResponse.status<300||imageResponse.status>=400)break;
      await imageResponse.body?.cancel();
      const location=imageResponse.headers.get("location");if(!location)throw new Error("Thumbnail redirect has no location");
      url=allowedCdn(new URL(location,url).href);
    }
    const bytes=await bounded(imageResponse!);const type=imageType(bytes);
    if(!type)throw new Error("Roblox thumbnail response is not a supported image");
    await mkdir(options.cacheDir,{recursive:true});await writeAtomicFile(file,bytes);
    return {bytes,contentType:type,source:"thumbnail"};
    }finally{releaseDownload();}
  })();
  inFlight.set(key,pending);void pending.finally(()=>inFlight.delete(key)).catch(()=>{});return pending;
}

const localContent: Record<string,{relative:string;contentType:string}> = {
  Moon:{relative:"sky/moon.jpg",contentType:"image/jpeg"},
  Sun:{relative:"sky/sun.jpg",contentType:"image/jpeg"},
  FredokaOne:{relative:"fonts/FredokaOne-Regular.ttf",contentType:"font/ttf"},
  SourceSansPro:{relative:"fonts/SourceSansPro-Regular.ttf",contentType:"font/ttf"},
  GuiImagePlaceholder:{relative:"textures/ui/GuiImagePlaceholder.png",contentType:"image/png"},
  WaterNormal:{relative:"../PlatformContent/pc/textures/water/normal_01.dds",contentType:"image/vnd-ms.dds"},
  PlasticColor:{relative:"../PlatformContent/pc/textures/plastic/diffuse.dds",contentType:"image/vnd-ms.dds"},
  PlasticNormal:{relative:"../PlatformContent/pc/textures/plastic/normal.dds",contentType:"image/vnd-ms.dds"},
};
for (const face of ['rt','lf','up','dn','bk','ft']) localContent[`Sky${face}`] = { relative:`../PlatformContent/pc/textures/sky/sky512_${face}.tex`, contentType:'image/vnd-ms.dds' };
export async function readRobloxContent(name: string) {
  if(!Object.hasOwn(localContent,name))throw new Error("Unknown built-in preview asset");
  const item=localContent[name];
  const roots: string[]=[];
  if(process.env.BUILDKIT_ROBLOX_CONTENT_DIR)roots.push(path.resolve(process.env.BUILDKIT_ROBLOX_CONTENT_DIR));
  if(process.platform==="win32") {
    const versions=path.join(process.env.LOCALAPPDATA||path.join(os.homedir(),"AppData","Local"),"Roblox","Versions");
    try {
      const entries=await readdir(versions,{withFileTypes:true});
      const candidates=await Promise.all(entries.filter(e=>e.isDirectory()&&e.name.startsWith("version-")).slice(0,50).map(async e=>({dir:path.join(versions,e.name),time:(await stat(path.join(versions,e.name))).mtimeMs})));
      for(const candidate of candidates.sort((a,b)=>b.time-a.time)) {
        try { if((await stat(path.join(candidate.dir,"RobloxStudioBeta.exe"))).isFile())roots.push(path.join(candidate.dir,"content")); }
        catch { /* A Player-only installation is not a Studio asset source. */ }
      }
    } catch { /* Roblox is not installed */ }
  }
  for(const root of roots)try {return {bytes:await readFile(path.join(root,item.relative)),contentType:item.contentType};}catch{/* try another installed version */}
  throw new Error(`Built-in Roblox asset ${name} is not installed; set BUILDKIT_ROBLOX_CONTENT_DIR to a Roblox content directory`);
}
