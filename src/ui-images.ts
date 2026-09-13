import type { Bridge } from "./bridge.js";
import { avatarCookie } from './avatar-assets.js';

export type UiImageMimeType = "image/png" | "image/jpeg";
export type UiImage = {
  id: string;
  name: string;
  mimeType: UiImageMimeType;
  dataBase64: string;
  assetId?: string;
};

export type UiSettings = {
  openCloudKeySet: boolean;
  robloSecuritySet: boolean;
  creatorId: string | null;
  creatorType: "user" | "group" | null;
  autoUploadImages: boolean;
  comfyUrl: string | null;
  hunyuanUrl: string | null;
  bridgeTokenSet: boolean;
  autoQA: boolean;
};

export type UiSettingsInput = {
  openCloudKey?: string;
  robloSecurity?: string;
  creatorId?: string;
  creatorType?: "user" | "group";
  autoUploadImages?: boolean;
  comfyUrl?: string;
  hunyuanUrl?: string;
  bridgeToken?: string;
  autoQA?: boolean;
};

export type UiImageUploadStatus = "ready" | "pending" | "rejected";
export type UiImageUploadResult = {
  status: UiImageUploadStatus;
  assetId?: string;
  operationPath?: string;
  reason?: string;
};

export type UiFetch = (input: string | URL, init?: RequestInit) => Promise<Response>;
export type UiImageUploadOptions = {
  fetch?: UiFetch;
  timeoutMs?: number;
  pollIntervalMs?: number;
  maxPolls?: number;
};

type UiSettingsBridge = Pick<Bridge, "getConfig" | "persistConfig">;
type UiReadBridge = Pick<Bridge, "getConfig">;

