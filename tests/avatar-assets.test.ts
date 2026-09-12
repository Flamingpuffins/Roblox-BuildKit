import { expect, it } from "vitest";
import { AvatarAssets } from "../src/avatar-assets.js";

it("uses only existing local assets for Mirror and never starts a download on a miss", async () => {
  let downloads = 0;
  const assets = new AvatarAssets((async () => { downloads++; return new Response('cached rig'); }) as typeof fetch);
  const url = 'https://assetdelivery.roblox.com/v2/asset?id=1';
  await expect(assets.get(url, '', true)).rejects.toThrow('not cached locally');
  expect(downloads).toBe(0);
  await assets.get(url);
  expect((await assets.get(url, '', true)).bytes.toString()).toBe('cached rig');
  expect(downloads).toBe(1);
  assets.setCookie('changed');
  await expect(assets.get(url, '', true)).rejects.toThrow('not cached locally');
  expect(downloads).toBe(1);
});

it("never shares or caches a pending asset across identity changes", async () => {
  const requests: { cookie: string | undefined; resolve: (response: Response) => void }[] = [];
  const assets = new AvatarAssets((async (_url, init) => new Promise<Response>(resolve => {
    requests.push({ cookie: (init?.headers as Record<string, string>)?.cookie, resolve });
  })) as typeof fetch);
  const url = "https://assetdelivery.roblox.com/v2/asset?id=1";
  assets.setCookie("old");
  const old = assets.get(url).catch(error => error);
  assets.setCookie("new");
  const current = assets.get(url);
  expect(requests.map(request => request.cookie)).toEqual([".ROBLOSECURITY=old", ".ROBLOSECURITY=new"]);
  requests[1].resolve(new Response("current"));
  expect((await current).bytes.toString()).toBe("current");
  requests[0].resolve(new Response("private-old"));
  expect(await old).toBeInstanceOf(Error);
  expect((await assets.get(url)).bytes.toString()).toBe("current");
  expect(requests).toHaveLength(2);
});
