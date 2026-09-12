import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { LibraryStore } from "../src/library.js";
import * as atomic from "../src/atomic-file.js";

const stage = readFileSync(new URL("../viewer/stage.html", import.meta.url), "utf8");

it("requires explicit overwrite, preserves metadata, and serializes colliding creates", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "buildkit-library-overwrite-"));
  try {
    const store = new LibraryStore(directory); await store.start();
    const original = await store.save({ name: "Chest", ops: [], category: "Props", mode: "create" });
    await expect(store.save({ name: "Chest", ops: [], mode: "create" })).rejects.toThrow("Overwrite");
    await expect(store.save({ name: "New", filename: "missing.json", ops: [], mode: "overwrite" })).rejects.toThrow("existing");
    const ops = [{ action: "build", args: { kind: "prop", center: [1, 2, 3], parts: [{ size: [2, 2, 2] }] } }];
    const updated = await store.save({ name: "Ignored", filename: original.file, ops, origin: "ai", category: null, mode: "overwrite" });
    expect(updated).toMatchObject({ file: original.file, name: original.name, created: original.created, origin: "user", category: original.category, ops });
    const restarted = new LibraryStore(directory); await restarted.start();
    expect(restarted.list()).toEqual([updated]);
    const ai = await store.save({ name: "AI", ops: [], origin: "ai" });
    await expect(store.save({ name: "AI", filename: ai.file, ops, mode: "overwrite" })).rejects.toThrow("My Library");
    const results = await Promise.allSettled([1, 2].map(() => store.save({ name: "Collision", ops: [], mode: "create" })));
    expect(results.filter(result => result.status === "fulfilled")).toHaveLength(1);
    expect(stage).toContain('overwrite.textContent = "Overwrite"');
    expect(stage).toContain('action: "overwrite", filename');
  } finally { await rm(directory, { recursive: true, force: true }); }
});

it("clears explicit categories, protects metadata, and does not publish failed category writes", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "buildkit-library-check-"));
  try {
    const store = new LibraryStore(directory);
    await store.start();
    await store.createCategory("Props", "user");
    await store.save({ name: "Empty", ops: [], category: "props" });
    const maps = await store.createCategory('Maps','user');
    const original = store.list().find(entry=>entry.name==='Empty')!;
    const moved = await store.setCategory(original.file,maps.id);
    expect(moved.category).toBe(maps.id);expect(moved.ops).toEqual(original.ops);expect(moved.origin).toBe(original.origin);
    const restarted = new LibraryStore(directory);await restarted.start();
    expect(restarted.list().find(entry=>entry.file===original.file)?.category).toBe(maps.id);
    await expect(store.setCategory(original.file,'missing')).rejects.toThrow();
    await store.deleteCategory(maps.id);
    expect((await store.save({ name: "Empty", ops: [], category: null })).category).toBeNull();
    await expect(store.remove("categories.json")).rejects.toThrow("reserved");
    vi.spyOn(atomic, "writeAtomicFile").mockRejectedValue(new Error("disk unavailable"));
    await expect(store.createCategory("Unwritten", "user")).rejects.toThrow();
    expect(store.listCategories().map((entry) => entry.name)).toEqual(["Props"]);
    await expect(store.deleteCategory("props")).rejects.toThrow();
    expect(store.listCategories().map((entry) => entry.name)).toEqual(["Props"]);
  } finally { vi.restoreAllMocks(); await rm(directory, { recursive: true, force: true }); }
});

it("keeps saved props but resets visible Recent when the server restarts", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "buildkit-library-session-"));
  try {
    const store = new LibraryStore(directory);
    await store.start();
    await store.save({ name: "Saved", ops: [] });
    await store.save({ name: "Generation", ops: [], kind: "recent" });
    expect(await store.discover()).toHaveLength(2);
    const restarted = new LibraryStore(directory);
    await restarted.start();
    expect(restarted.list().map(entry => entry.name)).toEqual(["Saved"]);
    await restarted.save({ name: "New generation", ops: [], kind: "recent" });
    expect(await restarted.discover()).toHaveLength(2);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

describe("Stage library surface", () => {
  it("exposes saved-prop and saved-avatar subtabs without removing existing buckets", () => {
    expect(stage).toContain('data-library-tab="user"');
    expect(stage).toContain('data-library-tab="avatars"');
    expect(stage).toContain("Saved avatars");
    expect(stage).toContain("AI Library");
    expect(stage).toContain("Recent");
    expect(stage).toContain('id="library-search"');
  });

  it("uses the Stage bridge for normal imports and avatar insert plus force sync in Mirror", () => {
    expect(stage).toContain("window.__buildkitStageAvatars");
    expect(stage).toContain("bridge.add(clone(entry.outfit), entry.name)");
    expect(stage).toContain('fetch("/avatar/insert"');
    expect(stage).toContain("await forceSync()");
    expect(stage).toContain('fetch("/avatar/library"');
  });
});
