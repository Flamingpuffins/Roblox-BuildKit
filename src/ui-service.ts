import { createHash } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import puppeteer, { type Browser, type Page } from "puppeteer";
import { normalizeGuiSpec } from "./gui.js";
import {
  parseUiDocument,
  createUiWorkbench,
  compileUiRuntime,
  findPositioningPanelIds,
  type UiDocument,
  type UiImage,
  type UiSnapshot as WorkbenchSnapshot,
  type UiWorkbench,
} from "./ui-workbench.js";
import {
  UiLibraryStore,
  validateUiLibraryBucket,
  validateUiLibraryCategory,
  validateUiLibraryImageId,
  validateUiLibraryId,
  validateUiLibraryName,
} from "./ui-library.js";
import {
  readUiSettings,
  updateUiSettings,
  uploadUiImage,
  pollUiImage,
  type UiImageUploadResult,
  type UiImageUploadStatus,
} from "./ui-images.js";
import { exportReactLua, type ReactExportOptions } from "./ui-react-export.js";
import { readUiExportSettings, updateUiExportSettings } from "./ui-export-settings.js";
import { saveGeneratedFiles } from "./generated-files.js";
import type { Bridge } from "./bridge.js";
import { hudLayout } from "./ui-hud-layout.js";
import { positioningLayers } from "../viewer/ui-positioning.js";
import { importLibraryHud } from "./ui-library-import.js";

const MAX_UI_IMAGE_BYTES = 20 * 1024 * 1024;
const MAX_UI_IMAGE_NAME = 160;
const MAX_UI_ID = 120;
const DEFAULT_RENDER_WIDTH = 800;
const DEFAULT_RENDER_HEIGHT = 600;

export type UiSnapshot = WorkbenchSnapshot;

type Workbench = UiWorkbench;

type UploadRecord = {
  fingerprint: string;
  creatorType: string;
  creatorId: string;
  status: UiImageUploadStatus;
  assetId?: string;
  operationPath?: string;
  result?: UiImageUploadResult;
};

export type UiServiceOptions = {
  bridge: Bridge;
  directory?: string;
  workbench?: Workbench;
  viewerUrl?: string;
  launch?: typeof puppeteer.launch;
  settleMs?: number;
};

export type UiActionOptions = {
  includeImageData?: boolean;
  allowLocalImport?: boolean;
  source?: "ai";
};

type UiActionArgs = Record<string, any>;

function record(value: unknown): Record<string, any> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, any> : null;
}

function clone<T>(value: T): T {
  return structuredClone(value);
}

function requireId(value: unknown, label: string): string {
  if (typeof value !== "string" || !value.trim() || value.length > MAX_UI_ID) throw new Error(`${label} must be a non-empty string of at most ${MAX_UI_ID} characters`);
  return value.trim();
}

function requireRevision(value: unknown): number {
  if (!Number.isInteger(value) || (value as number) < 0) throw new Error("expectedRevision is required for UI mutations");
  return value as number;
}

function imageBytes(image: any): Buffer {
  if (!image || typeof image.dataBase64 !== "string") throw new Error("image source is missing dataBase64");
  const bytes = Buffer.from(image.dataBase64, "base64");
  if (!bytes.length || bytes.length > MAX_UI_IMAGE_BYTES) throw new Error(`image must be between 1 and ${MAX_UI_IMAGE_BYTES} bytes`);
  return bytes;
}

function imageFingerprint(image: any): string {
  return createHash("sha256").update(imageBytes(image)).digest("hex");
}

function imageType(bytes: Buffer): "image/png" | "image/jpeg" | null {
  if (bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return "image/png";
  if (bytes.subarray(0, 3).equals(Buffer.from([255, 216, 255]))) return "image/jpeg";
  return null;
}

function imageName(value: unknown, fallback: string): string {
  const name = typeof value === "string" && value.trim() ? value.trim() : fallback;
  if (name.length > MAX_UI_IMAGE_NAME) throw new Error(`image name must be at most ${MAX_UI_IMAGE_NAME} characters`);
  return name;
}

function assetId(value: unknown): string | undefined {
  if (typeof value === "string" && /^[1-9]\d*$/.test(value.trim())) return value.trim();
  if (typeof value === "number" && Number.isSafeInteger(value) && value > 0) return String(value);
  return undefined;
}

function stripImageData(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stripImageData);
  const object = record(value);
  if (!object) return value;
  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(object)) {
    if (key === "dataBase64") continue;
    out[key] = stripImageData(item);
  }
  return out;
}

function publicSettings(value: unknown): Record<string, unknown> {
  const settings = record(value) ?? {};
  return {
    openCloudKeySet: settings.openCloudKeySet === true,
    robloSecuritySet: settings.robloSecuritySet === true,
    creatorId: typeof settings.creatorId === "string" ? settings.creatorId : null,
    creatorType: settings.creatorType === "user" || settings.creatorType === "group" ? settings.creatorType : null,
    autoUploadImages: settings.autoUploadImages === true,
    comfyUrl: typeof settings.comfyUrl === "string" ? settings.comfyUrl : null,
    hunyuanUrl: typeof settings.hunyuanUrl === "string" ? settings.hunyuanUrl : null,
    bridgeTokenSet: settings.bridgeTokenSet === true,
    autoQA: settings.autoQA !== false,
  };
}

