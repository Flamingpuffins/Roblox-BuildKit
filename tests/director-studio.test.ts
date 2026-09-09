import { describe, expect, it } from "vitest";
import { mkdtemp, mkdir, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { DirectorStudioCaptureError, DirectorStudioStore } from "../src/director-studio.js";

const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==", "base64");
const selection = [
  { name: "Crate", class: "Model", path: "Workspace.Crate", fullPath: "Workspace.Crate", center: [1, 2, 3], size: [4, 5, 6] },
  { name: "Gem", class: "Part", path: "Workspace.Gem", fullPath: "Workspace.Gem", center: [7, 8, 9], size: [1, 1, 1] },
  { name: "Duplicate Crate", class: "Model", fullPath: "Workspace.Crate", center: [1, 2, 3], size: [4, 5, 6] },
  { name: "Script", class: "Script", fullPath: "Workspace.Script" },
];

async function tempDir() { return mkdtemp(path.join(os.tmpdir(), "buildkit-director-studio-")); }

describe("Director Studio captures", () => {
  it("serializes bounded target/view batches and persists real PNGs", async () => {
    const directory = await tempDir();
    try {
      const calls: string[] = [];
      let active = 0; let maximum = 0;
      const store = new DirectorStudioStore({
        directory,
        sendCommand: async () => ({ selection }),
        captureView: async ({ target, view, isolate, restore }) => {
          expect(isolate).toBe(true); expect(restore).toBe(true); active++; maximum = Math.max(maximum, active);
          await new Promise(resolve => setTimeout(resolve, 1)); calls.push(`${target}:${view}`); active--; return { content: [{ type: "image", data: png.toString("base64"), mimeType: "image/png" }] };
        },
      });
      const [first, second] = await Promise.all([store.capture({ views: ["front", "iso"] }), store.capture({ targets: ["Workspace.Gem"], views: ["top"] })]);
      expect(maximum).toBe(1);
      expect(first.images).toHaveLength(4); expect(second.images).toHaveLength(1);
      expect(calls).toEqual(["Workspace.Crate:front", "Workspace.Crate:iso", "Workspace.Gem:front", "Workspace.Gem:iso", "Workspace.Gem:top"]);
      const bytes = await readFile(path.join(directory, first.id, first.images[0].file));
      expect(bytes.equals(png)).toBe(true);
      expect(JSON.parse(await readFile(path.join(directory, first.id, "manifest.json"), "utf8")).images).toHaveLength(4);
      expect(await store.deleteBatch(first.id)).toBe(true);
      expect(await store.deleteBatch(first.id)).toBe(false);
    } finally { await rm(directory, { recursive: true, force: true }); }
  });

  it("removes partial batches after an interrupted capture and reports the failed target/view", async () => {
    const directory = await tempDir();
    try {
      let count = 0;
      const store = new DirectorStudioStore({
        directory, sendCommand: async () => ({ selection: selection.slice(0, 1) }),
        captureView: async ({ target, view }) => { count++; if (count === 2) throw new Error("Studio disconnected"); return { content: [{ type: "image", data: png.toString("base64"), mimeType: "image/png" }] }; },
      });
      const error = await store.capture({ views: ["front", "side"] }).catch(value => value);
      expect(error).toBeInstanceOf(DirectorStudioCaptureError);
      expect((error as DirectorStudioCaptureError).errors).toEqual([{ target: "Workspace.Crate", view: "side", error: "Studio disconnected" }]);
      expect(await readdir(directory)).toEqual([]);
    } finally { await rm(directory, { recursive: true, force: true }); }
  });

  it("rejects spoofed targets, malformed transforms, invalid PNGs, and foreign image names", async () => {
    const directory = await tempDir();
    try {
      const badSelection = [{ ...selection[0], center: [Infinity, 0, 0] }];
      const store = new DirectorStudioStore({ directory, sendCommand: async () => ({ selection: badSelection }), captureView: async () => ({ content: [{ type: "image", data: png.toString("base64"), mimeType: "image/png" }] }) });
      await expect(store.capture()).rejects.toThrow();
      const valid = new DirectorStudioStore({ directory, sendCommand: async () => ({ selection: selection.slice(0, 1) }), captureView: async () => ({ content: [{ type: "image", data: Buffer.from("not png").toString("base64"), mimeType: "image/png" }] }) });
      const invalidPng = await valid.capture().catch(value => value);
      expect(invalidPng).toBeInstanceOf(DirectorStudioCaptureError);
      expect((invalidPng as DirectorStudioCaptureError).errors[0].error).toContain("PNG");
      const good = new DirectorStudioStore({ directory, sendCommand: async () => ({ selection: selection.slice(0, 1) }), captureView: async () => ({ content: [{ type: "image", data: png.toString("base64"), mimeType: "image/png" }] }) });
      const batch = await good.capture({ views: ["front"] });
      await expect(good.readImage(batch.id, "../manifest.json")).rejects.toThrow("unknown Studio capture image");
      await expect(good.capture({ targets: ["Workspace.Other"], views: ["front"] })).rejects.toThrow("not in the current Studio selection");
      expect((await stat(path.join(directory, batch.id, batch.images[0].file))).isFile()).toBe(true);
    } finally { await rm(directory, { recursive: true, force: true }); }
  });

  it("fails closed on the total file budget before invoking Studio", async () => {
    const directory = await tempDir();
    try {
      const oldBatch = path.join(directory, "old-batch"); await mkdir(oldBatch);
      await Promise.all(Array.from({ length: 512 }, (_, index) => writeFile(path.join(oldBatch, `${index}.bin`), "x")));
      let invoked = false;
      const store = new DirectorStudioStore({ directory, sendCommand: async () => ({ selection: selection.slice(0, 1) }), captureView: async () => { invoked = true; return { content: [{ type: "image", data: png.toString("base64"), mimeType: "image/png" }] }; } });
      await expect(store.capture({ views: ["front"] })).rejects.toThrow("storage cap");
      expect(invoked).toBe(false);
    } finally { await rm(directory, { recursive: true, force: true }); }
  });
});
