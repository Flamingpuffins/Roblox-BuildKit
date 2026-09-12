import { createHash, randomUUID } from "node:crypto";
import { lstat, mkdir, readdir, readFile, rename } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { writeAtomicFile } from "./atomic-file.js";
import { validateUiImage } from "./ui-images.js";
import {
  parseUiDocument,
  UI_WORKBENCH_LIMITS,
  type UiDocument,
  type UiDocumentExport,
  type UiImage,
} from "./ui-workbench.js";

export const UI_LIBRARY_DIRECTORY = "ui-library";
export const UI_LIBRARY_VERSION = 1 as const;
export const UI_LIBRARY_IMAGE_DIRECTORY = "images";
export const UI_LIBRARY_IMAGE_VERSION = 1 as const;
// Kept as a public limit for callers that want to size a view; stored recent
// snapshots are never evicted because history is user data.
export const UI_LIBRARY_RECENT_LIMIT = 20;

const INDEX_FILE = "index.json";
const CATEGORIES_FILE = "categories.json";
const MAX_INDEX_BYTES = 2 * 1024 * 1024;
const MAX_CATEGORIES_BYTES = 128 * 1024;
const MAX_LIBRARY_ENTRIES = 2_048;
const MAX_IMAGE_ENTRIES = 8_192;
const MAX_IMAGE_FILE_BYTES = Math.ceil(UI_WORKBENCH_LIMITS.maxImageBytes / 3) * 4 + 8 * 1024;
const RESERVED_IDS = new Set([
  "con", "prn", "aux", "nul",
  ...Array.from({ length: 9 }, (_, index) => `com${index + 1}`),
  ...Array.from({ length: 9 }, (_, index) => `lpt${index + 1}`),
]);

export type UiLibraryBucket = "my" | "ai" | "recent";

export type UiLibraryItem = {
  type?: "hud" | "react";
  id: string;
  name: string;
  bucket: UiLibraryBucket;
  category: string;
  updatedAt?: string;
};

const reactStorySchema = z.object({
  format: z.literal("buildkit-react-story"),
  id: z.string().transform(validateUiLibraryId),
  name: z.string().transform(validateUiLibraryName),
  root: z.string().max(4096).refine(value => path.isAbsolute(value) && !/[\u0000-\u001f]/.test(value), "Choose an absolute workspace path"),
  story: z.string().max(1024).refine(value => /^(ReplicatedStorage|StarterPlayerScripts|StarterGui|ReplicatedFirst)\//.test(value) && value.endsWith(".story") && !value.split("/").some(part => !part || part === ".." || part === ".") && !/[\\\u0000-\u001f]/.test(value), "Choose a valid story module"),
  controls: z.record(z.string().max(100), z.union([z.string().max(4096), z.number().finite(), z.boolean()])).default({}),
}).strict();
export type UiLibraryReactStory = z.infer<typeof reactStorySchema>;

export type UiLibraryFilters = {
  bucket?: UiLibraryBucket;
  category?: string;
};

export type UiLibraryLoaded = {
  item: UiLibraryItem;
  document: UiDocumentExport;
};

export type UiLibraryImageMetadata = {
  id: string;
  name: string;
  mimeType: UiImage["mimeType"];
  assetId?: string;
  bytes: number;
};

type StoredImage = UiImage & { id: string; bytes: number };

type PersistedImageIndexEntry = UiLibraryImageMetadata & { file: string };

type PersistedImageIndex = {
  version: typeof UI_LIBRARY_IMAGE_VERSION;
  entries: PersistedImageIndexEntry[];
};

type StoredEntry = Omit<UiLibraryItem, "updatedAt"> & {
  updatedAt: string;
  documentId: string;
  file: string;
  legacy?: boolean;
};

type PersistedIndex = {
  version: typeof UI_LIBRARY_VERSION;
  entries: Array<{
    id: string;
    name: string;
    bucket: UiLibraryBucket;
    category: string;
    updatedAt: string;
    documentId: string;
    file: string;
    legacy?: boolean;
  }>;
};

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function requiredName(value: unknown, field: string): string {
  if (typeof value !== "string" || !value.trim()) throw new Error(`UI library ${field} must be a non-empty string`);
  const result = value.trim();
  if (result.length > UI_WORKBENCH_LIMITS.maxNameLength) throw new Error(`UI library ${field} exceeds ${UI_WORKBENCH_LIMITS.maxNameLength} characters`);
  if (/[\u0000-\u001f\u007f]/.test(result)) throw new Error(`UI library ${field} contains control characters`);
  return result;
}

export function validateUiLibraryName(value: unknown): string {
  return requiredName(value, "name");
}

export function validateUiLibraryCategory(value: unknown): string {
  if (typeof value !== "string") throw new Error("UI library category must be a string");
  const result = value.trim();
  if (result.length > UI_WORKBENCH_LIMITS.maxNameLength) throw new Error(`UI library category exceeds ${UI_WORKBENCH_LIMITS.maxNameLength} characters`);
  if (/[\u0000-\u001f\u007f]/.test(result)) throw new Error("UI library category contains control characters");
  return result;
}

export function validateUiLibraryBucket(value: unknown): UiLibraryBucket {
  if (value !== "my" && value !== "ai" && value !== "recent") throw new Error("UI library bucket must be my, ai, or recent");
  return value;
}

export function validateUiLibraryId(value: unknown): string {
  if (typeof value !== "string" || !value.trim()) throw new Error("UI library id must be a non-empty string");
  const id = value.trim();
  if (id.length > 96 || !/^[a-z0-9][a-z0-9_-]{0,95}$/.test(id) || RESERVED_IDS.has(id)) {
    throw new Error("UI library id must be a safe lowercase filename slug");
  }
  return id;
}

export function validateUiLibraryImageId(value: unknown): string {
  if (typeof value !== "string" || !/^[0-9a-f]{64}$/.test(value)) {
    throw new Error("UI library image id must be a 64-character lowercase SHA256 hash");
  }
  return value;
}

function imageAssetId(value: unknown, field = "image assetId"): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string" || !/^[1-9]\d{0,19}$/.test(value)) throw new Error(`${field} must be a positive Roblox asset id`);
  return value;
}

