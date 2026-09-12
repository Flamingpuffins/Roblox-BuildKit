import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { LibraryStore } from "../src/library.js";
import * as atomic from "../src/atomic-file.js";

const stage = readFileSync(new URL("../viewer/stage.html", import.meta.url), "utf8");

it("clears explicit categories, protects metadata, and does not publish failed category writes", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "buildkit-library-check-"));
  try {
    const store = new LibraryStore(directory);
    await store.start();
    await store.createCategory("Props", "user");
    await store.save({ name: "Empty", ops: [], category: "props" });
    expect((await store.save({ name: "Empty", ops: [], category: null })).category).toBeNull();
    await expect(store.remove("categories.json")).rejects.toThrow("reserved");
    vi.spyOn(atomic, "writeAtomicFile").mockRejectedValue(new Error("disk unavailable"));
    await expect(store.createCategory("Unwritten", "user")).rejects.toThrow();
    expect(store.listCategories().map((entry) => entry.name)).toEqual(["Props"]);
    await expect(store.deleteCategory("props")).rejects.toThrow();
    expect(store.listCategories().map((entry) => entry.name)).toEqual(["Props"]);
  } finally { vi.restoreAllMocks(); await rm(directory, { recursive: true, force: true }); }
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
