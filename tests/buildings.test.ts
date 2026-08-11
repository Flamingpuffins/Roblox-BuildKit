import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { buildBuildingSheet, type BuildingScanResult } from "../src/building.js";

let tempDir: string;
let store: typeof import("../src/buildings.js");

const scan: BuildingScanResult = {
  place: "P",
  target: "workspace.House",
  partCount: 1,
  sampled: false,
  assemblies: [{ path: "workspace.House", name: "House", depth: 0, bbox: [10, 10, 10], partCount: 1, childAssemblies: [] }],
  parts: [{ path: "workspace.House.Wall", name: "Wall", assembly: "workspace.House", className: "Part", shape: "Block", size: [10, 10, 1], localPosition: [0, 0, 0], localRotation: [0, 0, 0], anchored: true, canCollide: true }],
};

beforeAll(async () => {
  tempDir = await mkdtemp(path.join(os.tmpdir(), "bkbuildings-"));
  process.env.BUILDKIT_BUILDING_SHEETS_DIR = path.join(tempDir, "sheets");
  store = await import("../src/buildings.js");
});

afterAll(async () => {
  await rm(tempDir, { recursive: true, force: true });
});

describe("building sheet store", () => {
  it("round-trips a sheet and brief", async () => {
    const sheet = buildBuildingSheet([{ scan }], "House Grammar");
    await store.saveBuildingSheet("House Grammar", sheet);
    await store.saveBuildingBrief("House Grammar", "shell before detail; preserve the wall/floor join");
    const loaded = await store.loadBuildingSheet("House Grammar");
    expect(loaded.name).toBe("house-grammar");
    expect(loaded.sheet).toEqual(sheet);
    expect(loaded.brief).toContain("shell before detail");
    expect((await readdir(loaded.dir)).some((file) => file.endsWith(".tmp"))).toBe(false);
  });

  it("lists source and template counts", async () => {
    const [summary] = await store.listBuildingSheets();
    expect(summary).toMatchObject({ name: "house-grammar", sources: 1, templates: 1, hasBrief: true });
  });

  it("rejects traversal", () => {
    expect(() => store.buildingSheetDir("../../bad")).toThrow();
  });

  it("rejects malformed nested current-schema sheets when loading", async () => {
    const sheet = buildBuildingSheet([{ scan }], "Broken Nested");
    const dir = await store.saveBuildingSheet("Broken Nested", sheet);
    const malformed: any = JSON.parse(JSON.stringify(sheet));
    malformed.templates[0].variation.bboxMin = [];
    await writeFile(path.join(dir, "sheet.json"), JSON.stringify(malformed));
    await expect(store.loadBuildingSheet("Broken Nested")).rejects.toThrow(/templates\.0\.variation\.bboxMin/);
  });
});
