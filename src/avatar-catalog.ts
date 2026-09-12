import { z } from "zod";

const id = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
// Roblox's own avatar shop navigation. Newer entries (Bodysuits) are only addressable by their
// taxonomy token, so every entry carries one and the id pair is kept for the older ones.
const navEntrySchema = z.object({
  taxonomy: z.string().max(64).nullable().default(null),
  assetTypeIds: z.array(id).default([]),
  bundleTypeIds: z.array(id).default([]),
  name: z.string().max(120),
});
const navCategorySchema = navEntrySchema.extend({
  category: z.string().max(60).nullable().default(null),
  categoryId: id.nullable().default(null),
  subcategories: z.array(navEntrySchema.extend({
    subcategory: z.string().max(60).nullable().default(null),
    subcategoryId: id.nullable().default(null),
  })).default([]),
});
// The shop sections an avatar editor can use; Backgrounds and Makeup are neither wearable here.
const NAV_CATEGORIES = ["All", "Body", "Clothing", "Accessories", "AvatarAnimations"];

export const avatarCatalogQuery = z.object({
  keyword: z.string().trim().max(100).default(""),
  category: z.string().max(60).default("All"),
  subcategory: z.string().max(60).optional(),
  sort: z.enum(["relevance", "popular", "newest", "price-low", "price-high"]).default("relevance"),
  cursor: z.string().max(2048).optional(),
}).strict();

// Everything the avatar editor can wear or play, matching the slots Roblox itself offers:
// classic clothing, body parts, rigid and layered accessories, dynamic heads, eyebrows and
// eyelashes, and the animation/emote assets that drive a pose. Gear (19) is browsable because the
// shop lists it under Accessories, but it is not a HumanoidDescription slot and cannot be worn.
export const AVATAR_ASSET_TYPES = new Set([
  2, 8, 11, 12, 17, 18, 19, 27, 28, 29, 30, 31,
  41, 42, 43, 44, 45, 46, 47,
  48, 49, 50, 51, 52, 53, 54, 55, 56, 61, 78,
  64, 65, 66, 67, 68, 69, 70, 71, 72, 76, 77, 79,
]);
// Animation bundles (2) sit alongside body (1), shoes (3) and dynamic head (4) bundles.
const BUNDLE_TYPES = new Set([1, 2, 3, 4]);
// Animation and emote assets play on the avatar instead of being worn on a body slot.
export const AVATAR_GEAR_TYPE = 19;
export const AVATAR_ANIMATION_TYPES = new Set([48, 49, 50, 51, 52, 53, 54, 55, 56, 61, 78]);
const SORT = { relevance: 0, popular: 1, newest: 3, "price-low": 4, "price-high": 5 };