const ROBLOX_ASSETS_URL = "https://apis.roblox.com/assets/v1/assets";
const ROBLOX_OPERATIONS_URL = "https://apis.roblox.com/assets/v1/operations/";
const MAX_IMAGE_BYTES = 20 * 1024 * 1024;
const MAX_BASE64_LENGTH = Math.ceil(MAX_IMAGE_BYTES / 3) * 4;
const MAX_RESPONSE_BYTES = 1024 * 1024;
const MAX_IMAGE_DIMENSION = 8000;
const DEFAULT_TIMEOUT_MS = 15_000;
const DEFAULT_POLL_INTERVAL_MS = 500;
const DEFAULT_MAX_POLLS = 4;
const SETTINGS_KEYS = new Set(["openCloudKey", "creatorId", "creatorType", "autoUploadImages", "comfyUrl", "hunyuanUrl", "bridgeToken", "autoQA", "robloSecurity"]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function positiveCreatorId(value: unknown): string | null {
  if (typeof value === "string" && /^[1-9]\d{0,19}$/.test(value)) return value;
  if (typeof value === "number" && Number.isSafeInteger(value) && value > 0) {
    const normalized = String(value);
    if (/^[1-9]\d{0,19}$/.test(normalized)) return normalized;
  }
  return null;
}

function normalizeCreatorType(value: unknown): "user" | "group" | null {
  if (value === "user" || value === "User") return "user";
  if (value === "group" || value === "Group") return "group";
  return null;
}

function optionalUrl(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (trimmed === "") return null;
  if (trimmed.length > 2048) return null;
  return trimmed;
}

export function readUiSettings(bridge: UiReadBridge): UiSettings {
  const config = bridge.getConfig() || {};
  const key = config.openCloudKey;
  const token = config.bridgeToken;
  return {
    openCloudKeySet: typeof key === "string" && key.trim().length > 0,
    robloSecuritySet: typeof config.robloSecurity === 'string' && config.robloSecurity.length > 0,
    creatorId: positiveCreatorId(config.creatorId),
    creatorType: normalizeCreatorType(config.creatorType),
    autoUploadImages: config.autoUploadImages === true,
    comfyUrl: optionalUrl(config.comfyUrl),
    hunyuanUrl: optionalUrl(config.hunyuanUrl),
    bridgeTokenSet: typeof token === "string" && token.length > 0,
    autoQA: config.autoQA !== false,
  };
}

function validateUiSettings(input: unknown): UiSettingsInput {
  if (!isRecord(input)) throw new Error("UI settings must be an object");
  if (Object.keys(input).some((key) => !SETTINGS_KEYS.has(key))) throw new Error("unknown UI settings field");
  const out: UiSettingsInput = {};
  if ('robloSecurity' in input) {
    if (typeof input.robloSecurity !== 'string') throw Error('Roblox cookie must be a string');
    out.robloSecurity = input.robloSecurity === '' ? '' : avatarCookie(input.robloSecurity) ?? '';
  }
  if ("openCloudKey" in input) {
    if (typeof input.openCloudKey !== "string" || input.openCloudKey.length > 16 * 1024 || (input.openCloudKey !== "" && input.openCloudKey.trim() !== input.openCloudKey)) {
      throw new Error("openCloudKey must be a string");
    }
    out.openCloudKey = input.openCloudKey;
  }
  if ("creatorId" in input) {
    if (typeof input.creatorId !== "string" || !positiveCreatorId(input.creatorId)) throw new Error("creatorId must be a positive decimal string");
    out.creatorId = input.creatorId;
  }
  if ("creatorType" in input) {
    if (input.creatorType !== "user" && input.creatorType !== "group") throw new Error("creatorType must be 'user' or 'group'");
    out.creatorType = input.creatorType;
  }
  if ("autoUploadImages" in input) {
    if (typeof input.autoUploadImages !== "boolean") throw new Error("autoUploadImages must be boolean");
    out.autoUploadImages = input.autoUploadImages;
  }
  if ("comfyUrl" in input) {
    if (typeof input.comfyUrl !== "string" || input.comfyUrl.length > 2048) throw new Error("comfyUrl must be a string");
    out.comfyUrl = input.comfyUrl;
  }
  if ("hunyuanUrl" in input) {
    if (typeof input.hunyuanUrl !== "string" || input.hunyuanUrl.length > 2048) throw new Error("hunyuanUrl must be a string");
    out.hunyuanUrl = input.hunyuanUrl;
  }
  if ("bridgeToken" in input) {
    if (typeof input.bridgeToken !== "string" || input.bridgeToken.length > 2048) throw new Error("bridgeToken must be a string");
    out.bridgeToken = input.bridgeToken;
  }
  if ("autoQA" in input) {
    if (typeof input.autoQA !== "boolean") throw new Error("autoQA must be boolean");
    out.autoQA = input.autoQA;
  }
  return out;
}

export async function updateUiSettings(bridge: UiSettingsBridge, input: unknown): Promise<UiSettings> {
  const settings = validateUiSettings(input);
  const persisted = { ...settings };
  if (persisted.openCloudKey === "") delete persisted.openCloudKey;
  if (persisted.bridgeToken === "") delete persisted.bridgeToken;
  try {
    if (!(await bridge.persistConfig(persisted))) throw new Error("save failed");
  } catch {
    throw new Error("UI settings could not be saved");
  }
  return readUiSettings(bridge);
}

function decodeBase64(value: unknown): Buffer {
  if (typeof value !== "string" || value.length === 0 || value.length > MAX_BASE64_LENGTH || !/^[A-Za-z0-9+/]*={0,2}$/.test(value) || value.length % 4 === 1 || (value.includes("=") && value.length % 4 !== 0)) {
    throw new Error("image dataBase64 is invalid");
  }
  const unpadded = value.replace(/=+$/, "");
  const bytes = Buffer.from(unpadded, "base64");
  if (bytes.toString("base64").replace(/=+$/, "") !== unpadded) throw new Error("image dataBase64 is invalid");
  if (bytes.length > MAX_IMAGE_BYTES) throw new Error("image exceeds the 20 MB limit");
  return bytes;
}

function dimensions(bytes: Buffer, mimeType: UiImageMimeType): [number, number] {
  if (mimeType === "image/png") {
    if (bytes.length < 24 || !bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) || bytes.readUInt32BE(8) !== 13 || bytes.toString("ascii", 12, 16) !== "IHDR") {
      throw new Error("image signature does not match image/png");
    }
    return [bytes.readUInt32BE(16), bytes.readUInt32BE(20)];
  }

  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8 || bytes[2] !== 0xff) throw new Error("image signature does not match image/jpeg");
  let offset = 2;
  while (offset < bytes.length) {
    if (bytes[offset++] !== 0xff) throw new Error("image/jpeg is malformed");
    while (offset < bytes.length && bytes[offset] === 0xff) offset++;
    const marker = bytes[offset++];
    if (marker === undefined) break;
    if (marker === 0xd9 || marker === 0xda) break;
    if ((marker >= 0xd0 && marker <= 0xd8) || marker === 0x01) continue;
    if (offset + 2 > bytes.length) break;
    const length = bytes.readUInt16BE(offset);
    if (length < 2 || offset + length > bytes.length) break;
    const isSof = (marker >= 0xc0 && marker <= 0xc3) || (marker >= 0xc5 && marker <= 0xc7) || (marker >= 0xc9 && marker <= 0xcb) || (marker >= 0xcd && marker <= 0xcf);
    if (isSof) {
      if (length < 7) break;
      return [bytes.readUInt16BE(offset + 5), bytes.readUInt16BE(offset + 3)];
    }
    offset += length;
  }
  throw new Error("image/jpeg dimensions are missing");
}

