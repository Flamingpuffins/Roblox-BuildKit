// Live check: start the BuildKit viewer, then run `node scripts/check-avatar-heads.mjs`.
// Head-replacement hats (Shadowed Head and friends) sit on the head's own surface, so the skin
// underneath used to show through. The head is hidden for those, and only those.
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import puppeteer from "puppeteer";

const OUT = "output/playwright/heads";
// A hat that replaces the head, and an ordinary hat that must leave the face alone.
const REPLACEMENT = { id: 4904654004, name: "Shadowed Head [🏆]" };
const ORDINARY = { id: 607702162, name: "Roblox Baseball Cap" };

const browser = await puppeteer.launch({ headless: true, args: ["--no-sandbox", "--enable-unsafe-swiftshader"] });
const page = await browser.newPage();
const errors = [];
page.on("pageerror", (error) => { errors.push(error.message); console.error("PAGE", error.message); });
try {
  await mkdir(OUT, { recursive: true });
  await page.setViewport({ width: 900, height: 900 });
  await page.goto(process.argv[2] || "http://127.0.0.1:8642/avatar.html", { waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => document.body.dataset.avatarReady === "true", { timeout: 120_000 });
  const ready = () => page.waitForFunction(() => document.getElementById("status").textContent.startsWith("Avatar ready"), { timeout: 120_000 });
  const setControl = (id, value) => page.evaluate((id, value) => {
    const control = document.getElementById(id);
    control.value = value;
    control.dispatchEvent(new Event("change", { bubbles: true }));
  }, id, value);
  await setControl("animation", "");
  await setControl("skin", "#c08e6c");
  await page.evaluate(() => document.getElementById("skin-all").click());
  await ready();

  // Skin pixels in the top third of the avatar: the face when it should be visible, leaks when it should not.
  const faceSkin = async () => {
    const clip = await page.evaluate(() => {
      const box = document.querySelector("#viewport canvas").getBoundingClientRect();
      return { x: box.x, y: box.y, width: Math.floor(box.width), height: Math.floor(box.height) };
    });
    const shot = await page.screenshot({ clip, encoding: "base64" });
    return page.evaluate(async (base64) => {
      const image = new Image();
      image.src = `data:image/png;base64,${base64}`;
      await image.decode();
      const canvas = document.createElement("canvas");
      canvas.width = image.width;
      canvas.height = image.height;
      const context = canvas.getContext("2d");
      context.drawImage(image, 0, 0);
      const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
      const lit = [];
      for (let y = 0; y < canvas.height; y++) {
        let count = 0;
        for (let x = 0; x < canvas.width; x++) {
          const i = (y * canvas.width + x) * 4;
          if (pixels[i] + pixels[i + 1] + pixels[i + 2] > 240) count++;
        }
        lit.push(count > 3);
      }
      const top = lit.indexOf(true), bottom = lit.lastIndexOf(true);
      // Counting skin across the whole avatar avoids guessing where the head is on screen: hiding the
      // head removes a large, measurable block of skin, and an ordinary hat removes almost none.
      let skin = 0;
      for (let y = top; y <= bottom; y++) {
        for (let x = 0; x < canvas.width; x++) {
          const i = (y * canvas.width + x) * 4;
          // The default skin tone is #c08e6c; shading keeps it within this band.
          if (Math.abs(pixels[i] - 192) < 45 && Math.abs(pixels[i + 1] - 142) < 45 && Math.abs(pixels[i + 2] - 108) < 45) skin++;
        }
      }
      return skin;
    }, shot);
  };

  const wear = async (item) => {
    await page.evaluate((id, name) => window.avatarBuilder.equip({ id, itemType: "Asset", typeId: 8, name }), item.id, item.name);
    await page.waitForFunction((name) => [...document.querySelectorAll("#worn a")].some((node) => node.textContent === name), { timeout: 120_000 }, item.name);
    await ready();
    const skin = await faceSkin();
    await page.screenshot({ path: `${OUT}/${item.name.replace(/\W+/g, "-")}.png` });
    console.log(`${item.name}: ${skin} skin pixels on the avatar`);
    return skin;
  };
  const takeOff = async (item) => {
    await page.evaluate((name) => {
      const row = [...document.querySelectorAll(".worn")].find((entry) => entry.querySelector("a")?.textContent === name);
      [...row?.querySelectorAll("button") ?? []].find((button) => button.textContent === "Remove")?.click();
    }, item.name);
    await page.waitForFunction((name) => ![...document.querySelectorAll("#worn a")].some((node) => node.textContent === name), { timeout: 120_000 }, item.name);
    await ready();
  };

  const headHidden = () => page.evaluate(() => Number(window.avatarBuilder.renderer.currentRig.FindFirstChild("Head").PropOrDefault("Transparency", 0)));

  const bare = await faceSkin();
  console.log(`bare avatar: ${bare} skin pixels`);
  assert.ok(bare > 2000, `the bare avatar should show plenty of skin (${bare} pixels)`);

  const replaced = await wear(REPLACEMENT);
  assert.equal(await headHidden(), 1, "the head should be hidden under a head-replacement hat");
  assert.ok(replaced < bare, `hiding the head should remove skin from the render (${replaced} vs ${bare} bare)`);
  await takeOff(REPLACEMENT);

  const restored = await faceSkin();
  assert.equal(await headHidden(), 0, "the head should come back when the replacement hat comes off");
  // Pixel counts are reported rather than asserted past this point: the camera refits after every load,
  // so framing alone moves them by ~20%. The head's own visibility is the exact signal.
  assert.ok(restored > replaced, `taking the hat off should bring skin back (${restored} vs ${replaced} covered)`);

  const ordinary = await wear(ORDINARY);
  assert.equal(await headHidden(), 0, "an ordinary hat must not hide the head");
  assert.ok(ordinary > replaced, `an ordinary hat should leave more skin showing than a head replacement (${ordinary} vs ${replaced})`);

  assert.deepEqual(errors, []);
  console.log(`Head replacement checks passed: replacement hats hide the head, ordinary hats do not, and taking one off brings the face back. Screenshots: ${OUT}/`);
} finally { await browser.close(); }
