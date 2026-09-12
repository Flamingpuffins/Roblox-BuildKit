import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import puppeteer from "puppeteer";
import { hexToRgb, hslToRgb, installColorWheels, rgbToHex, rgbToHsl } from "../viewer/color-wheel.js";

describe("shared color wheel", () => {
  it("keeps the existing RGB/hex/HSL math and preserves hue through black", () => {
    expect(rgbToHex([255, 0, 128])).toBe("#FF0080");
    expect(hexToRgb("#00ff40")).toEqual([0, 255, 64]);
    expect(hslToRgb({ h: 120, s: 1, l: .5 })).toEqual([0, 255, 0]);
    expect(rgbToHsl([0, 0, 0], 120).h).toBe(120);
    expect(() => rgbToHsl(null as any)).toThrow();
    expect(installColorWheels({} as any)).toBeNull();
    expect(hslToRgb({ h: 120, s: 1, l: 0 })).toEqual([0, 0, 0]);
    expect(hslToRgb({ h: 120, s: 1, l: .5 })).toEqual([0, 255, 0]);
  });

  it("intercepts dynamic color inputs and preserves input/change semantics", async () => {
    const source = readFileSync(new URL("../viewer/color-wheel.js", import.meta.url), "utf8");
    const browser = await puppeteer.launch({ headless: true, args: ["--no-sandbox", "--enable-unsafe-swiftshader"] });
    const page = await browser.newPage();
    try {
      await page.setContent(`<base href="http://color-wheel.test/"><input id="color" type="color" value="#000000">`);
      await page.addScriptTag({ type: "module", content: `${source}\nglobalThis.__colorWheel = { installColorWheels };` });
      const result = await page.evaluate(async () => {
        const input = document.getElementById("color") as HTMLInputElement;
        let inputs = 0; let changes = 0; let boundValue = input.value;
        input.addEventListener("input", () => { inputs++; boundValue = input.value; });
        input.addEventListener("change", () => changes++);
        (globalThis as any).__colorWheel.installColorWheels(document);
        input.click();
        const popup = document.querySelector(".buildkit-color-wheel-popover") as HTMLElement;
        const hue = popup.querySelector("[data-color-hue]") as HTMLInputElement;
        const saturation = popup.querySelector("[data-color-saturation]") as HTMLInputElement;
        const lightness = popup.querySelector("[data-color-lightness]") as HTMLInputElement;
        hue.value = "120"; hue.dispatchEvent(new Event("input", { bubbles: true }));
        saturation.value = "100"; saturation.dispatchEvent(new Event("input", { bubbles: true }));
        lightness.value = "50"; lightness.dispatchEvent(new Event("input", { bubbles: true }));
        const green = input.value;
        const aria = { min: popup.querySelector(".buildkit-color-wheel-disc")?.getAttribute("aria-valuemin"), max: popup.querySelector(".buildkit-color-wheel-disc")?.getAttribute("aria-valuemax"), now: popup.querySelector(".buildkit-color-wheel-disc")?.getAttribute("aria-valuenow"), text: popup.querySelector(".buildkit-color-wheel-disc")?.getAttribute("aria-valuetext") };
        document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
        const restored = input.value; const restoredBound = boundValue;
        input.focus();
        input.dispatchEvent(new KeyboardEvent("keydown", { key: " ", bubbles: true }));
        const hex = document.querySelector("[data-color-hex]") as HTMLInputElement;
        hex.value = "#FF0000"; hex.dispatchEvent(new Event("input", { bubbles: true }));
        (document.querySelector("[data-color-close]") as HTMLButtonElement).click();
        const untouched = document.createElement("input"); untouched.type = "color"; untouched.value = "#ABCDEF"; document.body.append(untouched);
        let untouchedChanges = 0; untouched.addEventListener("change", () => untouchedChanges++);
        untouched.click(); (document.querySelector("[data-color-close]") as HTMLButtonElement).click();
        return { green, restored, restoredBound, final: input.value, finalBound: boundValue, inputs, changes, untouchedChanges, aria, popup: Boolean(document.querySelector(".buildkit-color-wheel-popover")) };
      });
      expect(result.green.toUpperCase()).toBe("#00FF00");
      expect(result.restored.toUpperCase()).toBe("#000000");
      expect(result.restoredBound.toUpperCase()).toBe("#000000");
      expect(result.final.toUpperCase()).toBe("#FF0000");
      expect(result.finalBound.toUpperCase()).toBe("#FF0000");
      expect(result.inputs).toBeGreaterThan(0);
      expect(result.changes).toBe(1);
      expect(result.untouchedChanges).toBe(0);
      expect(result.aria).toEqual({ min: "0", max: "360", now: "120", text: "Hue 120 degrees, saturation 100 percent" });
      expect(result.popup).toBe(false);
    } finally { await browser.close(); }
  });
});