function imageHash(bytes: Buffer): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function normalizeImage(value: UiImage, expectedId?: string): StoredImage {
  const bytes = validateUiImage(value);
  const id = imageHash(bytes);
  if (expectedId !== undefined && id !== expectedId) throw new Error(`UI library image cache hash mismatch: ${expectedId}`);
  const assetId = imageAssetId(value.assetId);
  return {
    id,
    name: validateUiLibraryName(value.name),
    mimeType: value.mimeType,
    dataBase64: bytes.toString("base64"),
    bytes: bytes.byteLength,
    ...(assetId === undefined ? {} : { assetId }),
  };
}

function sameImage(left: StoredImage | undefined, right: StoredImage): boolean {
  return left !== undefined
    && left.id === right.id
    && left.name === right.name
    && left.mimeType === right.mimeType
    && left.dataBase64 === right.dataBase64
    && left.bytes === right.bytes
    && left.assetId === right.assetId;
}

function mergeImage(existing: StoredImage | undefined, incoming: StoredImage): StoredImage {
  if (!existing) return incoming;
  const assetId = incoming.assetId ?? existing.assetId;
  return {
    ...existing,
    ...(assetId === undefined ? {} : { assetId }),
  };
}

function publicImageMetadata(image: StoredImage): UiLibraryImageMetadata {
  return {
    id: image.id,
    name: image.name,
    mimeType: image.mimeType,
    ...(image.assetId === undefined ? {} : { assetId: image.assetId }),
    bytes: image.bytes,
  };
}

function publicImage(image: StoredImage, includeImageData: boolean): Omit<UiImage, "dataBase64"> & Partial<Pick<UiImage, "dataBase64">> {
  return {
    id: image.id,
    name: image.name,
    mimeType: image.mimeType,
    ...(image.assetId === undefined ? {} : { assetId: image.assetId }),
    ...(includeImageData ? { dataBase64: image.dataBase64 } : {}),
  };
}

function entryKey(bucket: UiLibraryBucket, id: string): string {
  return `${bucket}:${id}`;
}

function fileName(id: string): string {
  return `${validateUiLibraryId(id)}.json`;
}

function safeChild(directory: string, name: string): string {
  if (path.basename(name) !== name || name === "." || name === "..") throw new Error("invalid UI library filename");
  const target = path.resolve(directory, name);
  if (path.dirname(target) !== path.resolve(directory)) throw new Error("invalid UI library filename");
  return target;
}

function safeEntryFile(directory: string, bucket: UiLibraryBucket, id: string): string {
  const bucketDirectory = safeChild(directory, bucket);
  return safeChild(bucketDirectory, fileName(id));
}

function imageFileName(id: string): string {
  return `${validateUiLibraryImageId(id)}.json`;
}

function safeImageFile(directory: string, id: string): string {
  return safeChild(directory, imageFileName(id));
}

function clone<T>(value: T): T {
  return structuredClone(value);
}

function validateBundle(value: unknown): UiDocumentExport {
  const source = record(value);
  const document = parseUiDocument(value);
  if (!source || !Object.hasOwn(source, "previewState")) return document;
  const previewState = source.previewState;
  // parseUiDocument performs the state/binding checks; preserve only its validated
  // document plus the optional export state, never store library metadata in it.
  return { ...document, previewState: clone(previewState) as UiDocumentExport["previewState"] };
}

async function readJson(filePath: string, maxBytes: number): Promise<unknown> {
  const metadata = await lstat(filePath);
  if (!metadata.isFile() || !Number.isSafeInteger(metadata.size) || metadata.size < 1 || metadata.size > maxBytes) {
    throw new Error(`UI library file exceeds ${maxBytes} bytes`);
  }
  const text = await readFile(filePath, "utf8");
  if (Buffer.byteLength(text, "utf8") !== metadata.size) throw new Error("UI library file changed while it was being read");
  try {
    return JSON.parse(text);
  } catch (error) {
    throw new Error(`Invalid UI library JSON: ${error instanceof Error ? error.message : String(error)}`);
  }
}

