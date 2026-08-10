import { afterEach, describe, expect, it } from "vitest";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { atomicWriteFile } from "../src/atomic-file.js";

let tempDir: string | undefined;

afterEach(async () => {
  if (tempDir) await rm(tempDir, { recursive: true, force: true });
  tempDir = undefined;
});

describe("atomic file replacement", () => {
  it("leaves a complete parseable document and no sibling temp file", async () => {
    tempDir = await mkdtemp(path.join(os.tmpdir(), "bkatomic-"));
    const file = path.join(tempDir, "state.json");
    await atomicWriteFile(file, JSON.stringify({ revision: 1, payload: "old" }));
    await atomicWriteFile(file, JSON.stringify({ revision: 2, payload: "new".repeat(1000) }));
    expect(JSON.parse(await readFile(file, "utf8"))).toMatchObject({ revision: 2 });
    expect((await readdir(tempDir)).filter((name) => name.endsWith(".tmp"))).toEqual([]);
  });

  it("keeps concurrent last-writer replacements structurally complete", async () => {
    tempDir = await mkdtemp(path.join(os.tmpdir(), "bkatomic-race-"));
    const file = path.join(tempDir, "state.json");
    await Promise.all(Array.from({ length: 20 }, (_, revision) => atomicWriteFile(file, JSON.stringify({ revision, payload: String(revision).repeat(1000) }))));
    const parsed = JSON.parse(await readFile(file, "utf8")) as { revision: number; payload: string };
    expect(parsed.payload).toBe(String(parsed.revision).repeat(1000));
    expect((await readdir(tempDir)).filter((name) => name.endsWith(".tmp"))).toEqual([]);
  });
});
