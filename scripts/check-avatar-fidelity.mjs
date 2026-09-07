// Live check: start the BuildKit viewer, then run `node scripts/check-avatar-fidelity.mjs`.
// Proves the body sliders actually reshape the rendered rig instead of only setting state: each
// scale is measured on the rig's own parts, and every step is screenshotted for eyeballing.
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import puppeteer from "puppeteer";

const OUT = "output/playwright/fidelity";
const browser = await puppeteer.launch({ headless: true, args: ["--no-sandbox", "--enable-unsafe-swiftshader"] });
const page = await browser.newPage();
const errors = [];
page.on("pageerror", (error) => { errors.push(error.message); console.error("PAGE", error.message); });
try {
  await mkdir(OUT, { recursive: true });
  await page.setViewport({ width: 900, height: 900 });
  await page.goto(process.argv[2] || "http://127.0.0.1:8642/avatar.html", { waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => document.body.dataset.avatarReady === "true", { timeout: 120_000 });

  const setControl = (id, value) => page.evaluate((id, value) => {
    const control = document.getElementById(id);
    control.value = value;
    control.dispatchEvent(new Event("change", { bubbles: true }));
  }, id, value);
  // A resting rig measures the same every time; an idle animation would move the parts around.
  await setControl("animation", "");

  // Bounding box and per-part sizes of the rig the renderer actually built.
  const measure = () => page.evaluate(() => {
    const rig = window.avatarBuilder.renderer.currentRig;
    const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
    const parts = {};
    for (const instance of rig.GetDescendants()) {
      if (!instance.HasProperty("Size") || !instance.HasProperty("CFrame")) continue;
      const size = instance.Prop("Size");
      const position = instance.Prop("CFrame").Position; // the renderer stores positions as [x, y, z]
      const extents = [size.X, size.Y, size.Z];
      parts[String(instance.Prop("Name"))] = extents;
      for (let axis = 0; axis < 3; axis++) {
        min[axis] = Math.min(min[axis], position[axis] - extents[axis] / 2);
        max[axis] = Math.max(max[axis], position[axis] + extents[axis] / 2);
      }
    }
    return { height: max[1] - min[1], width: max[0] - min[0], depth: max[2] - min[2], parts };
  });

  // Reads the rendered pixels: the avatar must be one connected silhouette. Morphing an already-built
  // rig used to leave the head floating above (or sunk into) the torso, which no instance property shows.
  const silhouetteGap = async () => {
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
      const filled = [];
      for (let y = 0; y < canvas.height; y++) {
        let count = 0;
        for (let x = 0; x < canvas.width; x++) {
          const i = (y * canvas.width + x) * 4;
          // The viewport is a flat dark colour and the drop shadow stays near it; the body is far brighter.
          if (pixels[i] + pixels[i + 1] + pixels[i + 2] > 240) count++;
        }
        filled.push(count > 3);
      }
      const top = filled.indexOf(true), bottom = filled.lastIndexOf(true);
      if (top < 0) return { gap: -1, height: 0 };
      let gap = 0, run = 0;
      for (let y = top; y <= bottom; y++) {
        run = filled[y] ? 0 : run + 1;
        gap = Math.max(gap, run);
      }
      return { gap, height: bottom - top };
    }, shot);
  };

  const apply = async (label, scales) => {
    for (const [key, value] of Object.entries(scales)) {
      await setControl(`scale-${key}`, String(value));
      await page.waitForFunction((key, value) => window.avatarBuilder.outfit.scale[key] === value, { timeout: 120_000 }, key, value);
    }
    await page.waitForFunction(() => document.getElementById("status").textContent.startsWith("Avatar ready"), { timeout: 120_000 });
    const measured = await measure();
    const silhouette = await silhouetteGap();
    await page.screenshot({ path: `${OUT}/${label}.png` });
    console.log(`${label}: height ${measured.height.toFixed(2)} width ${measured.width.toFixed(2)} depth ${measured.depth.toFixed(2)} (silhouette ${silhouette.height}px, largest gap ${silhouette.gap}px)`);
    assert.ok(silhouette.height > 100, `${label}: the avatar barely rendered (${silhouette.height}px tall)`);
    assert.ok(silhouette.gap <= 8, `${label}: the avatar rendered in pieces - ${silhouette.gap}px of empty rows inside its silhouette`);
    return measured;
  };

  const base = await apply("base", { height: 1, width: 1, head: 1, depth: 1, proportion: 0, bodyType: 0 });
  const tall = await apply("height-1.30", { height: 1.3 });
  assert.ok(tall.height > base.height * 1.15, `height slider did not stretch the rig (${base.height} -> ${tall.height})`);

  const wide = await apply("width-1.30", { height: 1, width: 1.3 });
  assert.ok(wide.width > base.width * 1.15, `width slider did not widen the rig (${base.width} -> ${wide.width})`);

  // Depth is measured on the torso: the head is deeper than the body, so it hides the change in the box.
  const deep = await apply("depth-1.30", { width: 1, depth: 1.3 });
  const torsoDepth = (state) => state.parts.UpperTorso?.[2] ?? 0;
  assert.ok(torsoDepth(deep) > torsoDepth(base) * 1.15, `depth slider did not deepen the torso (${torsoDepth(base)} -> ${torsoDepth(deep)})`);

  const bigHead = await apply("head-1.40", { depth: 1, head: 1.4 });
  const headSize = (state) => state.parts.Head?.[1] ?? 0;
  assert.ok(headSize(bigHead) > headSize(base) * 1.2, `head slider did not resize the head (${headSize(base)} -> ${headSize(bigHead)})`);

  // Body type morphs the classic rig towards Rthro; proportion then reshapes within that morph, so it
  // only has anything to blend once body type is above zero (the same rule Roblox's editor follows).
  const shapeOf = (state) => JSON.stringify(state.parts);
  const bodyTyped = await apply("bodytype-1.00", { head: 1, bodyType: 1 });
  assert.notEqual(shapeOf(bodyTyped), shapeOf(base), "body type slider left every part identical");
  const proportioned = await apply("bodytype-1.00-proportion-1.00", { proportion: 1 });
  assert.notEqual(shapeOf(proportioned), shapeOf(bodyTyped), "proportion slider left every part identical at body type 1");

  assert.deepEqual(errors, []);
  console.log(`Body fidelity checks passed: height, width, depth, head, proportion and body type all reshape the rig. Screenshots: ${OUT}/`);
} finally { await browser.close(); }