function replaceImageRefs(node: any, images: Map<string, any>): any {
  if (!node || typeof node !== "object") return node;
  const out = { ...node };
  if (typeof out.image === "string" && out.image.startsWith("image:")) {
    const id = out.image.slice("image:".length);
    const image = images.get(id);
    if (!image) throw new Error(`UI image "${id}" is not present in the document`);
    const idNumber = assetId(image.assetId);
    if (!idNumber) throw new Error(`UI image "${id}" has no approved asset for publishing`);
    out.image = `rbxassetid://${idNumber}`;
  }
  if (Array.isArray(out.children)) out.children = out.children.map((child: any) => replaceImageRefs(child, images));
  if (out.texture?.kind === "image") out.texture = { ...out.texture, image: replaceImageRefs({ image: out.texture.image }, images).image };
  return out;
}

// Preparing a saved HUD for Studio must not replace the user's active editor document.
export function savedUiInsert(document: UiDocument) {
  const root = replaceImageRefs(document.root,new Map(document.images.map(image=>[image.id,image])));
  const runtime = compileUiRuntime(document);
  return {...normalizeGuiSpec({name:document.name,theme:document.theme,root}),documentId:document.id,
    initialState:runtime.initialState,interactions:runtime.interactions,bindings:runtime.bindings};
}

function hydrateRetainedImageSources(value: unknown, current: UiSnapshot, expectedRevision: number): unknown {
  const candidate = record(value);
  if (!candidate || !Array.isArray(candidate.images)) return value;
  const missing = candidate.images.some((image) => {
    const item = record(image);
    return item !== null && !Object.hasOwn(item, "dataBase64");
  });
  if (!missing) return value;
  if (current.revision !== expectedRevision || !current.document || candidate.id !== current.document.id) {
    throw new Error("redacted UI images can only be hydrated for the current document id and expectedRevision");
  }
  const retained = new Map(current.document.images.map((image) => [image.id, image]));
  return {
    ...candidate,
    images: candidate.images.map((image) => {
      const item = record(image);
      if (!item || Object.hasOwn(item, "dataBase64")) return image;
      const id = typeof item.id === "string" ? item.id : "";
      const source = retained.get(id);
      if (!source) throw new Error(`UI image "${id || "?"}" is missing retained source bytes; provide dataBase64 or importImage`);
      if (item.mimeType !== source.mimeType) throw new Error(`UI image "${id}" mimeType does not match the retained source`);
      return { ...item, dataBase64: source.dataBase64 };
    }),
  };
}

function dropStaleImageAssets(document: UiDocument, current: UiSnapshot): UiDocument {
  if (!current.document || current.document.id !== document.id) return document;
  const previous = new Map(current.document.images.map((image) => [image.id, image]));
  let changed = false;
  const images = document.images.map((image) => {
    const old = previous.get(image.id);
    if (!old || image.assetId === undefined || imageFingerprint(old) === imageFingerprint(image)) return image;
    changed = true;
    const { assetId: _assetId, ...withoutAsset } = image;
    return withoutAsset;
  });
  return changed ? { ...document, images } : document;
}

function reusableImageId(document: UiDocument, hash: string): string {
  const used = new Set(document.images.map((image) => image.id));
  const base = `image-${hash.slice(0, 16)}`;
  let id = base;
  let suffix = 2;
  while (used.has(id)) id = `${base}-${suffix++}`;
  return id;
}

class UiRenderer {
  private readonly viewerUrl: string;
  private readonly launch: typeof puppeteer.launch;
  private readonly settleMs: number;
  private browser?: Promise<Browser>;
  private page?: Promise<Page>;
  private closed = false;
  private closePromise?: Promise<void>;

  constructor(options: Pick<UiServiceOptions, "viewerUrl" | "launch" | "settleMs">) {
    this.viewerUrl = options.viewerUrl ?? "http://127.0.0.1:8642/ui.html";
    this.launch = options.launch ?? puppeteer.launch;
    this.settleMs = options.settleMs ?? 100;
  }

