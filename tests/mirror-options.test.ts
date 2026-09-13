import { describe, expect, it, vi } from "vitest";
import { configureMirrorMaxParts, configureMirrorSync, getMirrorOptions, parseMirrorIntervalMs, parseMirrorMaxParts } from "../src/mirror-options.js";

describe("Mirror options backend behavior with a fake plugin", () => {
  it("queries read-only without changing state", async () => {
    const state = { enabled: false, intervalMs: 2200, target: "Workspace.Model", lod: "parts", maxParts: 800, diagnostics: { skipped: 12, scans: 2 } };
    const bridge = { sendCommand: vi.fn(async (_action: string, args: any) => ({ ...state, ...(args.readOnly ? {} : args) })) };
    const before = { ...state };
    await expect(getMirrorOptions(bridge)).resolves.toMatchObject({ ok: true, maxParts: 800, maxPartsLimit: 20_000, enabled: false, scope: { target: "Workspace.Model" }, diagnostics: state.diagnostics });
    expect(bridge.sendCommand).toHaveBeenCalledWith("live_sync", { readOnly: true }, 30_000);
    expect(state).toEqual(before);
  });

  it("sends only maxParts, rejects a stale clamp, and publishes a fresh snapshot", async () => {
    const state = { enabled: false, intervalMs: 2200, target: "Workspace.Model", lod: "parts", maxParts: 800 };
    const dump = { parts: [{ name: "part" }], maxParts: 1200 };
    const bridge = { sendCommand: vi.fn(async (action: string, args: any) => {
      if (action === "live_sync") return { ...state, maxParts: args.maxParts === 1200 ? 1200 : 800 };
      return dump;
    }) };
    const writeMirror = vi.fn(async () => true);
    await expect(configureMirrorMaxParts(bridge, 1200, writeMirror)).resolves.toMatchObject({ maxParts: 1200, enabled: false, intervalMs: 2200 });
    expect(bridge.sendCommand).toHaveBeenNthCalledWith(1, "live_sync", { maxParts: 1200 }, 30_000);
    expect(bridge.sendCommand).toHaveBeenNthCalledWith(2, "scene_dump", expect.objectContaining({ target: "Workspace.Model", maxParts: 1200 }), 30_000);
    expect(writeMirror).toHaveBeenCalledWith(dump, true);

    const staleBridge = { sendCommand: vi.fn(async () => ({ ...state, maxParts: 800 })) };
    const staleWrite = vi.fn(async () => true);
    await expect(configureMirrorMaxParts(staleBridge, 1200, staleWrite)).rejects.toThrow(/stale.*restart Studio.*applied 800/);
    expect(staleWrite).not.toHaveBeenCalled();
  });

  it("forwards autosync enabled/interval without touching maxParts", async () => {
    const state = { enabled: false, intervalMs: 2200, target: "Workspace.Model", lod: "parts", maxParts: 800 };
    const bridge = { sendCommand: vi.fn(async (_action: string, args: any) => ({ ...state, ...(args.readOnly ? {} : args) })) };
    const writeMirror = vi.fn(async () => true);
    await expect(configureMirrorSync(bridge, { enabled: true, intervalMs: 500 }, writeMirror)).resolves.toMatchObject({ enabled: true, intervalMs: 500, maxParts: 800 });
    expect(bridge.sendCommand).toHaveBeenCalledWith("live_sync", { enabled: true, intervalMs: 500 }, 30_000);
    expect(writeMirror).not.toHaveBeenCalled();
    await expect(configureMirrorSync(bridge, { enabled: "yes" }, writeMirror)).rejects.toThrow(/enabled must be boolean/);
    expect(parseMirrorIntervalMs(99)).toBe(100);
    expect(parseMirrorIntervalMs(60_001)).toBe(60_000);
    expect(() => parseMirrorIntervalMs("fast")).toThrow(/intervalMs/);
  });

  it("rejects invalid POST maxParts values before dispatch", () => {
    for (const value of [0, 20_001, 1.5, "1200", null]) expect(() => parseMirrorMaxParts(value)).toThrow(/maxParts/);
    expect(parseMirrorMaxParts(1)).toBe(1);
    expect(parseMirrorMaxParts(20_000)).toBe(20_000);
  });
});
