// Saved avatar outfits. One small JSON file next to the rest of the user's BuildKit state; an outfit
// is only ids, colours and scales, so a saved entry is a few hundred bytes.
import { mkdir, readFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { DATA_DIR } from "./data-paths.js";
import { writeAtomicFile } from "./atomic-file.js";
import { avatarInsertRequest } from "./avatar-catalog.js";

export const AVATAR_LIBRARY_PATH = path.join(DATA_DIR, "avatar-library.json");
const MAX_ENTRIES = 200;

// The outfit an entry stores is exactly what the builder sends to Studio, plus the item names so the
// list can describe an outfit without asking Roblox about every asset again.
const outfitSchema = avatarInsertRequest.omit({ name: true, parent: true, position: true, anchored: true }).extend({
  assets: z.array(z.object({
    id: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
    typeId: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
    order: z.number().int().min(0).max(100).optional(),
    name: z.string().max(200).default(""),
  })).max(64),
});
const entrySchema = z.object({
  id: z.string().regex(/^[a-z0-9-]{6,40}$/),
  name: z.string().trim().min(1).max(60),
  savedAt: z.string().max(40),
  outfit: outfitSchema,
});
export type AvatarOutfitEntry = z.infer<typeof entrySchema>;
export const avatarSaveRequest = z.object({
  name: z.string().trim().min(1).max(60),
  outfit: outfitSchema,
}).strict();

export class AvatarLibrary {
  private entries: AvatarOutfitEntry[] | null = null;
  private tail: Promise<unknown> = Promise.resolve();

  constructor(private file = AVATAR_LIBRARY_PATH) {}

  private async load(): Promise<AvatarOutfitEntry[]> {
    if (this.entries) return this.entries;
    try {
      const parsed = z.array(entrySchema).max(MAX_ENTRIES).safeParse(JSON.parse(await readFile(this.file, "utf8")));
      this.entries = parsed.success ? parsed.data : [];
      if (!parsed.success) console.error("[buildkit] ignoring an unreadable avatar library file");
    } catch (error: any) {
      if (error?.code !== "ENOENT") console.error("[buildkit] avatar library could not be read");
      this.entries = [];
    }
    return this.entries;
  }

  // Writes are queued so two quick saves cannot interleave and lose one another.
  private write<T>(work: (entries: AvatarOutfitEntry[]) => Promise<T> | T): Promise<T> {
    const run = async () => {
      const entries = await this.load();
      const result = await work(entries);
      await mkdir(path.dirname(this.file), { recursive: true });
      await writeAtomicFile(this.file, JSON.stringify(entries, null, 2), { mode: 0o600 });
      return result;
    };
    const queued = this.tail.then(run, run);
    this.tail = queued.then(() => undefined, () => undefined);
    return queued;
  }

  async list(): Promise<AvatarOutfitEntry[]> {
    return [...(await this.load())].sort((a, b) => b.savedAt.localeCompare(a.savedAt));
  }

  async save(input: unknown): Promise<AvatarOutfitEntry> {
    const request = avatarSaveRequest.parse(input);
    return this.write((entries) => {
      const entry: AvatarOutfitEntry = {
        id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
        name: request.name,
        savedAt: new Date().toISOString(),
        outfit: request.outfit,
      };
      // Saving under a name that already exists replaces it, the way saving a file does.
      const existing = entries.findIndex((other) => other.name.toLowerCase() === entry.name.toLowerCase());
      if (existing >= 0) entries.splice(existing, 1, entry);
      else entries.unshift(entry);
      if (entries.length > MAX_ENTRIES) entries.length = MAX_ENTRIES;
      return entry;
    });
  }

  async remove(id: unknown): Promise<boolean> {
    const wanted = z.string().max(40).parse(id);
    return this.write((entries) => {
      const index = entries.findIndex((entry) => entry.id === wanted);
      if (index < 0) return false;
      entries.splice(index, 1);
      return true;
    });
  }
}
