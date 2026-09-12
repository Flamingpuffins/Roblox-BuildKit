import { mkdtemp, readdir, readFile, rename, rm, unlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { writeAtomicFile } from "../src/atomic-file.js";

vi.mock("node:fs/promises", async importOriginal => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return { ...actual, rename: vi.fn(actual.rename) };
});

const directories: string[] = [];
afterEach(async () => {
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

describe("atomic local file writes", () => {
  it("retains the staged file when the old target disappears during Windows replacement", async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), "buildkit-atomic-"));
    directories.push(directory);
    const target = path.join(directory, "state.json");
    await writeFile(target, "old");
    vi.mocked(rename).mockRejectedValueOnce(Object.assign(new Error("locked"), { code: "EPERM" }));
    vi.mocked(rename).mockImplementationOnce(async () => {
      await unlink(target);
      throw Object.assign(new Error("removed concurrently"), { code: "ENOENT" });
    });
    await writeAtomicFile(target, "new");
    expect(await readFile(target, "utf8")).toBe("new");
    expect(await readdir(directory)).toEqual(["state.json"]);
  });
  it("overwrites only after the replacement content is ready", async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), "buildkit-atomic-"));
    directories.push(directory);
    const target = path.join(directory, "state.json");
    await writeFile(target, "old");
    await writeAtomicFile(target, "new");
    expect(await readFile(target, "utf8")).toBe("new");
    expect((await readdir(directory)).filter((name) => name.includes(".state.json.")).length).toBe(0);
  });

  it("keeps the valid target when staging the replacement fails", async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), "buildkit-atomic-"));
    directories.push(directory);
    const target = path.join(directory, "state.json");
    await writeFile(target, "old");
    await expect(writeAtomicFile(target, 123 as never)).rejects.toThrow();
    expect(await readFile(target, "utf8")).toBe("old");
    expect((await readdir(directory)).filter((name) => name.includes(".state.json.")).length).toBe(0);
  });
});
