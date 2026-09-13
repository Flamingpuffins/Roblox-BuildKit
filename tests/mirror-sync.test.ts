import { describe, expect, it, vi } from "vitest";
import { applyStudioMirrorTransforms, refreshStudioMirror } from "../src/mirror-sync.js";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { stripTypeScriptTypes } from "node:module";

const transform = { target: "Workspace.Part", position: [1, 2, 3], rotation: [10, 20, 30], size: [4, 5, 6] };
const status = { maxParts: 800, enabled: true, intervalMs: 1500, target: "workspace", lod: "parts" };

it("refreshes from Studio even with autosync disabled, preserving scope and accepting an empty workspace", async () => {
  const dump = { parts: [], coverage: "complete" };
  const bridge = { sendCommand: vi.fn().mockResolvedValueOnce({ ...status, enabled: false, target: "Workspace.Map", maxParts: 20000 }).mockResolvedValueOnce(dump) };
  const publish = vi.fn();
  await expect(refreshStudioMirror(bridge, publish)).resolves.toEqual(dump);
  expect(bridge.sendCommand).toHaveBeenNthCalledWith(1, "live_sync", { readOnly: true }, 30000);
  expect(bridge.sendCommand).toHaveBeenNthCalledWith(2, "scene_dump", expect.objectContaining({ target: "Workspace.Map", maxParts: 20000 }), 30000);
  expect(publish).toHaveBeenCalledExactlyOnceWith(dump);
});

it("never publishes cached success after an offline, invalid, or failed snapshot", async () => {
  for (const result of [new Error("offline"), { error: "bad dump" }]) {
    const bridge = { sendCommand: vi.fn().mockResolvedValueOnce(status) };
    if (result instanceof Error) bridge.sendCommand.mockRejectedValueOnce(result);
    else bridge.sendCommand.mockResolvedValueOnce(result);
    const publish = vi.fn();
    await expect(refreshStudioMirror(bridge, publish)).rejects.toThrow();
    expect(publish).not.toHaveBeenCalled();
  }
  const bridge = { sendCommand: vi.fn().mockResolvedValueOnce(status).mockResolvedValueOnce({ parts: [] }) };
  await expect(refreshStudioMirror(bridge, vi.fn().mockRejectedValue(new Error("disk full")))).rejects.toThrow("disk full");
});

it("Force sync uses the fresh route and never marks a failed refresh as synced", async () => {
  const source = readFileSync(new URL("../viewer/stage.html", import.meta.url), "utf8");
  const body = source.slice(source.indexOf("async function forceSync()"), source.indexOf("function loadOptionalDump()"));
  const dump = { parts: [], coverage: "complete" };
  const context: any = { forceSyncButton: { disabled: false }, mirrorMode: true, setStatus: vi.fn(), postStage: vi.fn().mockResolvedValue({ dump }), isDump: (d: any) => Array.isArray(d?.parts), acceptMirrorDump: vi.fn(() => true), markSynced: vi.fn(), loadGenerations: vi.fn(), mirrorStatusText: () => "mirror force-synced", stageDump: dump };
  runInNewContext(body, context);
  expect(await context.forceSync()).toBe(true);
  expect(context.postStage).toHaveBeenCalledExactlyOnceWith("/mirror/refresh", {}, "Studio refresh");
  context.markSynced.mockClear();
  context.postStage.mockRejectedValueOnce(new Error("Studio disconnected"));
  expect(await context.forceSync()).toBe(false);
  expect(context.markSynced).not.toHaveBeenCalled();
  expect(context.setStatus).toHaveBeenLastCalledWith("force sync failed: Studio disconnected", "error");
  expect(context.forceSyncButton.disabled).toBe(false);
});

it("the refresh endpoint pins one connected Studio session and fails closed", async () => {
  const source = readFileSync(new URL("../src/index.ts", import.meta.url), "utf8");
  const route = source.slice(source.indexOf('    if (eventPath === "/mirror/refresh"'), source.indexOf('    if (eventPath === "/mirror/options"'));
  expect(route).not.toBe("");
  const dump = { parts: [], coverage: "complete" };
  const context: any = {
    Error, eventPath: "/mirror/refresh", req: { method: "POST" }, res: {},
    guardUiRequest: vi.fn(() => true), isJsonRequest: () => true, readViewerJson: vi.fn(async () => ({})),
    bridge: { getActivePlace: () => null, resolveEditTarget: vi.fn(async () => ({ sessionId: "studio-1" })), sendCommand: vi.fn().mockResolvedValueOnce(status).mockResolvedValueOnce(dump) },
    refreshStudioMirror, shutdownStarted: false, writeMirror: vi.fn(async () => true),
    currentMirrorSnapshot: () => ({ ...dump, _buildkitMirrorRevision: 2 }), viewerJson: vi.fn(),
  };
  runInNewContext(stripTypeScriptTypes(`async function handle() { ${route} }`), context);
  await context.handle();
  expect(context.bridge.sendCommand).toHaveBeenNthCalledWith(2, "scene_dump", expect.anything(), 30000, "edit", "studio-1");
  expect(context.viewerJson).toHaveBeenLastCalledWith(context.res, 200, { ok: true, dump: { ...dump, _buildkitMirrorRevision: 2 } });
  context.writeMirror.mockClear();
  context.bridge.resolveEditTarget.mockRejectedValueOnce(new Error("No connected Studio target"));
  await context.handle();
  expect(context.viewerJson).toHaveBeenLastCalledWith(context.res, 503, { ok: false, error: "Studio refresh failed: No connected Studio target" });
  expect(context.writeMirror).not.toHaveBeenCalled();
  context.bridge.resolveEditTarget.mockClear();
  context.guardUiRequest.mockReturnValueOnce(false);
  await context.handle();
  expect(context.bridge.resolveEditTarget).not.toHaveBeenCalled();
});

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
