import { createHash } from "node:crypto";
import { readdir, readFile, realpath, stat } from "node:fs/promises";
import path from "node:path";
import puppeteer from "puppeteer";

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
  constructor(private readonly viewerUrl: string) {}
  async state() {
    const bundle = this.root ? await readReactBundle(this.root) : null;
    return { revision: `${this.sequence}:${bundle?.revision ?? "none"}`, bundle, story: this.story, controls: this.controls };
  }
  action(args: { root?: string; story?: string; controls?: Record<string, string | number | boolean>; expectedRevision?: string; action: "state" | "select" | "render"; width?: number; height?: number }): Promise<any> {
    if(this.queued>=8)return Promise.reject(new Error("Preview queue is full; retry after the current capture"));
    this.queued++;
    const operation = this.tail.then(async () => {
      if (args.expectedRevision && args.expectedRevision !== (await this.state()).revision) throw new Error("Preview revision changed; refresh before editing controls");
      if (args.root !== undefined || args.story !== undefined || args.controls !== undefined) {
        const bundle = await readReactBundle(args.root ?? this.root);
        const story = args.story ?? (args.root && args.root !== this.root ? bundle.stories[0] : this.story) ?? "";
        if (!bundle.stories.includes(story)) throw new Error("Choose an existing .story.luau module");
        this.root = bundle.root;
        if (story !== this.story || args.root !== undefined) this.controls = {};
        this.story = story;
        if (args.controls !== undefined) this.controls = { ...args.controls };
        this.sequence++;
      }
      const state = await this.state();
      if (args.action !== "render") return state;
      if (!state.bundle || !state.story) throw new Error("Connect a workspace and select a story first");
      const width = args.width ?? 1100, height = args.height ?? 720;
      for (const size of [width, height]) if (!Number.isInteger(size) || size < 256 || size > 2000) throw new Error("Preview dimensions must be 256–2000 pixels");
      // Fresh page/worker per capture prevents preview state from leaking between agent runs.
      const browser = await puppeteer.launch({ headless: true });
      try {
        const page = await browser.newPage();
        await page.setViewport({ width, height, deviceScaleFactor: 1 });
        await page.goto(`${this.viewerUrl}?capture=1`, { waitUntil: "domcontentloaded" });
        await page.waitForFunction(() => (window as any).__reactPreview?.ready, { timeout: 20_000 });
        const report = await page.evaluate(() => (window as any).__reactPreview);
        if (report.error) throw new Error(report.error);
        if (report.revision !== state.revision || (await this.state()).revision !== state.revision) throw new Error("Preview became stale during capture; render again");
        const png = Buffer.from(await page.screenshot({ type: "png" })).toString("base64");
        if((await this.state()).revision!==state.revision)throw new Error("Preview became stale during capture; render again");
        return { ...report, image: png, approximation: true };
      } finally { await browser.close(); }
    });
    this.tail = operation.finally(()=>{this.queued--;}).catch(() => {});
    return operation;
  }
}
