// Run after `npx tsc`: node scripts/check-avatar-assets.mjs
// Guards the credential boundary: the .ROBLOSECURITY cookie may only reach Roblox asset delivery.
import assert from "node:assert/strict";
import { AvatarAssets, avatarCookie } from "../dist/avatar-assets.js";

const COOKIE = "_|WARNING:-DO-NOT-SHARE-THIS.|_TESTCOOKIE123";
const CDN = "https://t1.rbxcdn.com/abcdef";
const seen = [];
const assets = new AvatarAssets(async (url, init) => {
  seen.push({ url, cookie: new Headers(init.headers).get("cookie"), format: new Headers(init.headers).get("Roblox-AssetFormat") });
  if (url.startsWith("https://assetdelivery.roblox.com")) return new Response(null, { status: 302, headers: { location: CDN } });
  return new Response("mesh", { status: 200, headers: { "content-type": "application/octet-stream" } });
});

const ASSET = "https://assetdelivery.roblox.com/v2/asset?id=123";
await assets.get(ASSET, "avatar_meshpart_accessory");
assert.deepEqual(seen.map((entry) => entry.cookie), [null, null], "no cookie is sent before one is saved");
assert.equal(seen[0].format, "avatar_meshpart_accessory");

seen.length = 0;
assets.setCookie(avatarCookie(COOKIE));
assert.equal(assets.hasCookie(), true);
await assets.get(ASSET, "avatar_meshpart_accessory");
assert.equal(seen.length, 2, "signing in re-fetches instead of serving the anonymous cached copy");
assert.equal(seen[0].cookie, `.ROBLOSECURITY=${COOKIE}`, "asset delivery gets the cookie");
assert.equal(seen[1].url, CDN);
assert.equal(seen[1].cookie, null, "the CDN redirect target must never see the cookie");

// Signed-in lookups return contentdelivery URLs instead of rbxcdn ones; both are fetchable, neither is trusted with the cookie.
for (const host of ["https://t1.rbxcdn.com/abcdef", "https://contentdelivery.roblox.com/v1/bytes/abcdef"]) {
  seen.length = 0;
  const followed = new AvatarAssets(async (url, init) => {
    seen.push({ url, cookie: new Headers(init.headers).get("cookie") });
    if (url.startsWith("https://assetdelivery.roblox.com")) return new Response(null, { status: 302, headers: { location: host } });
    return new Response("mesh", { status: 200 });
  });
  followed.setCookie(avatarCookie(COOKIE));
  await followed.get(ASSET);
  assert.deepEqual(seen.map((entry) => entry.url), [ASSET, host]);
  assert.equal(seen[1].cookie, null, `${host} must never see the cookie`);
}
await assert.rejects(assets.get("https://evil.example/asset"), /allowed/);

seen.length = 0;
assets.setCookie(null);
assert.equal(assets.hasCookie(), false);
await assets.get(ASSET);
assert.deepEqual(seen.map((entry) => entry.cookie), [null, null], "signing out drops the cookie and the cached copies");

assert.equal(avatarCookie(""), null);
assert.equal(avatarCookie(undefined), null);

// Paste tolerance: the same cookie comes back out of every shape people copy it in.
const VALUE = `_|WARNING:-DO-NOT-SHARE-THIS.|_${"A".repeat(64)}`;
for (const [label, pasted] of [
  ["bare value", VALUE],
  ["surrounding whitespace and newlines", `\n  ${VALUE}\n`],
  ["wrapped in quotes", `"${VALUE}"`],
  ["stray quotes inside the copy", `_|WARNING:"-DO-NOT-SHARE-THIS.|_${"A".repeat(64)}"`],
  ["name=value pair", `.ROBLOSECURITY=${VALUE}`],
  ["whole Cookie header with attributes", `Cookie: .ROBLOSECURITY=${VALUE}; path=/; HttpOnly`],
]) {
  assert.equal(avatarCookie(pasted), VALUE, `normalized: ${label}`);
}

for (const bad of ["abc\r\nX-Evil: 1", "short", "a".repeat(8193), `${VALUE}<script>`]) {
  assert.throws(() => avatarCookie(bad), /ROBLOSECURITY/, `rejected: ${bad.slice(0, 20)}`);
}
console.log("Avatar asset checks passed: cookie reaches Roblox asset delivery only, never the CDN, cache resets on sign-in/out, pasted cookies normalized, malformed cookies rejected.");
