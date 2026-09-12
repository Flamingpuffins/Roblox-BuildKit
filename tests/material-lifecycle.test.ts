import { readFileSync } from "node:fs";
import { expect, it, vi } from "vitest";
import * as THREE from 'three';
// @ts-ignore browser module
import { textureOwner } from '../viewer/material-textures.js';

it("drops removed Director prop failures and disposes late removed textures without touching active props", async () => {
  const source = readFileSync(new URL("../viewer/director.js", import.meta.url), "utf8");
  const body = source.slice(source.indexOf("function prunePropTextures("), source.indexOf("function drawProp("));
  const active = { dispose: vi.fn() }, removed = { dispose: vi.fn() };
  let resolve: (value: unknown) => void;
  const propTextures = new Map([
    ["active", Promise.resolve(active)],
    ["removed", new Promise(done => { resolve = done; })],
    ["failed", Promise.reject(new Error("asset unavailable"))],
  ]);
  const prune = new Function("propTextures", `${body}; return prunePropTextures;`)(propTextures);
  prune(new Set(["active"]));
  resolve!(removed);
  await Promise.resolve();
  expect([...propTextures.keys()]).toEqual(["active"]);
  expect(removed.dispose).toHaveBeenCalledTimes(1);
  expect(active.dispose).not.toHaveBeenCalled();
  await expect(Promise.all(propTextures.values())).resolves.toEqual([active]);
  prune();
  await Promise.resolve();
  expect(active.dispose).toHaveBeenCalledTimes(1);
});

it("bounds base texture caching, releases evictions, and retries failed loads", async () => {
  const source = readFileSync(new URL("../viewer/material-textures.js", import.meta.url), "utf8");
  const body = source.slice(source.indexOf("const textureCache="), source.indexOf("export async function materialTexturesReady(")).replaceAll('export ','');
  const textures: any[] = [];
  let fail = false;
  const textureLoader = { loadAsync: vi.fn(async (_url) => {
    if (fail) throw Error('unavailable');
    const texture = { dispose: vi.fn() };
    textures.push(texture);
    return texture;
  }) };
  const {load,textureCache} = new Function("THREE", `${body}; return {load:loadAssetTexture,textureCache};`)({TextureLoader:class {constructor(){return textureLoader;}}});
  for (let id = 1; id <= 128; id++) await load(id);
  await load(1); // A recently used image survives the next eviction.
  await load(129);
  await Promise.resolve(); // completed consumers get a turn to pin before trimming
  expect(textureCache.size).toBe(128);
  expect(textures[0].dispose).not.toHaveBeenCalled();
  expect(textures[1].dispose).toHaveBeenCalledTimes(1);
  fail = true;
  expect(await load(130)).toBeNull();
  expect(textureCache.has(130)).toBe(false);
  fail = false;
  expect(await load(130)).not.toBeNull();
  const count = textureLoader.loadAsync.mock.calls.length;
  expect(await load(Infinity)).toBeNull();
  expect(await load(0)).toBeNull();
  expect(textureLoader.loadAsync).toHaveBeenCalledTimes(count);
});

it("disposes owned texture clones once and refuses late asynchronous clones", () => {
  let disposeMaterial: () => void;
  const base = new THREE.Texture();
  const disposeBase=vi.spyOn(base,'dispose'),cloneBase=vi.spyOn(base,'clone');
  const clone = textureOwner({ addEventListener: (_event: string, handler: () => void) => { disposeMaterial = handler; } });
  const first = clone(base), second = clone(base);
  const disposeFirst=vi.spyOn(first,'dispose'),disposeSecond=vi.spyOn(second,'dispose');
  disposeMaterial!();
  disposeMaterial!();
  expect(disposeFirst).toHaveBeenCalledTimes(1);
  expect(disposeSecond).toHaveBeenCalledTimes(1);
  expect(disposeBase).not.toHaveBeenCalled();
  expect(clone(base)).toBeNull();
  expect(cloneBase).toHaveBeenCalledTimes(2);
  base.dispose();
});
