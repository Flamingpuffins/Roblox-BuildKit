export const VIDEO_LAYOUTS = { landscape: [960, 540], portrait: [540, 960], square: [720, 720], hd: [1920, 1080] };

// Shared by the viewport, encoder, UI and CLI. Caps are per capture, not per frame.
export function videoOptions(input = {}, defaultDuration = 3) {
  const layout = input.layout ?? "landscape";
  if (!Object.hasOwn(VIDEO_LAYOUTS, layout)) throw Error("Unknown video layout");
  const [w, h] = VIDEO_LAYOUTS[layout];
  const width = input.width ?? w, height = input.height ?? h, fps = input.fps ?? 30;
  const start = input.start ?? 0, duration = input.duration ?? defaultDuration;
  const format = input.format ?? "mp4", fit = input.fit ?? "contain";
  if (![width, height].every(n => Number.isInteger(n) && n >= 16 && n <= 1920 && n % 2 === 0) || width * height > 2073600) throw Error("Video dimensions must be even integers from 16 to 1920, at most 1080p total pixels");
  if (!Number.isInteger(fps) || fps < 1 || fps > 60) throw Error("Video FPS must be an integer from 1 to 60");
  if (!Number.isFinite(start) || start < 0 || start > 3600 || !Number.isFinite(duration) || duration <= 0 || duration > 120) throw Error("Video start must be 0–3600s and duration must be greater than 0 and at most 120s");
  if (!["mp4", "webm", "gif"].includes(format) || !["contain", "cover"].includes(fit)) throw Error("Invalid video format or fit");
  for (const key of ["helpers", "turntable"]) if (input[key] !== undefined && typeof input[key] !== "boolean") throw Error(`Video ${key} must be boolean`);
  const frames = Math.ceil(duration * fps - 1e-9);
  return { layout, width, height, fps, start, duration, format, fit, helpers: input.helpers === true, turntable: input.turntable === true, frames, encodedDuration: frames / fps };
}
