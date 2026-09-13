import { createHash } from "node:crypto";
import { readdir, readFile, realpath, stat } from "node:fs/promises";
import path from "node:path";
import { saveGeneratedFiles } from "./generated-files.js";
import puppeteer, { type Browser } from "puppeteer";
import { exportReactLua } from "./ui-react-export.js";
import type { UiDocument } from "./ui-workbench.js";
import { hudLayout } from "./ui-hud-layout.js";
import type { UiLibraryStore } from "./ui-library.js";

type HudSnapshot = { revision: number; document: UiDocument | null };
export function hudReactBundle(snapshot: HudSnapshot): ReactBundle {
  if (!snapshot.document) throw new Error("Build or load a HUD document first");
  const exported = exportReactLua(snapshot.document, snapshot.revision, { includeMountExample: false, includeStory: true, placeholderImages: true });
  if (!exported.files.length) throw new Error(exported.diagnostics.map(d => d.message).join("; "));
  const base = "ReplicatedStorage/BuildKitHud/";
  const modules = Object.fromEntries(exported.files.map(file => [base + file.name.replace(/\.luau$/, ""), file.source]));
  return { root: "", revision: `hud-${snapshot.revision}-` + createHash("sha256").update(JSON.stringify(modules)).digest("hex"), modules, stories: Object.keys(modules).filter(id => id.endsWith(".story")) };
}

export type ReactBundle = { revision: string; root: string; modules: Record<string, string>; stories: string[] };
const ignored = new Set([".git", "node_modules", ".codex", ".agents"]);
// Paths use service ancestors, matching the project's synced hierarchy. Never execute files here.
export function modulePath(relative: string): string | null {
  const parts = relative.replaceAll("\\", "/").split("/");
  const start = parts.findIndex(p => ["StarterPlayerScripts", "ReplicatedStorage", "StarterGui", "ReplicatedFirst"].includes(p));
  if (start < 0 || !/\.luau?$/.test(parts.at(-1)!)) return null;
  const leaf = parts.pop()!;
  if (/\.(client|legacy|server)\.luau?$/.test(leaf)) return null;
  const name = leaf.replace(/\.luau?$/, "");
  if (name !== "init") parts.push(name);
  return parts.slice(start).join("/");
}

export async function readReactBundle(directory: string): Promise<ReactBundle> {
  if (!path.isAbsolute(directory)) throw new Error("Choose an absolute synced workspace directory");
  const root = await realpath(directory);
  if (!(await stat(root)).isDirectory()) throw new Error("Workspace must be a directory");
  const modules: Record<string, string> = Object.create(null);
  let bytes = 0, visited = 0;
  async function visit(dir: string) {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      if (++visited > 6000) throw new Error("Workspace exceeds 6000 entries; select the Synced folder");
      if (entry.isSymbolicLink() || ignored.has(entry.name)) continue;
      const file = path.join(dir, entry.name);
      // Re-check containment after resolving junctions as well as ordinary symlinks.
      const resolved = await realpath(file);
      const relative = path.relative(root, resolved);
      if (relative.startsWith("..") || path.isAbsolute(relative)) continue;
      if (entry.isDirectory()) { await visit(file); continue; }
      const id = modulePath(path.relative(root, file));
      if (!id) continue;
      if (Object.hasOwn(modules, id)) throw new Error(`Duplicate module path: ${id}`);
      if ((await stat(file)).size > 512 * 1024) throw new Error(`Module too large: ${id}`);
      const source = await readFile(file, "utf8");
      if(Buffer.byteLength(source)>512*1024)throw new Error(`Module too large: ${id}`);
      bytes += Buffer.byteLength(source);
      if (bytes > 8 * 1024 * 1024 || Object.keys(modules).length >= 1024) throw new Error("Workspace exceeds 8 MiB / 1024 modules");
      modules[id] = source;
    }
  }
  await visit(root);
  const ordered = Object.fromEntries(Object.entries(modules).sort(([a], [b]) => a.localeCompare(b)));
  const revision = createHash("sha256").update(JSON.stringify(ordered)).digest("hex");
  return { revision, root, modules: ordered, stories: Object.keys(ordered).filter(id => id.endsWith(".story")) };
}

