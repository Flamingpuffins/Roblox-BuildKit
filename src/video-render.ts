import puppeteer, { type Page } from "puppeteer";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFile, rename, unlink } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { videoOptions, type VideoOptions } from "../viewer/video-options.js";
import { saveGeneratedFiles } from "./generated-files.js";
import { writeAtomicFile } from "./atomic-file.js";
import { validateAnimation } from "./animation-project.js";
import { toVfxProject } from "../viewer/vfx-model.js";
import { directorSceneSchema } from "./director.js";
import { avatarSaveRequest } from "./avatar-library.js";

export const videoRequestSchema = z.object({
  source: z.enum(["vfx", "animation", "director", "avatar", "stage"]), document: z.unknown().optional(),
  session: z.string().regex(/^[a-zA-Z0-9_-]{1,80}$/).optional(),
  format: z.enum(["mp4", "webm", "gif"]).optional(), layout: z.enum(["landscape", "portrait", "square", "hd"]).optional(),
  width: z.number().optional(), height: z.number().optional(), fps: z.number().optional(), start: z.number().optional(), duration: z.number().optional(),
  helpers: z.boolean().optional(), turntable: z.boolean().optional(),
  camera: z.object({ position: z.tuple([z.number(), z.number(), z.number()]), quaternion: z.tuple([z.number(), z.number(), z.number(), z.number()]).refine(q => Math.abs(Math.hypot(...q) - 1) < .001, "Camera quaternion must be normalized"), target: z.tuple([z.number(), z.number(), z.number()]), fov: z.number().min(10).max(120) }).strict().optional(),
}).strict();
type Runtime = { signal?: AbortSignal; onProgress?: (frame: number, total: number) => void; root?: string; ffmpeg?: string };

function encoder(args: string[], runtime: Runtime) {
  const child = spawn(runtime.ffmpeg || process.env.BUILDKIT_FFMPEG || "ffmpeg", ["-hide_banner", "-loglevel", "error", "-nostdin", ...args], { windowsHide: true, stdio: ["pipe", "ignore", "pipe"] });
  let stderr = "", failure: Error | undefined;
  child.stderr.on("data", bytes => { stderr = (stderr + bytes).slice(-8192); });
  child.stdin.on("error", error => { failure ||= error; });
  const done = new Promise<Error | undefined>(resolve => {
    child.on("error", error => { failure = Error(`FFmpeg could not start: ${error.message}. Install FFmpeg or set BUILDKIT_FFMPEG.`); resolve(failure); });
    child.on("close", code => resolve(failure || (code === 0 ? undefined : Error(`FFmpeg failed (${code}): ${stderr}`))));
  });
  const abort = () => { failure = Error("Video capture cancelled"); child.kill(); };
  runtime.signal?.addEventListener("abort", abort, { once: true });
  if (runtime.signal?.aborted) abort();
  return {
    async write(bytes: Buffer) { if (failure) throw failure; await new Promise<void>((resolve, reject) => child.stdin.write(bytes, error => error ? reject(error) : resolve())); },
    async finish() { child.stdin.end(); const error = await done; if (error) throw error; },
    async stop() { runtime.signal?.removeEventListener("abort", abort); if (child.exitCode === null && child.signalCode === null) child.kill(); await done; },
  };
}

export function videoEncodingArgs(options: VideoOptions) {
  const s = videoOptions(options), scale = s.fit === "cover"
    ? `scale=${s.width}:${s.height}:force_original_aspect_ratio=increase,crop=${s.width}:${s.height}`
    : `scale=${s.width}:${s.height}:force_original_aspect_ratio=decrease,pad=${s.width}:${s.height}:(ow-iw)/2:(oh-ih)/2:color=black`;
  const filters = `fps=${s.fps},${scale},setsar=1`;
  if (s.format === "gif") return ["-filter_complex", `${filters},split[a][b];[a]palettegen=max_colors=128:stats_mode=single[p];[b][p]paletteuse=new=1:dither=bayer:bayer_scale=3`, "-loop", "0"];
  return ["-vf", filters, "-an", ...(s.format === "mp4" ? ["-c:v", "libx264", "-preset", "fast", "-crf", "19", "-pix_fmt", "yuv420p", "-movflags", "+faststart"] : ["-c:v", "libvpx-vp9", "-b:v", "0", "-crf", "30", "-pix_fmt", "yuv420p"] )];
}

