import { describe, expect, it, vi } from "vitest";
import { DirectorRenderer } from "../src/director-render.js";
import { DEFAULT_DIRECTOR_SCENE } from "../src/director.js";

function pngDataUrl(width: number, height: number) {
  const bytes = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64");
  bytes.writeUInt32BE(width, 16); bytes.writeUInt32BE(height, 20);
  return `data:image/png;base64,${bytes.toString("base64")}`;
}

function fakeBrowser() {
  const viewport = {};
  const evaluateCalls: unknown[][] = [];
  const page: any = {
    setViewport: vi.fn(), goto: vi.fn(), waitForSelector: vi.fn(async () => viewport),
    waitForFunction: vi.fn(), evaluate: vi.fn(async (_fn: unknown, value: any) => {
      evaluateCalls.push([_fn, value]);
      return value?.width ? { width: value.width, height: value.height, dataUrl: pngDataUrl(value.width, value.height) } : undefined;
    }), close: vi.fn(),
  };
  const browser: any = { newPage: vi.fn(async () => page), close: vi.fn() };
  return { browser, page, viewport, evaluateCalls };
}

describe("DirectorRenderer", () => {
  it("retries a failed browser launch and never starts after close during outfit lookup", async () => {
    const { browser } = fakeBrowser();
    const launch = vi.fn().mockRejectedValueOnce(new Error("launch failed")).mockResolvedValue(browser);
    const renderer = new DirectorRenderer({ launch: launch as never, settleMs: 0 });
    const scene = { ...DEFAULT_DIRECTOR_SCENE, cast: [] };
    await expect(renderer.capture(scene, { id: "retry", width: 320, height: 200 })).rejects.toThrow("launch failed");
    await renderer.capture(scene, { id: "retry", width: 320, height: 200 });
    expect(launch).toHaveBeenCalledTimes(2);
    await renderer.close();

    let resolve!: (outfit: unknown) => void;
    const stoppedLaunch = vi.fn();
    const stopped = new DirectorRenderer({ launch: stoppedLaunch as never, outfitLookup: () => new Promise(done => { resolve = done; }) });
    const capture = stopped.capture({ ...scene, cast: [{ ...DEFAULT_DIRECTOR_SCENE.cast[0], outfitId: "saved", outfit: undefined }] }, { id: "stopped", width: 320, height: 200 });
    await stopped.close();
    resolve({ assets: [] });
    await expect(capture).rejects.toThrow("closed");
    expect(stoppedLaunch).not.toHaveBeenCalled();
  });
  it("captures the real renderer data URL and never screenshots the DOM", async () => {
    const { browser, page, viewport, evaluateCalls } = fakeBrowser();
    const renderer = new DirectorRenderer({ launch: vi.fn(async () => browser) as never, settleMs: 0 });
    const scene = { ...DEFAULT_DIRECTOR_SCENE, cast: [] };
    const result = await renderer.capture(scene, { id: "shot", width: 640, height: 360 });
    expect(result.png).toEqual(Buffer.from(pngDataUrl(640, 360).split(",")[1], "base64"));
    expect(result.sprites).toEqual([]);
    expect(page.setViewport).toHaveBeenCalledWith({ width: 640, height: 360, deviceScaleFactor: 1 });
    expect(page.goto.mock.calls[0][0]).toContain("/director.html?capture=1");
    expect(page.waitForSelector).toHaveBeenCalledWith("#director-viewport", { visible: true });
    expect(evaluateCalls[1][1]).toEqual({ width: 640, height: 360 });
    expect(page.screenshot).toBeUndefined();
    await renderer.close();
    expect(browser.close).toHaveBeenCalledOnce();
    expect(viewport).toBeDefined();
  });

  it("resolves outfit IDs into a cloned scene without mutating caller input or opening avatar pages", async () => {
    const { browser, page, evaluateCalls } = fakeBrowser();
    const outfit = { assets: [{ id: 123, typeId: 8 }] };
    const outfitLookup = vi.fn(async (id: string) => id === "saved" ? outfit : undefined);
    const renderer = new DirectorRenderer({ launch: vi.fn(async () => browser) as never, outfitLookup, settleMs: 0 });
    const scene = { ...DEFAULT_DIRECTOR_SCENE, cast: [{ ...DEFAULT_DIRECTOR_SCENE.cast[0], outfitId: "saved", outfit: undefined }] };
    await renderer.capture(scene, { id: "resolved", width: 320, height: 200 });
    expect(outfitLookup).toHaveBeenCalledWith("saved");
    expect((evaluateCalls[0][1] as any).cast[0].outfit).toEqual(outfit);
    expect(scene.cast[0].outfit).toBeUndefined();
    expect(browser.newPage).toHaveBeenCalledOnce();
    await renderer.close();
  });

  it("rejects invalid capture input and invalid renderer output", async () => {
    const { browser, page } = fakeBrowser();
    const renderer = new DirectorRenderer({ launch: vi.fn(async () => browser) as never, settleMs: 0 });
    await expect(renderer.capture({ ...DEFAULT_DIRECTOR_SCENE, cast: [] }, { id: "bad", width: 0, height: 200 })).rejects.toThrow(/positive integers/);
    page.evaluate.mockImplementationOnce(async () => undefined).mockImplementationOnce(async () => ({ width: 320, height: 200, dataUrl: "data:image/png;base64,not-png" }));
    await expect(renderer.capture({ ...DEFAULT_DIRECTOR_SCENE, cast: [] }, { id: "invalid", width: 320, height: 200 })).rejects.toThrow(/PNG/);
    await renderer.close();
  });
});