  async render(width = DEFAULT_RENDER_WIDTH, height = DEFAULT_RENDER_HEIGHT, expectedRevision = 0): Promise<Buffer> {
    for (const value of [width, height]) if (!Number.isInteger(value) || value < 256 || value > 1600) throw new Error("capture dimensions must be integers from 256 to 1600");
    if (!Number.isInteger(expectedRevision) || expectedRevision < 0) throw new Error("render revision must be a non-negative integer");
    if (this.closed) throw new Error("UI renderer is closed");
    if (!this.browser) {
      const opening = this.launch({ headless: true, handleSIGINT: false, handleSIGTERM: false, handleSIGHUP: false });
      this.browser = opening;
      void opening.catch(() => { if (this.browser === opening) this.browser = undefined; });
    }
    if (!this.page) {
      const opening = (async () => {
        const browser = await this.browser!;
        if (this.closed) throw new Error("UI renderer is closed");
        return browser.newPage();
      })();
      this.page = opening;
      void opening.catch(() => { if (this.page === opening) this.page = undefined; });
    }
    const page = await this.page;
    if (this.closed) throw new Error("UI renderer is closed");
    await page.setViewport({ width, height, deviceScaleFactor: 1 });
    const captureUrl = new URL(this.viewerUrl);
    captureUrl.searchParams.set("capture", "1");
    await page.goto(captureUrl.toString(), { waitUntil: "domcontentloaded" });
    const viewport = await page.waitForSelector("#preview-viewport", { visible: true });
    if (!viewport) throw new Error("UI viewport did not load");
    await page.waitForFunction(
      (revision) => {
        const scope = globalThis as { __buildkitUiReady?: { revision?: unknown; rendered?: unknown; connected?: unknown } };
        const ready = scope.__buildkitUiReady;
        const imagesReady = [...document.images].every((image) => image.complete && image.naturalWidth > 0);
        const fontsReady = !document.fonts || document.fonts.status === "loaded";
        return ready?.revision === revision && ready.rendered === true && ready.connected === true && imagesReady && fontsReady;
      },
      { timeout: 10_000 },
      expectedRevision,
    );
    if (this.settleMs > 0) await new Promise((resolve) => setTimeout(resolve, this.settleMs));
    const image = Buffer.from(await page.screenshot({ type: "png", fullPage: false }));
    if (image.length < 24 || image.toString("ascii", 1, 4) !== "PNG" || image.readUInt32BE(16) !== width || image.readUInt32BE(20) !== height) {
      throw new Error("UI capture did not return the requested dimensions");
    }
    await saveGeneratedFiles("ui-captures", [{ name: "capture.png", source: image }]);
    return image;
  }

  async close(): Promise<void> {
    if (this.closePromise) return this.closePromise;
    this.closed = true;
    const page = this.page?.then((value) => value.close()).catch(() => {}) ?? Promise.resolve();
    const browser = this.browser?.then((value) => value.close()).catch(() => {}) ?? Promise.resolve();
    this.closePromise = Promise.all([page, browser]).then(() => undefined);
    return this.closePromise;
  }
}

export class UiService {
  private readonly bridge: Bridge;
  private readonly workbench: Workbench;
  readonly library: UiLibraryStore;
  private readonly renderer: UiRenderer;
  private mutationTail: Promise<void> = Promise.resolve();
  private closed = false;
  private closePromise?: Promise<void>;
  private readonly uploads = new Map<string, UploadRecord>();

  constructor(options: UiServiceOptions) {
    this.bridge = options.bridge;
    this.workbench = options.workbench ?? createUiWorkbench(options.directory) as Workbench;
    this.library = new UiLibraryStore(this.workbench.directory);
    this.renderer = new UiRenderer(options);
  }

  private queue<T>(work: () => Promise<T> | T): Promise<T> {
    if (this.closed) return Promise.reject(new Error("UI service is closed"));
    const run = () => {
      if (this.closed) throw new Error("UI service is closed");
      return work();
    };
    const result = this.mutationTail.then(run, run);
    this.mutationTail = result.then(() => {}, () => {});
    return result;
  }

  private rawSnapshot(): UiSnapshot {
    const snapshot = this.workbench.get();
    if (!snapshot || !Number.isInteger(snapshot.revision)) throw new Error("UI workbench returned an invalid snapshot");
    const runtime = snapshot.runtime;
    return clone({
      revision: snapshot.revision,
      document: snapshot.document ?? null,
      state: snapshot.state && typeof snapshot.state === "object" ? snapshot.state : {},
      history: snapshot.history,
      ...(runtime === undefined ? {} : { runtime }),
    });
  }

  snapshot(includeImageData = false): UiSnapshot {
    const snapshot = this.rawSnapshot();
    if (!includeImageData) snapshot.document = stripImageData(snapshot.document) as any;
    return snapshot;
  }

  revision(): number {
    return this.rawSnapshot().revision;
  }

  private checkRevision(expectedRevision: unknown): number {
    const expected = requireRevision(expectedRevision);
    const actual = this.rawSnapshot().revision;
    if (expected !== actual) throw new Error(`UI changed: expected revision ${expected}, current revision ${actual}`);
    return expected;
  }

  private creator(): { type: string; id: string } {
    const settings = readUiSettings(this.bridge);
    return {
      type: settings.creatorType ?? "",
      id: settings.creatorId ?? "",
    };
  }

  private autoUploadEnabled(explicit: unknown): boolean {
    return typeof explicit === "boolean" ? explicit : readUiSettings(this.bridge).autoUploadImages;
  }

  private async retainDocumentImages(...documents: Array<UiDocument | null | undefined>): Promise<void> {
    const images = documents.flatMap((document) => document?.images ?? []);
    if (images.length > 0) await this.library.retainImages(images);
  }