export function validateUiImage(image: UiImage): Buffer {
  if (!isRecord(image) || typeof image.id !== "string" || typeof image.name !== "string" || !image.name.trim() || image.name.length > 200 || /[\u0000-\u001f\u007f]/.test(image.name)) {
    throw new Error("image metadata is invalid");
  }
  if (image.mimeType !== "image/png" && image.mimeType !== "image/jpeg") throw new Error("image mimeType must be image/png or image/jpeg");
  const bytes = decodeBase64(image.dataBase64);
  const [width, height] = dimensions(bytes, image.mimeType);
  if (width <= 0 || height <= 0 || width >= MAX_IMAGE_DIMENSION || height >= MAX_IMAGE_DIMENSION) throw new Error("image dimensions must be below 8000x8000 pixels");
  return bytes;
}

function uploadOptions(options: UiImageUploadOptions | undefined) {
  const timeoutMs = options?.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const pollIntervalMs = options?.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
  const maxPolls = options?.maxPolls ?? DEFAULT_MAX_POLLS;
  if (!Number.isInteger(timeoutMs) || timeoutMs <= 0 || !Number.isInteger(pollIntervalMs) || pollIntervalMs < 0 || !Number.isInteger(maxPolls) || maxPolls < 0) throw new Error("invalid image upload options");
  const fetcher = options?.fetch ?? globalThis.fetch;
  if (typeof fetcher !== "function") throw new Error("fetch is unavailable");
  return { fetcher, timeoutMs, pollIntervalMs, maxPolls };
}

