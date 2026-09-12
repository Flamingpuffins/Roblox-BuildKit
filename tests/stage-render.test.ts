import { describe, expect, it, vi } from "vitest";
import { StageRenderer } from "../src/stage-render.js";

function fakePuppeteer(screenshot = async () => Uint8Array.from([1, 2, 3])) {
  const pages: any[] = [];
  const browser = {
    newPage: vi.fn(async () => {
      const page = {
        setViewport: vi.fn(async () => {}),
        goto: vi.fn(async () => {}),
        waitForSelector: vi.fn(async () => ({
          boundingBox: vi.fn(async () => ({ x: 0, y: 0, width: 800, height: 600 })),
          screenshot: vi.fn(screenshot),
        })),
        waitForFunction: vi.fn(async () => {}),
        evaluate: vi.fn(async () => {}),
        mouse: { move: vi.fn(async () => {}), down: vi.fn(async () => {}), up: vi.fn(async () => {}) },
        close: vi.fn(async () => {}),
      };
      pages.push(page);
      return page;
    }),
    close: vi.fn(async () => {}),
  };
  return { pages, browser, launch: vi.fn(async () => browser) };
}

describe("StageRenderer", () => {
  it("pins one supplied Mirror snapshot across angles and isolates its page from Stage", async () => {
    const fake=fakePuppeteer();
    const renderer=new StageRenderer({launch:fake.launch as never,settleMs:0});
    const snapshot={parts:[{path:'Workspace.Bridge'}],coverage:'complete'};
    await renderer.renderMirror(snapshot,[{azimuth:0,elevation:20},{azimuth:90,elevation:30}],{focusPath:'Workspace.Bridge'});
    expect(fake.pages[0].goto.mock.calls.every((call:any[])=>call[0].includes('mirror=1&capture=1'))).toBe(true);
    expect(fake.pages[0].evaluate.mock.calls.map((call:any[])=>call[1])).toEqual([
      snapshot,{azimuth:0,elevation:20,focusPath:'Workspace.Bridge'},snapshot,{azimuth:90,elevation:30,focusPath:'Workspace.Bridge'},
    ]);
    await renderer.render('mirror');
    expect(fake.pages).toHaveLength(2);
    expect(fake.pages[1].goto.mock.calls[0][0]).not.toContain('mirror=1');
    await expect(renderer.renderMirror({})).rejects.toThrow('parts');
    await renderer.close();
  });
  it("retries a failed browser launch", async () => {
    const fake = fakePuppeteer();
    fake.launch.mockRejectedValueOnce(new Error("launch failed"));
    const renderer = new StageRenderer({ launch: fake.launch as never, settleMs: 0 });
    await expect(renderer.render("retry")).rejects.toThrow("launch failed");
    await renderer.render("retry");
    expect(fake.launch).toHaveBeenCalledTimes(2);
    await renderer.close();
  });
  it("supports bounded image dimensions and a focused operation", async () => {
    const fake = fakePuppeteer();
    const renderer = new StageRenderer({ launch: fake.launch as never, settleMs: 0 });
    await renderer.render("focus", undefined, { width: 480, height: 320, opIndex: 2 });
    expect(fake.pages[0].setViewport).toHaveBeenCalledWith({ width: 480, height: 320, deviceScaleFactor: 1 });
    expect(fake.pages[0].evaluate).toHaveBeenCalledWith(expect.any(Function), { azimuth: 45, elevation: 25, opIndex: 2 });
    await expect(renderer.render("focus", undefined, { width: 0 })).rejects.toThrow("dimensions");
    await expect(renderer.render("focus", undefined, { opIndex: -1 })).rejects.toThrow("opIndex");
    await renderer.close();
  });
  it("calls the capture hook with normalized angles and awaits it", async () => {
    const fake = fakePuppeteer();
    const renderer = new StageRenderer({ launch: fake.launch as never, settleMs: 0 });
    await renderer.render("angles", [{ azimuth: NaN, elevation: 100 }, { azimuth: -90, elevation: NaN }]);
    expect(fake.pages[0].evaluate.mock.calls.map((call: any[]) => call[1])).toEqual([
      { azimuth: 45, elevation: 85 }, { azimuth: -90, elevation: 25 },
    ]);
    const invoke = fake.pages[0].evaluate.mock.calls[0][0];
    await expect(invoke({ azimuth: 0, elevation: 0 })).rejects.toThrow("capture camera is unavailable");
    const capture = vi.fn(async () => {});
    vi.stubGlobal("__buildkitCapture", capture);
    try {
      await invoke({ azimuth: 180, elevation: 0 });
      expect(capture).toHaveBeenCalledWith({ azimuth: 180, elevation: 0 });
    } finally { vi.unstubAllGlobals(); await renderer.close(); }
  });

  it("shares one browser, reuses a session page, and includes the session URL", async () => {
    const fake = fakePuppeteer();
    const renderer = new StageRenderer({ launch: fake.launch as never, settleMs: 0 });
    await renderer.render("prop one");
    await renderer.render("prop one", [{ azimuth: 90, elevation: 20 }]);

    expect(fake.launch).toHaveBeenCalledTimes(1);
    expect(fake.browser.newPage).toHaveBeenCalledTimes(1);
    expect(fake.pages[0].goto).toHaveBeenLastCalledWith(
      "http://localhost:8642/stage.html?session=prop+one",
      { waitUntil: "domcontentloaded" },
    );
    expect(fake.pages[0].evaluate).toHaveBeenLastCalledWith(expect.any(Function), { azimuth: 90, elevation: 20 });
    expect(fake.pages[0].mouse.down).not.toHaveBeenCalled();
    await renderer.close();
    expect(fake.browser.close).toHaveBeenCalledOnce();
  });

  it("caps pages at six and evicts the oldest idle session", async () => {
    const fake = fakePuppeteer();
    const renderer = new StageRenderer({ launch: fake.launch as never, settleMs: 0, idleTimeoutMs: 60_000 });
    for (let index = 0; index < 7; index += 1) await renderer.render(`session-${index}`);

    expect(fake.browser.newPage).toHaveBeenCalledTimes(7);
    expect(fake.pages[0].close).toHaveBeenCalledOnce();
    await renderer.close();
  });

  it("rejects a seventh concurrent session while all six pages are busy", async () => {
    let release!: (image: Uint8Array) => void;
    const screenshot = new Promise<Uint8Array>((resolve) => { release = resolve; });
    const fake = fakePuppeteer(() => screenshot);
    const renderer = new StageRenderer({ launch: fake.launch as never, settleMs: 0 });
    const active = Array.from({ length: 6 }, (_, index) => renderer.render(`active-${index}`));
    await vi.waitFor(() => expect(fake.browser.newPage).toHaveBeenCalledTimes(6));

    await expect(renderer.render("overflow")).rejects.toThrow("6-page limit");
    release(Uint8Array.from([1]));
    await Promise.all(active);
    await renderer.close();
  });

  it("closes idle pages and cleanly shuts down", async () => {
    const fake = fakePuppeteer();
    const renderer = new StageRenderer({ launch: fake.launch as never, settleMs: 0, idleTimeoutMs: 10 });
    await renderer.render("idle");
    await renderer.cleanupIdle(Date.now() + 11);
    expect(fake.pages[0].close).toHaveBeenCalledOnce();

    await renderer.close();
    expect(fake.browser.close).toHaveBeenCalledOnce();
  });

  it("closes safely when shutdown races a deferred browser launch", async () => {
    const fake = fakePuppeteer();
    let resolveLaunch!: (browser: typeof fake.browser) => void;
    const launch = vi.fn((options: unknown) => {
      expect(options).toEqual({ headless: true, protocolTimeout:600_000, handleSIGINT: false, handleSIGTERM: false, handleSIGHUP: false });
      return new Promise<typeof fake.browser>((resolve) => { resolveLaunch = resolve; });
    });
    const renderer = new StageRenderer({ launch: launch as never, settleMs: 0 });
    const render = renderer.render("launch-race");
    await vi.waitFor(() => expect(launch).toHaveBeenCalledOnce());

    const closing = renderer.close();
    resolveLaunch(fake.browser);
    await expect(render).rejects.toThrow("closed");
    await closing;
    expect(fake.browser.close).toHaveBeenCalledOnce();
  });

  it("closes safely when shutdown races a deferred newPage", async () => {
    const fake = fakePuppeteer();
    let resolvePage!: (page: any) => void;
    fake.browser.newPage.mockImplementationOnce(() => new Promise((resolve) => { resolvePage = resolve; }));
    const renderer = new StageRenderer({ launch: fake.launch as never, settleMs: 0 });
    const render = renderer.render("page-race");
    await vi.waitFor(() => expect(fake.browser.newPage).toHaveBeenCalledOnce());

    const closing = renderer.close();
    const page = { close: vi.fn(async () => {}) };
    resolvePage(page);
    await expect(render).rejects.toThrow("closed");
    await closing;
    expect(page.close).toHaveBeenCalledOnce();
    expect(fake.browser.close).toHaveBeenCalledOnce();
  });
});
