const MAX_BYTES = 32 * 1024 * 1024;
const CACHE_BYTES = 96 * 1024 * 1024;
const FORMATS = new Set(["", "avatar_meshpart_accessory", "avatar_meshpart_head"]);
export const AVATAR_BASE_ASSETS = "https://raw.githubusercontent.com/steinann/RoAvatar/55ce29833a70411b541c53ed12b2b407523c99da/public/assets/";

export function avatarAssetUrl(input: string): URL {
  if (input.length > 4096) throw new Error("Avatar asset URL is too long");
  const url = new URL(input);
  if (url.protocol !== "https:" || url.port || url.username || url.password || url.hash) throw new Error("Invalid avatar asset URL");
  if (url.href.startsWith(AVATAR_BASE_ASSETS) && !url.search && /^[a-zA-Z0-9_./-]+\.(rbxm|mesh|png|jpg)$/i.test(url.href.slice(AVATAR_BASE_ASSETS.length))) return url;
  if (/^[a-z0-9-]+\.rbxcdn\.com$/.test(url.hostname)) return url;
  // Signed-in asset lookups hand back contentdelivery URLs where anonymous ones return rbxcdn.
  if (url.hostname === "contentdelivery.roblox.com" && url.pathname.startsWith("/v1/bytes/")) return url;
  if (url.hostname !== "assetdelivery.roblox.com" || !/^\/v2\/asset\/?$/.test(url.pathname)) throw new Error("Only Roblox avatar asset delivery and CDN URLs are allowed");
  const id = url.searchParams.get("id");
  if (!id || !/^\d+$/.test(id) || !Number.isSafeInteger(Number(id)) || Number(id) < 1) throw new Error("Invalid avatar asset ID");
  for (const [key, value] of url.searchParams) {
    if (key !== "id" && key !== "contentRepresentationPriorityList") throw new Error("Invalid avatar asset parameter");
    if (key === "contentRepresentationPriorityList" && (value.length > 512 || !/^[a-zA-Z0-9+/=]+$/.test(value))) throw new Error("Invalid asset representation");
  }
  return url;
}

// The .ROBLOSECURITY session cookie. Roblox serves some avatar assets (dynamic heads
// especially) only to signed-in requests. It is a full account credential, so it goes to
// assetdelivery.roblox.com over HTTPS and nowhere else — never to the CDN it redirects to,
// never to the browser, never to a log.
export function avatarCookie(value: unknown): string | null {
  if (typeof value !== "string") return null;
  // Accept what people actually paste: the bare value, a `.ROBLOSECURITY=...` pair, a whole
  // `Cookie:` header line, and copies that arrive wrapped in quotes or split across lines.
  // Quotes and whitespace are not legal inside a cookie value, so stripping them cannot damage a real one.
  let cookie = value.trim().replace(/^cookie:\s*/i, "");
  const named = cookie.lastIndexOf(".ROBLOSECURITY=");
  if (named >= 0) cookie = cookie.slice(named + ".ROBLOSECURITY=".length);
  cookie = cookie.split(";", 1)[0].replace(/["'`\s]/g, "");
  if (!cookie) return null;
  if (cookie.length < 40 || cookie.length > 8192 || !/^[A-Za-z0-9_|.:+/=-]+$/.test(cookie)) {
    throw new Error("That does not look like a .ROBLOSECURITY cookie");
  }
  return cookie;
}

type Asset = { bytes: Buffer; contentType: string; expires: number };
export class AvatarAssets {
  private cache = new Map<string, Asset>();
  private cacheBytes = 0;
  private pending = new Map<string, Promise<Asset>>();
  private active = 0;
  private waiting: (() => void)[] = [];
  private cookie: string | null = null;
  private identity = 0;
  constructor(private fetcher: typeof fetch = fetch) {}

  // Signing in or out changes which assets are available, so drop what the old identity cached.
  setCookie(cookie: string | null) {
    if (cookie === this.cookie) return;
    this.cookie = cookie;
    this.identity++;
    this.cache.clear();
    this.cacheBytes = 0;
  }

  hasCookie() {
    return this.cookie !== null;
  }

  async get(input: string, format = "", localOnly = false): Promise<Asset> {
    const url = avatarAssetUrl(input);
    if (!FORMATS.has(format)) throw new Error("Unsupported avatar asset format");
    const identity = this.identity;
    const key = `${identity}|${url.href}|${format}`;
    const cached = this.cache.get(key);
    if (localOnly) {
      if (cached) return cached;
      throw new Error("Avatar asset is not cached locally; using Studio part geometry (downloads disabled)");
    }
    if (cached && cached.expires > Date.now()) return cached;
    const pending = this.pending.get(key);
    if (pending) return pending;
    if (this.pending.size >= 128) throw new Error("Too many avatar asset requests");
    const request = this.load(url, format, identity, this.cookie);
    this.pending.set(key, request);
    try {
      const result = await request;
      if (identity !== this.identity) throw new Error("Avatar identity changed; retry the asset request");
      if (cached) { this.cache.delete(key); this.cacheBytes -= cached.bytes.length; }
      while (this.cacheBytes + result.bytes.length > CACHE_BYTES && this.cache.size) {
        const first = this.cache.keys().next().value!;
        this.cacheBytes -= this.cache.get(first)!.bytes.length; this.cache.delete(first);
      }
      this.cache.set(key, result); this.cacheBytes += result.bytes.length;
      return result;
    } finally { this.pending.delete(key); }
  }

  private async load(initial: URL, format: string, identity: number, cookie: string | null): Promise<Asset> {
    if (this.active >= 8) await new Promise<void>((resolve) => this.waiting.push(resolve));
    else this.active++;
    try {
      let url = initial;
      const signal = AbortSignal.timeout(30_000);
      for (let redirect = 0; redirect < 4; redirect++) {
        if (identity !== this.identity) throw new Error("Avatar identity changed; retry the asset request");
        const authenticated = url.hostname === "assetdelivery.roblox.com";
        const response = await this.fetcher(url.href, {
          headers: {
            ...(format && authenticated ? { "Roblox-AssetFormat": format } : {}),
            ...(authenticated && cookie ? { cookie: `.ROBLOSECURITY=${cookie}` } : {}),
          },
          credentials: "omit", redirect: "manual", signal,
        });
        if (response.status >= 300 && response.status < 400) {
          await response.body?.cancel();
          const location = response.headers.get("location");
          if (!location) throw new Error("Avatar asset redirect has no location");
          url = avatarAssetUrl(new URL(location, url).href); continue;
        }
        if (!response.ok) { await response.body?.cancel(); throw new Error(`Avatar asset unavailable (HTTP ${response.status})`); }
        const reader = response.body?.getReader();
        if (!reader) throw new Error("Empty avatar asset");
        const chunks: Uint8Array[] = []; let size = 0;
        try {
          while (true) {
            const chunk = await reader.read(); if (chunk.done) break;
            size += chunk.value.length;
            if (size > MAX_BYTES) throw new Error("Avatar asset exceeds 32 MiB");
            chunks.push(chunk.value);
          }
        } finally { await reader.cancel().catch(() => {}); }
        const contentType = response.headers.get("content-type")?.split(";", 1)[0] ?? "application/octet-stream";
        return { bytes: Buffer.concat(chunks), contentType: /^(image\/(png|jpeg|webp)|application\/json)$/.test(contentType) ? contentType : "application/octet-stream", expires: Date.now() + 5 * 60_000 };
      }
      throw new Error("Too many avatar asset redirects");
    } finally {
      const next = this.waiting.shift(); if (next) next(); else this.active--;
    }
  }
}
