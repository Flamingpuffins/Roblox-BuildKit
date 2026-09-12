import { describe, expect, it, vi, afterEach } from "vitest";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { StageHistory } from "../src/stage-history.js";

let dir = "";

async function loadVisibilityModule() {
  vi.resetModules();
  return await import("../src/stage-visibility.js");
}

afterEach(async () => {
  delete process.env.BUILDKIT_DATA_DIR;
  if (dir) await rm(dir, { recursive: true, force: true }).catch(() => {});
});

describe("stage visibility persistence", () => {
  it("keeps explicit empty sessions isolated across new generators, reopening and restart", async () => {
    dir = await mkdtemp(path.join(tmpdir(), "buildkit-stage-empty-"));
    process.env.BUILDKIT_DATA_DIR = dir;
    const mod = await loadVisibilityModule();
    const store = new mod.StageVisibilityStore();
    await store.load();
    expect(store.initialize("a", "empty", ["requested.js"])).toBe(true);
    expect(store.initialize("inherited", "inherit")).toBe(true);
    const files = [{ name: "requested.js", enabled: true }, { name: "unrelated.js", enabled: true }];
    expect(store.apply("a", files).map(g => g.enabled)).toEqual([true, false]);
    expect(store.apply("default", files).map(g => g.enabled)).toEqual([true, true]);
    expect(store.initialize("a", "empty", ["unrelated.js"])).toBe(false);
    store.commit("a", { "requested.js": false, "unrelated.js": true });
    const restarted = new mod.StageVisibilityStore();
    await restarted.load();
    expect(restarted.initialize("inherited", "empty")).toBe(false);
    expect(restarted.apply("inherited", files).map(g => g.enabled)).toEqual([true, true]);
    expect(restarted.initialization("a")).toBe("empty");
    expect(restarted.apply("a", [...files, { name: "later.js", enabled: true }]).map(g => g.enabled)).toEqual([false, true, false]);
    expect(restarted.apply("b", files).map(g => g.enabled)).toEqual([true, true]);
    expect(restarted.initialize("b", "empty")).toBe(true);
    expect(restarted.apply("b", files).every(g => !g.enabled)).toBe(true);
  });
  it("restores disabled generators across restart, including undo/redo and missing files", async () => {
    dir = await mkdtemp(path.join(tmpdir(), "buildkit-stage-visibility-"));
    process.env.BUILDKIT_DATA_DIR = dir;
    const mod = await loadVisibilityModule();
    const first = new mod.StageVisibilityStore();
    await first.load();

    const initial = [
      { name: "a.js", enabled: true },
      { name: "b.js", enabled: true },
    ];
    expect(first.seedFromSnapshot("restart", initial)).toBe(false);
    expect(first.apply("restart", initial).map((item) => item.enabled)).toEqual([true, true]);

    const history = new StageHistory();
    const allEnabled = { manualOps: [], enabled: { "a.js": true, "b.js": true } };
    const aDisabled = { manualOps: [], enabled: { "a.js": false, "b.js": true } };
    const bothDisabled = { manualOps: [], enabled: { "a.js": false, "b.js": false } };
    history.record(allEnabled, aDisabled, "disable a");
    history.record(aDisabled, bothDisabled, "disable b");

    const undo = history.move(-1);
    expect(undo?.enabled).toEqual(aDisabled.enabled);
    expect(first.commit("restart", undo!.enabled)).toBe(true);
    const redo = history.move(1);
    expect(redo?.enabled).toEqual(bothDisabled.enabled);
    expect(first.commit("restart", redo!.enabled)).toBe(true);

    const beforeNoOp = await readFile(mod.STAGE_VISIBILITY_PATH, "utf8");
    expect(first.commit("restart", redo!.enabled)).toBe(false);
    expect(await readFile(mod.STAGE_VISIBILITY_PATH, "utf8")).toBe(beforeNoOp);

    const restarted = new mod.StageVisibilityStore();
    await restarted.load();
    expect(restarted.apply("restart", [
      ...initial,
      { name: "new.js", enabled: true },
    ]).map((item) => item.enabled)).toEqual([false, false, true]);

    const missingKnown = new mod.StageVisibilityStore();
    await missingKnown.load();
    missingKnown.commit("restart", { "b.js": true, "new.js": true });
    expect(missingKnown.apply("restart", [{ name: "b.js", enabled: true }])[0].enabled).toBe(true);
    expect(missingKnown.apply("restart", [{ name: "a.js", enabled: true }])[0].enabled).toBe(false);
  });

  it("treats missing and corrupt state as nonfatal and serializes latest writes", async () => {
    dir = await mkdtemp(path.join(tmpdir(), "buildkit-stage-visibility-"));
    process.env.BUILDKIT_DATA_DIR = dir;
    const mod = await loadVisibilityModule();
    const store = new mod.StageVisibilityStore();
    await store.load();
    expect(store.apply("default", [{ name: "a.js", enabled: true }])[0].enabled).toBe(true);

    store.commit("default", { "a.js": false });
    store.commit("default", { "a.js": false, "b.js": false });
    const persisted = JSON.parse(await readFile(mod.STAGE_VISIBILITY_PATH, "utf8"));
    expect(persisted.sessions.default).toEqual(["a.js", "b.js"]);

    await writeFile(mod.STAGE_VISIBILITY_PATH, "{broken", "utf8");
    const corrupt = new mod.StageVisibilityStore();
    await expect(corrupt.load()).resolves.toBeUndefined();
    expect(corrupt.apply("default", [{ name: "a.js", enabled: true }])[0].enabled).toBe(true);

    const names = new mod.StageVisibilityStore();
    await names.load();
    expect(names.apply("constructor", [{ name: "a.js", enabled: true }])[0].enabled).toBe(true);
    expect(names.apply("toString", [{ name: "a.js", enabled: true }])[0].enabled).toBe(true);
  });

  it("does not commit a visibility candidate when the atomic save fails", async () => {
    dir = await mkdtemp(path.join(tmpdir(), "buildkit-stage-visibility-"));
    process.env.BUILDKIT_DATA_DIR = dir;
    const mod = await loadVisibilityModule();
    const durable = new mod.StageVisibilityStore();
    await durable.load();
    durable.commit("default", { "a.js": false });
    const failingUndo = new mod.StageVisibilityStore(() => { throw new Error("disk full"); });
    await failingUndo.load();
    expect(() => failingUndo.commit("default", { "a.js": true })).toThrow("disk full");
    expect(failingUndo.apply("default", [{ name: "a.js", enabled: true }])[0].enabled).toBe(false);

    const history = new StageHistory();
    const enabled = { manualOps: [], enabled: { "a.js": true } };
    const disabled = { manualOps: [], enabled: { "a.js": false } };
    history.record(enabled, disabled, "disable a");
    const undoCursor = history.currentIndex();
    const undoState = history.move(-1);
    expect(undoState).not.toBeNull();
    try { failingUndo.commit("default", undoState!.enabled); } catch { history.jump(undoCursor); }
    expect(history.currentIndex()).toBe(undoCursor);
    history.move(-1);
    const redoCursor = history.currentIndex();
    const redoState = history.move(1);
    expect(redoState).not.toBeNull();
    durable.commit("default", { "a.js": true });
    const failingRedo = new mod.StageVisibilityStore(() => { throw new Error("disk full"); });
    await failingRedo.load();
    try { failingRedo.commit("default", redoState!.enabled); } catch { history.jump(redoCursor); }
    expect(history.currentIndex()).toBe(redoCursor);
  });
});