export class ReactWorkspace {
  private root = "";
  private story = "";
  private controls: Record<string, string | number | boolean> = {};
  private sequence = 0;
  private queued=0;
  private tail: Promise<unknown> = Promise.resolve();
  private browser?: Promise<Browser>;
  private closed = false;
  private source: "workspace" | "hud" = "workspace";
  constructor(private readonly viewerUrl: string, private readonly readHud?: () => HudSnapshot, private readonly library?: UiLibraryStore) {}
  async state() {
    // Selection can change while workspace files are read; never mix two selections.
    const { source, root, story, controls, sequence } = this;
    const hud = source === "hud" ? this.readHud?.() : undefined;
    if (source === "hud" && !hud) throw new Error("HUD builder is unavailable");
    const bundle = hud ? hudReactBundle(hud) : root ? await readReactBundle(root) : null;
    return { revision: `${sequence}:${bundle?.revision ?? "none"}`, bundle, source, hudRevision: hud?.revision, story: hud ? bundle!.stories[0] : story, controls, hudLayout: hudLayout({ width: 1100, height: 720, ignoreInset: hud?.document?.root.ignoreInset }) };
  }
  action(args: { root?: string; story?: string; source?: "workspace" | "hud"; controls?: Record<string, string | number | boolean>; expectedRevision?: string; action: "state" | "select" | "render" | "librarySave" | "libraryLoad" | "libraryList"; id?: string; name?: string; category?: string; bucket?: "my" | "ai"; width?: number; height?: number; device?: "pc" | "mobile" | "console"; avoidDefaultHud?: boolean }): Promise<any> {
    if (this.closed) return Promise.reject(new Error("React workspace is closed"));
    if(this.queued>=8)return Promise.reject(new Error("Preview queue is full; retry after the current capture"));
    this.queued++;
    const operation = this.tail.then(async () => {
      if (this.closed) throw new Error("React workspace is closed");
      if (args.expectedRevision && args.expectedRevision !== (await this.state()).revision) throw new Error("Preview revision changed; refresh before editing controls");
      if (args.action.startsWith("library")) {
        if (!this.library) throw new Error("Shared UI library is unavailable");
        if (args.action === "libraryList") return { items: await this.library.list(), categories: await this.library.categoriesList() };
        if (args.action === "librarySave") {
          const state = await this.state();
          if (state.source !== "workspace" || !state.bundle?.stories.includes(state.story)) throw new Error("Select a workspace story before saving a linked React entry; save HUDs through the HUD library");
          return { item: await this.library.saveReact({ root: state.bundle.root, story: state.story, controls: state.controls, name: args.name, bucket: args.bucket, category: args.category }) };
        }
        const saved = await this.library.loadReact(args.id, args.bucket);
        args = { action: "select", root: saved.root, story: saved.story, controls: saved.controls, source: "workspace" };
      }
      if (args.source !== undefined || args.root !== undefined || args.story !== undefined || args.controls !== undefined) {
        const source = args.source ?? (args.root !== undefined ? "workspace" : this.source);
        if (source === "hud" && args.root !== undefined) throw new Error("HUD preview does not take a workspace root");
        const hud = source === "hud" ? this.readHud?.() : undefined;
        if (source === "hud" && !hud) throw new Error("HUD builder is unavailable");
        const bundle = hud ? hudReactBundle(hud) : await readReactBundle(args.root ?? this.root);
        const story = args.story ?? (hud || (args.root && args.root !== this.root) ? bundle.stories[0] : this.story) ?? "";
        if (!bundle.stories.includes(story)) throw new Error("Choose an existing .story.luau module");
        if (source !== this.source || story !== this.story || args.root !== undefined) this.controls = {};
        this.source = source;
        if (!hud) { this.root = bundle.root; this.story = story; }
        if (args.controls !== undefined) this.controls = { ...args.controls };
        this.sequence++;
      }
      const state = await this.state();
      if (args.action !== "render") return state;
      if (!state.bundle || !state.story) throw new Error("Connect a workspace and select a story first");
      const width = args.width ?? 1100, height = args.height ?? 720;
      for (const size of [width, height]) if (!Number.isInteger(size) || size < 256 || size > 2000) throw new Error("Preview dimensions must be 256–2000 pixels");
      // Fresh page/worker per capture prevents preview state from leaking between agent runs.
      if (this.closed) throw new Error("React workspace is closed");
      this.browser = puppeteer.launch({ headless: true, handleSIGINT: false, handleSIGTERM: false, handleSIGHUP: false });
      const browser = await this.browser;
      try {
        if (this.closed) throw new Error("React workspace is closed");
        const page = await browser.newPage();
        await page.setViewport({ width, height, deviceScaleFactor: 1 });
        await page.goto(`${this.viewerUrl}?capture=1`, { waitUntil: "domcontentloaded" });
        await page.waitForFunction(() => (window as any).__reactPreview?.ready, { timeout: 20_000 });
        const report = await page.evaluate(() => (window as any).__reactPreview);
        if (report.error) throw new Error(report.error);
        if (report.revision !== state.revision || (await this.state()).revision !== state.revision) throw new Error("Preview became stale during capture; render again");
        const png = Buffer.from(await page.screenshot({ type: "png" })).toString("base64");
        if((await this.state()).revision!==state.revision)throw new Error("Preview became stale during capture; render again");
        const saved = await saveGeneratedFiles("react-captures", [{ name: "capture.png", source: Buffer.from(png, "base64") }]);
        return { ...report, hudLayout: hudLayout({ width, height, device: args.device, avoidDefaultHud: args.avoidDefaultHud, ignoreInset: state.hudLayout.previewContentOrigin.y === 0 }), image: png, approximation: true, saved };
      } finally { await browser.close(); this.browser = undefined; }
    });
    this.tail = operation.finally(()=>{this.queued--;}).catch(() => {});
    return operation;
  }

  async close(): Promise<void> {
    this.closed = true;
    await Promise.all([this.tail.catch(() => {}), this.browser?.then(browser => browser.close()).catch(() => {})]);
  }
}
