import puppeteer, { type Browser, type Page } from "puppeteer";
import { saveGeneratedFiles } from "./generated-files.js";

export type StageCameraAngle = {
  azimuth: number;
  elevation: number;
};
export type StageCaptureOptions = { width?: number; height?: number; opIndex?: number };
export type MirrorCamera = { position: number[]; lookAt: number[]; fov?: number };
export type MirrorCaptureOptions = { width?: number; height?: number; focusPath?: string; cameras?: MirrorCamera[] };
type CaptureOptions = StageCaptureOptions & MirrorCaptureOptions & { mirrorSnapshot?: Record<string, unknown> };

type SessionPage = {
  page: Page;
  busy: boolean;
  lastUsed: number;
  idleTimer?: NodeJS.Timeout;
};

export type StageRendererOptions = {
  viewerUrl?: string;
  idleTimeoutMs?: number;
  settleMs?: number;
  maxPages?: number;
  launch?: typeof puppeteer.launch;
};

const DEFAULT_ANGLE: StageCameraAngle = { azimuth: 45, elevation: 25 };

export class StageRenderer {
  private readonly viewerUrl: string;
  private readonly idleTimeoutMs: number;
  private readonly settleMs: number;
  private readonly maxPages: number;
  private readonly launch: typeof puppeteer.launch;
  private readonly sessions = new Map<string, SessionPage>();
  private browser?: Promise<Browser>;
  private acquireTail: Promise<void> = Promise.resolve();
  private closed = false;
  private closePromise?: Promise<void>;

  constructor(options: StageRendererOptions = {}) {
    this.viewerUrl = options.viewerUrl ?? "http://localhost:8642/stage.html";
    this.idleTimeoutMs = options.idleTimeoutMs ?? 60_000;
    this.settleMs = options.settleMs ?? 250;
    this.maxPages = Math.min(6, Math.max(1, options.maxPages ?? 6));
    this.launch = options.launch ?? puppeteer.launch;
  }

  async renderMirror(snapshot: Record<string, unknown>, angles?: StageCameraAngle[], options: MirrorCaptureOptions = {}): Promise<Buffer[]> {
    if (!Array.isArray(snapshot.parts)) throw new Error("Mirror snapshot must contain parts");
    if (options.cameras) {
      if (angles !== undefined || options.focusPath !== undefined) throw new Error("cameras cannot be combined with angles or focusPath");
      if (!options.cameras.length || options.cameras.length > 8) throw new Error("Provide 1 to 8 cameras");
      for (const camera of options.cameras) {
        if (![camera.position, camera.lookAt].every(v => Array.isArray(v) && v.length === 3 && v.every(Number.isFinite))) throw new Error("Camera position and lookAt must contain three finite coordinates");
        if (Math.hypot(...camera.position.map((v, i) => v - camera.lookAt[i])) < 0.001) throw new Error("Camera position and lookAt must be distinct");
        if (camera.fov !== undefined && (!Number.isFinite(camera.fov) || camera.fov < 10 || camera.fov > 120)) throw new Error("Camera fov must be from 10 to 120 degrees");
      }
    }
    return this.render("mirror", angles, { ...options, mirrorSnapshot: structuredClone(snapshot) });
  }

  async render(session: string, angles: StageCameraAngle[] = [DEFAULT_ANGLE], options: CaptureOptions = {}): Promise<Buffer[]> {
    if (!session.trim()) throw new Error("session is required");
    if (!angles.length) throw new Error("at least one camera angle is required");
    for (const value of [options.width, options.height]) if (value !== undefined && (!Number.isInteger(value) || value < 256 || value > 1600)) throw new Error("capture dimensions must be integers from 256 to 1600");
    if (options.opIndex !== undefined && (!Number.isInteger(options.opIndex) || options.opIndex < 0)) throw new Error("opIndex must be a non-negative integer");
    const key = options.mirrorSnapshot ? "mirror" : `stage:${session}`;
    const entry = await this.acquire(key);
    try {
      const images: Buffer[] = [];
      await entry.page.setViewport({ width: options.width ?? 800, height: options.height ?? 600, deviceScaleFactor: 1 });
      for (const angle of options.cameras ?? angles) images.push(await this.capture(entry.page, session, angle, options));
      return images;
    } finally {
      entry.busy = false;
      entry.lastUsed = Date.now();
      if (!this.closed) {
        entry.idleTimer = setTimeout(() => void this.closeIdle(key, entry), this.idleTimeoutMs);
        entry.idleTimer.unref?.();
      }
    }
  }

  async cleanupIdle(now = Date.now()): Promise<void> {
    if (this.closed) return;
    await Promise.all([...this.sessions].map(async ([session, entry]) => {
      if (!entry.busy && now - entry.lastUsed >= this.idleTimeoutMs) await this.closeIdle(session, entry);
    }));
  }

