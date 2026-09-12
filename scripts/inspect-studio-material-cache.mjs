// Read-only discovery. Never fetches, exports, or modifies Roblox cache entries.
import {readdir,open,readFile} from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {zstdDecompressSync,gunzipSync} from 'node:zlib';

const root=path.join(process.env.LOCALAPPDATA||path.join(os.homedir(),'AppData','Local'),'Roblox','rbx-storage');
const files=[];
for(const d of await readdir(root,{withFileTypes:true}))if(d.isDirectory()&&/^[a-f0-9]{2}$/.test(d.name))
  for(const f of await readdir(path.join(root,d.name)))if(/^[a-f0-9]{32}$/.test(f))files.push(path.join(root,d.name,f));
const counts={files:files.length,read:0,json:0,zstd:0,gzip:0,errors:0,matches:0};
let next=0;
await Promise.all(Array.from({length:4},async()=>{
  for(;;){
    const file=files[next++];if(!file)return;
    let handle;
    try{
      handle=await open(file,'r');const head=Buffer.alloc(8192),{bytesRead}=await handle.read(head,0,head.length,0);
      counts.read++;
      let start=0;
      if(head.toString('ascii',0,4)==='RBXH'){
        const len=head.readUInt32LE(8);if(37+len>bytesRead)continue;
        if(head.readUInt32LE(13+len)!==200)continue;
        start=37+len+head.readUInt32LE(17+len);
      }
      const prefix=start<bytesRead?head.subarray(start,bytesRead):Buffer.alloc(0);
      const zstd=prefix.length>=4&&prefix.readUInt32LE(0)===0xfd2fb528,gzip=prefix[0]===31&&prefix[1]===139;
      if(zstd)counts.zstd++;if(gzip)counts.gzip++;
      if(!zstd&&!gzip&&!/^\s*[\[{]/.test(prefix.toString('utf8',0,32)))continue;
      if((await handle.stat()).size>8*1024*1024)continue;
      let data=(await readFile(file)).subarray(start);
      if(zstd)data=zstdDecompressSync(data,{maxOutputLength:16*1024*1024});
      if(gzip)data=gunzipSync(data,{maxOutputLength:16*1024*1024});
      const text=data.toString('utf8');if(!/^\s*[\[{]/.test(text))continue;
      counts.json++;
      if(!/texturePackTable|texture_top|"[Gg]rass"|"[Ff]abric"/.test(text))continue;
      const value=JSON.parse(text);counts.matches++;
      console.log(JSON.stringify({file,bytes:data.length,keys:Object.keys(value).slice(0,30)}));
    }catch{counts.errors++;}finally{await handle?.close();}
  }
}));
console.log(JSON.stringify(counts));
