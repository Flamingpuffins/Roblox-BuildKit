import { parseArgs } from "node:util";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { renderWorkbenchVideo, formatVideo } from "../dist/video-render.js";

const { values } = parseArgs({ options: {
  source: { type: "string" }, input: { type: "string" }, "format-input": { type: "string" }, "viewer-url": { type: "string" }, session: { type: "string" },
  format: { type: "string" }, layout: { type: "string" }, width: { type: "string" }, height: { type: "string" }, fps: { type: "string" }, start: { type: "string" }, duration: { type: "string" }, fit: { type: "string" },
  helpers: { type: "boolean" }, turntable: { type: "boolean" }, help: { type: "boolean", short: "h" },
} });
if (values.help) {
  console.log(`Capture: node scripts/render-video.mjs --source vfx|animation|director|avatar|stage [--input project.json] [--session id]
Format:  node scripts/render-video.mjs --format-input video.mp4 --format gif --layout square --fit contain
Options: --format mp4|webm|gif --layout landscape|portrait|square|hd --width N --height N --fps 30 --start 0 --duration 6 --helpers --turntable
Outputs: unique .buildkit/exports/videos/<id>/ paths; never overwrites an existing capture.
Library: import { captureViewportVideo, formatVideo } from './dist/video-render.js'; capture any prepared Puppeteer page.`);
} else {
  const options = Object.fromEntries(Object.entries(values).filter(([key]) => !["input", "format-input", "viewer-url", "help"].includes(key)).map(([key, value]) => [key, ["width", "height", "fps", "start", "duration"].includes(key) ? Number(value) : value]));
  const controller = new AbortController(); process.once("SIGINT", () => controller.abort());
  const runtime = { signal: controller.signal, onProgress: (frame, total) => { if (frame === total || frame % 30 === 0) console.error(`Frames ${frame}/${total}`); } };
  try {
    if (values.input) options.document = JSON.parse(await readFile(path.resolve(values.input), "utf8"));
    const result = values["format-input"] ? await formatVideo(path.resolve(values["format-input"]), options, runtime) : await renderWorkbenchVideo(options, values["viewer-url"] || process.env.BUILDKIT_VIEWER_URL, runtime);
    console.log(JSON.stringify(result, null, 2));
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