  async close(): Promise<void> {
    if (this.closePromise) return this.closePromise;
    this.closed = true;
    const entries = [...this.sessions.values()];
    this.sessions.clear();
    for (const entry of entries) clearTimeout(entry.idleTimer);
    const pages = Promise.all(entries.map(({ page }) => page.close().catch(() => {})));
    const browser = this.browser?.then((value) => value.close()).catch(() => {}) ?? Promise.resolve();
    this.closePromise = Promise.all([this.acquireTail.catch(() => {}), pages, browser]).then(() => undefined);
    return this.closePromise;
  }

  private async acquire(session: string): Promise<SessionPage> {
    const previous = this.acquireTail;
    let release!: () => void;
    this.acquireTail = new Promise<void>((resolve) => { release = resolve; });
    await previous;
    try {
      if (this.closed) throw new Error("stage renderer is closed");
      const existing = this.sessions.get(session);
      if (existing) {
        if (existing.busy) throw new Error(`stage render already running for session ${session}`);
        clearTimeout(existing.idleTimer);
        existing.busy = true;
        return existing;
      }

      if (this.sessions.size >= this.maxPages) {
        const idle = [...this.sessions.entries()]
          .filter(([, entry]) => !entry.busy)
          .sort((a, b) => a[1].lastUsed - b[1].lastUsed)[0];
        if (!idle) throw new Error(`stage renderer is at its ${this.maxPages}-page limit`);
        await this.closeIdle(idle[0], idle[1]);
        if (this.closed) throw new Error("stage renderer is closed");
      }

      if (this.closed) throw new Error("stage renderer is closed");
      if (!this.browser) {
        const opening = this.launch({ headless: true, protocolTimeout:600_000, handleSIGINT: false, handleSIGTERM: false, handleSIGHUP: false });
        this.browser = opening;
        void opening.catch(() => { if (this.browser === opening) this.browser = undefined; });
      }
      const browser = await this.browser;
      if (this.closed) throw new Error("stage renderer is closed");
      const page = await browser.newPage();
      if (this.closed) {
        await page.close().catch(() => {});
        throw new Error("stage renderer is closed");
      }
      const entry: SessionPage = { page, busy: true, lastUsed: Date.now() };
      this.sessions.set(session, entry);
      return entry;
    } finally {
      release();
    }
  }

  private async capture(page: Page, session: string, angle: StageCameraAngle | MirrorCamera, options: CaptureOptions): Promise<Buffer> {
    const { opIndex, mirrorSnapshot, focusPath } = options;
    const url = new URL(this.viewerUrl);
    url.searchParams.set("session", session);
    if (mirrorSnapshot) { url.searchParams.set("mirror", "1"); url.searchParams.set("capture", "1"); }
    await page.goto(url.toString(), { waitUntil: "domcontentloaded" });
    const viewport = await page.waitForSelector("#stage-viewport", { visible: true });
    if (!viewport) throw new Error("stage viewport did not load");
    if (mirrorSnapshot) {
      await page.waitForFunction(() => typeof (globalThis as any).__buildkitSetMirrorSnapshot === "function", { timeout: 10_000 });
      await page.evaluate((snapshot) => (globalThis as any).__buildkitSetMirrorSnapshot(snapshot), mirrorSnapshot);
    } else await page.waitForFunction(
      (id) => (globalThis as { __buildkitStageReady?: { session?: string } }).__buildkitStageReady?.session === id,
      { timeout: 10_000 },
      session,
    );
    if (this.settleMs > 0) await new Promise((resolve) => setTimeout(resolve, this.settleMs));

    const orbit = "position" in angle ? DEFAULT_ANGLE : angle;
    const azimuth = Number.isFinite(orbit.azimuth) ? orbit.azimuth : DEFAULT_ANGLE.azimuth;
    const elevation = Number.isFinite(orbit.elevation)
      ? Math.max(-85, Math.min(85, orbit.elevation))
      : DEFAULT_ANGLE.elevation;
    await page.evaluate(async (view) => {
      const capture = (globalThis as { __buildkitCapture?: (angle: StageCameraAngle) => Promise<unknown> }).__buildkitCapture;
      if (!capture) throw new Error("stage capture camera is unavailable");
      await capture(view);
    }, { azimuth, elevation, ...("position" in angle ? { camera: angle } : {}), ...(opIndex === undefined ? {} : { opIndex }), ...(focusPath === undefined ? {} : { focusPath }) });
    const image = Buffer.from(await viewport.screenshot({ type: "png" }));
    await saveGeneratedFiles("stage-captures", [{ name: "capture.png", source: image }]);
    return image;
  }

  private async closeIdle(session: string, entry: SessionPage): Promise<void> {
    if (entry.busy || this.sessions.get(session) !== entry) return;
    clearTimeout(entry.idleTimer);
    this.sessions.delete(session);
    await entry.page.close().catch(() => {});
  }
}
