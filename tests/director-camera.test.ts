import { readFileSync } from "node:fs";
import puppeteer, { type Browser } from "puppeteer";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const viewer = new URL("../viewer/", import.meta.url);
const cameraModule = readFileSync(new URL("director-camera.js", viewer), "utf8");
const threeModule = readFileSync(new URL("../node_modules/three/build/three.module.js", import.meta.url), "utf8");
const threeCoreModule = readFileSync(new URL("../node_modules/three/build/three.core.js", import.meta.url), "utf8");
const harness = `
  import * as THREE from "three";
  import { setupDirectorCamera } from "/director-camera.js";
  const element = document.getElementById("camera");
  const camera = new THREE.PerspectiveCamera(60, 1, .1, 1000);
  camera.position.set(0, 0, 10); camera.lookAt(0, 0, 0);
  const controls = { enabled: true, target: new THREE.Vector3(), update() {} };
  const changes = [];
  const controller = setupDirectorCamera({ camera, controls, element, onChange: change => changes.push({ mode: change.mode }) });
  const defaultFree = controls.enabled === false;
  controller.setMode("free");
  window.__cameraTest = { camera, controls, changes, controller, defaultFree, setupDirectorCamera };
`;

let browser: Browser;
beforeAll(async () => { browser = await puppeteer.launch({ headless: true, args: ["--no-sandbox"] }); }, 30_000);
afterAll(async () => { await browser?.close(); });