  private uploadKey(image: any): { fingerprint: string; key: string; creatorType: string; creatorId: string } {
    const fingerprint = imageFingerprint(image);
    const creator = this.creator();
    return { fingerprint, creatorType: creator.type, creatorId: creator.id, key: `${fingerprint}:${creator.type}:${creator.id}` };
  }

  private async uploadLocked(image: any): Promise<UploadRecord> {
    const identity = this.uploadKey(image);
    const existing = this.uploads.get(identity.key);
    if (existing?.status === "ready" && existing.assetId) return existing;
    if (existing?.status === "pending" && !existing.operationPath) return existing;
    if (!existing) {
      const retainedAssetId = assetId(image.assetId);
      if (retainedAssetId) {
        const ready: UploadRecord = {
          fingerprint: identity.fingerprint,
          creatorType: identity.creatorType,
          creatorId: identity.creatorId,
          status: "ready",
          assetId: retainedAssetId,
        };
        this.uploads.set(identity.key, ready);
        return ready;
      }
    }

    const identityRecord: UploadRecord = {
      fingerprint: identity.fingerprint,
      creatorType: identity.creatorType,
      creatorId: identity.creatorId,
      status: "pending",
    };
    this.uploads.set(identity.key, identityRecord);

    let result;
    try {
      result = existing?.status === "pending" && existing.operationPath
        ? await pollUiImage(this.bridge, existing.operationPath)
        : await uploadUiImage(this.bridge, image);
    } catch (error) {
      if (existing?.operationPath) this.uploads.set(identity.key, existing);
      else this.uploads.delete(identity.key);
      throw error;
    }
    if (result.status === "ready") {
      if (!result.assetId) {
        const rejected: UploadRecord = { ...identityRecord, status: "rejected", result };
        this.uploads.set(identity.key, rejected);
        throw new Error("UI image upload was ready without an asset id");
      }
      const ready: UploadRecord = { ...identityRecord, status: "ready", assetId: result.assetId, result };
      this.uploads.set(identity.key, ready);
      return ready;
    }
    if (result.status === "pending") {
      const pending: UploadRecord = { ...identityRecord, status: "pending", operationPath: result.operationPath, result };
      this.uploads.set(identity.key, pending);
      return pending;
    }
    const rejected: UploadRecord = { ...identityRecord, status: "rejected", result };
    this.uploads.set(identity.key, rejected);
    return rejected;
  }

  private async attachAsset(imageId: string, approved: UploadRecord, expectedRevision: number, includeImageData = false): Promise<UiSnapshot> {
    const current = this.rawSnapshot();
    if (current.revision !== expectedRevision) throw new Error(`UI changed while uploading image "${imageId}"; refresh before attaching it`);
    const document = current.document as any;
    if (!document) throw new Error("set a UI document before uploading images");
    const image = document.images?.find((candidate: any) => candidate.id === imageId);
    if (!image) throw new Error(`UI image "${imageId}" is not present in the document`);
    const currentIdentity = this.uploadKey(image);
    if (currentIdentity.fingerprint !== approved.fingerprint || currentIdentity.creatorType !== approved.creatorType || currentIdentity.creatorId !== approved.creatorId) {
      throw new Error(`UI image "${imageId}" changed while uploading; old approval was discarded`);
    }
    const next = clone(document);
    next.images = next.images.map((candidate: any) => candidate.id === imageId ? { ...candidate, assetId: approved.assetId } : candidate);
    const previewState = current.state;
    const parsed = parseUiDocument(next);
    await this.retainDocumentImages(parsed);
    const attached = this.workbench.setDocument(parsed, expectedRevision);
    this.workbench.setState(previewState, attached.revision);
    return this.snapshot(includeImageData);
  }

  private async uploadImageLocked(imageId: string, expectedRevision: number, includeImageData = false): Promise<any> {
    const current = this.rawSnapshot();
    if (current.revision !== expectedRevision) throw new Error(`UI changed: expected revision ${expectedRevision}, current revision ${current.revision}`);
    const image = (current.document as any)?.images?.find((candidate: any) => candidate.id === imageId);
    if (!image) throw new Error(`UI image "${imageId}" is not present in the document`);
    const uploaded = await this.uploadLocked(image);
    if (uploaded.status !== "ready" || !uploaded.assetId) {
      return {
        imageId,
        status: uploaded.status,
        ...(uploaded.operationPath ? { operationPath: uploaded.operationPath } : {}),
        ...(uploaded.result?.reason ? { reason: uploaded.result.reason } : {}),
        creator: { type: uploaded.creatorType, id: uploaded.creatorId },
        snapshot: this.snapshot(includeImageData),
      };
    }
    const snapshot = await this.attachAsset(imageId, uploaded, expectedRevision, includeImageData);
    return { imageId, status: uploaded.status, assetId: uploaded.assetId, creator: { type: uploaded.creatorType, id: uploaded.creatorId }, snapshot };
  }

