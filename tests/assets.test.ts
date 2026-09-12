import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { assetDeliveryUrl, loadAsset, parseAssetId } from "../src/assets.js";

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

function response(body: string, type = "image/png", status = 200) {
  const bytes = Buffer.from(body);
  return { ok: status >= 200 && status < 300, status, headers: { get: (name: string) => name === "content-length" ? String(bytes.length) : name === "content-type" ? type : null }, arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) };
}

describe("asset proxy core", () => {
  it("parses Roblox ids and rejects invalid values", () => {
    expect(parseAssetId("rbxassetid://123")).toBe(123);
    expect(parseAssetId("rbxasset://456")).toBe(456);
    expect(parseAssetId("https://www.roblox.com/asset/?id=987")).toBe(987);
    expect(parseAssetId(" 789 ")).toBe(789);
    expect(parseAssetId("0")).toBeNull();
    expect(parseAssetId("abc")).toBeNull();
    expect(parseAssetId("9".repeat(400))).toBeNull();
    expect(parseAssetId(Number.MAX_SAFE_INTEGER + 1)).toBeNull();
    expect(assetDeliveryUrl(42)).toContain("?id=42");
  });

  it("fetches, caches, and preserves content type", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "buildkit-assets-"));
    dirs.push(dir);
    let calls = 0;
    const fetcher = async (url: string) => {
      calls++;
      expect(url).toBe(assetDeliveryUrl(42));
      return response("hello", "image/webp; charset=utf-8");
    };
    const first = await loadAsset("rbxassetid://42", { cacheDir: dir, fetcher });
    const second = await loadAsset(42, { cacheDir: dir, fetcher });
    expect(first).toMatchObject({ id: 42, contentType: "image/webp", fromCache: false });
    expect(second).toMatchObject({ id: 42, contentType: "image/webp", fromCache: true });
    expect(second.bytes.toString()).toBe("hello");
    expect(calls).toBe(1);
    expect(await readFile(path.join(dir, "42.bin"), "utf8")).toBe("hello");
  });

  it("rejects failed and oversized responses", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "buildkit-assets-"));
    dirs.push(dir);
    await expect(loadAsset(1, { cacheDir: dir, fetcher: async () => response("no", "text/plain", 404) })).rejects.toThrow(/HTTP 404/);
    await expect(loadAsset(2, { cacheDir: dir, maxBytes: 2, fetcher: async () => response("long") })).rejects.toThrow(/exceeds/);
    await expect(loadAsset("bad", { cacheDir: dir })).rejects.toThrow(/asset id/);
  });
  it("stops an oversized stream without buffering the complete response", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "buildkit-assets-"));
    dirs.push(dir);
    let canceled = false;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) { controller.enqueue(new Uint8Array(4)); },
      cancel() { canceled = true; },
    });
    await expect(loadAsset(3, { cacheDir: dir, maxBytes: 5, fetcher: async () => new Response(body) })).rejects.toThrow(/exceeds/);
    expect(canceled).toBe(true);
  });
});
