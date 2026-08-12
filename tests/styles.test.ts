// Store I/O tests (§8): run against a temp BUILDKIT_STYLES_DIR. The module reads
// the env var at import time, so it's loaded dynamically after the env is set.
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdtemp, writeFile, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { buildProfile, type Profile } from "../src/style.js";
import fixture from "./fixtures/scan-noir.json";

let tmp: string;
let styles: typeof import("../src/styles.js");

// 1x1 PNG (magic bytes: 89 50 4E 47)
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");

beforeAll(async () => {
  tmp = await mkdtemp(path.join(os.tmpdir(), "bkstyles-"));
  process.env.BUILDKIT_STYLES_DIR = path.join(tmp, "styles");
  styles = await import("../src/styles.js");
});

afterAll(async () => {
  await rm(tmp, { recursive: true, force: true });
});

describe("styles store", () => {
  it("sniffs the correct MIME for supported imported image formats", () => {
    expect(styles.imageMime(Buffer.from([0x89, 0x50, 0x4e, 0x47]))).toBe("image/png");
    expect(styles.imageMime(Buffer.from([0xff, 0xd8, 0xff, 0x00]))).toBe("image/jpeg");
    expect(styles.imageMime(Buffer.from([0x47, 0x49, 0x46, 0x38, 0x39]))).toBe("image/gif");
    expect(styles.imageMime(Buffer.from("not image"))).toBeNull();
  });

  it("points STYLES_DIR at BUILDKIT_STYLES_DIR", () => {
    expect(styles.STYLES_DIR).toBe(path.join(tmp, "styles"));
  });

  it("round-trips a pack (save -> load) with a versioned profile", async () => {
    const profile = buildProfile(fixture as unknown as Parameters<typeof buildProfile>[0], { name: "noir" });
    const dir = await styles.savePack("Noir City", { profile });
    expect(dir).toBe(path.join(styles.STYLES_DIR, "noir-city"));
    const pack = await styles.loadPack("Noir City");
    expect(pack.name).toBe("noir-city");
    expect(pack.profile).toEqual(profile);
    expect(pack.profile!.schema).toBe(2);
    expect(pack.dir).toBe(dir);
  });

  it("migrates a V1 profile on read and writes V2 only", async () => {
    const profile = buildProfile(fixture as unknown as Parameters<typeof buildProfile>[0], { name: "legacy" });
    const legacy = { ...profile, schema: 1 } as any;
    const dir = await styles.savePack("legacy", { profile: legacy });
    const loaded = await styles.loadPack("legacy");
    expect(loaded.profile?.schema).toBe(2);
    expect(JSON.parse(await readFile(path.join(dir, "profile.json"), "utf8")).schema).toBe(2);
  });

  it("loads a shots-only pack with profile: null (valid, useful — 0.7)", async () => {
    await styles.savePack("shots-only", {});
    const pack = await styles.loadPack("shots-only");
    expect(pack.profile).toBeNull();
    expect(pack.brief).toBeNull();
    expect(pack.manifest).toEqual([]);
  });

  it("rejects traversal and path separators in pack names", () => {
    for (const bad of ["../../etc", "a/b", "a\\b", "..", ".", ""]) {
      expect(() => styles.packDir(bad)).toThrow();
    }
  });

  it("slugifies spaces/case but never rewrites separators", () => {
    expect(styles.packDir("Noir City")).toBe(path.join(styles.STYLES_DIR, "noir-city"));
    expect(styles.packDir("café-1")).toBe(path.join(styles.STYLES_DIR, "caf-1"));
  });

  it("recordShot logs a capture (bytes already on disk via keepAt) into the manifest; load round-trips it", async () => {
    // Mirrors the extract sweep: captureWindow(keepAt) writes the PNG, recordShot
    // appends the manifest entry — the ONE persist path.
    const shotsDir = path.join(styles.packDir("noir-city"), "shots");
    await styles.recordShot("noir-city", "cap-iso-front.png", "iso front", "exterior", "capture");
    await writeFile(path.join(shotsDir, "cap-iso-front.png"), PNG);
    const pack = await styles.loadPack("noir-city");
    expect(pack.manifest.length).toBe(1);
    expect(pack.manifest[0]).toMatchObject({ file: "cap-iso-front.png", kind: "exterior", source: "capture" });
    const shot = await readFile(path.join(pack.dir, "shots", pack.manifest[0].file));
    expect(shot.equals(PNG)).toBe(true);
  });

  it("addShots imports images (magic bytes, not extension) and creates the pack", async () => {
    const imgPath = path.join(tmp, "my-ref.png");
    await writeFile(imgPath, PNG);
    await styles.addShots("import-pack", [{ path: imgPath, label: "main street", kind: "user" }]);
    const pack = await styles.loadPack("import-pack");
    expect(pack.profile).toBeNull();
    expect(pack.manifest[0]).toMatchObject({ source: "import", kind: "user", label: "main street" });
  });

  it("keeps imported filenames unique for repeated labels within and across calls", async () => {
    const imgPath = path.join(tmp, "collision-source.weird");
    await writeFile(imgPath, PNG);
    await styles.addShots("collision-pack", [
      { path: imgPath, label: "Main Street" },
      { path: imgPath, label: "Main Street" },
    ]);
    await styles.addShots("collision-pack", [{ path: imgPath, label: "Main Street" }]);
    const pack = await styles.loadPack("collision-pack");
    const files = pack.manifest.map((entry) => entry.file);
    expect(new Set(files).size).toBe(3);
    expect(files.every((file) => /^main-street-.+\.png$/.test(file))).toBe(true);
    for (const file of files) expect((await readFile(path.join(pack.dir, "shots", file))).equals(PNG)).toBe(true);
  });

  it("serializes concurrent manifest appends without losing entries", async () => {
    const count = 24;
    await Promise.all(Array.from({ length: count }, (_, index) =>
      styles.recordShot("concurrent-pack", `capture-${index}.png`, `capture ${index}`, "exterior", "capture")
    ));
    const pack = await styles.loadPack("concurrent-pack");
    expect(pack.manifest).toHaveLength(count);
    expect(new Set(pack.manifest.map((entry) => entry.file)).size).toBe(count);
  });

  it("addShots rejects non-images", async () => {
    const fakePath = path.join(tmp, "fake.png");
    await writeFile(fakePath, "definitely not an image");
    await expect(styles.addShots("x-pack", [{ path: fakePath, label: "nope" }])).rejects.toThrow(/magic bytes/);
  });

  it("listPacks summarizes profile/brief/shotCount", async () => {
    const packs = await styles.listPacks();
    const noir = packs.find((p) => p.name === "noir-city");
    expect(noir).toBeTruthy();
    expect(noir!.hasProfile).toBe(true);
    expect(noir!.shotCount).toBe(1);
    const solo = packs.find((p) => p.name === "shots-only");
    expect(solo!.hasProfile).toBe(false);
    expect(solo!.shotCount).toBe(0);
    expect(styles.listPacks.toString()).toBeTruthy();
  });

  it("saveBrief writes brief.md; load returns it", async () => {
    const p = await styles.saveBrief("noir-city", "every surface is either wet or dusty; nothing is clean");
    expect(p).toContain("brief.md");
    const pack = await styles.loadPack("noir-city");
    expect(pack.brief).toBe("every surface is either wet or dusty; nothing is clean");
  });

  it("loadPack fails loudly on a foreign schema version", async () => {
    const profile = buildProfile(fixture as unknown as Parameters<typeof buildProfile>[0], { name: "bad" }) as Profile;
    await expect(styles.savePack("bad-schema", { profile: { ...profile, schema: 99 } })).rejects.toThrow(/schema v99/);
  });

  it("loadPack rejects malformed nested current-schema profile data", async () => {
    const profile = buildProfile(fixture as unknown as Parameters<typeof buildProfile>[0], { name: "bad-nested" });
    await expect(styles.savePack("bad-nested", { profile: { ...profile, geometry: {} } as any })).rejects.toThrow(/style profile: malformed \(geometry\./);
  });
});