  private async importImageLocked(args: UiActionArgs): Promise<any> {
    if (args.allowLocalImport !== true) throw new Error("importImage is available only through the MCP action, not the browser route");
    const expectedRevision = this.checkRevision(args.expectedRevision);
    if (typeof args.path !== "string" || !args.path.trim() || !path.isAbsolute(args.path)) throw new Error("importImage requires an absolute, explicitly chosen local path");
    const filePath = path.resolve(args.path);
    const metadata = await stat(filePath);
    if (!metadata.isFile()) throw new Error("importImage path must be a regular file");
    if (!Number.isSafeInteger(metadata.size) || metadata.size < 1 || metadata.size > MAX_UI_IMAGE_BYTES) throw new Error(`image file must be between 1 and ${MAX_UI_IMAGE_BYTES} bytes`);
    const bytes = await readFile(filePath);
    if (bytes.byteLength !== metadata.size || bytes.byteLength > MAX_UI_IMAGE_BYTES) throw new Error("image file changed during import or exceeds the image limit");
    const mimeType = imageType(bytes);
    if (!mimeType) throw new Error("image file must have a PNG or JPEG signature");
    const basename = path.basename(filePath);
    const id = requireId(args.imageId ?? `image-${createHash("sha256").update(bytes).digest("hex").slice(0, 16)}`, "imageId");
    const current = this.rawSnapshot();
    if (!current.document) throw new Error("set a UI document before importing an image");
    const existing = current.document.images.find((image) => image.id === id);
    const next = clone(current.document);
    const image: UiImage = {
      id,
      name: imageName(args.name, basename),
      mimeType,
      dataBase64: bytes.toString("base64"),
      ...(existing && imageFingerprint(existing) === createHash("sha256").update(bytes).digest("hex") && assetId(existing.assetId) ? { assetId: assetId(existing.assetId) } : {}),
    };
    next.images = next.images.filter((candidate) => candidate.id !== id).concat(image);
    const previewState = current.state;
    const parsed = parseUiDocument(next);
    await this.retainDocumentImages(current.document, parsed);
    const imported = this.workbench.setDocument(parsed, expectedRevision);
    this.workbench.setState(previewState, imported.revision);
    let snapshot = this.snapshot(false);
    let upload: unknown;
    if (this.autoUploadEnabled(args.autoUpload)) {
      upload = await this.uploadImageLocked(id, snapshot.revision);
      snapshot = (upload as any).snapshot;
    }
    return { imageId: id, imported: true, mimeType, bytes: bytes.byteLength, ...(upload ? { upload: stripImageData(upload) } : {}), snapshot };
  }

  private async publishLocked(args: UiActionArgs): Promise<any> {
    const expectedRevision = this.checkRevision(args.expectedRevision);
    let snapshot = this.rawSnapshot();
    if (!snapshot.document) throw new Error("set a UI document before publishing");
    const initial = snapshot.document;
    const autoUpload = this.autoUploadEnabled(args.autoUpload);
    const images = new Map<string, UiImage>(initial.images.map((image) => [image.id, image]));
    const references = new Set<string>();
    const visit = (node: UiDocument["root"]) => {
      if (!node || typeof node !== "object") return;
      if (typeof node.image === "string" && node.image.startsWith("image:")) references.add(node.image.slice("image:".length));
      if (node.texture?.image?.startsWith("image:")) references.add(node.texture.image.slice(6));
      if (node.children) node.children.forEach(visit);
    };
    visit(initial.root);
    for (const imageId of references) {
      const image = images.get(imageId);
      if (!image) throw new Error(`UI image "${imageId}" is not present in the document`);
      const identity = this.uploadKey(image);
      const known = this.uploads.get(identity.key);
      if (known && known.status !== "ready" && !autoUpload) {
        throw new Error(`UI image "${imageId}" is ${known.status}; publishing is blocked`);
      }
      if (autoUpload && known?.status !== "ready") {
        const upload = await this.uploadImageLocked(imageId, snapshot.revision);
        if (upload.status !== "ready") {
          throw new Error(`UI image "${imageId}" upload is ${upload.status}${upload.reason ? `: ${upload.reason}` : ""}`);
        }
        snapshot = this.rawSnapshot();
      }
      const latestImage = snapshot.document?.images.find((candidate) => candidate.id === imageId);
      if (!assetId(latestImage?.assetId)) throw new Error(`UI image "${imageId}" has no approved asset; upload it or set autoUpload=true`);
    }
    const document = snapshot.document;
    if (!document) throw new Error("set a UI document before publishing");
    const resolvedRoot = replaceImageRefs(document.root, new Map<string, UiImage>(document.images.map((image) => [image.id, image])));
    const normalized = normalizeGuiSpec({ name: document.name, theme: document.theme, root: resolvedRoot });
    const includePreviewState = args.includePreviewState === true;
    const runtime = compileUiRuntime(document);
    const initialState = includePreviewState ? snapshot.state : runtime.initialState;
    const result = await this.bridge.sendCommand("publish_ui", {
      ...normalized,
      documentId: document.id,
      initialState,
      interactions: runtime.interactions,
      bindings: runtime.bindings,
    }, 60_000);
    return { result: stripImageData(result), revision: snapshot.revision, initialState, published: true };
  }