function parseCategories(value: unknown): string[] {
  const source = Array.isArray(value) ? value : record(value)?.categories;
  if (!Array.isArray(source)) throw new Error("UI library categories must be an array");
  const categories: string[] = [];
  for (const item of source) {
    const category = validateUiLibraryCategory(item);
    if (!categories.includes(category)) categories.push(category);
  }
  return categories;
}

function parseIndex(value: unknown): PersistedIndex["entries"] {
  const source = record(value);
  if (!source || source.version !== UI_LIBRARY_VERSION || !Array.isArray(source.entries)) throw new Error("invalid UI library index");
  if (source.entries.length > MAX_LIBRARY_ENTRIES) throw new Error("UI library index has too many entries");
  const seen = new Set<string>();
  return source.entries.map((raw) => {
    const item = record(raw);
    if (!item) throw new Error("UI library index entry must be an object");
    const id = validateUiLibraryId(item.id);
    const bucket = validateUiLibraryBucket(item.bucket);
    if (item.legacy === true && bucket !== "my") throw new Error("only My Library entries may use a legacy file");
    const entry = {
      id,
      name: validateUiLibraryName(item.name),
      bucket,
      category: validateUiLibraryCategory(item.category),
      updatedAt: requiredName(item.updatedAt, "updatedAt"),
      documentId: validateUiLibraryId(item.documentId),
      file: fileName(id),
      ...(item.legacy === true ? { legacy: true } : {}),
    };
    if (item.file !== entry.file) throw new Error("invalid UI library index filename");
    const key = entryKey(bucket, id);
    if (seen.has(key)) throw new Error(`duplicate UI library index entry: ${key}`);
    seen.add(key);
    return entry;
  });
}

function parseImageIndex(value: unknown): PersistedImageIndexEntry[] {
  const source = record(value);
  if (!source || source.version !== UI_LIBRARY_IMAGE_VERSION || !Array.isArray(source.entries)) {
    throw new Error("invalid UI library image index");
  }
  if (source.entries.length > MAX_IMAGE_ENTRIES) throw new Error("UI library image index has too many entries");
  const seen = new Set<string>();
  return source.entries.map((raw) => {
    const item = record(raw);
    if (!item) throw new Error("UI library image index entry must be an object");
    const id = validateUiLibraryImageId(item.id);
    const entry = {
      id,
      name: validateUiLibraryName(item.name),
      mimeType: item.mimeType,
      bytes: item.bytes,
      file: item.file,
      ...(item.assetId === undefined ? {} : { assetId: imageAssetId(item.assetId, "UI library image assetId") }),
    } as PersistedImageIndexEntry;
    if (entry.mimeType !== "image/png" && entry.mimeType !== "image/jpeg") throw new Error("UI library image mimeType is invalid");
    if (!Number.isSafeInteger(entry.bytes) || entry.bytes < 1 || entry.bytes > UI_WORKBENCH_LIMITS.maxImageBytes) {
      throw new Error("UI library image byte count is invalid");
    }
    if (entry.file !== imageFileName(id)) throw new Error("invalid UI library image filename");
    if (seen.has(id)) throw new Error(`duplicate UI library image index entry: ${id}`);
    seen.add(id);
    return entry;
  });
}

function aiId(documentId: string): string {
  const prefix = `ai-${documentId}`;
  return prefix.length <= 96 ? prefix : `ai-${createHash("sha256").update(documentId).digest("hex")}`;
}

function rejectAiIdCollision(id: string, documentId: string, existing?: StoredEntry): void {
  if (existing && existing.documentId !== documentId) throw new Error(`UI library AI id collision: ${id}`);
}

function publicItem(entry: StoredEntry): UiLibraryItem {
  return {
    type: entry.type ?? "hud",
    id: entry.id,
    name: entry.name,
    bucket: entry.bucket,
    category: entry.category,
    updatedAt: entry.updatedAt,
  };
}

export class UiLibraryStore {
  readonly directory: string;
  readonly workbenchDirectory: string;
  readonly imageDirectory: string;
  private entries = new Map<string, StoredEntry>();
  private sessionRecent = new Set<string>();
  private imageEntries = new Map<string, StoredImage>();
  private categories: string[] = [];
  private loaded = false;
  private imagesLoaded = false;
  private operationTail: Promise<void> = Promise.resolve();

  constructor(workbenchDirectory: string) {
    this.workbenchDirectory = path.resolve(workbenchDirectory);
    this.directory = path.join(this.workbenchDirectory, UI_LIBRARY_DIRECTORY);
    this.imageDirectory = path.join(this.directory, UI_LIBRARY_IMAGE_DIRECTORY);
  }

  private queue<T>(work: () => Promise<T>): Promise<T> {
    const result = this.operationTail.then(work, work);
    this.operationTail = result.then(() => undefined, () => undefined);
    return result;
  }

  private async ensureDirectories(): Promise<void> {
    await mkdir(this.directory, { recursive: true });
    if (!(await lstat(this.directory)).isDirectory()) throw new Error("UI library path is not a directory");
    await Promise.all(["my", "ai", "recent"].map(async (bucket) => {
      const bucketDirectory = safeChild(this.directory, bucket);
      await mkdir(bucketDirectory, { recursive: true });
      if (!(await lstat(bucketDirectory)).isDirectory()) throw new Error(`UI library bucket is not a directory: ${bucket}`);
    }));
    await mkdir(this.imageDirectory, { recursive: true });
    if (!(await lstat(this.imageDirectory)).isDirectory()) throw new Error("UI library image path is not a directory");
  }

