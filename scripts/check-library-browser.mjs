import assert from "node:assert/strict";
import puppeteer from "puppeteer";

const base = process.argv[2] || "http://127.0.0.1:8642/stage.html";
const browser = await puppeteer.launch({ headless: true, args: ["--no-sandbox", "--enable-unsafe-swiftshader"] });
const page = await browser.newPage();
try {
  for (const viewport of [{ width: 1280, height: 800 }, { width: 390, height: 844 }]) {
    await page.setViewport(viewport);
    await page.goto(`${base}${base.includes("?") ? "&" : "?"}library-check=${viewport.width}`, { waitUntil: "domcontentloaded" });
    await page.waitForSelector("#library-tabs");
    await page.click('[data-library-tab="avatars"]');
    await page.waitForFunction(() => document.querySelector('[data-library-tab="avatars"]')?.classList.contains("active"));
    const state = await page.evaluate(() => ({
      search: document.querySelector("#library-search")?.getAttribute("type"),
      active: document.querySelector('[data-library-tab="avatars"]')?.getAttribute("aria-selected"),
      overflow: document.documentElement.scrollWidth - window.innerWidth,
      listVisible: getComputedStyle(document.querySelector("#generations-list")).display !== "none",
    }));
    assert.equal(state.search, "search");
    assert.equal(state.active, "true");
    assert.ok(state.overflow <= 1, `${viewport.width}px library overflows horizontally by ${state.overflow}px`);
    assert.equal(state.listVisible, true);
  }
  console.log("Library browser render passed: saved-avatar tab, search, desktop, and narrow viewport.");
} finally {
  await browser.close();
}
