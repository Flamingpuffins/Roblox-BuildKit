import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { expect, it } from 'vitest';

it('loads permitted missing assets in Mirror while preserving explicit cache-only mode',async()=>{
  const source=readFileSync(new URL('../viewer/avatar-model.js',import.meta.url),'utf8');
  const body=source.slice(source.indexOf('async function openAssembler('),source.indexOf('export async function parseAvatarModel'));
  for(const offline of [false,true]){
    const requests:string[]=[];
    const frame:any={style:{},setAttribute(){},contentWindow:{__buildkitAvatarExportModel(){},__buildkitAvatarReady:true},remove(){}};
    const context:any={URLSearchParams,location:{search:offline?'?mirror=1&localOnly=1':'?mirror=1'},document:{createElement:()=>frame,body:{append(){}}},performance:{now:()=>0},avatarOutfitQuery:()=>'',fetch:async(url:string)=>{requests.push(url);return{ok:true,json:async()=>({localOnly:true})};}};
    runInNewContext(body,context);await context.openAssembler();
    expect(frame.src.includes('localOnly=1')).toBe(offline);
    expect(requests).toEqual(offline?['./avatar/local-only']:[]);
  }
});

it('bounds serialized avatar bytes, coalesces pending loads, and renders uncached oversized models', async () => {
  const source = readFileSync(new URL('../viewer/avatar-model.js',import.meta.url),'utf8');
  const body = source.slice(source.indexOf('const MODEL_CACHE_BYTES'),source.indexOf('export async function loadLiveAvatar')).replaceAll('export ','');
  const requests: string[] = [];
  let fail = false, disposed = 0;
  const context: any = {
    structuredClone: (value: unknown) => value,
    parseAvatarModel: (value: unknown) => value,
    // Only accounting is under test; avoid allocating 20 MiB of real GLB bytes per stub.
    openAssembler: async (outfit: any) => {
      requests.push(outfit.id);
      if (fail) { fail=false; throw Error('asset unavailable'); }
      return {contentWindow:{__buildkitAvatarExportModel:async()=>({buffer:{byteLength:outfit.bytes},id:outfit.id}),__buildkitAvatarDispose:()=>disposed++},remove(){}};
    },
  };
  runInNewContext(body,context);
  const load=(id: string,bytes=20*1024*1024)=>context.loadAvatarModel({id,bytes});
  await Promise.all([load('a'),load('a')]); expect(requests).toEqual(['a']);
  await load('b'); expect(context.avatarModelCacheStats()).toMatchObject({entries:1,bytes:20*1024*1024,pending:0});
  await load('b'); expect(requests).toEqual(['a','b']);
  await load('a'); expect(requests).toEqual(['a','b','a']);
  expect((await load('large',40*1024*1024)).id).toBe('large');
  expect(context.avatarModelCacheStats().bytes).toBe(20*1024*1024);
  await load('large',40*1024*1024); expect(requests.filter(id=>id==='large')).toHaveLength(2);
  fail=true; await expect(load('retry')).rejects.toThrow('asset unavailable');
  await load('retry'); expect(context.avatarModelCacheStats().pending).toBe(0);
  expect(disposed).toBe(requests.length-1);
});