  private async loadCategories(): Promise<void> {
    try {
      this.categories = parseCategories(await readJson(safeChild(this.directory, CATEGORIES_FILE), MAX_CATEGORIES_BYTES));
    } catch (error: any) {
      if (error?.code !== "ENOENT") console.error(`[buildkit] ignoring invalid UI library categories: ${error instanceof Error ? error.message : String(error)}`);
      this.categories = [];
    }
  }

  private async loadIndex(): Promise<PersistedIndex["entries"]> {
    try {
      return parseIndex(await readJson(safeChild(this.directory, INDEX_FILE), MAX_INDEX_BYTES));
    } catch (error: any) {
      if (error?.code !== "ENOENT") console.error(`[buildkit] ignoring invalid UI library index: ${error instanceof Error ? error.message : String(error)}`);
      return [];
    }
  }

  private async readDocument(filePath: string): Promise<UiDocumentExport> {
    return validateBundle(await readJson(filePath, UI_WORKBENCH_LIMITS.maxBundleBytes));
  }

  private entryFile(entry: StoredEntry): string {
    return entry.legacy
      ? safeChild(this.workbenchDirectory, entry.file)
      : safeEntryFile(this.directory, entry.bucket, entry.id);
  }

  private async readImageIndex(): Promise<PersistedImageIndexEntry[]> {
    try {
      return parseImageIndex(await readJson(safeChild(this.imageDirectory, INDEX_FILE), MAX_INDEX_BYTES));
    } catch (error: any) {
      if (error?.code === "ENOENT") return [];
      throw new Error(`UI library image cache is invalid: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  private async readStoredImage(entry: PersistedImageIndexEntry): Promise<StoredImage> {
    const value = await readJson(safeImageFile(this.imageDirectory, entry.id), MAX_IMAGE_FILE_BYTES);
    const source = record(value);
    if (!source) throw new Error(`UI library image cache entry is invalid: ${entry.id}`);
    for (const key of Object.keys(source)) {
      if (!["id", "name", "mimeType", "dataBase64", "assetId"].includes(key)) throw new Error(`UI library image cache entry has unknown field: ${key}`);
    }
    const id = validateUiLibraryImageId(source.id);
    const image = normalizeImage({
      id,
      name: source.name as string,
      mimeType: source.mimeType as UiImage["mimeType"],
      dataBase64: source.dataBase64 as string,
      ...(source.assetId === undefined ? {} : { assetId: source.assetId as string }),
    }, entry.id);
    if (image.name !== entry.name || image.mimeType !== entry.mimeType || image.bytes !== entry.bytes || image.assetId !== entry.assetId) {
      throw new Error(`UI library image cache metadata does not match its index: ${entry.id}`);
    }
    return image;
  }

  private encodeImageIndex(entriesMap: Map<string, StoredImage>): string {
    if (entriesMap.size > MAX_IMAGE_ENTRIES) throw new Error("UI library image cache has too many entries");
    const entries = [...entriesMap.values()]
      .sort((left, right) => left.id.localeCompare(right.id))
      .map((image) => ({
        id: image.id,
        name: image.name,
        mimeType: image.mimeType,
        bytes: image.bytes,
        file: imageFileName(image.id),
        ...(image.assetId === undefined ? {} : { assetId: image.assetId }),
      }));
    const encoded = `${JSON.stringify({ version: UI_LIBRARY_IMAGE_VERSION, entries }, null, 2)}\n`;
    if (Buffer.byteLength(encoded, "utf8") > MAX_INDEX_BYTES) throw new Error(`UI library image index exceeds ${MAX_INDEX_BYTES} bytes`);
    return encoded;
  }

  private async writeImageIndex(entries = this.imageEntries): Promise<void> {
    await writeAtomicFile(safeChild(this.imageDirectory, INDEX_FILE), this.encodeImageIndex(entries), { mode: 0o600 });
  }

  private async writeStoredImage(image: StoredImage): Promise<void> {
    const value = {
      id: image.id,
      name: image.name,
      mimeType: image.mimeType,
      dataBase64: image.dataBase64,
      ...(image.assetId === undefined ? {} : { assetId: image.assetId }),
    };
    const encoded = `${JSON.stringify(value, null, 2)}\n`;
    if (Buffer.byteLength(encoded, "utf8") > MAX_IMAGE_FILE_BYTES) throw new Error(`UI library image exceeds ${MAX_IMAGE_FILE_BYTES} bytes`);
    await writeAtomicFile(safeImageFile(this.imageDirectory, image.id), encoded, { mode: 0o600 });
  }

  private async persistImageMap(next: Map<string, StoredImage>, previous: Map<string, StoredImage>): Promise<void> {
    const encodedIndex = this.encodeImageIndex(next);
    const changed = [...next.values()].filter((image) => !sameImage(previous.get(image.id), image));
    if (changed.length === 0) return;
    try {
      for (const image of changed) await this.writeStoredImage(image);
      await writeAtomicFile(safeChild(this.imageDirectory, INDEX_FILE), encodedIndex, { mode: 0o600 });
    } catch (error) {
      try {
        for (const image of changed) {
          const old = previous.get(image.id);
          if (old) await this.writeStoredImage(old);
        }
        await this.writeImageIndex(previous);
      } catch {
        throw new Error("UI library image cache commit failed and rollback failed");
      }
      throw error;
    }
  }

  private async ensureImagesLoaded(): Promise<void> {
    if (this.imagesLoaded) return;
    await this.ensureLoaded();
    const index = await this.readImageIndex();
    const next = new Map<string, StoredImage>();
    for (const entry of index) next.set(entry.id, await this.readStoredImage(entry));
    const previous = new Map(next);

    for (const entry of this.entries.values()) {
      if (entry.type === 'react') continue;
      const document = await this.readDocument(this.entryFile(entry));
      for (const image of document.images) {
        const incoming = normalizeImage(image);
        next.set(incoming.id, mergeImage(next.get(incoming.id), incoming));
      }
    }

    await this.persistImageMap(next, previous);
    this.imageEntries = next;
    this.imagesLoaded = true;
  }

  private async fileUpdatedAt(filePath: string): Promise<string> {
    try {
      const info = await lstat(filePath);
      return info.mtime.toISOString();
    } catch {
      return new Date(0).toISOString();
    }
  }

  private async addFile(
    next: Map<string, StoredEntry>,
    bucket: UiLibraryBucket,
    id: string,
    filePath: string,
    indexed?: Partial<StoredEntry>,
    legacy = false,
  ): Promise<void> {
    try {
      const raw = await readJson(filePath, UI_WORKBENCH_LIMITS.maxBundleBytes);
      const isReact = record(raw)?.format === "buildkit-react-story";
      const document = isReact ? reactStorySchema.parse(raw) : validateBundle(raw);
      if (legacy && document.id !== id) return;
      const item: StoredEntry = {
        ...(isReact ? { type: "react" as const } : {}),
        id,
        name: document.name,
        bucket,
        category: indexed?.category ?? "",
        updatedAt: indexed?.updatedAt ?? await this.fileUpdatedAt(filePath),
        documentId: document.id,
        file: fileName(id),
        ...(legacy ? { legacy: true } : {}),
      };
      const key = entryKey(bucket, id);
      if (!next.has(key) || (next.get(key)?.legacy && !legacy)) next.set(key, item);
    } catch {
      // Invalid or unrelated JSON is not a UI library bundle.
    }
  }

  private async discoverUnlocked(): Promise<UiLibraryItem[]> {
    await this.ensureDirectories();
    await this.loadCategories();
    const indexed = await this.loadIndex();
    const byKey = new Map(indexed.map((entry) => [entryKey(entry.bucket, entry.id), entry]));
    const next = new Map<string, StoredEntry>();

    for (const entry of indexed) {
      const filePath = this.entryFile(entry);
      await this.addFile(next, entry.bucket, entry.id, filePath, entry, entry.legacy === true);
    }

    const rootFiles = await readdir(this.workbenchDirectory, { withFileTypes: true });
    for (const entry of rootFiles) {
      if (!entry.isFile() || path.extname(entry.name).toLowerCase() !== ".json") continue;
      const id = entry.name.slice(0, -5);
      if (!/^[a-z0-9][a-z0-9_-]{0,95}$/.test(id)) continue;
      await this.addFile(next, "my", id, safeChild(this.workbenchDirectory, entry.name), byKey.get(entryKey("my", id)), true);
    }

    for (const bucket of ["my", "ai", "recent"] as const) {
      const bucketDirectory = safeChild(this.directory, bucket);
      for (const entry of await readdir(bucketDirectory, { withFileTypes: true })) {
        if (!entry.isFile() || path.extname(entry.name).toLowerCase() !== ".json") continue;
        const id = entry.name.slice(0, -5);
        try {
          validateUiLibraryId(id);
          await this.addFile(next, bucket, id, safeEntryFile(this.directory, bucket, id), byKey.get(entryKey(bucket, id)));
        } catch {
          // Reject unsafe filenames without ever resolving them outside the bucket.
        }
      }
    }

    this.entries = next;
    this.loaded = true;
    return this.listUnlocked();
  }

  private async ensureLoaded(): Promise<void> {
    if (!this.loaded) await this.discoverUnlocked();
  }

  private listUnlocked(filters: UiLibraryFilters = {}): UiLibraryItem[] {
    const bucket = filters.bucket === undefined ? undefined : validateUiLibraryBucket(filters.bucket);
    const category = filters.category === undefined ? undefined : validateUiLibraryCategory(filters.category);
    const bucketOrder: Record<UiLibraryBucket, number> = { my: 0, ai: 1, recent: 2 };
    return [...this.entries.values()]
      .filter((entry) => entry.bucket !== "recent" || this.sessionRecent.has(entry.id))
      .filter((entry) => (bucket === undefined || entry.bucket === bucket) && (category === undefined || entry.category === category))
      .sort((a, b) => bucketOrder[a.bucket] - bucketOrder[b.bucket] || b.updatedAt.localeCompare(a.updatedAt) || a.name.localeCompare(b.name) || a.id.localeCompare(b.id))
      .map(publicItem);
  }

  async start(): Promise<void> {
    await this.discover();
  }

  async discover(filters: UiLibraryFilters = {}): Promise<UiLibraryItem[]> {
    return this.queue(async () => {
      await this.discoverUnlocked();
      return this.listUnlocked(filters);
    });
  }

  async list(filters: UiLibraryFilters = {}): Promise<UiLibraryItem[]> {
    return this.queue(async () => {
      await this.discoverUnlocked();
      return this.listUnlocked(filters);
    });
  }

  async categoriesList(): Promise<string[]> {
    return this.queue(async () => {
      await this.ensureLoaded();
      return [...this.categories];
    });
  }

  async listCategories(): Promise<string[]> {
    return this.categoriesList();
  }

  async retainImages(values: readonly UiImage[]): Promise<void> {
    if (values.length === 0) return;
    const incoming = values.map((value) => normalizeImage(value));
    return this.queue(async () => {
      await this.ensureImagesLoaded();
      const previous = this.imageEntries;
      const next = new Map(previous);
      for (const image of incoming) next.set(image.id, mergeImage(next.get(image.id), image));
      await this.persistImageMap(next, previous);
      this.imageEntries = next;
    });
  }

  async listImages(): Promise<UiLibraryImageMetadata[]> {
    return this.queue(async () => {
      await this.ensureImagesLoaded();
      return [...this.imageEntries.values()]
        .sort((left, right) => left.name.localeCompare(right.name) || left.id.localeCompare(right.id))
        .map(publicImageMetadata);
    });
  }

  async loadImage(value: unknown, includeImageData = false): Promise<ReturnType<typeof publicImage>> {
    const id = validateUiLibraryImageId(value);
    return this.queue(async () => {
      await this.ensureImagesLoaded();
      const image = this.imageEntries.get(id);
      if (!image) throw new Error(`UI library image not found: ${id}`);
      return publicImage(image, includeImageData);
    });
  }

  async validateCategory(value: unknown): Promise<string> {
    const category = validateUiLibraryCategory(value);
    return this.queue(async () => {
      await this.ensureLoaded();
      if (category !== "" && !this.categories.includes(category)) throw new Error(`UI library category does not exist: ${category}`);
      return category;
    });
  }

  async createCategory(value: unknown): Promise<string[]> {
    const category = requiredName(value, "category name");
    return this.queue(async () => {
      await this.ensureLoaded();
      if (!this.categories.includes(category)) {
        const candidate = [...this.categories, category];
        const encoded = `${JSON.stringify(candidate, null, 2)}\n`;
        if (Buffer.byteLength(encoded, "utf8") > MAX_CATEGORIES_BYTES) throw new Error(`UI library categories exceed ${MAX_CATEGORIES_BYTES} bytes`);
        await writeAtomicFile(safeChild(this.directory, CATEGORIES_FILE), encoded, { mode: 0o600 });
        this.categories = candidate;
      }
      return [...this.categories];
    });
  }

  async setCategory(idValue: unknown, categoryValue: unknown, bucketValue?: unknown): Promise<string[]> {
    const id = validateUiLibraryId(idValue);
    const category = validateUiLibraryCategory(categoryValue);
    const bucket = bucketValue === undefined ? undefined : validateUiLibraryBucket(bucketValue);
    return this.queue(async () => {
      await this.ensureLoaded();
      if (category !== "" && !this.categories.includes(category)) throw new Error(`UI library category does not exist: ${category}`);
      const matches = bucket === undefined
        ? ["my", "ai", "recent"].map((candidate) => this.entries.get(entryKey(candidate as UiLibraryBucket, id))).filter((entry): entry is StoredEntry => Boolean(entry))
        : [this.entries.get(entryKey(bucket, id))].filter((entry): entry is StoredEntry => Boolean(entry));
      if (matches.length === 0) throw new Error(`UI library item not found: ${id}`);
      if (matches.length > 1) throw new Error(`UI library id is ambiguous; pass bucket: ${id}`);
      const candidate = new Map(this.entries);
      candidate.set(entryKey(matches[0].bucket, id), { ...matches[0], category });
      await this.writeIndex(candidate);
      this.entries = candidate;
      return [...this.categories];
    });
  }
  async removeImage(value: unknown): Promise<void> {
    const id = validateUiLibraryImageId(value);
    return this.queue(async () => {
      await this.discoverUnlocked(); await this.ensureImagesLoaded();
      if (!this.imageEntries.has(id)) throw Error('UI library image not found');
      for (const entry of this.entries.values()) {
        if (entry.type === 'react') continue;
        const document = await this.readDocument(this.entryFile(entry));
        if (document.images.some(image => normalizeImage(image).id === id)) throw Error(`Image is used by saved document "${entry.name}". Remove that saved reference first.`);
      }
      const next = new Map(this.imageEntries); next.delete(id);
      const trash = safeChild(this.directory, '.trash'); await mkdir(trash, {recursive:true});
      const source = safeImageFile(this.imageDirectory, id), target = path.join(trash, `image-${id}-${randomUUID()}.json`);
      await rename(source, target);
      try { await this.writeImageIndex(next); this.imageEntries = next; }
      catch(error) { await rename(target, source); throw error; }
    });
  }

  async remove(idValue: unknown, bucketValue: unknown): Promise<void> {
    const id = validateUiLibraryId(idValue), bucket = validateUiLibraryBucket(bucketValue);
    return this.queue(async () => {
      await this.discoverUnlocked();
      const key = entryKey(bucket, id), entry = this.entries.get(key);
      if (!entry) throw new Error(`UI library item not found: ${id}`);
      const files = new Set([this.entryFile(entry)]);
      // A migrated My item can still have its original legacy bundle on disk.
      if (bucket === "my") {
        const legacy = safeChild(this.workbenchDirectory, fileName(id));
        try { await lstat(legacy); files.add(legacy); }
        catch (error: any) { if (error?.code !== "ENOENT") throw error; }
      }
      const trash = safeChild(this.directory, ".trash");
      await mkdir(trash, { recursive: true });
      const moved: [string, string][] = [];
      try {
        for (const file of files) {
          const target = path.join(trash, `${bucket}-${id}-${randomUUID()}.json`);
          await rename(file, target); moved.push([file, target]);
        }
        const next = new Map(this.entries); next.delete(key);
        await this.writeIndex(next);
        this.entries = next; this.sessionRecent.delete(id);
      } catch (error) {
        for (const [file, target] of moved.reverse()) await rename(target, file);
        throw error;
      }
    });
  }

  private async writeBundle(entry: StoredEntry, document: UiDocumentExport | UiLibraryReactStory): Promise<void> {
    const target = entry.legacy
      ? safeChild(this.workbenchDirectory, entry.file)
      : safeEntryFile(this.directory, entry.bucket, entry.id);
    const encoded = `${JSON.stringify(document, null, 2)}\n`;
    if (Buffer.byteLength(encoded, "utf8") > UI_WORKBENCH_LIMITS.maxBundleBytes) throw new Error("UI document exceeds bundle limit");
    await writeAtomicFile(target, encoded, { mode: 0o600 });
  }

  private encodeIndex(entriesMap: Map<string, StoredEntry>): string {
    const entries = [...entriesMap.values()].map((entry) => ({
      id: entry.id,
      name: entry.name,
      bucket: entry.bucket,
      category: entry.category,
      updatedAt: entry.updatedAt,
      documentId: entry.documentId,
      file: entry.file,
      ...(entry.legacy ? { legacy: true } : {}),
    }));
    if (entries.length > MAX_LIBRARY_ENTRIES) throw new Error("UI library has too many entries");
    const encoded = `${JSON.stringify({ version: UI_LIBRARY_VERSION, entries }, null, 2)}\n`;
    if (Buffer.byteLength(encoded, "utf8") > MAX_INDEX_BYTES) throw new Error(`UI library index exceeds ${MAX_INDEX_BYTES} bytes`);
    return encoded;
  }

  private async writeIndex(entries = this.entries): Promise<void> {
    await writeAtomicFile(safeChild(this.directory, INDEX_FILE), this.encodeIndex(entries), { mode: 0o600 });
  }

  async save(value: unknown, options: { bucket: Exclude<UiLibraryBucket, "recent">; name?: unknown; category?: unknown }): Promise<UiLibraryLoaded> {
    const bucket = validateUiLibraryBucket(options.bucket);
    if (bucket === "recent") throw new Error("recent UI library entries are immutable");
    const category = options.category === undefined ? undefined : validateUiLibraryCategory(options.category);
    const name = options.name === undefined ? undefined : validateUiLibraryName(options.name);
    const source = validateBundle(value);
    const document = name === undefined ? source : validateBundle({ ...source, name });
    return this.queue(async () => {
      await this.ensureLoaded();
      const id = bucket === "my" ? document.id : aiId(document.id);
      const previous = this.entries.get(entryKey(bucket, id));
      if (previous?.type === "react") throw new Error("Library id belongs to a React story; choose another HUD id");
      if (bucket === "ai") rejectAiIdCollision(id, document.id, previous);
      const resolvedCategory = category ?? previous?.category ?? "";
      if (resolvedCategory !== "" && !this.categories.includes(resolvedCategory)) throw new Error(`UI library category does not exist: ${resolvedCategory}`);
      const entry: StoredEntry = {
        id,
        name: document.name,
        bucket,
        category: resolvedCategory,
        updatedAt: new Date().toISOString(),
        documentId: document.id,
        file: fileName(id),
      };
      const candidate = new Map(this.entries);
      candidate.set(entryKey(bucket, id), entry);
      const encodedIndex = this.encodeIndex(candidate);
      await this.writeBundle(entry, document);
      await writeAtomicFile(safeChild(this.directory, INDEX_FILE), encodedIndex, { mode: 0o600 });
      this.entries = candidate;
      return { item: publicItem(entry), document: clone(document) };
    });
  }

  async recordGeneration(value: unknown): Promise<{ recent: UiLibraryLoaded; ai: UiLibraryLoaded }> {
    const document = validateBundle(value);
    if (Object.hasOwn(document, "previewState")) delete (document as UiDocumentExport).previewState;
    return this.queue(async () => {
      await this.ensureLoaded();
      const aiEntryId = aiId(document.id);
      const previous = this.entries.get(entryKey("ai", aiEntryId));
      rejectAiIdCollision(aiEntryId, document.id, previous);
      const category = previous?.category ?? "";
      const now = new Date().toISOString();
      const aiEntry: StoredEntry = {
        id: aiEntryId, name: document.name, bucket: "ai", category,
        updatedAt: now, documentId: document.id, file: fileName(aiEntryId),
      };
      // Generate the id once: recent snapshots must never overwrite a prior generation.
      const recentId = validateUiLibraryId(`recent-${randomUUID()}`);
      const recentEntry: StoredEntry = {
        id: recentId, name: document.name, bucket: "recent", category,
        updatedAt: now, documentId: document.id, file: fileName(recentId),
      };
      const candidate = new Map(this.entries);
      candidate.set(entryKey("recent", recentEntry.id), recentEntry);
      candidate.set(entryKey("ai", aiEntry.id), aiEntry);
      const encodedIndex = this.encodeIndex(candidate);
      await this.writeBundle(recentEntry, document);
      await this.writeBundle(aiEntry, document);
      await writeAtomicFile(safeChild(this.directory, INDEX_FILE), encodedIndex, { mode: 0o600 });
      this.entries = candidate;
      this.sessionRecent.add(recentId);
      return {
        recent: { item: publicItem(recentEntry), document: clone(document) },
        ai: { item: publicItem(aiEntry), document: clone(document) },
      };
    });
  }

  async load(value: unknown, bucketValue?: unknown): Promise<UiLibraryLoaded> {
    const id = validateUiLibraryId(value);
    const bucket = bucketValue === undefined ? undefined : validateUiLibraryBucket(bucketValue);
    return this.queue(async () => {
      await this.ensureLoaded();
      const matches = bucket === undefined
        ? ["my", "ai", "recent"].map((candidate) => this.entries.get(entryKey(candidate as UiLibraryBucket, id))).filter((entry): entry is StoredEntry => Boolean(entry))
        : [this.entries.get(entryKey(bucket, id))].filter((entry): entry is StoredEntry => Boolean(entry));
      if (matches.length === 0) throw new Error(`UI library item not found: ${id}`);
      if (matches.length > 1) throw new Error(`UI library id is ambiguous; pass bucket: ${id}`);
      const entry = matches[0];
      if (entry.type === "react") throw new Error("React stories open in React Stories, not the Connections document editor");
      const filePath = this.entryFile(entry);
      const document = await this.readDocument(filePath);
      if (entry.legacy && document.id !== entry.id) throw new Error(`UI document id does not match filename: ${entry.id}`);
      return { item: publicItem(entry), document: clone(document) };
    });
  }

  async drain(): Promise<void> {
    await this.operationTail.catch(() => {});
  }

  async saveReact(value: { root: string; story: string; controls?: Record<string, string | number | boolean>; name?: string; bucket?: "my" | "ai"; category?: string }): Promise<UiLibraryItem> {
    const id = "react-" + createHash("sha256").update(JSON.stringify([value.root, value.story])).digest("hex");
    const story = reactStorySchema.parse({ format: "buildkit-react-story", id, name: value.name || value.story.split("/").at(-1), root: value.root, story: value.story, controls: value.controls ?? {} });
    const bucket = validateUiLibraryBucket(value.bucket ?? "my");
    if (bucket === "recent") throw new Error("recent UI library entries are immutable");
    return this.queue(async () => {
      await this.ensureLoaded();
      const category = validateUiLibraryCategory(value.category ?? this.entries.get(entryKey(bucket, id))?.category ?? "");
      const previous = this.entries.get(entryKey(bucket, id));
      if (previous && previous.type !== "react") throw new Error("Library id belongs to a HUD document");
      if (category && !this.categories.includes(category)) throw new Error(`UI library category does not exist: ${category}`);
      const entry: StoredEntry = { id, name: story.name, type: "react", bucket, category, documentId: id, file: fileName(id), updatedAt: new Date().toISOString() };
      const candidate = new Map(this.entries);
      candidate.set(entryKey(bucket, id), entry);
      const encoded = this.encodeIndex(candidate);
      await this.writeBundle(entry, story);
      await writeAtomicFile(safeChild(this.directory, INDEX_FILE), encoded, { mode: 0o600 });
      this.entries = candidate;
      return publicItem(entry);
    });
  }

  async loadReact(value: unknown, bucketValue: unknown = "my"): Promise<UiLibraryReactStory> {
    const id = validateUiLibraryId(value), bucket = validateUiLibraryBucket(bucketValue);
    return this.queue(async () => {
      await this.discoverUnlocked();
      const entry = this.entries.get(entryKey(bucket, id));
      if (!entry || entry.type !== "react") throw new Error("React story library item not found");
      return reactStorySchema.parse(await readJson(this.entryFile(entry), UI_WORKBENCH_LIMITS.maxBundleBytes));
    });
  }
}

export { UiLibraryStore as UiLibrary };
export type { UiDocument };
