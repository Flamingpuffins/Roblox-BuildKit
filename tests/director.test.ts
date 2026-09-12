import { describe, expect, it, vi } from "vitest";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { DEFAULT_DIRECTOR_SCENE, DirectorStore, directorDimensions, directorSceneSchema, handleDirectorRequest } from "../src/director.js";
import { writeAtomicFile } from "../src/atomic-file.js";

describe("Director scene and store", () => {
  it("keeps fixed aspect presets and rejects unbounded scene data", () => {
    expect(directorDimensions("16:9")).toEqual({ width: 1920, height: 1080 });
    expect(directorDimensions("1:1")).toEqual({ width: 1080, height: 1080 });
    expect(() => directorSceneSchema.parse({ ...DEFAULT_DIRECTOR_SCENE, props: Array.from({ length: 65 }, () => DEFAULT_DIRECTOR_SCENE.props[0]) })).toThrow();
  });
  it("round-trips authored joint poses and image backdrops with bounded lighting", () => {
    const scene = {
      ...DEFAULT_DIRECTOR_SCENE,
      lighting: { ...DEFAULT_DIRECTOR_SCENE.lighting, backgroundMode: "image" as const, backdrop: "/asset/123", exposure: 1.25 },
      cast: [{ ...DEFAULT_DIRECTOR_SCENE.cast[0], pose: { poses: { UpperTorso: { rotation: [0.1, -0.2, 0.3], position: [1, 2, 3] } } } }],
    };
    const parsed = directorSceneSchema.parse(JSON.parse(JSON.stringify(scene)));
    expect(parsed.cast[0].pose).toEqual(scene.cast[0].pose);
    expect(parsed.lighting.backgroundMode).toBe("image");
    expect(parsed.lighting.backdrop).toBe("/asset/123");
    expect(parsed.lighting.exposure).toBe(1.25);
  });
  it("rejects unsafe authored poses and image lighting without a backdrop", () => {
    const joint = { rotation: [0, 0, 0] };
    expect(() => directorSceneSchema.parse({ ...DEFAULT_DIRECTOR_SCENE, cast: [{ ...DEFAULT_DIRECTOR_SCENE.cast[0], pose: { poses: {} } }] })).toThrow(/at least one joint/);
    const tooMany = Object.fromEntries(Array.from({ length: 33 }, (_, index) => [`Joint${index}`, joint]));
    expect(() => directorSceneSchema.parse({ ...DEFAULT_DIRECTOR_SCENE, cast: [{ ...DEFAULT_DIRECTOR_SCENE.cast[0], pose: { poses: tooMany } }] })).toThrow(/32 joints/);
    expect(() => directorSceneSchema.parse({ ...DEFAULT_DIRECTOR_SCENE, cast: [{ ...DEFAULT_DIRECTOR_SCENE.cast[0], pose: { poses: { Neck: { rotation: [Math.PI * 2 + 0.01, 0, 0] } } } }] })).toThrow();
    expect(() => directorSceneSchema.parse({ ...DEFAULT_DIRECTOR_SCENE, cast: [{ ...DEFAULT_DIRECTOR_SCENE.cast[0], pose: { poses: { Neck: { rotation: [0, 0, 0], position: [101, 0, 0] } } } }] })).toThrow();
    expect(() => directorSceneSchema.parse({ ...DEFAULT_DIRECTOR_SCENE, lighting: { ...DEFAULT_DIRECTOR_SCENE.lighting, backgroundMode: "image", backdrop: "https://example.com/backdrop.png" } })).toThrow();
    expect(() => directorSceneSchema.parse({ ...DEFAULT_DIRECTOR_SCENE, lighting: { ...DEFAULT_DIRECTOR_SCENE.lighting, backgroundMode: "image" } })).toThrow(/backdrop/);
  });
  it("keeps legacy shots parseable and defaults ground/grid off", () => {
    const legacy = {
      ...DEFAULT_DIRECTOR_SCENE,
      lighting: { key: { colour: "fff0d0", intensity: 1.7, azimuth: 40, elevation: 55 }, ambient: { colour: "b8d7ff", intensity: 1.45 }, background: "0b0f17", transparent: false, ground: true, shadows: true },
      cast: [{ ...DEFAULT_DIRECTOR_SCENE.cast[0], pose: "idle" }],
    };
    const parsed = directorSceneSchema.parse(legacy);
    expect(parsed.cast[0].pose).toBe("idle");
    expect(parsed.lighting.ground).toBe(true);
    expect(parsed.lighting.grid).toBe(false);
    expect(parsed.lighting.exposure).toBe(1);
    expect(DEFAULT_DIRECTOR_SCENE.lighting.ground).toBe(false);
    expect(DEFAULT_DIRECTOR_SCENE.lighting.grid).toBe(false);
    expect(directorSceneSchema.parse({ ...legacy, lighting: { background: "0b0f17", transparent: false } }).lighting.key).toBeUndefined();
    expect(directorSceneSchema.parse({ ...legacy, lighting: { background: "0b0f17", transparent: false } }).lighting.ambient).toBeUndefined();
  });
  it("persists captures, lists newest first, and removes the derivative", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "buildkit-director-"));
    try {
      const store = new DirectorStore(root);
      const shot = await store.add("Hero", DEFAULT_DIRECTOR_SCENE, async () => ({ png: Buffer.from("png"), sprites: [Buffer.from("sprite")] }));
      expect((await store.list())[0].name).toBe("Hero");
      expect((await readFile(path.join(root, shot.image))).toString()).toBe("png");
      expect(shot.scene.cast[0].sprite).toBe(`/director/shots/${shot.id}/sprite/0.png`);
      expect((await readFile(path.join(root, "sprites", `${shot.id}-0.png`))).toString()).toBe("sprite");
      expect(await store.remove(shot.id)).toBe(true);
      await expect(stat(path.join(root, shot.image))).rejects.toMatchObject({ code: "ENOENT" });
      await expect(stat(path.join(root, "sprites", `${shot.id}-0.png`))).rejects.toMatchObject({ code: "ENOENT" });
      expect(await store.remove(shot.id)).toBe(false);
    } finally { await rm(root, { recursive: true, force: true }); }
  });
  it("fails closed on a corrupt index and never replaces it on save", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "buildkit-director-corrupt-"));
    const index = path.join(root, "shots.json");
    try {
      await writeFile(index, "not json");
      const store = new DirectorStore(root);
      await expect(store.list()).rejects.toThrow();
      await expect(store.add("blocked", DEFAULT_DIRECTOR_SCENE, async () => Buffer.from("png"))).rejects.toThrow();
      expect((await readFile(index)).toString()).toBe("not json");
    } finally { await rm(root, { recursive: true, force: true }); }
  });
  it("does not advance memory when the index write fails and refuses the cap", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "buildkit-director-failure-"));
    try {
      const first = new DirectorStore(root);
      await first.add("kept", DEFAULT_DIRECTOR_SCENE, async () => Buffer.from("png"));
      const failing = new DirectorStore(root, path.join(root, "shots.json"), async (file, data, options) => {
        if (path.basename(file) === "shots.json") throw new Error("disk full");
        return writeAtomicFile(file, data, options);
      });
      await expect(failing.add("lost", DEFAULT_DIRECTOR_SCENE, async () => Buffer.from("png"))).rejects.toThrow("disk full");
      expect((await failing.list()).map((entry) => entry.name)).toEqual(["kept"]);
      const kept = (await failing.list())[0];
      await expect(failing.remove(kept.id)).rejects.toThrow("disk full");
      expect((await readFile(path.join(root, kept.image))).toString()).toBe("png");
      const entries = Array.from({ length: 200 }, (_, index) => ({ id: `shot-${String(index).padStart(4, "0")}`, name: `Shot ${index}`, capturedAt: new Date(index).toISOString(), image: `shots/shot-${String(index).padStart(4, "0")}.png`, width: 1920, height: 1080, scene: DEFAULT_DIRECTOR_SCENE }));
      await writeFile(path.join(root, "shots.json"), JSON.stringify(entries));
      const capped = new DirectorStore(root);
      await expect(capped.add("over-cap", DEFAULT_DIRECTOR_SCENE, async () => Buffer.from("png"))).rejects.toThrow("shot limit");
    } finally { await rm(root, { recursive: true, force: true }); }
  });
  it("retains library geometry and rejects ephemeral or external sprite references", () => {
    const scene = { ...DEFAULT_DIRECTOR_SCENE, props: [{ source: "library", position: [0, 0, 0], rotation: [0, 0, 0], ops: [{ action: "build", args: { kind: "prop", name: "Crate", center: [0, 0, 0], parts: [{ shape: "box", pos: [0, 1, 0], size: [2, 2, 2] }] } }] }] };
    expect(directorSceneSchema.parse(scene).props[0].ops?.[0].args.parts).toHaveLength(1);
    for (const image of ["blob:http://localhost/123", "https://example.com/tracker.png", "/director/shots/../../secret"]) {
      expect(() => directorSceneSchema.parse({ ...scene, props: [{ ...scene.props[0], image }] })).toThrow();
    }
  });
  it("dispatches validated scene and shot routes through parent-owned HTTP callbacks", async () => {
    const body = JSON.stringify({ name: "Test", scene: DEFAULT_DIRECTOR_SCENE });
    const req = { method: "POST", url: "/director/shots", headers: { host: "localhost", "content-type": "application/json" } };
    const res: any = { writeHead: vi.fn(), end: vi.fn() };
    const json = vi.fn();
    const root = await mkdtemp(path.join(os.tmpdir(), "buildkit-director-route-"));
    try {
      await expect(handleDirectorRequest(req, res, {
        guardUiRequest: () => true, isJsonRequest: () => true, readJson: async () => JSON.parse(body), json,
        capture: async () => Buffer.from("png"), store: new DirectorStore(root),
      })).resolves.toBe(true);
      expect(json.mock.calls[0][1]).toBe(200);
      expect(json.mock.calls[0][2].shot.width).toBe(1920);
    } finally { await rm(root, { recursive: true, force: true }); }
  });
});