// Local library API: format a trusted local video; never exposed as an arbitrary-file HTTP reader.
export async function formatVideo(input: string, options: VideoOptions = {}, runtime: Runtime = {}) {
  if (!path.isAbsolute(input)) throw Error("Video input must be an absolute local file path");
  const settings = videoOptions(options);
  const { frames, encodedDuration, duration, ...formatSettings } = settings;
  const saved = await saveGeneratedFiles("videos", [{ name: "capture.json", source: JSON.stringify({ input, ...formatSettings, duration: options.duration ?? null }, null, 2) }], runtime.root);
  const target = path.join(saved.directory, `preview.${settings.format}`), temporary = path.join(saved.directory, `partial.${settings.format}`);
  const process = encoder(["-n", "-ss", String(settings.start), "-i", input, ...(options.duration === undefined ? [] : ["-t", String(settings.duration)]), ...videoEncodingArgs(settings), temporary], runtime);
  try { await process.finish(); await rename(temporary, target); return { directory: saved.directory, paths: [target, ...saved.paths], video: target }; }
  finally { await process.stop(); await unlink(temporary).catch(() => {}); }
}

// Reuse any already-prepared page, including custom scenes. No screenshot chrome or frame buffering.
export async function captureViewportVideo(page: Page, options: VideoOptions & { selector?: string } = {}, runtime: Runtime = {}) {
  const selector = options.selector || 'canvas[data-renderer="buildkit"]';
  const duration = await page.evaluate(selector => {
    const view = (document.querySelector(selector) as any)?.buildkitViewport;
    if (!view) throw Error("Shared BuildKit viewport is not ready");
    return view.getCaptureDuration();
  }, selector);
  const settings = videoOptions(options, duration), saved = await saveGeneratedFiles("videos", [{ name: "capture.json", source: JSON.stringify(settings, null, 2) }], runtime.root);
  const video = path.join(saved.directory, `preview.${settings.format}`), temporary = path.join(saved.directory, `partial.${settings.format}`), poster = path.join(saved.directory, "poster.png");
  const process = encoder(["-n", "-f", "image2pipe", "-framerate", String(settings.fps), "-vcodec", "png", "-i", "pipe:0", ...videoEncodingArgs(settings), temporary], runtime);
  const binding = `buildkitVideoFrame_${randomUUID().replaceAll("-", "")}`;
  let count = 0;
  try {
    await page.exposeFunction(binding, async (frame: { index: number; width: number; height: number; dataUrl: string }) => {
      if (runtime.signal?.aborted) throw Error("Video capture cancelled");
      if (frame.index !== count || frame.width !== settings.width || frame.height !== settings.height || !/^data:image\/png;base64,/.test(frame.dataUrl)) throw Error("Invalid or out-of-order video frame");
      const bytes = Buffer.from(frame.dataUrl.slice(22), "base64");
      if (bytes.length < 33 || bytes.toString("hex", 0, 8) !== "89504e470d0a1a0a" || bytes.readUInt32BE(16) !== settings.width || bytes.readUInt32BE(20) !== settings.height) throw Error("Video frame PNG dimensions do not match capture settings");
      await process.write(bytes);
      if (count === Math.floor(settings.frames / 2)) await writeAtomicFile(poster, bytes);
      count++; runtime.onProgress?.(count, settings.frames);
    });
    await page.evaluate(async ({ selector, settings, binding }) => {
      const view = (document.querySelector(selector) as any).buildkitViewport;
      await view.captureFrames(settings, (frame: unknown) => (globalThis as any)[binding](frame));
    }, { selector, settings, binding });
    if (count !== settings.frames) throw Error(`Incomplete video: ${count}/${settings.frames} frames`);
    await process.finish(); await rename(temporary, video);
    return { directory: saved.directory, paths: [video, poster, ...saved.paths], video, poster, ...settings };
  } finally { await process.stop(); await page.removeExposedFunction(binding).catch(() => {}); await unlink(temporary).catch(() => {}); }
}

