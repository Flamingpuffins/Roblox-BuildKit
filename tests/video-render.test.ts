import { expect, it } from "vitest";
import { videoOptions } from "../viewer/video-options.js";
import { videoEncodingArgs, videoRequestSchema, renderWorkbenchVideo, readVideoArtifact } from "../src/video-render.js";

it("validates capture budgets and rounds the duration up to a whole frame", () => {
  expect(videoOptions({ layout: "portrait", fps: 24, duration: .1 })).toMatchObject({ width: 540, height: 960, frames: 3, encodedDuration: .125 });
  expect(videoOptions({ fps: 30, duration: 1 })).toMatchObject({ frames: 30, encodedDuration: 1 });
  for (const input of [{ width: 321 }, { height: NaN }, { width: 1920, height: 1920 }, { fps: 61 }, { fps: 2.5 }, { duration: 0 }, { duration: 121 }, { start: -1 }, { layout: "__proto__" }, { format: "avi" }, { fit: "stretch" }, { helpers: "yes" }]) expect(() => videoOptions(input as any)).toThrow();
});

it("uses native codecs, compatible MP4 pixels, looping GIF and contain/cover formatting", () => {
  expect(videoEncodingArgs({ format: "mp4" })).toEqual(expect.arrayContaining(["libx264", "yuv420p", "+faststart"]));
  expect(videoEncodingArgs({ format: "webm" })).toContain("libvpx-vp9");
  expect(videoEncodingArgs({ format: "gif" }).join(" ")).toContain("palettegen");
  expect(videoEncodingArgs({ fit: "contain" }).join(" ")).toContain("pad=960:540");
  expect(videoEncodingArgs({ fit: "cover" }).join(" ")).toContain("crop=960:540");
});

it("rejects arbitrary browser URLs, output paths and malformed projects before opening a browser", async () => {
  expect(() => videoRequestSchema.parse({ source: "vfx", url: "https://example.com" })).toThrow();
  expect(() => videoRequestSchema.parse({ source: "animation", output: "C:/existing.mp4" })).toThrow();
  await expect(renderWorkbenchVideo({ source: "stage" })).rejects.toThrow("session");
  await expect(renderWorkbenchVideo({ source: "vfx", document: { layers: [] } })).rejects.toThrow();
  await expect(readVideoArtifact("unused", "../", "capture.json")).rejects.toThrow("Invalid video artifact");
  const controller = new AbortController(); controller.abort();
  await expect(renderWorkbenchVideo({ source: "vfx" }, undefined, { signal: controller.signal })).rejects.toThrow("cancelled");
});
