import { describe, it, expect, vi } from 'vitest';
import { zstdCompressSync } from 'node:zlib';
import { cacheEnvelope, cachedKtxToDds, textureMetadataHash } from '../src/studio-textures.js';

describe('Studio local textures', () => {
  it('serves validated cache hits while an expired index refresh runs in the background',async()=>{
    const hash='0123456789abcdef0123456789abcdef',url=`https://c2.rbxcdn.com/${hash}`;
    const metadata=Buffer.from(`contentHash\0${hash}\0`),size=Math.ceil(metadata.length/4)*4+4;
    const ktx=Buffer.alloc(104+size+16);Buffer.from('ab4b5458203230bb0d0a1a0a','hex').copy(ktx);
    for(const [at,value]of [[12,137],[16,1],[20,4],[24,4],[36,1],[40,1],[56,104],[60,size]])ktx.writeUInt32LE(value,at);
    ktx.writeUInt32LE(metadata.length,104);metadata.copy(ktx,108);
    ktx.writeBigUInt64LE(BigInt(104+size),80);ktx.writeBigUInt64LE(16n,88);ktx.writeBigUInt64LE(16n,96);
    const bytes=Buffer.alloc(37+url.length+ktx.length);bytes.write('RBXH');bytes.writeUInt32LE(2,4);bytes.writeUInt32LE(url.length,8);bytes.write(url,12);bytes.writeUInt32LE(200,13+url.length);bytes.writeUInt32LE(ktx.length,25+url.length);ktx.copy(bytes,37+url.length);
    const handle={read:async(head:Buffer)=>{bytes.copy(head);return{bytesRead:bytes.length};},close:async()=>{}};
    const open=vi.fn(async()=>handle),read=vi.fn(async()=>bytes);
    vi.doMock('node:fs/promises',()=>({open,readFile:read,stat:async()=>({size:bytes.length}),readdir:async(file:string)=>file.endsWith('rbx-storage')?['ab']:[hash]}));
    vi.doMock('node:sqlite',()=>({DatabaseSync:class{constructor(){throw Error('no test database');}}}));
    vi.stubGlobal('fetch',async()=>new Response(JSON.stringify({locations:[{location:url}]}),{headers:{'content-type':'application/json'}}));
    let now=100000,finish:()=>void=()=>{};
    vi.spyOn(Date,'now').mockImplementation(()=>now);vi.resetModules();
    try{
      const {readStudioTexture}=await import('../src/studio-textures.js');
      expect((await readStudioTexture(123,0)).width).toBe(4);
      now+=61000;open.mockImplementationOnce(()=>new Promise(resolve=>{finish=()=>resolve(handle);}));
      const hit=readStudioTexture(123,0);
      await new Promise(resolve=>setImmediate(resolve));
      expect(read).toHaveBeenCalledTimes(2); // A blocked refresh must not block this hit.
      finish();expect((await hit).width).toBe(4);
    }finally{finish();vi.doUnmock('node:fs/promises');vi.doUnmock('node:sqlite');vi.unstubAllGlobals();vi.restoreAllMocks();vi.resetModules();}
  });
  it('unwraps RBXH and preserves native BC3 blocks while rejecting corrupt bounds', () => {
    const block=Buffer.alloc(16,123), packed=zstdCompressSync(block), ktx=Buffer.alloc(104+packed.length);
    Buffer.from('ab4b5458203230bb0d0a1a0a','hex').copy(ktx);
    for(const [at,value] of [[12,137],[16,1],[20,4],[24,4],[36,1],[40,1],[44,2],[56,104]])ktx.writeUInt32LE(value,at);
    ktx.writeBigUInt64LE(104n,80);ktx.writeBigUInt64LE(BigInt(packed.length),88);ktx.writeBigUInt64LE(16n,96);packed.copy(ktx,104);
    const envelope=Buffer.alloc(37+ktx.length);envelope.write('RBXH');envelope.writeUInt32LE(2,4);envelope.writeUInt32LE(200,13);envelope.writeUInt32LE(ktx.length,25);ktx.copy(envelope,37);
    const result=cachedKtxToDds(cacheEnvelope(envelope).body);
    expect(result.bytes.toString('ascii',84,88)).toBe('DXT5');expect(result.bytes.subarray(128)).toEqual(block);
    expect(()=>cacheEnvelope(envelope.subarray(0,-1))).toThrow('Incomplete');
    ktx.writeBigUInt64LE(999999n,80);expect(()=>cachedKtxToDds(ktx)).toThrow('range');
    ktx.writeUInt32LE(8192,20);expect(()=>cachedKtxToDds(ktx)).toThrow('layout');
  });
  it('requests only bounded JSON metadata and never follows its CDN location', async () => {
    const calls:string[]=[];
    const fetcher=(async (url: string, options: RequestInit) => {
      calls.push(url);expect(options.redirect).toBe('error');
      const parsed=new URL(url);expect(parsed.hostname).toBe('assetdelivery.roblox.com');
      const repr=JSON.parse(Buffer.from(parsed.searchParams.get('contentRepresentationPriorityList')!,'base64').toString());
      expect(repr[0].fidelity).toBe('IEA=');
      return new Response(JSON.stringify({locations:[{location:'https://c2.rbxcdn.com/0123456789abcdef0123456789abcdef?secret=not-forwarded'}]}),{headers:{'content-type':'application/json'}});
    }) as typeof fetch;
    expect(await textureMetadataHash(9920552044,1,fetcher)).toBe('0123456789abcdef0123456789abcdef');expect(calls).toHaveLength(1);
    await expect(textureMetadataHash(0,1,fetcher)).rejects.toThrow('Invalid');expect(calls).toHaveLength(1);
    await expect(textureMetadataHash(1,0,(async()=>new Response('image',{headers:{'content-type':'image/png'}})) as typeof fetch)).rejects.toThrow('unavailable');
    await expect(textureMetadataHash(1,0,(async()=>new Response(JSON.stringify({locations:[{location:'http://localhost/private'}]}),{headers:{'content-type':'application/json'}})) as typeof fetch)).rejects.toThrow('Invalid');
  });
});
