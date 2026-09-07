// Live check: start the BuildKit viewer, then run `node scripts/check-avatar-browser.mjs`.
// Renders the avatar builder, equips one item from each wearable slot family and screenshots the result.
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import puppeteer from "puppeteer";

const SLOTS = [
  ["Clothing", "ClassicShirts"],
  ["Clothing", "JacketAccessories"],
  ["Accessories", "HeadAccessories"],
  ["Body", "BodyPartsBundles"],
  ["AvatarAnimations", "EmoteAnimations"],
];
// Roblox gates a few catalog items (limiteds especially) behind account auth, so try a handful per slot.
const TRIES = 4;

const browser = await puppeteer.launch({ headless: true, args: ["--no-sandbox", "--enable-unsafe-swiftshader"] });
const page = await browser.newPage();
const errors = [];
page.on("pageerror", (error) => { errors.push(error.message); console.error("PAGE", error.message); });
page.on("console", (message) => { if (message.type() === "error") console.error("CONSOLE", message.text().slice(0, 300)); });
const statusText = () => page.$eval("#status", (node) => node.textContent);
try {
  await page.setViewport({ width: 1440, height: 960 });
  await page.goto(process.argv[2] || "http://127.0.0.1:8642/avatar.html", { waitUntil: "domcontentloaded" });
  try { await page.waitForFunction(() => document.body.dataset.avatarReady === "true", { timeout: 120_000 }); }
  catch (error) { console.error(await statusText()); throw error; }
  await page.waitForFunction(() => document.querySelectorAll("#results .card").length > 0, { timeout: 60_000 });

  const settle = async (label) => {
    try { await page.waitForFunction(() => document.getElementById("status").textContent.startsWith("Avatar ready"), { timeout: 120_000 }); }
    catch (error) { console.error(`${label} never settled - ${await statusText()}`); throw error; }
  };
  // Visibility is persisted with the last outfit and must affect the rendered rig, not only the controls.
  await page.evaluate(() => document.getElementById("hide-head").click());
  await page.waitForFunction(() => window.avatarBuilder.hideHead === true
    && Number(window.avatarBuilder.renderer.currentRig.FindFirstChild("Head").PropOrDefault("Transparency", 0)) === 1, { timeout: 120_000 });
  await page.evaluate(() => document.getElementById("hide-face").click());
  await page.waitForFunction(() => window.avatarBuilder.hideFace === true, { timeout: 120_000 });
  await settle("visibility toggles");
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => document.body.dataset.avatarReady === "true", { timeout: 120_000 });
  assert.equal(await page.evaluate(() => window.avatarBuilder.hideHead), true, "last avatar should restore hidden head state");
  assert.equal(await page.evaluate(() => window.avatarBuilder.hideFace), true, "last avatar should restore hidden face state");
  await page.evaluate(() => document.getElementById("hide-head").click());
  await page.waitForFunction(() => window.avatarBuilder.hideHead === false, { timeout: 120_000 });
  await page.evaluate(() => document.getElementById("hide-face").click());
  await page.waitForFunction(() => window.avatarBuilder.hideFace === false, { timeout: 120_000 });
  await settle("visibility reset");

  for (const [category, subcategory] of SLOTS) {
    const items = await page.evaluate(async (category, subcategory) => {
      const response = await fetch(`/avatar/catalog/search?${new URLSearchParams({ category, subcategory, sort: "popular" })}`);
      const body = await response.json();
      if (!body.ok) throw new Error(body.error);
      return body.items;
    }, category, subcategory);
    assert.ok(items.length, `${subcategory} returned no catalog items`);
    let equipped = null;
    for (const item of items.slice(0, TRIES)) {
      // A bundle equips its body parts, which are listed under their own names rather than the bundle name.
      const expected = item.itemType === "Bundle"
        ? await page.evaluate(async (id) => (await (await fetch(`/avatar/catalog/bundle?id=${id}`)).json()).items.map((part) => part.name), item.id)
        : [item.name];
      // waitForFunction resolves on any truthy value, so report the outcome in a wrapper object.
      await page.evaluate((item) => window.avatarBuilder.equip(item), item);
      const outcome = await page.waitForFunction((names) => {
        const worn = [...document.querySelectorAll("#worn a")].map((node) => node.textContent);
        if (names.every((name) => worn.includes(name))) return { worn: true };
        return document.getElementById("status").textContent.startsWith("Change failed") ? { worn: false } : null;
      }, { timeout: 120_000 }, expected).then((handle) => handle.jsonValue());
      if (outcome.worn) { equipped = item; break; }
      console.warn(`${subcategory}: skipped "${item.name}" (${item.itemType} ${item.id}) - ${await statusText()}`);
    }
    assert.ok(equipped, `${subcategory}: none of the first ${TRIES} catalog items could be previewed`);
    console.log(`${subcategory}: equipped "${equipped.name}" (${equipped.itemType} ${equipped.id})`);
  }

  // Appearance controls and the import panel: each one must land on a rendered avatar, not just set state.
  const setControl = async (id, value) => page.evaluate((id, value) => {
    const control = document.getElementById(id);
    control.value = value;
    control.dispatchEvent(new Event("change", { bubbles: true }));
  }, id, value);
  // A control change is queued, so wait for the avatar itself to carry it rather than for a status line
  // that still reads "Avatar ready" from the previous change.
  const applied = async (label, check, ...args) => {
    try { await page.waitForFunction(check, { timeout: 120_000 }, ...args); }
    catch (error) { console.error(`${label} never applied - ${await statusText()}`); throw error; }
    await settle(label);
  };

  for (const [name, target] of [["mood", "mood"], ["dance1", "id.507772104"], ["dance2", "id.507776879"], ["dance3", "id.507777623"]]) {
    await setControl("animation", name);
    await page.waitForFunction((target) => window.avatarBuilder.renderer.animatorW?.data.currentAnimation === target, { timeout: 120_000 }, target);
    await settle(`${name} animation`);
  }

  assert.ok(
    await page.evaluate(() => [...document.getElementById("animation").options].some((option) => option.value.startsWith("emote."))),
    "an equipped emote should be playable from the animation list",
  );
  await setControl("rig", "R6");
  await applied("R6 switch", () => String(window.avatarBuilder.outfit.playerAvatarType) === "R6");
  await setControl("rig", "R15");
  await applied("R15 switch", () => String(window.avatarBuilder.outfit.playerAvatarType) === "R15");

  await setControl("scale-height", "1.15");
  await applied("height scale", () => window.avatarBuilder.outfit.scale.height === 1.15);

  await setControl("color-leftArmColor3", "#3355ff");
  await applied("left arm colour", () => /^#?3355ff$/i.test(String(window.avatarBuilder.outfit.bodyColors.leftArmColor3)));

  await setControl("skin", "#c08e6c");
  await page.evaluate(() => document.getElementById("skin-all").click()); // the panel may be a background dock tab
  await applied("skin tone", () => ["headColor3", "torsoColor3", "leftArmColor3", "rightArmColor3", "leftLegColor3", "rightLegColor3"]
    .every((key) => String(window.avatarBuilder.outfit.bodyColors[key]).replace("#", "").toLowerCase() === "c08e6c"));

  await setControl("animation", "dance1");
  assert.equal(await page.evaluate(() => document.getElementById("animation").value), "dance1");

  // Layered clothing on R6: Roblox's adapter (caged R15 parts welded inside the R6 blocks) has to be
  // mounted, and the garment has to be parented into the rig, or the item silently renders nothing.
  const LAYERED_ON_R6 = { id: 101454378110914, typeId: 65, itemType: "Asset", name: "Goku" };
  await setControl("rig", "R6");
  await applied("R6 for layered clothing", () => String(window.avatarBuilder.outfit.playerAvatarType) === "R6");
  await page.evaluate((item) => window.avatarBuilder.equip(item), LAYERED_ON_R6);
  try {
    await page.waitForFunction((name) => [...document.querySelectorAll("#worn a")].some((node) => node.textContent === name), { timeout: 120_000 }, LAYERED_ON_R6.name);
    await page.waitForFunction(() => {
      const rig = window.avatarBuilder.renderer.currentRig;
      const cages = rig.GetDescendants().filter((instance) => instance.className === "WrapTarget").length;
      const worn = rig.GetChildren().some((child) => String(child.PropOrDefault("Name", "")).startsWith("BuildKitLayered:"));
      return cages >= 14 && worn;
    }, { timeout: 120_000 });
  } catch (error) { console.error(`layered clothing never reached the R6 body - ${await statusText()}`); throw error; }
  await settle("layered clothing on R6");
  console.log("R6: adapter cages mounted and the layered garment wraps the body");

  await setControl("rig", "R15");
  await applied("R15 after layered R6", () => String(window.avatarBuilder.outfit.playerAvatarType) === "R15");
  assert.equal(
    await page.evaluate(() => window.avatarBuilder.renderer.currentRig.GetChildren().filter((child) => String(child.PropOrDefault("Name", "")).startsWith("BuildKitLayered:")).length),
    0,
    "the R6-only garment copies should not survive a switch back to R15",
  );

  await page.evaluate(() => window.avatarBuilder.importAvatar("Roblox"));
  try {
    await page.waitForFunction(() => [...document.querySelectorAll("#worn a")].some((node) => node.textContent === "ROBLOX Jacket"), { timeout: 120_000 });
  } catch (error) { console.error(`import never applied - ${await statusText()}`); throw error; }
  await settle("imported avatar");
  console.log("controls: R6/R15, body scale, per-part colour, apply-to-all skin tone, animation, and avatar import all applied");

  await mkdir("output/playwright", { recursive: true });
  try { await page.waitForFunction(() => document.getElementById("status").textContent.startsWith("Avatar ready"), { timeout: 120_000 }); }
  catch (error) { console.error(`final render never settled - ${await statusText()}`); throw error; }
  finally { await page.screenshot({ path: "output/playwright/avatar-builder.png" }); }
  assert.deepEqual(errors, []);
  console.log("Browser avatar rendered successfully; screenshot: output/playwright/avatar-builder.png");
} finally { await browser.close(); }
