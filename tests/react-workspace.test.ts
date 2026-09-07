import { describe, it, expect, vi } from "vitest";
import { mkdtemp, mkdir, writeFile, rm, symlink } from "node:fs/promises";
import puppeteer from "puppeteer";
import os from "node:os";
import path from "node:path";
import { modulePath, readReactBundle, ReactWorkspace } from "../src/react-workspace.js";

describe("React workspace", () => {
  it("maps service modules, init modules and story suffixes without executable entry scripts", () => {
    expect(modulePath("Synced/StarterPlayerScripts/UIKit/Stories/Codes.story.luau")).toBe("StarterPlayerScripts/UIKit/Stories/Codes.story");
    expect(modulePath("Synced/ReplicatedStorage/Packages/Thing/init.luau")).toBe("ReplicatedStorage/Packages/Thing");
    expect(modulePath("Synced/StarterPlayerScripts/Main.legacy.luau")).toBeNull();
    expect(modulePath("Synced/StarterPlayerScripts/Main.client.luau")).toBeNull();
    expect(modulePath("Synced/ServerScriptService/Service.server.luau")).toBeNull();
  });
  it("detects edits and rejects stale control writes without changing the source", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "buildkit-react-test-"));
    try {
      await mkdir(path.join(root, "StarterPlayerScripts"));
      const file = path.join(root, "StarterPlayerScripts", "Demo.story.luau");
      await writeFile(file,"return {story=function() end}");
      const before = await readReactBundle(root);
      const service = new ReactWorkspace("http://127.0.0.1:1/react.html");
      const selected = await service.action({action:"select",root});
      expect(selected.story).toBe("StarterPlayerScripts/Demo.story");
      await writeFile(file,"return {story=function() return nil end}");
      expect((await readReactBundle(root)).revision).not.toBe(before.revision);
      await expect(service.action({action:"select",controls:{count:3},expectedRevision:selected.revision})).rejects.toThrow("revision changed");
      expect((await service.state()).controls).toEqual({});
      await expect(service.action({action:"select",story:"../outside"})).rejects.toThrow("existing .story");
    } finally { await rm(root,{recursive:true,force:true}); }
  });
});

it("excludes directory links and rejects duplicate IDs and module byte limits",async()=>{
 const root=await mkdtemp(path.join(os.tmpdir(),'react-boundary-'));const outside=await mkdtemp(path.join(os.tmpdir(),'react-outside-'));
 try{
  await mkdir(path.join(root,'ReplicatedStorage'));await writeFile(path.join(outside,'Hidden.luau'),'return 1');
  await symlink(outside,path.join(root,'ReplicatedStorage','Escape'),process.platform==='win32'?'junction':'dir');
  expect(Object.keys((await readReactBundle(root)).modules)).toEqual([]);
  await writeFile(path.join(root,'ReplicatedStorage','Same.lua'),'return 1');await writeFile(path.join(root,'ReplicatedStorage','Same.luau'),'return 2');
  await expect(readReactBundle(root)).rejects.toThrow('Duplicate');await rm(path.join(root,'ReplicatedStorage','Same.lua'));
  await writeFile(path.join(root,'ReplicatedStorage','Same.luau'),'x'.repeat(512*1024+1));await expect(readReactBundle(root)).rejects.toThrow('Module too large');
 }finally{await rm(root,{recursive:true,force:true});await rm(outside,{recursive:true,force:true});}
});
it("bounds aggregate workspace bytes and queued operations",async()=>{
 const root=await mkdtemp(path.join(os.tmpdir(),'react-budget-'));
 try{await mkdir(path.join(root,'ReplicatedStorage'));for(let i=0;i<17;i++)await writeFile(path.join(root,'ReplicatedStorage',i+'.luau'),'x'.repeat(512*1024));await expect(readReactBundle(root)).rejects.toThrow('8 MiB');
 const service=new ReactWorkspace('http://localhost:1');const operations=Array.from({length:8},()=>service.action({action:'state'}));await expect(service.action({action:'state'})).rejects.toThrow('queue is full');await Promise.all(operations);
 }finally{await rm(root,{recursive:true,force:true});}
});
it("rejects a source edit made during screenshot capture",async()=>{
 const root=await mkdtemp(path.join(os.tmpdir(),'react-stale-capture-'));let spy;
 try{await mkdir(path.join(root,'StarterPlayerScripts'));const file=path.join(root,'StarterPlayerScripts','Demo.story.luau');await writeFile(file,'return {}');const service=new ReactWorkspace('http://localhost:1/react.html');const state=await service.action({action:'select',root});
 const close=vi.fn();spy=vi.spyOn(puppeteer,'launch').mockResolvedValue({newPage:async()=>({setViewport:async()=>{},goto:async()=>{},waitForFunction:async()=>{},evaluate:async()=>({revision:state.revision}),screenshot:async()=>{await writeFile(file,'return {changed=true}');return Buffer.from('png');}}),close} as any);
 await expect(service.action({action:'render'})).rejects.toThrow('stale');expect(close).toHaveBeenCalled();
 }finally{spy?.mockRestore();await rm(root,{recursive:true,force:true});}
});