async function request(fetcher: UiFetch, url: string, init: RequestInit, timeoutMs: number): Promise<{ ok: boolean; status: number; body: unknown }> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let cancelBody: (() => void) | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      cancelBody?.();
      reject(new Error("network request timed out"));
    }, timeoutMs);
  });
  const work = (async () => {
    const response = await fetcher(url, { ...init, redirect: "error", signal: controller.signal });
    const reader = response.body?.getReader();
    if (reader) cancelBody = () => { void reader.cancel().catch(() => undefined); };
    try {
      const chunks: Uint8Array[] = [];
      let total = 0;
      if (reader) {
        while (true) {
          const next = await reader.read();
          if (next.done) break;
          const chunk = next.value;
          total += chunk.byteLength;
          if (total > MAX_RESPONSE_BYTES) {
            await reader.cancel();
            throw new Error("response too large");
          }
          chunks.push(chunk);
        }
      }
      const bodyText = Buffer.concat(chunks.map((chunk) => Buffer.from(chunk)), total).toString("utf8");
      let body: unknown = null;
      if (bodyText.length > 0) {
        try {
          body = JSON.parse(bodyText);
        } catch {
          throw new Error("response JSON is invalid");
        }
      }
      return { ok: response.ok, status: response.status, body };
    } finally {
      cancelBody = undefined;
    }
  })();
  try {
    return await Promise.race([work, timeout]);
  } catch {
    throw new Error("network request failed");
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

function operationPath(value: unknown): string | null {
  return typeof value === "string" && /^operations\/[A-Za-z0-9][A-Za-z0-9._~-]*$/.test(value) ? value : null;
}

function validAssetId(value: unknown): string | null {
  return typeof value === "string" && /^[1-9]\d{0,19}$/.test(value) ? value : null;
}

function completedOperation(body: any, path: string, assetType: "Decal" | "Model" = "Decal"): UiImageUploadResult {
  if (body?.done !== true) return { status: "pending", operationPath: path };
  if (body?.error != null) return { status: "rejected", operationPath: path, reason: "Roblox rejected the image operation" };
  const asset = body.response;
  const moderation = asset?.moderationResult?.moderationState;
  const expectedType = assetType === "Model" ? "ASSET_TYPE_MODEL" : "ASSET_TYPE_DECAL";
  const typeMatches = asset?.assetType === expectedType || asset?.assetType === assetType;
  if ((moderation === "MODERATION_STATE_APPROVED" || moderation === "Approved") && typeMatches) {
    const assetId = validAssetId(asset.assetId);
    if (assetId) return { status: "ready", assetId, operationPath: path };
    return { status: "rejected", operationPath: path, reason: "Roblox approved the image without an asset ID" };
  }
  if (typeof asset?.assetType === "string" && !typeMatches) {
    return { status: "rejected", operationPath: path, reason: `Roblox returned a non-${assetType.toLowerCase()} asset` };
  }
  if (typeof moderation === "string" && /(REJECT|ERROR|FAIL|DENY|DECLIN)/i.test(moderation)) {
    return { status: "rejected", operationPath: path, reason: "Roblox did not approve the image" };
  }
  return { status: "pending", operationPath: path };
}

async function pollOperation(bridge: UiReadBridge, path: string, options: UiImageUploadOptions | undefined, assetType: "Decal" | "Model" = "Decal"): Promise<UiImageUploadResult> {
  const safePath = operationPath(path);
  if (!safePath) return { status: "rejected", reason: "invalid operation path" };
  const config = bridge.getConfig() || {};
  const key = typeof config.openCloudKey === "string" && config.openCloudKey.trim() ? config.openCloudKey : null;
  if (!key) return { status: "rejected", operationPath: safePath, reason: "Open Cloud API key is not configured" };
  const { fetcher, timeoutMs, pollIntervalMs, maxPolls } = uploadOptions(options);
  const url = ROBLOX_OPERATIONS_URL + safePath.slice("operations/".length);
  let last: UiImageUploadResult = { status: "pending", operationPath: safePath };
  for (let attempt = 0; attempt < maxPolls; attempt++) {
    if (attempt > 0 && pollIntervalMs) await new Promise((resolve) => setTimeout(resolve, pollIntervalMs));
    try {
      const result = await request(fetcher, url, { method: "GET", headers: { "x-api-key": key } }, timeoutMs);
      if (!result.ok) return { status: "pending", operationPath: safePath, reason: "operation status unavailable" };
      last = completedOperation(result.body, safePath, assetType);
      if (last.status !== "pending") return last;
    } catch {
      return { status: "pending", operationPath: safePath, reason: "operation status unavailable" };
    }
  }
  return last;
}

export async function pollUiImage(bridge: UiReadBridge, operationPathValue: string, options?: UiImageUploadOptions): Promise<UiImageUploadResult> {
  return pollOperation(bridge, operationPathValue, options);
}

export async function uploadUiImage(bridge: UiReadBridge, image: UiImage, options?: UiImageUploadOptions): Promise<UiImageUploadResult> {
  const bytes = validateUiImage(image);
  return uploadOpenCloudAsset(bridge, { name: image.name, bytes, mimeType: image.mimeType, assetType: "Decal" }, options);
}

export async function pollMeshUpload(bridge: UiReadBridge, operation: string, options?: UiImageUploadOptions): Promise<UiImageUploadResult> {
  return pollOperation(bridge, operation, options, "Model");
}

export function validateFbx(name: string, bytes: Uint8Array): void {
  if (typeof name !== "string" || !/\.fbx$/i.test(name) || name.length > 200 || /[\u0000-\u001f\u007f\\/]/.test(name)) throw new Error("Choose an FBX filename without path separators");
  if (bytes.byteLength === 0 || bytes.byteLength > 20 * 1024 * 1024) throw new Error("FBX must be between 1 byte and 20 MiB");
  const header = Buffer.from(bytes.subarray(0, 2048)).toString("utf8");
  if (!header.startsWith("Kaydara FBX Binary  \u0000\u001a\u0000") && !/FBXHeaderExtension\s*:\s*\{/.test(header)) throw new Error("File is not a recognized binary or ASCII FBX");
}

export async function uploadMeshAsset(bridge: UiReadBridge, name: string, bytes: Uint8Array, options?: UiImageUploadOptions): Promise<UiImageUploadResult> {
  validateFbx(name, bytes);
  return uploadOpenCloudAsset(bridge, { name, bytes, mimeType: "model/fbx", assetType: "Model" }, options);
}

export async function uploadMeshGlb(bridge: UiReadBridge, name: string, bytes: Uint8Array, options?: UiImageUploadOptions): Promise<UiImageUploadResult> {
  if (!/^[^\\/\u0000-\u001f]{1,195}\.glb$/i.test(name) || bytes.length < 20 || bytes.length > 20*1024*1024) throw Error('Expected a GLB filename and at most 20 MiB');
  const header=Buffer.from(bytes);
  if(header.toString('ascii',0,4)!=='glTF'||header.readUInt32LE(4)!==2||header.readUInt32LE(8)!==bytes.length)throw Error('Invalid GLB header');
  return uploadOpenCloudAsset(bridge,{name,bytes,mimeType:'model/gltf-binary',assetType:'Model'},options);
}

async function uploadOpenCloudAsset(bridge: UiReadBridge, asset: { name: string; bytes: Uint8Array; mimeType: string; assetType: "Decal" | "Model" }, options?: UiImageUploadOptions): Promise<UiImageUploadResult> {
  const config = bridge.getConfig() || {};
  const key = typeof config.openCloudKey === "string" && config.openCloudKey.trim() ? config.openCloudKey : null;
  const creatorId = positiveCreatorId(config.creatorId);
  const creatorType = normalizeCreatorType(config.creatorType);
  if (!key) return { status: "rejected", reason: "Open Cloud API key is not configured" };
  if (!creatorId || !creatorType) return { status: "rejected", reason: "Roblox creator owner is not configured" };
  const { fetcher, timeoutMs } = uploadOptions(options);
  const requestBody = {
    assetType: asset.assetType,
    displayName: asset.name,
    creationContext: { creator: creatorType === "group" ? { groupId: creatorId } : { userId: creatorId } },
  };
  const form = new FormData();
  form.append("request", JSON.stringify(requestBody));
  form.append("fileContent", new Blob([new Uint8Array(asset.bytes)], { type: asset.mimeType }), asset.name);
  try {
    const result = await request(fetcher, ROBLOX_ASSETS_URL, { method: "POST", headers: { "x-api-key": key }, body: form }, timeoutMs);
    if (!result.ok) return { status: "rejected", reason: result.status === 401 ? "Roblox rejected the API key. Update it in BuildKit Settings." : result.status === 403 ? "Roblox denied asset creation. Check the API key's asset permissions and creator owner." : "Roblox rejected the asset upload" };
    const path = operationPath(isRecord(result.body) ? result.body.path : undefined);
    if (!path) return { status: "rejected", reason: "Roblox returned an invalid operation" };
    const initial = completedOperation(result.body, path, asset.assetType);
    if (initial.status !== "pending") return initial;
    return pollOperation(bridge, path, options, asset.assetType);
  } catch {
    return { status: "rejected", reason: "image upload request failed" };
  }
}
