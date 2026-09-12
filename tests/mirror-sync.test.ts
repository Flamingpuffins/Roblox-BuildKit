import { describe, expect, it, vi } from "vitest";
import { applyStudioMirrorTransforms } from "../src/mirror-sync.js";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

const transform = { target: "Workspace.Part", position: [1, 2, 3], rotation: [10, 20, 30], size: [4, 5, 6] };
const status = { maxParts: 800, enabled: true, intervalMs: 1500, target: "workspace", lod: "parts" };

it("publishes Mirror memory and revisions only after serialized disk writes succeed", async () => {
  const source = readFileSync(new URL("../src/index.ts", import.meta.url), "utf8");
  const body = source.slice(source.indexOf("async function writeMirror("), source.indexOf("function currentMirrorSnapshot("))
    .replace("dump: unknown, notify: boolean", "dump, notify");
  const context: any = { shutdownStarted: false, withoutMirrorRevision: structuredClone, mirrorContentJson: "", mirrorRevision: 0, mirrorDump: null, mirrorWriteTail: Promise.resolve(), mkdir: async () => {}, VIEWER_DIR: "viewer", path: { join: () => "scene.json" }, writeAtomicFile: vi.fn().mockRejectedValueOnce(new Error("disk full")).mockResolvedValue(undefined), liveBroadcast: vi.fn() };
  runInNewContext(body, context);
  const dump = { parts: [] };
  await expect(context.writeMirror(dump, true)).rejects.toThrow("disk full");
  expect(context.mirrorDump).toBeNull();
  expect(context.mirrorRevision).toBe(0);
  expect(context.liveBroadcast).not.toHaveBeenCalled();
  expect(await Promise.all([context.writeMirror(dump, true), context.writeMirror(dump, true)])).toEqual([true, false]);
  expect(context.mirrorRevision).toBe(1);
  expect(context.writeAtomicFile).toHaveBeenCalledTimes(2);
  expect(context.liveBroadcast).toHaveBeenCalledTimes(1);
});

describe("Studio-authoritative Mirror transforms", () => {
  it("never publishes a rejected Studio edit", async () => {
    const bridge = { sendCommand: vi.fn().mockRejectedValue(new Error("locked target")) };
    const publish = vi.fn();
    await expect(applyStudioMirrorTransforms(bridge, [transform], publish)).rejects.toThrow("locked target");
    expect(publish).not.toHaveBeenCalled();
    expect(bridge.sendCommand).toHaveBeenCalledTimes(1);
  });

  it("publishes the actual Studio snapshot, not the requested transform", async () => {
    const dump = { parts: [{ path: transform.target, pos: [9, 8, 7] }] };
    const bridge = { sendCommand: vi.fn().mockResolvedValueOnce({ edited: 1 }).mockResolvedValueOnce(status).mockResolvedValueOnce(dump) };
    const publish = vi.fn().mockResolvedValue(undefined);
    expect(await applyStudioMirrorTransforms(bridge, [transform], publish)).toEqual({ edited: 1 });
    expect(bridge.sendCommand.mock.calls.map(call => call[0])).toEqual(["edit", "live_sync", "scene_dump"]);
    expect(publish).toHaveBeenCalledExactlyOnceWith(dump);
  });

  it("reports an applied edit honestly if its authoritative refresh fails", async () => {
    const bridge = { sendCommand: vi.fn().mockResolvedValueOnce({ edited: 2 }).mockResolvedValueOnce(status).mockRejectedValueOnce(new Error("offline")) };
    const publish = vi.fn();
    await expect(applyStudioMirrorTransforms(bridge, [transform, transform], publish)).rejects.toThrow("Studio edit applied, but Mirror refresh failed");
    expect(bridge.sendCommand.mock.calls[0][0]).toBe("batch");
    expect(publish).not.toHaveBeenCalled();
  });
});
