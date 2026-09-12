import { describe, expect, it } from "vitest";
import { createVfxHttpHandler, defaultVfxEffect, sampleKeys, sampleVfx, toRobloxInsert, validateVfxEffect, VfxLibrary } from "../src/vfx.js";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

describe("VFX creator", () => {
  it("has useful bounded defaults and deterministic samples", () => {
    const effect = defaultVfxEffect("magic");
    expect(effect.rate).toBeGreaterThan(0);
    expect(sampleVfx(effect, 8, 42)).toEqual(sampleVfx(effect, 8, 42));
    expect(sampleKeys(effect.colors, 0.5).color).toEqual([92.5, 150, 255]);
    expect(validateVfxEffect({ size: [{ time: 0, value: 5 }, { time: 1, value: 10 }] }).size[1].value).toBe(10);
    expect(() => validateVfxEffect({ size: [{ time: 0.2, value: 1 }, { time: 1, value: 2 }] })).toThrow();
  });

  it("normalizes ranges and rejects unbounded key data", () => {
    expect(validateVfxEffect({ lifetime: [4, 1], speed: [-2, 3] }).lifetime).toEqual([1, 4]);
    expect(() => validateVfxEffect({ size: Array.from({ length: 33 }, (_, time) => ({ time: time / 32, value: 0 })) })).toThrow("size");
  });

  it("exports the Roblox insertion contract for all effect classes", () => {
    const effect = { ...defaultVfxEffect(), kind: "beam" as const, name: "Arc" };
    const request = toRobloxInsert(effect, "Workspace.Target");
    expect(request.effects[0].className).toBe("Beam");
    expect(request.parent).toBe("Workspace.Target");
    expect(request.effects[0].attachments?.a1).toEqual([0, 2, 0]);
    const trail = toRobloxInsert({ ...defaultVfxEffect(), kind: "trail" as const });
    expect(trail.effects[0].className).toBe("Trail");
    expect(trail.effects[0].properties.Lifetime).toBe(0.9);
    expect(trail.effects[0].properties.Lifetime).not.toEqual([0.45, 0.9]);
  });

  it("persists a bounded preset library and exposes explicit HTTP handlers", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "buildkit-vfx-"));
    const library = new VfxLibrary(path.join(dir, "vfx.json"));
    let response: { status: number; value: unknown } = { status: 0, value: null };
    const handler = createVfxHttpHandler(library);
    await handler({ method: "POST", path: "/vfx/presets", query: new URLSearchParams(), readJson: async () => ({ name: "Fire", effect: defaultVfxEffect() }), json: (status, value) => { response = { status, value }; } });
    expect(response.status).toBe(200);
    expect(JSON.parse(await readFile(path.join(dir, "vfx.json"), "utf8"))).toHaveLength(1);
    await handler({ method: "GET", path: "/vfx/presets", query: new URLSearchParams(), readJson: async () => ({}), json: (status, value) => { response = { status, value }; } });
    expect((response.value as { presets: unknown[] }).presets).toHaveLength(1);
  });

  it("keeps insert as an explicit parent-owned bridge callback", async () => {
    let received = "";
    const handler = createVfxHttpHandler(new VfxLibrary(path.join(await mkdtemp(path.join(os.tmpdir(), "buildkit-vfx-")), "vfx.json")), async (request) => { received = request.effects[0].className; return { applied: true }; });
    let response: { status: number; value: unknown } = { status: 0, value: null };
    await handler({ method: "POST", path: "/vfx/insert", query: new URLSearchParams(), readJson: async () => ({ effect: defaultVfxEffect() }), json: (status, value) => { response = { status, value }; } });
    expect(response.status).toBe(200);
    expect(received).toBe("ParticleEmitter");
  });

  it("does not erase corrupt libraries and refuses implicit cap eviction", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "buildkit-vfx-"));
    const file = path.join(dir, "vfx.json");
    await writeFile(file, "not-json");
    const corrupt = new VfxLibrary(file);
    await expect(corrupt.list()).rejects.toThrow("Invalid VFX library JSON");
    expect(await readFile(file, "utf8")).toBe("not-json");

    const effect = defaultVfxEffect();
    const entries = Array.from({ length: 100 }, (_, index) => ({ id: `id-${index}`, name: `Preset ${index}`, updated: new Date().toISOString(), effect }));
    await writeFile(file, JSON.stringify(entries));
    const full = new VfxLibrary(file);
    await expect(full.save({ name: "New", effect })).rejects.toThrow("library is full");
    await expect(full.save({ id: "id-0", name: "Preset 0", effect })).resolves.toMatchObject({ id: "id-0" });
  });
});