describe("director free camera", () => {
  it("uses real focus, pointer look, WASD movement, and blur cleanup without WebGL", async () => {
    const page = await browser.newPage();
    page.setDefaultNavigationTimeout(5_000);
    const errors: string[] = [];
    page.on("console", message => errors.push(`console: ${message.text()}`));
    page.on("requestfailed", request => errors.push(`request: ${request.url()} ${request.failure()?.errorText || "failed"}`));
    page.on("pageerror", error => errors.push(error.stack || String(error)));
    await page.setRequestInterception(true);
    page.on("request", request => {
      const url = new URL(request.url());
      if (url.hostname !== "camera.test") return void request.abort();
      if (url.pathname === "/") return void request.respond({ status: 200, contentType: "text/html", body: '<div id="camera" style="width:400px;height:300px"></div><script type="importmap">{"imports":{"three":"/three.js"}}</script><script type="module" src="/harness.js"></script>' });
      if (url.pathname === "/three.js") return void request.respond({ status: 200, contentType: "text/javascript", body: threeModule });
      if (url.pathname === "/three.core.js") return void request.respond({ status: 200, contentType: "text/javascript", body: threeCoreModule });
      if (url.pathname === "/director-camera.js") return void request.respond({ status: 200, contentType: "text/javascript", body: cameraModule });
      if (url.pathname === "/harness.js") return void request.respond({ status: 200, contentType: "text/javascript", body: harness });
      if (url.pathname === "/favicon.ico") return void request.respond({ status: 204, body: "" });
      return void request.abort();
    });
    try {
      await page.goto("http://camera.test/", { waitUntil: "domcontentloaded" });
      try { await page.waitForFunction(() => Boolean((window as any).__cameraTest), { timeout: 5_000 }); }
      catch (error) { throw new Error(`${error instanceof Error ? error.message : String(error)}; ${errors.join(" | ")}`); }
      expect(await page.$eval("#camera", element => ({ tabIndex: (element as HTMLElement).tabIndex, enabled: (window as any).__cameraTest.controls.enabled }))).toEqual({ tabIndex: 0, enabled: false });
      expect(await page.evaluate(() => (window as any).__cameraTest.defaultFree)).toBe(true);
      const wheelStart = await page.evaluate(() => ({ position: (window as any).__cameraTest.camera.position.toArray(), active: (document.activeElement as HTMLElement)?.id || "" }));
      expect(wheelStart.active).not.toBe("camera");
      await page.mouse.move(200, 150);
      await page.mouse.wheel({ deltaY: -100 });
      const wheelIn = await page.evaluate(() => (window as any).__cameraTest.camera.position.toArray());
      expect(wheelIn[2]).toBeLessThan(wheelStart.position[2]);
      await page.mouse.wheel({ deltaY: 100 });
      const wheelOut = await page.evaluate(() => (window as any).__cameraTest.camera.position.toArray());
      expect(wheelOut[2]).toBeGreaterThan(wheelIn[2]);
      await page.mouse.move(100, 100);
      await page.mouse.down({ button: "right" });
      await page.mouse.move(130, 90);
      await page.mouse.up({ button: "right" });
      const looked = await page.evaluate(() => ({ x: (window as any).__cameraTest.camera.rotation.x, y: (window as any).__cameraTest.camera.rotation.y }));
      expect(Math.abs(looked.x) + Math.abs(looked.y)).toBeGreaterThan(0);
      const before = await page.evaluate(() => (window as any).__cameraTest.camera.position.toArray());
      await page.keyboard.down("w");
      await new Promise(resolve => setTimeout(resolve, 120));
      await page.keyboard.up("w");
      const moved = await page.evaluate(() => (window as any).__cameraTest.camera.position.toArray());
      expect(moved[2]).toBeLessThan(before[2]);
      expect(moved[1]).not.toBe(before[1]);
      await page.evaluate(() => {
        const test = (window as any).__cameraTest;
        test.camera.lookAt(test.camera.position.x + 10, test.camera.position.y, test.camera.position.z);
      });
      const restoredStart = await page.evaluate(() => (window as any).__cameraTest.camera.position.toArray());
      await page.keyboard.down("w");
      await new Promise(resolve => setTimeout(resolve, 100));
      await page.keyboard.up("w");
      const restoredMove = await page.evaluate(() => (window as any).__cameraTest.camera.position.toArray());
      expect(restoredMove[0]).toBeGreaterThan(restoredStart[0]);
      const boostStart = await page.evaluate(() => (window as any).__cameraTest.camera.position.toArray());
      await page.keyboard.down("Shift");
      await page.keyboard.down("w");
      await new Promise(resolve => setTimeout(resolve, 100));
      await page.keyboard.up("Shift");
      const boostEnd = await page.evaluate(() => (window as any).__cameraTest.camera.position.toArray());
      await new Promise(resolve => setTimeout(resolve, 100));
      await page.keyboard.up("w");
      const releasedEnd = await page.evaluate(() => (window as any).__cameraTest.camera.position.toArray());
      expect(Math.hypot(boostEnd[0] - boostStart[0], boostEnd[1] - boostStart[1], boostEnd[2] - boostStart[2])).toBeGreaterThan(Math.hypot(releasedEnd[0] - boostEnd[0], releasedEnd[1] - boostEnd[1], releasedEnd[2] - boostEnd[2]));
      await page.keyboard.down("w");
      await page.keyboard.press("Escape");
      await page.evaluate(() => { window.dispatchEvent(new Event("blur")); (document.activeElement as HTMLElement)?.blur(); });
      const stoppedAt = await page.evaluate(() => (window as any).__cameraTest.camera.position.toArray());
      await page.keyboard.down("w");
      await new Promise(resolve => setTimeout(resolve, 120));
      await page.keyboard.up("w");
      expect(await page.evaluate(() => (window as any).__cameraTest.camera.position.toArray())).toEqual(stoppedAt);
      // Fixed frame steps isolate modifier behavior from CI timing jitter.
      await page.evaluate(async () => {
        const test = (window as any).__cameraTest;
        test.controller.dispose();
        const { setupDirectorCamera } = test;
        let tick: (time: number) => void, time = 0;
        test.controller = setupDirectorCamera({ camera: test.camera, controls: test.controls, element: document.getElementById('camera'), onFrame: (next: typeof tick) => { tick = next; } });
        test.step = () => { const before = test.camera.position.clone(); tick(time += 100); return before.distanceTo(test.camera.position); };
        tick!(0);
        document.body.append(Object.assign(document.createElement('input'), { id: 'draft', value: 'untouched' }));
      });
      const step = () => page.evaluate(() => (window as any).__cameraTest.step());
      await page.focus('#camera'); await page.keyboard.down('w');
      const normal = await step();
      await page.keyboard.down('Control'); expect(await step()).toBeCloseTo(normal);
      await page.keyboard.up('Control');
      for (const key of ['ShiftLeft', 'ShiftRight'] as const) {
        await page.keyboard.down(key); expect(await step()).toBeCloseTo(normal * 4);
        await page.keyboard.up(key); expect(await step()).toBeCloseTo(normal);
      }
      await page.keyboard.up('w');
      await page.focus('#draft'); await page.keyboard.down('ShiftLeft');
      await page.keyboard.down('ArrowLeft'); expect(await step()).toBe(0); await page.keyboard.up('ArrowLeft');
      // Shift was pressed before the viewport received focus.
      await page.focus('#camera'); await page.keyboard.down('w'); expect(await step()).toBeCloseTo(normal * 4);
      await page.focus('#draft'); expect(await step()).toBe(0);
      await page.keyboard.up('w'); await page.keyboard.up('ShiftLeft');
      expect(await page.$eval('#draft', input => (input as HTMLInputElement).value)).toBe('untouched');
      expect(errors).toEqual([]);
    } finally { await page.close(); }
  }, 30_000);
});
