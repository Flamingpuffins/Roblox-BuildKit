import { describe, expect, it, vi } from "vitest";
import { pollUiImage, readUiSettings, updateUiSettings, uploadUiImage, validateUiImage, type UiImage } from "../src/ui-images.js";

const key = "test-open-cloud-key";

function png(width = 1, height = 1, size = 24) {
  const data = Buffer.alloc(size);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(data);
  data.writeUInt32BE(13, 8);
  data.write("IHDR", 12, "ascii");
  data.writeUInt32BE(width, 16);
  data.writeUInt32BE(height, 20);
  return data;
}

function image(data = png(), mimeType: UiImage["mimeType"] = "image/png"): UiImage {
  return { id: "icon", name: "Icon.png", mimeType, dataBase64: data.toString("base64") };
}

function bridge(config: Record<string, unknown> = {}) {
  return { getConfig: () => config, persistConfig: vi.fn(async (incoming: Record<string, unknown>) => { Object.assign(config, incoming); return true; }) };
}

describe("UI settings", () => {
  it('shares the existing cookie store without returning credentials and clears only explicitly', async () => {
    const b = bridge({robloSecurity:'private-cookie',openCloudKey:key});
    expect(readUiSettings(b)).toMatchObject({robloSecuritySet:true,openCloudKeySet:true});
    expect(JSON.stringify(readUiSettings(b))).not.toContain('private-cookie');
    await updateUiSettings(b,{autoQA:false});
    expect(b.getConfig().robloSecurity).toBe('private-cookie');
    await updateUiSettings(b,{robloSecurity:''});
    expect(readUiSettings(b)).toMatchObject({robloSecuritySet:false,openCloudKeySet:true});
  });
  it("redacts the key and normalizes legacy plugin creator casing", () => {
    const settings = readUiSettings(bridge({ openCloudKey: key, creatorId: "123", creatorType: "User", autoUploadImages: true }));
    expect(settings).toEqual({ openCloudKeySet: true, robloSecuritySet: false, creatorId: "123", creatorType: "user", autoUploadImages: true, comfyUrl: null, hunyuanUrl: null, bridgeTokenSet: false, autoQA: true });
    expect(JSON.stringify(settings)).not.toContain(key);
  });

  it("preserves an empty key and rejects invalid settings without echoing values", async () => {
    const b = bridge({ openCloudKey: key, creatorId: "123", creatorType: "user" });
    await expect(updateUiSettings(b, { openCloudKey: "", creatorId: "456", creatorType: "group", autoUploadImages: true })).resolves.toMatchObject({ creatorId: "456", creatorType: "group", autoUploadImages: true });
    expect(b.persistConfig).toHaveBeenCalledWith({ creatorId: "456", creatorType: "group", autoUploadImages: true });
    await expect(updateUiSettings(b, { openCloudKey: key, creatorId: "456", creatorType: "User", autoUploadImages: true })).rejects.toThrow();
    await expect(updateUiSettings({ ...b, persistConfig: vi.fn(async () => { throw new Error(key); }) }, { creatorId: "456" })).rejects.toThrow("UI settings could not be saved");
    await expect(updateUiSettings(b, { creatorId: "456", autoUploadImages: true, extra: key })).rejects.toThrow();
  });

  it("round-trips local-gen endpoints, bridge token, and autoQA without echoing secrets", async () => {
    const b = bridge({});
    await expect(updateUiSettings(b, { comfyUrl: "http://127.0.0.1:8188", hunyuanUrl: "", bridgeToken: "s3cret", autoQA: false })).resolves.toMatchObject({ comfyUrl: "http://127.0.0.1:8188", hunyuanUrl: null, bridgeTokenSet: true, autoQA: false });
    expect(b.persistConfig).toHaveBeenCalledWith({ comfyUrl: "http://127.0.0.1:8188", hunyuanUrl: "", bridgeToken: "s3cret", autoQA: false });
    const settings = readUiSettings(b);
    expect(JSON.stringify(settings)).not.toContain("s3cret");
    await expect(updateUiSettings(b, { bridgeToken: 42 })).rejects.toThrow();
    await expect(updateUiSettings(b, { autoQA: "yes" })).rejects.toThrow();
    await expect(updateUiSettings(b, { comfyUrl: "x".repeat(2049) })).rejects.toThrow();
  });

  it("keeps the prior credential when persistence fails", async () => {
    const config = { openCloudKey: key, creatorId: "123", creatorType: "user" };
    const b = { getConfig: () => config, persistConfig: vi.fn(async () => false) };
    await expect(updateUiSettings(b, { creatorId: "456" })).rejects.toThrow("UI settings could not be saved");
    expect(config.openCloudKey).toBe(key);
    expect(config.creatorId).toBe("123");
  });
});

