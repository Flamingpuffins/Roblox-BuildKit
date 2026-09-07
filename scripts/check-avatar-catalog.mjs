// Run after `npx tsc`: node scripts/check-avatar-catalog.mjs
import assert from "node:assert/strict";
import { AvatarCatalog } from "../dist/avatar-catalog.js";

// Shaped like Roblox's avatar shop navigation: sections carry a taxonomy token, and newer ones
// (Bodysuits) carry nothing else at all.
const NAVIGATION = {
  categories: [
    { category: "Body", categoryId: 18, taxonomy: "bodyTax", name: "Body", assetTypeIds: [41], bundleTypeIds: [1], subcategories: [
      { subcategory: "BodyPartsBundles", subcategoryId: 37, taxonomy: "fullBodiesTax", name: "Full Bodies", assetTypeIds: [], bundleTypeIds: [1] },
    ] },
    { category: "Clothing", categoryId: 3, taxonomy: "clothingTax", name: "Clothing", assetTypeIds: [11], bundleTypeIds: [], subcategories: [
      { subcategory: "ClassicShirts", subcategoryId: 56, taxonomy: "classicShirtsTax", name: "Classic Shirts", assetTypeIds: [11], bundleTypeIds: [] },
      { subcategory: null, subcategoryId: null, taxonomy: "bodysuitsTax", name: "Bodysuits", assetTypeIds: [], bundleTypeIds: [] },
    ] },
    { category: "Accessories", categoryId: 11, taxonomy: "accessoriesTax", name: "Accessories", assetTypeIds: [8, 19], bundleTypeIds: [], subcategories: [
      { subcategory: "Gear", subcategoryId: 5, taxonomy: "gearTax", name: "Gear", assetTypeIds: [19], bundleTypeIds: [] },
    ] },
    // Sections an avatar editor has no use for, and one with no way to search it.
    { category: null, categoryId: null, taxonomy: "makeupTax", name: "Makeup", assetTypeIds: [], bundleTypeIds: [], subcategories: [] },
  ],
};
const ITEMS = {
  classicShirtsTax: [{ id: 1, itemType: "Asset", assetType: 11, name: "Black jacket" }, { id: 2, itemType: "Asset", assetType: 11, name: "black" }],
  bodysuitsTax: [{ id: 5, itemType: "Asset", assetType: 66, name: "Squirrel suit" }, { id: 6, itemType: "Asset", assetType: 19, name: "Gear in a bodysuit feed" }],
  fullBodiesTax: [{ id: 126, itemType: "Bundle", bundleType: 1, name: "John" }],
  gearTax: [{ id: 7, itemType: "Asset", assetType: 19, name: "Survival knife" }],
};

const requests = [];
const catalog = new AvatarCatalog(async (url) => {
  requests.push(url);
  const parsed = new URL(url);
  if (parsed.pathname === "/v1/search/navigation-menu-items") return Response.json(NAVIGATION);
  if (parsed.pathname === "/v2/search/items/details") {
    const items = ITEMS[parsed.searchParams.get("taxonomy")] ?? [];
    return Response.json({ data: [...items, items[0], { id: 3, itemType: "Asset", assetType: 92, name: "Not wearable" }].filter(Boolean), nextPageCursor: "next+page/=" });
  }
  if (parsed.hostname === "thumbnails.roblox.com") return Response.json({ data: [
    { targetId: 1, state: "Completed", imageUrl: "https://t1.rbxcdn.com/test.png" },
    { targetId: 2, state: "Completed", imageUrl: "https://evil.example/image.png" },
  ] });
  if (parsed.pathname === "/v1/bundles/126/details") return Response.json({ id: 126, name: "John", bundleType: "BodyParts", items: [
    { id: 10, type: "Asset", assetType: 27, name: "Torso" },
    { id: 20, type: "Asset", assetType: 51, name: "Idle animation" },
    { id: 25, type: "Asset", assetType: 19, name: "Gear" },
    { id: 30, type: "UserOutfit", name: "Outfit" },
  ] });
  throw new Error(`Unexpected request: ${url}`);
});

// The shop's own sections, names and order — minus the ones an avatar cannot use.
const categories = await catalog.categories();
assert.deepEqual(categories.map((entry) => entry.name), ["Body", "Clothing", "Accessories"]);
assert.deepEqual(categories[1].subcategories.map((entry) => entry.name), ["Classic Shirts", "Bodysuits"]);
assert.equal(categories[1].subcategories[1].subcategory, "Bodysuits", "a section with no code is addressed by its name");

const result = await catalog.search({ category: "Clothing", subcategory: "ClassicShirts", keyword: "black", cursor: "next+page/=" });
assert.deepEqual(result.items.map((item) => item.id), [2, 1], "exact name matches rank first");
assert.equal(result.items[0].thumbnail, null);
assert.equal(result.items[1].thumbnail, "https://t1.rbxcdn.com/test.png", "only Roblox CDN thumbnails are passed on");
assert.equal(result.nextCursor, "next+page/=");
const searched = new URL(requests.find((url) => url.includes("/search/items/details")));
assert.equal(searched.searchParams.get("taxonomy"), "classicShirtsTax", "sections are searched by taxonomy, which v1 ignores");
assert.equal(searched.searchParams.get("cursor"), "next+page/=");

const requestCount = requests.length;
result.items[0].name = "Mutated by caller";
assert.equal((await catalog.search({ category: "Clothing", subcategory: "ClassicShirts", keyword: "black", cursor: "next+page/=" })).items[0].name, "black");
assert.equal(requests.length, requestCount, "repeat searches should use the bounded cache");

// Bodysuits declares no types, so only the wearable-type filter applies - and gear is not wearable there.
assert.deepEqual((await catalog.search({ category: "Clothing", subcategory: "Bodysuits" })).items.map((item) => item.id), [5, 6]);
assert.deepEqual((await catalog.search({ category: "Accessories", subcategory: "Gear" })).items.map((item) => item.id), [7], "gear is browsable under Accessories");
assert.deepEqual((await catalog.search({ category: "Body", subcategory: "BodyPartsBundles" })).items.map((item) => item.id), [126]);

// Body parts and the bundle's animations are wearable/playable; gear and outfit entries are not.
assert.deepEqual((await catalog.bundle(126)).items.map((item) => item.id), [10, 20]);
await assert.rejects(catalog.search({ category: "Body", subcategory: "ClassicShirts" }), /Unknown avatar subcategory/);
await assert.rejects(catalog.search({ category: "Makeup" }), /Unknown avatar category/);
await assert.rejects(catalog.search({ keyword: "x".repeat(101) }));
await assert.rejects(catalog.search({ url: "http://localhost/private" }));
await assert.rejects(catalog.bundle(-1));
await assert.rejects(catalog.bundle(Number.MAX_SAFE_INTEGER + 1));

let attempts = 0;
const limited = new AvatarCatalog(async () => { attempts++; return new Response("", { status: 429, headers: { "retry-after": "30" } }); });
await assert.rejects(limited.categories(), /HTTP 429/);
await assert.rejects(limited.categories(), /rate limited/);
assert.equal(attempts, 1);
console.log("Avatar catalog checks passed: shop sections and order, taxonomy search, ranking, pagination, filtering, cache isolation, safe thumbnails, bundle resolution and rate limiting.");