export async function renderWorkbenchVideo(input: unknown, viewerUrl = "http://127.0.0.1:8642/", runtime: Runtime = {}) {
  const request = videoRequestSchema.parse(input);
  videoOptions(request);
  let document = request.document;
  if (document !== undefined) {
    if (request.source === "vfx") document = toVfxProject(document);
    else if (request.source === "animation") document = validateAnimation(document);
    else if (request.source === "director") document = directorSceneSchema.parse(document);
    else if (request.source === "avatar") document = avatarSaveRequest.shape.outfit.parse(document);
    else throw Error("Stage video reads its shared session; document is not accepted");
  }
  if (request.source === "stage" && !request.session) throw Error("Stage video requires a session");
  if (runtime.signal?.aborted) throw Error("Video capture cancelled");
  const browser = await puppeteer.launch({ headless: true, handleSIGINT: false, handleSIGTERM: false, handleSIGHUP: false });
  const abort = () => { void browser.close(); };
  runtime.signal?.addEventListener("abort", abort, { once: true });
  try {
    if (runtime.signal?.aborted) throw Error("Video capture cancelled");
    const page = await browser.newPage(), settings = videoOptions(request), url = new URL(`${request.source}.html`, viewerUrl);
    await page.setViewport({ width: settings.width, height: settings.height, deviceScaleFactor: 1 });
    url.searchParams.set("capture", "1");
    if (request.session) url.searchParams.set("session", request.session);
    if (request.source === "avatar" && document) url.searchParams.set("outfit", Buffer.from(JSON.stringify(document)).toString("base64url"));
    await page.goto(url.href, { waitUntil: "domcontentloaded" });
    await page.waitForFunction(source => {
      const g = globalThis as any;
      return source === "vfx" ? g.__buildkitVfx?.ready : source === "animation" ? !!g.__buildkitAnimation : source === "director" ? !!g.__buildkitDirectorReady : source === "avatar" ? !!g.__buildkitAvatarReady : !!g.__buildkitStageReady;
    }, { timeout: 120000 }, request.source);
    if (request.source === "stage") await page.waitForFunction(() => {
      const view = (globalThis.document.querySelector('canvas[data-renderer="buildkit"]') as any)?.buildkitViewport;
      if (!view) return false;
      let ready = true; view.scene.traverse((object: any) => { if (object.userData.avatar && !object.userData.avatarReady) ready = false; });
      return ready;
    }, { timeout: 120000 });
    await page.evaluate(async ({ source, document }) => {
      const g = globalThis as any;
      if (document !== undefined) {
        if (source === "vfx") g.__buildkitVfx.setProject(document);
        if (source === "animation") g.__buildkitAnimation.setDocument(document);
        if (source === "director") await g.__buildkitDirectorSetScene(document);
      }
      if (source === "director") await g.__buildkitDirectorCapture({ width: 64, height: 64 });
      if (source === "avatar") await g.__buildkitAvatarCapture({ width: 64, height: 64 });
      if (source === "stage") await g.__buildkitCapture({ azimuth: 45, elevation: 25 });
    }, { source: request.source, document });
    if (request.source === "animation") {
      await page.waitForFunction(() => (globalThis as any).__buildkitAnimation.getActorPreviews().every((a: any) => a.ready || a.error), { timeout: 120000 });
      const errors = await page.evaluate(() => (globalThis as any).__buildkitAnimation.getActorPreviews().filter((a: any) => !a.ready));
      if (errors.length) throw Error(`Avatar capture failed: ${JSON.stringify(errors)}`);
    }
    if (request.camera) await page.evaluate(camera => {
      const view = (globalThis.document.querySelector('canvas[data-renderer="buildkit"]') as any).buildkitViewport;
      view.camera.position.fromArray(camera.position); view.camera.quaternion.fromArray(camera.quaternion).normalize(); view.camera.fov = camera.fov; view.camera.updateProjectionMatrix(); view.controls?.target.fromArray(camera.target);
    }, request.camera);
    return await captureViewportVideo(page, request, runtime);
  } finally { runtime.signal?.removeEventListener("abort", abort); await browser.close(); }
}

// Exact generated filenames only; callers cannot traverse into arbitrary local files.
export async function readVideoArtifact(root: string, id: string, name: string) {
  if (!/^[0-9a-f-]{36}$/.test(id) || !/^(preview\.(mp4|webm|gif)|poster\.png)$/.test(name)) throw Error("Invalid video artifact");
  return readFile(path.join(root, "exports", "videos", id, name));
}