describe("Open Cloud UI image uploads", () => {
  it('accepts live Roblox response names and reports credential failures without echoing them',async()=>{
    const b=bridge({openCloudKey:key,creatorId:'123',creatorType:'user'});
    const result=await uploadUiImage(b,image(),{fetch:async()=>new Response(JSON.stringify({path:'operations/live',done:true,response:{assetId:'133372503483393',assetType:'Decal',moderationResult:{moderationState:'Approved'}}}))});
    expect(result).toMatchObject({status:'ready',assetId:'133372503483393'});
    const denied=await uploadUiImage(b,image(),{fetch:async()=>new Response(JSON.stringify({message:key}),{status:401})});
    expect(denied.reason).toContain('API key');expect(JSON.stringify(denied)).not.toContain(key);
  });
  it("uploads a Decal and returns its asset ID only after approved moderation", async () => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    const fetcher = vi.fn(async (url: string | URL, init?: RequestInit) => {
      calls.push({ url: String(url), init: init! });
      if (calls.length === 1) return new Response(JSON.stringify({ path: "operations/op-1", done: false }), { status: 200 });
      return new Response(JSON.stringify({ done: true, response: { assetId: "789", assetType: "ASSET_TYPE_DECAL", moderationResult: { moderationState: "MODERATION_STATE_APPROVED" } } }), { status: 200 });
    });
    const result = await uploadUiImage(bridge({ openCloudKey: key, creatorId: "123", creatorType: "group" }), image(), { fetch: fetcher, maxPolls: 1, pollIntervalMs: 0 });
    expect(result).toEqual({ status: "ready", assetId: "789", operationPath: "operations/op-1" });
    expect(calls.map((call) => call.url)).toEqual(["https://apis.roblox.com/assets/v1/assets", "https://apis.roblox.com/assets/v1/operations/op-1"]);
    expect(calls.every((call) => call.init.redirect === "error")).toBe(true);
    expect((calls[0].init.headers as Record<string, string>)["x-api-key"]).toBe(key);
    const form = calls[0].init.body as FormData;
    expect(JSON.parse(String(form.get("request")))).toMatchObject({ assetType: "Decal", creationContext: { creator: { groupId: "123" } } });
    expect(form.get("fileContent")).toBeInstanceOf(Blob);
  });

  it("keeps pending operations pollable without an asset ID", async () => {
    const fetcher = vi.fn(async () => new Response(JSON.stringify({ path: "operations/op-2", done: false }), { status: 200 }));
    const result = await uploadUiImage(bridge({ openCloudKey: key, creatorId: "123", creatorType: "user" }), image(), { fetch: fetcher, maxPolls: 1, pollIntervalMs: 0 });
    expect(result).toEqual({ status: "pending", operationPath: "operations/op-2" });
    expect(result.assetId).toBeUndefined();
    const polled = await pollUiImage(bridge({ openCloudKey: key }), "operations/op-2", { fetch: fetcher, maxPolls: 1, pollIntervalMs: 0 });
    expect(polled.status).toBe("pending");
  });

  it("rejects moderation and malformed operation responses without returning raw bodies", async () => {
    const fetcher = vi.fn(async () => new Response(JSON.stringify({ path: "operations/op-3", done: true, response: { assetId: "999", assetType: "ASSET_TYPE_DECAL", moderationResult: { moderationState: "MODERATION_STATE_REJECTED" }, secret: key } }), { status: 200 }));
    const result = await uploadUiImage(bridge({ openCloudKey: key, creatorId: "123", creatorType: "user" }), image(), { fetch: fetcher, maxPolls: 1, pollIntervalMs: 0 });
    expect(result.status).toBe("rejected");
    expect(result.assetId).toBeUndefined();
    expect(JSON.stringify(result)).not.toContain(key);
    await expect(pollUiImage(bridge({ openCloudKey: key }), "https://evil.example/operations/op-3", { fetch: fetcher, maxPolls: 1 })).resolves.toMatchObject({ status: "rejected" });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("keeps unknown moderation pending and rejects an approved response without a valid string ID", async () => {
    const pendingFetcher = vi.fn(async () => new Response(JSON.stringify({ path: "operations/op-unknown", done: true, response: { assetType: "ASSET_TYPE_DECAL", moderationResult: { moderationState: "MODERATION_STATE_NEW" } } }), { status: 200 }));
    await expect(uploadUiImage(bridge({ openCloudKey: key, creatorId: "123", creatorType: "user" }), image(), { fetch: pendingFetcher, maxPolls: 0, pollIntervalMs: 0 })).resolves.toEqual({ status: "pending", operationPath: "operations/op-unknown" });

    const approvedWithoutId = vi.fn(async () => new Response(JSON.stringify({ path: "operations/op-no-id", done: true, response: { assetId: 123, assetType: "ASSET_TYPE_DECAL", moderationResult: { moderationState: "MODERATION_STATE_APPROVED" } } }), { status: 200 }));
    await expect(uploadUiImage(bridge({ openCloudKey: key, creatorId: "123", creatorType: "user" }), image(), { fetch: approvedWithoutId, maxPolls: 0, pollIntervalMs: 0 })).resolves.toMatchObject({ status: "rejected" });
  });

  it("bounds response bodies and applies the timeout while reading a stalled body", async () => {
    const oversized = vi.fn(async () => new Response(Buffer.alloc(1024 * 1024 + 1), { status: 200 }));
    await expect(uploadUiImage(bridge({ openCloudKey: key, creatorId: "123", creatorType: "user" }), image(), { fetch: oversized, maxPolls: 0, pollIntervalMs: 0 })).resolves.toMatchObject({ status: "rejected", reason: "image upload request failed" });

    const stalled = vi.fn(async () => new Response(new ReadableStream({ start(controller) { controller.enqueue(new TextEncoder().encode("{")); } }), { status: 200 }));
    await expect(uploadUiImage(bridge({ openCloudKey: key, creatorId: "123", creatorType: "user" }), image(), { fetch: stalled, timeoutMs: 20, maxPolls: 0, pollIntervalMs: 0 })).resolves.toMatchObject({ status: "rejected", reason: "image upload request failed" });
  });

  it("requires real PNG/JPEG signatures and dimensions below 8000px", async () => {
    const fetcher = vi.fn(async () => new Response(JSON.stringify({ path: "operations/op-4", done: false }), { status: 200 }));
    const b = bridge({ openCloudKey: key, creatorId: "123", creatorType: "user" });
    await expect(uploadUiImage(b, image(Buffer.from("not an image")), { fetch: fetcher })).rejects.toThrow(/signature/);
    await expect(uploadUiImage(b, image(png(8000, 1)), { fetch: fetcher })).rejects.toThrow(/dimensions/);
    await expect(uploadUiImage(b, image(png(1, 1, 20 * 1024 * 1024 + 1)), { fetch: fetcher })).rejects.toThrow(/20 MB/);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("exports the shared validator and enforces bounded decimal IDs", () => {
    expect(() => validateUiImage({ ...image(), dataBase64: "A".repeat(4) })).toThrow(/signature/);
    expect(readUiSettings(bridge({ creatorId: "1".repeat(21), creatorType: "user" })).creatorId).toBeNull();
  });
});