  async settings(): Promise<Record<string, unknown>> {
    return publicSettings(readUiSettings(this.bridge));
  }

  private async invalidateCreatorAssets(previous: ReturnType<typeof readUiSettings>, next: ReturnType<typeof readUiSettings>, includeImageData = false): Promise<UiSnapshot | null> {
    if (previous.creatorId === next.creatorId && previous.creatorType === next.creatorType) return null;
    this.uploads.clear();
    const current = this.rawSnapshot();
    if (!current.document) return null;
    const hasAssets = current.document.images.some((image) => image.assetId !== undefined);
    if (hasAssets) {
      const document = clone(current.document);
      document.images = document.images.map((image) => {
        const { assetId: _assetId, ...withoutAsset } = image;
        return withoutAsset;
      });
      const previewState = current.state;
      const changed = this.workbench.setDocument(parseUiDocument(document), current.revision);
      this.workbench.setState(previewState, changed.revision);
    }
    this.workbench.rebaseHistory();
    return hasAssets ? this.snapshot(includeImageData) : null;
  }

  async updateSettings(input: unknown, expectedRevision?: number, includeImageData = false): Promise<Record<string, unknown>> {
    return this.queue(async () => {
      if (expectedRevision !== undefined) this.checkRevision(expectedRevision);
      const value = record(input);
      if (!value) throw new Error("UI settings must be an object");
      const previous = readUiSettings(this.bridge);
      const result = await updateUiSettings(this.bridge, value);
      const next = readUiSettings(this.bridge);
      const snapshot = await this.invalidateCreatorAssets(previous, next, includeImageData);
      return { ...publicSettings(result), ...(snapshot ? { snapshot } : {}) };
    });
  }

  async render(width = DEFAULT_RENDER_WIDTH, height = DEFAULT_RENDER_HEIGHT): Promise<{ revision: number; image: Buffer }> {
    return this.queue(async () => {
      const revision = this.rawSnapshot().revision;
      return { revision, image: await this.renderer.render(width, height, revision) };
    });
  }

  async close(): Promise<void> {
    if (this.closePromise) return this.closePromise;
    this.closed = true;
    const mutation = this.mutationTail.catch(() => {});
    // Begin browser teardown immediately. A queued render may be waiting on
    // Puppeteer, and waiting for that render before closing its browser can
    // otherwise keep shutdown alive until the outer deadline.
    const renderer = this.renderer.close();
    const library = this.library.drain();
    this.closePromise = Promise.all([mutation, renderer, library]).then(() => undefined);
    return this.closePromise;
  }

