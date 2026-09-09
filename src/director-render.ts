import puppeteer, { type Browser, type Page } from "puppeteer";
import type { DirectorCaptureResult, DirectorScene } from "./director.js";

type Entry = { page: Page; busy: boolean; timer?: NodeJS.Timeout };
export type DirectorRendererOptions = {
  viewerUrl?: string;
  /** Retained for callers that configured the old sprite renderer. It is no longer used. */
  avatarViewerUrl?: string;
  outfitLookup?: (id: string) => Promise<unknown>;
  launch?: typeof puppeteer.launch;
  settleMs?: number;
  maxPages?: number;
};

const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

function dimensions(width: number, height: number) {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 || width > 8192 || height > 8192) {
    throw new Error("director capture dimensions must be positive integers no larger than 8192");
  }
  return { width, height };
}

function pngBuffer(dataUrl: unknown, expected: { width: number; height: number }): Buffer {
  if (typeof dataUrl !== "string") throw new Error("director capture did not return a PNG data URL");
  const match = /^data:image\/png;base64,([A-Za-z0-9+/]+={0,2})$/.exec(dataUrl);
  if (!match) throw new Error("director capture did not return a PNG data URL");
  const bytes = Buffer.from(match[1], "base64");
  if (bytes.length < 33 || !bytes.subarray(0, 8).equals(PNG_SIGNATURE)) throw new Error("director capture returned invalid PNG bytes");
  if (bytes.readUInt32BE(8) !== 13 || bytes.toString("ascii", 12, 16) !== "IHDR") throw new Error("director capture returned PNG without IHDR");
  const width = bytes.readUInt32BE(16), height = bytes.readUInt32BE(20);
  if (width !== expected.width || height !== expected.height) throw new Error(`director capture size mismatch: got ${width}x${height}, expected ${expected.width}x${expected.height}`);
  return bytes;
}

export class DirectorRenderer {
  private readonly viewerUrl: string;
  private readonly outfitLookup?: (id: string) => Promise<unknown>;
  private readonly launch: typeof puppeteer.launch;
  private readonly settleMs: number;
  private readonly maxPages: number;
  private browser?: Promise<Browser>;
  private entries = new Map<string, Entry>();
  private tail: Promise<void> = Promise.resolve();
  private closed = false;

  constructor(options: DirectorRendererOptions = {}) {
    this.viewerUrl = options.viewerUrl ?? "http://127.0.0.1:8642/director.html";
    this.outfitLookup = options.outfitLookup ?? (async (id) => {
      const url = new URL("/avatar/library", this.viewerUrl);
      url.searchParams.set("id", id);
      const response = await fetch(url);
      if (!response.ok) throw new Error(`avatar library lookup failed (HTTP ${response.status})`);
      const body = await response.json() as { outfits?: Array<{ id: string; outfit: unknown }> };
      return body.outfits?.find((entry) => entry.id === id)?.outfit;
    });
    this.launch = options.launch ?? puppeteer.launch;
    this.settleMs = options.settleMs ?? 250;
    this.maxPages = Math.min(4, Math.max(1, options.maxPages ?? 2));
  }

  private async resolveScene(scene: DirectorScene): Promise<DirectorScene> {
    const resolved = structuredClone(scene);
    await Promise.all(resolved.cast.map(async (cast) => {
      if (cast.outfit || !cast.outfitId) return;
      if (!this.outfitLookup) throw new Error(`no outfit lookup configured for ${cast.outfitId}`);
      const outfit = await this.outfitLookup(cast.outfitId);
      if (!outfit) throw new Error(`saved outfit ${cast.outfitId} was not found`);
      cast.outfit = outfit as NonNullable<typeof cast.outfit>;
    }));
    return resolved;
  }

  async capture(scene: DirectorScene, options: { width: number; height: number; id: string }): Promise<DirectorCaptureResult> {
    if (this.closed) throw new Error("director renderer is closed");
    const size = dimensions(options.width, options.height);
    const resolvedScene = await this.resolveScene(scene);
    const entry = await this.acquire(options.id);
    try {
      await entry.page.setViewport({ ...size, deviceScaleFactor: 1 });
      const url = new URL(this.viewerUrl);
      url.searchParams.set("capture", "1");
      await entry.page.goto(url.toString(), { waitUntil: "domcontentloaded" });
      const viewport = await entry.page.waitForSelector("#director-viewport", { visible: true });
      if (!viewport) throw new Error("director viewport did not load");
      await entry.page.waitForFunction(() => Boolean((globalThis as any).__buildkitDirectorReady));
      await entry.page.evaluate(async (value) => {
        const setScene = (globalThis as any).__buildkitDirectorSetScene;
        if (typeof setScene !== "function") throw new Error("director scene bridge is unavailable");
        await setScene(value);
      }, resolvedScene);
      if (this.settleMs > 0) await new Promise((resolve) => setTimeout(resolve, this.settleMs));
      const captured = await entry.page.evaluate((value) => {
        const capture = (globalThis as any).__buildkitDirectorCapture;
        if (typeof capture !== "function") throw new Error("director capture is unavailable");
        return capture(value);
      }, size) as { width?: number; height?: number; dataUrl?: string };
      if (captured?.width !== size.width || captured?.height !== size.height) {
        throw new Error(`director capture size mismatch: got ${captured?.width ?? "unknown"}x${captured?.height ?? "unknown"}, expected ${size.width}x${size.height}`);
      }
      return { png: pngBuffer(captured.dataUrl, size), sprites: [] };
    } finally {
      entry.busy = false;
      if (!this.closed) {
        entry.timer = setTimeout(() => void this.closeEntry(options.id, entry), 60_000);
        entry.timer.unref?.();
      }
    }
  }

  close(): Promise<void> {
    this.closed = true;
    for (const entry of this.entries.values()) clearTimeout(entry.timer);
    const pages = [...this.entries.values()].map((entry) => Promise.resolve(entry.page.close()).catch(() => {}));
    this.entries.clear();
    return Promise.all([this.tail.catch(() => {}), ...pages, this.browser?.then((browser) => Promise.resolve(browser.close())).catch(() => {})]).then(() => undefined);
  }

  private async acquire(id: string): Promise<Entry> {
    const previous = this.tail; let release!: () => void; this.tail = new Promise((resolve) => { release = resolve; }); await previous;
    try {
      if (this.closed) throw new Error("director renderer is closed");
      const existing = this.entries.get(id); if (existing) { if (existing.busy) throw new Error(`director render already running for shot ${id}`); clearTimeout(existing.timer); existing.busy = true; return existing; }
      if (this.entries.size >= this.maxPages) { const idle = [...this.entries.entries()].find(([, entry]) => !entry.busy); if (!idle) throw new Error(`director renderer is at its ${this.maxPages}-page limit`); await this.closeEntry(idle[0], idle[1]); }
      if (!this.browser) {
        const opening = this.launch({ headless: true, handleSIGINT: false, handleSIGTERM: false, handleSIGHUP: false });
        this.browser = opening;
        void opening.catch(() => { if (this.browser === opening) this.browser = undefined; });
      }
      const browser = await this.browser;
      if (this.closed) throw new Error("director renderer is closed");
      const page = await browser.newPage();
      if (this.closed) { await page.close().catch(() => {}); throw new Error("director renderer is closed"); }
      const entry = { page, busy: true };
      this.entries.set(id, entry); return entry;
    } finally { release(); }
  }

  private async closeEntry(id: string, entry: Entry) { if (entry.busy || this.entries.get(id) !== entry) return; clearTimeout(entry.timer); this.entries.delete(id); await entry.page.close().catch(() => {}); }
}