const scale = z.number().min(0.1).max(3);
// Roblox keeps proportion and body type on a 0-1 blend, unlike the 0.1-3 size scales.
const ratio = z.number().min(0).max(1);
const scalesSchema = z.object({ height: scale, width: scale, head: scale, depth: scale, proportion: ratio, bodyType: ratio }).partial();
const hex = z.string().regex(/^#?[0-9a-fA-F]{6}$/).transform((value) => value.replace("#", ""));
// What the Avatar Builder sends to Studio: Roblox reassembles this as a HumanoidDescription rig.
export const avatarInsertRequest = z.object({
  assets: z.array(z.object({ id, typeId: id, order: z.number().int().min(0).max(100).optional() })).max(64),
  bodyColors: z.object({ head: hex, torso: hex, leftArm: hex, rightArm: hex, leftLeg: hex, rightLeg: hex }).partial().optional(),
  scales: scalesSchema.optional(),
  rigType: z.enum(["R15", "R6"]).default("R15"),
  hideHead: z.boolean().default(false),
  hideFace: z.boolean().default(false),
  name: z.string().trim().min(1).max(80).optional(),
  parent: z.string().trim().min(1).max(80).optional(),
  position: z.array(z.number().finite()).length(3).optional(),
  anchored: z.boolean().optional(),
}).strict();

export type AvatarCatalogItem = {
  id: number; itemType: "Asset" | "Bundle"; typeId: number; name: string;
  creator: string; price: number | null; priceStatus: string | null; favorites: number;
  thumbnail: string | null;
};
const itemSchema = z.object({
  id, itemType: z.enum(["Asset", "Bundle"]), name: z.string().max(1000),
  assetType: id.optional(), bundleType: id.optional(),
  creatorName: z.string().max(1000).default(""),
  price: z.number().nonnegative().nullable().optional(),
  priceStatus: z.string().max(100).nullable().optional(),
  favoriteCount: z.number().nonnegative().default(0),
});

function itemOf(raw: unknown): AvatarCatalogItem | null {
  const parsed = itemSchema.safeParse(raw);
  if (!parsed.success) return null;
  const item = parsed.data, typeId = item.itemType === "Asset" ? item.assetType : item.bundleType;
  if (!typeId || !(item.itemType === "Asset" ? AVATAR_ASSET_TYPES : BUNDLE_TYPES).has(typeId)) return null;
  return { id: item.id, itemType: item.itemType, typeId, name: item.name, creator: item.creatorName,
    price: item.price ?? null, priceStatus: item.priceStatus ?? null, favorites: item.favoriteCount, thumbnail: null };
}

export function rankAvatarItems(items: AvatarCatalogItem[], keyword: string) {
  const words = keyword.toLocaleLowerCase().split(/\s+/).filter(Boolean);
  const score = (item: AvatarCatalogItem) => {
    const name = item.name.toLocaleLowerCase();
    return (name === keyword.toLocaleLowerCase() ? 10 : 0) + words.filter((word) => name.includes(word)).length;
  };
  // ponytail: rerank one retrieved page; broader candidate retrieval only after search-quality measurement.
  return items.map((item, index) => ({ item, index, score: score(item) }))
    .sort((a, b) => b.score - a.score || a.index - b.index).map(({ item }) => item);
}

export class AvatarCatalog {
  private cache = new Map<string, { expires: number; value: unknown }>();
  private pending = new Map<string, Promise<unknown>>();
  private retryAt = 0;
  constructor(private fetcher: typeof fetch = fetch) {}

  private csrf = "";

  private async json(url: string, init?: RequestInit): Promise<any> {
    const key = url + (init?.body ?? "");
    const cached = this.cache.get(key);
    if (cached && cached.expires > Date.now()) return structuredClone(cached.value);
    const active = this.pending.get(key);
    if (active) return structuredClone(await active);
    if (Date.now() < this.retryAt) throw new Error("Roblox catalog is rate limited; try again shortly");
    if (this.pending.size >= 8) throw new Error("Catalog is busy; try again shortly");
    const request = (async () => {
      const response = await this.fetcher(url, { ...init, redirect: "error", signal: AbortSignal.timeout(15_000) });
      if (response.status === 429) {
        const seconds = Number(response.headers.get("retry-after") || 30);
        this.retryAt = Date.now() + Math.min(120, Math.max(1, Number.isFinite(seconds) ? seconds : 30)) * 1000;
      }
      if (!response.ok) throw new Error(`Roblox catalog request failed (HTTP ${response.status})`);
      const reader = response.body?.getReader();
      if (!reader) throw new Error("Roblox catalog returned an empty response");
      const chunks: Uint8Array[] = []; let length = 0;
      try {
        while (true) {
          const next = await reader.read();
          if (next.done) break;
          length += next.value.byteLength;
          if (length > 2 * 1024 * 1024) throw new Error("Roblox catalog response is too large");
          chunks.push(next.value);
        }
      } finally { await reader.cancel().catch(() => {}); }
      const value = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      if (this.cache.size >= 128) this.cache.delete(this.cache.keys().next().value!);
      this.cache.set(key, { expires: Date.now() + 60_000, value });
      return value;
    })();
    this.pending.set(key, request);
    try { return structuredClone(await request); } finally { this.pending.delete(key); }
  }

  async categories() {
    const parsed = z.object({ categories: z.array(navCategorySchema).max(60) })
      .parse(await this.json("https://catalog.roblox.com/v1/search/navigation-menu-items"));
    return parsed.categories
      .filter((category) => category.category && NAV_CATEGORIES.includes(category.category))
      .map((category) => ({
        category: category.category!,
        name: category.name,
        categoryId: category.categoryId,
        taxonomy: category.taxonomy,
        assetTypeIds: category.assetTypeIds,
        bundleTypeIds: category.bundleTypeIds,
        // Subcategories keep Roblox's order and labels; ones without an id are searched by taxonomy.
        subcategories: category.subcategories
          .filter((sub) => sub.subcategoryId !== null || sub.taxonomy !== null)
          .map((sub) => ({
            subcategory: sub.subcategory ?? sub.name,
            name: sub.name,
            subcategoryId: sub.subcategoryId,
            taxonomy: sub.taxonomy,
            assetTypeIds: sub.assetTypeIds,
            bundleTypeIds: sub.bundleTypeIds,
          })),
      }));
  }

  async search(input: unknown) {
    const query = avatarCatalogQuery.parse(input);
    const categories = await this.categories();
    const category = categories.find((entry) => entry.category === query.category);
    if (!category) throw new Error("Unknown avatar category");
    const subcategory = query.subcategory ? category.subcategories.find((entry) => entry.subcategory === query.subcategory) : undefined;
    if (query.subcategory && !subcategory) throw new Error("Unknown avatar subcategory");
    const selection = subcategory ?? category;
    // v2 honours the shop's taxonomy tokens, which is the only handle newer sections (Bodysuits)
    // have; v1 ignores the parameter and answers every section with the same default feed.
    const params = new URLSearchParams({ limit: "30", sortType: String(SORT[query.sort]) });
    let endpoint = "https://catalog.roblox.com/v2/search/items/details";
    if (selection.taxonomy) params.set("taxonomy", selection.taxonomy);
    else if (subcategory?.subcategoryId && category.categoryId) {
      endpoint = "https://catalog.roblox.com/v1/search/items/details";
      params.set("Category", String(category.categoryId));
      params.set("Subcategory", String(subcategory.subcategoryId));
    } else if (category.categoryId) {
      endpoint = "https://catalog.roblox.com/v1/search/items/details";
      params.set("Category", String(category.categoryId));
    } else throw new Error("That catalog section cannot be searched");
    if (query.keyword) params.set("keyword", query.keyword);
    if (query.cursor) params.set("cursor", query.cursor);
    const result = z.object({ data: z.array(z.unknown()).max(120), nextPageCursor: z.string().max(2048).nullable().optional() })
      .parse(await this.json(`${endpoint}?${params}`));
    const seen = new Set<string>();
    const wanted = selection.assetTypeIds.length || selection.bundleTypeIds.length ? selection : null;
    let items = result.data.map(itemOf).filter((item): item is AvatarCatalogItem => {
      if (!item) return false;
      // Sections that declare their types are held to them; a taxonomy-only section (Bodysuits)
      // has none to declare, so the wearable-type filter in itemOf is all there is.
      const types = wanted && (item.itemType === "Asset" ? wanted.assetTypeIds : wanted.bundleTypeIds);
      const key = `${item.itemType}:${item.id}`;
      if ((types && !types.includes(item.typeId)) || seen.has(key)) return false;
      seen.add(key); return true;
    });
    if (query.sort === "relevance" && query.keyword) items = rankAvatarItems(items, query.keyword);
    const warnings: string[] = [];
    await Promise.all((["Asset", "Bundle"] as const).map(async (kind) => {
      const selectedItems = items.filter((item) => item.itemType === kind);
      if (!selectedItems.length) return;
      try {
        const found = await this.thumbnails(kind, selectedItems.map((item) => item.id));
        for (const item of selectedItems) item.thumbnail = found[item.id] ?? null;
      } catch { warnings.push(`${kind} thumbnails unavailable; catalog results are still usable`); }
    }));
    return { items, nextCursor: result.nextPageCursor ?? null, warnings };
  }

  // Thumbnails for items already chosen (the equipped list), keyed by id. Only Roblox's own CDN
  // URLs are passed on, so a redirected or spoofed image URL can never reach the page.
  async thumbnails(kind: "Asset" | "Bundle", ids: number[]) {
    const wanted = [...new Set(ids.map((value) => id.parse(value)))].slice(0, 100);
    const found: Record<number, string> = {};
    if (!wanted.length) return found;
    const params = new URLSearchParams({ [kind === "Asset" ? "assetIds" : "bundleIds"]: wanted.join(","), size: "150x150", format: "Png", isCircular: "false" });
    const response = await this.json(`https://thumbnails.roblox.com/v1/${kind === "Asset" ? "assets" : "bundles/thumbnails"}?${params}`);
    for (const thumbnail of Array.isArray(response.data) ? response.data : []) {
      if (thumbnail.state !== "Completed" || typeof thumbnail.imageUrl !== "string") continue;
      let url: URL; try { url = new URL(thumbnail.imageUrl); } catch { continue; }
      if (url.protocol !== "https:" || !url.hostname.endsWith(".rbxcdn.com") || url.username || url.password) continue;
      if (wanted.includes(thumbnail.targetId)) found[thumbnail.targetId] = url.href;
    }
    return found;
  }

  // Creator and price for items already worn. Roblox's batch endpoint answers the whole panel in one
  // request, which matters because per-item lookups trip its rate limiter; it wants a CSRF token, which
  // it hands out on the first rejection.
  async details(ids: unknown[]) {
    const wanted = [...new Set(ids.map((value) => id.parse(value)))].slice(0, 60);
    const found: Record<number, { name: string; creator: string; price: number | null; priceStatus: string | null; typeId: number | null }> = {};
    if (!wanted.length) return found;
    const body = JSON.stringify({ items: wanted.map((assetId) => ({ itemType: "Asset", id: assetId })) });
    const url = "https://catalog.roblox.com/v1/catalog/items/details";
    // Roblox hands the token back on the first rejection; it then lasts for the life of this process.
    if (!this.csrf) {
      const challenge = await this.fetcher(url, {
        method: "POST", headers: { "content-type": "application/json" }, body,
        redirect: "error", signal: AbortSignal.timeout(15_000),
      });
      await challenge.body?.cancel();
      this.csrf = challenge.headers.get("x-csrf-token") ?? "";
      if (!this.csrf) return found;
    }
    const response = await this.json(url, { method: "POST", headers: { "content-type": "application/json", "x-csrf-token": this.csrf }, body });
    const parsed = z.object({ data: z.array(z.object({
      id, name: z.string().max(1000), creatorName: z.string().max(1000).default(""),
      price: z.number().nonnegative().nullable().optional(), priceStatus: z.string().max(100).nullable().optional(),
      assetType: id.optional(),
    })).max(60) }).safeParse(response);
    if (!parsed.success) return found;
    for (const item of parsed.data.data) {
      found[item.id] = {
        name: item.name, creator: item.creatorName,
        price: item.price ?? null, priceStatus: item.priceStatus ?? null, typeId: item.assetType ?? null,
      };
    }
    return found;
  }

  // Import what a Roblox user is wearing so it can be edited locally. Accepts a user id,
  // a username, or a profile link; nothing is changed on the account, this only reads.
  async user(query: unknown) {
    const text = z.string().trim().min(1).max(200).parse(query);
    const fromUrl = /^(?:https?:\/\/)?(?:www\.)?roblox\.com\/users\/(\d+)/i.exec(text);
    let userId = fromUrl ? Number(fromUrl[1]) : /^\d+$/.test(text) ? Number(text) : null;
    let username = userId === null ? text.replace(/^@/, "") : "";
    if (userId === null) {
      if (!/^[A-Za-z0-9_.]{3,20}$/.test(username)) throw new Error("Enter a Roblox username, user id, or profile link");
      const resolved = await this.json("https://users.roblox.com/v1/usernames/users", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ usernames: [username], excludeBannedUsers: false }),
      });
      const match = z.object({ data: z.array(z.object({ id, name: z.string().max(100) })).max(10) }).parse(resolved).data[0];
      if (!match) throw new Error(`No Roblox user named "${username}"`);
      userId = match.id;
      username = match.name;
    } else {
      id.parse(userId);
      const profile = await this.json(`https://users.roblox.com/v1/users/${userId}`);
      username = z.object({ name: z.string().max(100) }).parse(profile).name;
    }
    const avatar = z.object({
      playerAvatarType: z.enum(["R6", "R15"]).default("R15"),
      scales: scalesSchema.default({}),
      bodyColor3s: z.object({ headColor3: hex, torsoColor3: hex, rightArmColor3: hex, leftArmColor3: hex, rightLegColor3: hex, leftLegColor3: hex }).partial().optional(),
      assets: z.array(z.object({ id, name: z.string().max(1000).default(""), assetType: z.object({ id, name: z.string().max(100).default("") }), meta: z.object({ order: z.number().int().min(0).max(100).optional() }).partial().optional() })).max(120).default([]),
      // v2 reports skin tone as hex; v1 only gives legacy BrickColor ids.
    }).parse(await this.json(`https://avatar.roblox.com/v2/avatar/users/${userId}/avatar`));
    const colors = avatar.bodyColor3s;
    return {
      userId, username,
      rigType: avatar.playerAvatarType,
      scales: avatar.scales,
      bodyColors: colors && {
        head: colors.headColor3, torso: colors.torsoColor3, leftArm: colors.leftArmColor3,
        rightArm: colors.rightArmColor3, leftLeg: colors.leftLegColor3, rightLeg: colors.rightLegColor3,
      },
      assets: avatar.assets
        .filter((asset) => AVATAR_ASSET_TYPES.has(asset.assetType.id))
        .map((asset) => ({ id: asset.id, typeId: asset.assetType.id, typeName: asset.assetType.name, name: asset.name, order: asset.meta?.order })),
    };
  }

  async bundle(bundleId: unknown) {
    const bundle = z.object({ id, name: z.string().max(1000), bundleType: z.string(),
      items: z.array(z.object({ id, name: z.string().max(1000), type: z.string(), assetType: id.optional() })).max(100),
    }).parse(await this.json(`https://catalog.roblox.com/v1/bundles/${id.parse(bundleId)}/details`));
    if (bundle.id !== bundleId) throw new Error("Roblox returned a different bundle");
    return { id: bundle.id, name: bundle.name, bundleType: bundle.bundleType,
      // Gear rides along in some bundles but is not part of an avatar, so it never gets equipped.
      items: bundle.items.filter((item) => item.type === "Asset" && item.assetType && item.assetType !== AVATAR_GEAR_TYPE && AVATAR_ASSET_TYPES.has(item.assetType)) };
  }
}