  async action(args: UiActionArgs, options: UiActionOptions = {}): Promise<any> {
    const action = typeof args?.action === "string" ? args.action : "";
    const includeImageData = options.includeImageData === true;
    switch (action) {
      case "state":
      case "document":
      case "positioningLayers":
      case "hudLayout": {
        const snapshot = this.snapshot(includeImageData);
        const layout = hudLayout({ ignoreInset: snapshot.document?.root.ignoreInset, ...args });
        const layers = positioningLayers(snapshot.document);
        return action === "state" ? { snapshot, hudLayout: layout, positioningLayers: layers }
          : { revision: snapshot.revision, ...(action === "document" ? { document: snapshot.document } : {}), hudLayout: layout, positioningLayers: layers };
      }
      case "list": {
        const bucket = args.bucket === undefined ? undefined : validateUiLibraryBucket(args.bucket);
        const category = args.category === undefined ? undefined : validateUiLibraryCategory(args.category);
        return this.queue(async () => ({
          items: await this.library.list({ bucket, category }),
          categories: await this.library.categoriesList(),
        }));
      }
      case "listImages":
        return this.queue(async () => ({ images: await this.library.listImages() }));
      case "deleteImage":
        return this.queue(async () => { await this.library.removeImage(args.id); return {ok:true}; });
      case "libraryImage": {
        const id = validateUiLibraryImageId(args.id);
        return this.queue(async () => ({ image: await this.library.loadImage(id, includeImageData) }));
      }
      case "reuseImage": {
        const id = validateUiLibraryImageId(args.id);
        return this.queue(async () => {
          const expectedRevision = this.checkRevision(args.expectedRevision);
          const current = this.rawSnapshot();
          if (!current.document) throw new Error("set a UI document before reusing an image");
          const source = await this.library.loadImage(id, true);
          if (typeof source.dataBase64 !== "string") throw new Error(`UI library image has no source bytes: ${id}`);
          const existing = current.document.images.find((image) => imageFingerprint(image) === id);
          if (existing) {
            if (!source.assetId || assetId(existing.assetId)) {
              return { imageId: existing.id, snapshot: this.snapshot(includeImageData) };
            }
            const next = clone(current.document);
            next.images = next.images.map((image) => image.id === existing.id ? { ...image, assetId: source.assetId } : image);
            const parsed = parseUiDocument(next);
            await this.retainDocumentImages(parsed);
            const applied = this.workbench.setDocument(parsed, expectedRevision);
            this.workbench.setState(current.state, applied.revision);
            return { imageId: existing.id, snapshot: this.snapshot(includeImageData) };
          }
          const next = clone(current.document);
          const image: UiImage = {
            id: reusableImageId(current.document, id),
            name: source.name,
            mimeType: source.mimeType,
            dataBase64: source.dataBase64,
            ...(source.assetId === undefined ? {} : { assetId: source.assetId }),
          };
          next.images.push(image);
          const parsed = parseUiDocument(next);
          await this.retainDocumentImages(parsed);
          const applied = this.workbench.setDocument(parsed, expectedRevision);
          this.workbench.setState(current.state, applied.revision);
          return { imageId: image.id, snapshot: this.snapshot(includeImageData) };
        });
      }
      case "export": {
        const document = await this.workbench.exportDocument(args.includePreviewState === true);
        const saved = await saveGeneratedFiles("ui", [{ name: "document.json", source: JSON.stringify(document, null, 2) }], this.workbench.directory);
        return { document, saved };
      }
      case "exportReact": {
        const current = this.rawSnapshot();
        if (!current.document) throw new Error("set a UI document before exporting React Lua source");
        if (args.expectedRevision !== undefined) this.checkRevision(args.expectedRevision);
        const reactOptions: ReactExportOptions = {
          placeholderImages: args.placeholderImages === true,
          includeMountExample: args.includeMountExample !== false,
          includeStory: args.includeStory === true,
          ...(args.includePreviewState === true ? { previewState: current.state } : {}),
        };
        const result = exportReactLua(current.document, current.revision, reactOptions);
        const saved = result.files.length && !result.diagnostics.some(item => item.level === "error")
          ? await saveGeneratedFiles("react", result.files, this.workbench.directory) : undefined;
        return { documentId: result.documentId, revision: result.revision, files: result.files, diagnostics: result.diagnostics, saved };
      }
      case "exportSettings":
        return { settings: await readUiExportSettings(this.workbench.directory) };
      case "updateExportSettings":
        return { settings: await updateUiExportSettings({ defaultExportFormat: args.defaultExportFormat }, this.workbench.directory) };
      case "importPositioning":
        return this.queue(async () => {
          const expectedRevision = this.checkRevision(args.expectedRevision);
          const current = this.rawSnapshot();
          if (!current.document) throw new Error("set a UI document before importing positioning panels");
          const document = clone(current.document);
          document.positioning = { ...document.positioning, panelIds: findPositioningPanelIds(document) };
          this.workbench.setDocument(document, expectedRevision);
          return { snapshot: this.snapshot(includeImageData) };
        });
      case "render": {
        const rendered = await this.render(args.width ?? DEFAULT_RENDER_WIDTH, args.height ?? DEFAULT_RENDER_HEIGHT);
        return { revision: rendered.revision, imageBase64: rendered.image.toString("base64"), mimeType: "image/png" };
      }
      case "setDocument":
        return this.queue(async () => {
          const expectedRevision = this.checkRevision(args.expectedRevision);
          const current = this.rawSnapshot();
          const rawDocument = args.document;
          const hydrated = hydrateRetainedImageSources(rawDocument, current, expectedRevision);
          const parsed = parseUiDocument(hydrated);
          const document = dropStaleImageAssets(parsed, current);
          const exportedPreview = record(hydrated)?.previewState;
          if (options.source === "ai") await this.library.recordGeneration(document);
          await this.retainDocumentImages(current.document, document);
          const applied = this.workbench.setDocument(document, expectedRevision, args.historyLabel);
          if (exportedPreview !== undefined) this.workbench.setState(exportedPreview, applied.revision);
          return { snapshot: this.snapshot(includeImageData) };
        });
      case "interact":
        return this.queue(async () => {
          const expectedRevision = this.checkRevision(args.expectedRevision);
          const request: { nodeId: unknown; event: unknown; expectedRevision: number; value?: unknown } = {
            nodeId: args.nodeId,
            event: args.event,
            expectedRevision,
          };
          if (args.value !== undefined) request.value = args.value;
          const result = await this.workbench.interact(request as Parameters<UiWorkbench["interact"]>[0]);
          return { result: stripImageData(result), snapshot: this.snapshot(includeImageData) };
        });
      case "setState":
        return this.queue(async () => {
          const expectedRevision = this.checkRevision(args.expectedRevision);
          const result = await this.workbench.setState(args.state, expectedRevision);
          return { result: stripImageData(result), snapshot: this.snapshot(includeImageData) };
        });
      case "reset":
        return this.queue(async () => {
          const expectedRevision = this.checkRevision(args.expectedRevision);
          const result = await this.workbench.reset(expectedRevision);
          return { result: stripImageData(result), snapshot: this.snapshot(includeImageData) };
        });
      case "undo":
        return this.queue(async () => {
          const expectedRevision = this.checkRevision(args.expectedRevision);
          const result = this.workbench.undo(expectedRevision);
          return { result: stripImageData(result), snapshot: this.snapshot(includeImageData) };
        });
      case "redo":
        return this.queue(async () => {
          const expectedRevision = this.checkRevision(args.expectedRevision);
          const result = this.workbench.redo(expectedRevision);
          return { result: stripImageData(result), snapshot: this.snapshot(includeImageData) };
        });
      case "restoreHistory":
        return this.queue(async () => {
          const expectedRevision = this.checkRevision(args.expectedRevision);
          if (!Number.isInteger(args.index) || args.index < 0) throw new Error("history index must be a non-negative integer");
          const result = this.workbench.restoreHistory(args.index, expectedRevision);
          return { result: stripImageData(result), snapshot: this.snapshot(includeImageData) };
        });
      case "save":
        {
          const bucket = args.bucket === undefined ? "my" : validateUiLibraryBucket(args.bucket);
          if (bucket === "recent") throw new Error("recent UI library entries are immutable");
          const name = args.name === undefined ? undefined : validateUiLibraryName(args.name);
          const category = args.category === undefined ? undefined : validateUiLibraryCategory(args.category);
          const includePreviewState = args.includePreviewState === true;
          return this.queue(async () => {
            this.checkRevision(args.expectedRevision);
            if (!this.rawSnapshot().document) throw new Error("set a UI document before saving");
            if (category !== undefined) await this.library.validateCategory(category);
            const exported = this.workbench.exportDocument(includePreviewState);
            const result = name === undefined
              ? exported
              : (() => {
                const renamed = parseUiDocument({ ...exported, name });
                return includePreviewState
                  ? { ...renamed, previewState: clone(exported.previewState) }
                  : renamed;
              })();
            const stored = await this.library.save(result, { bucket, category });
            return { result: stripImageData(result), item: stored.item, snapshot: this.snapshot(includeImageData) };
          });
        }
      case "importLibrary":
        return this.queue(async () => {
          const expectedRevision=this.checkRevision(args.expectedRevision), current=this.rawSnapshot();
          const loaded=await this.library.load(args.id,args.bucket);
          const imported=importLibraryHud(current.document,loaded.document);
          await this.retainDocumentImages(current.document,imported.document);
          let result=this.workbench.setDocument(imported.document,expectedRevision);
          // Preserve the existing UI's preview values; the incoming UI starts at its defaults.
          if(current.document)result=this.workbench.setState({ ...imported.document.initialState, ...current.state },result.revision);
          return { item:loaded.item, warnings:imported.warnings, importedRootId:imported.importedRootId, snapshot:this.snapshot(includeImageData) };
        });
      case "load":
        {
          const id = validateUiLibraryId(args.id);
          const bucket = args.bucket === undefined ? undefined : validateUiLibraryBucket(args.bucket);
          return this.queue(async () => {
            const expectedRevision = this.checkRevision(args.expectedRevision);
            const current = this.rawSnapshot();
            const loaded = await this.library.load(id, bucket);
            await this.retainDocumentImages(current.document, loaded.document);
            let result = this.workbench.setDocument(loaded.document, expectedRevision);
            if (loaded.document.previewState !== undefined) result = this.workbench.setState(loaded.document.previewState, result.revision);
            if (result.revision <= expectedRevision) throw new Error("UI document load did not advance the workbench revision");
            return { result: stripImageData(result), item: loaded.item, snapshot: this.snapshot(includeImageData) };
          });
        }
      case "deleteLibrary":
        return this.queue(async () => {
          this.checkRevision(args.expectedRevision);
          await this.library.remove(args.id, args.bucket);
          return { deleted: { id: args.id, bucket: args.bucket } };
        });
      case "createCategory":
        {
          const name = validateUiLibraryCategory(args.name);
          return this.queue(async () => {
            this.checkRevision(args.expectedRevision);
            return { categories: await this.library.createCategory(name) };
          });
        }
      case "setCategory":
        {
          const id = validateUiLibraryId(args.id);
          const category = validateUiLibraryCategory(args.category);
          const bucket = args.bucket === undefined ? undefined : validateUiLibraryBucket(args.bucket);
          return this.queue(async () => {
            this.checkRevision(args.expectedRevision);
            return { categories: await this.library.setCategory(id, category, bucket) };
          });
        }
      case "upload":
        return this.queue(() => this.uploadImageLocked(requireId(args.imageId, "imageId"), requireRevision(args.expectedRevision), includeImageData));
      case "importImage":
        return this.queue(() => this.importImageLocked({ ...args, allowLocalImport: options.allowLocalImport === true }));
      case "publish":
        return this.queue(() => this.publishLocked(args));
      default:
        throw new Error("UI action must be state, document, interact, setDocument, setState, reset, undo, redo, restoreHistory, save, load, deleteLibrary, list, listImages, libraryImage, reuseImage, createCategory, setCategory, export, importPositioning, publish, upload, importImage, or render");
    }
  }
}

export function createUiService(options: UiServiceOptions): UiService {
  return new UiService(options);
}

export { MAX_UI_IMAGE_BYTES };
