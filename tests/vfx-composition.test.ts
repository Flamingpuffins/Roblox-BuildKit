import { describe, it, expect } from "vitest";
import { compositionPreset, energySequencePreset, normalizeEffect, retimeVfxProject, sampleLayerParticles, sampleLayerVisual, scaleVfxProject, toVfxProject, validateVfxProject } from "../viewer/vfx-model.js";
import { toAnimationProject, validateProject } from "../viewer/animation-project.js";
import { exportAnimationProject, animationProjectFiles } from "../src/animation-project.js";
import { vfxRuntimeSource, toRobloxInsert, VfxLibrary } from "../src/vfx.js";
import { mkdtemp, readFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

describe("VFX compositions", () => {
  it("validates reference-style layers and rejects malformed or unbounded projects", () => {
    const project = energySequencePreset();
    expect(project.layers).toHaveLength(14);
    expect(new Set(project.layers.map(l => l.effect.kind)).size).toBe(5);
    expect(() => validateVfxProject({ ...project, layers: [...project.layers, project.layers[0]] })).toThrow("unique");
    expect(() => validateVfxProject({ ...project, duration: .1 })).toThrow();
    expect(normalizeEffect({ spread: [180, 0] }).spread).toEqual([180, 0]);
    expect(() => normalizeEffect({ spread: [-1, 0] })).toThrow();
    expect(() => normalizeEffect({ brightness: Infinity })).toThrow();
    expect(toVfxProject({ name: "Legacy" }).layers[0].mode).toBe("continuous");
  });
  it("seeks deterministically, handles burst boundaries and caps particles", () => {
    const project = compositionPreset(), layer = project.layers[1];
    expect(sampleLayerParticles(layer, -.01).particles).toHaveLength(0);
    const at = sampleLayerParticles(layer, .2, 42);
    sampleLayerParticles(layer, 2, 42);
    expect(sampleLayerParticles(layer, .2, 42)).toEqual(at);
    expect(at.particles.length).toBeGreaterThan(0);
    expect(sampleLayerParticles(layer, .2, 42, 2)).toMatchObject({ clipped: true, particles: [expect.anything(), expect.anything()] });
    expect(sampleLayerParticles(layer, 3).particles).toHaveLength(0);
    expect(sampleLayerParticles({ ...layer, mode: "continuous", effect: { ...layer.effect, rate: 0 } }, .2).particles).toHaveLength(0);
  });
  it("keeps shape animation, scale and retime in the shared contract", () => {
    const project = energySequencePreset(), ring = project.layers[1];
    expect(sampleLayerVisual(ring, .1).visible).toBe(false);
    expect(sampleLayerVisual(ring, 1).rotation[2]).toBeGreaterThan(0);
    expect(sampleLayerVisual(ring, 4).visible).toBe(false);
    expect(scaleVfxProject(project, 2).layers[1].effect.dimensions[0]).toBeCloseTo(8.4);
    const slow = retimeVfxProject(project, 2);
    expect(slow.layers[1].spin[2]).toBe(ring.spin[2] / 2);
    expect(sampleLayerVisual(slow.layers[1], 2).rotation).toEqual(sampleLayerVisual(ring, 1).rotation);
  });
  it("persists complete compositions without flattening or aliasing the library", async () => {
    const file = path.join(await mkdtemp(path.join(os.tmpdir(), "vfx-composition-")), "library.json"), library = new VfxLibrary(file);
    const project = energySequencePreset(); const saved = await library.save({ effect: project });
    expect(saved.effect).toEqual(project);
    const reopened = await new VfxLibrary(file).list(); expect(reopened[0].effect).toEqual(project);
    expect(toRobloxInsert(project)).toMatchObject({ version: 2, project });
    const invalid = structuredClone(project); invalid.layers[0].effect.texture = "https://example.com/preview.png";
    expect(() => toRobloxInsert(invalid)).toThrow(/preview-only/);
  });
  it("preserves frame cues as embedded snapshots, markers, and executable companions", async () => {
    const project = toAnimationProject(); project.duration = 5;
    project.vfx = [{ id: "impact", name: "Impact", time: .713, enabled: true, actorId: project.actors[0].id, joint: "RightHand", follow: true, position: [0, 0, 0], rotation: [0, 0, 0], scale: 1, libraryId: "source-id", comment: 'Impact aligned with contact', effect: compositionPreset() }];
    expect(validateProject(project)).toEqual(project);
    const invalidNote = structuredClone(project); invalidNote.vfx![0].comment = 'x'.repeat(2001); expect(() => validateProject(invalidNote)).toThrow(/comment/);
    const bad = structuredClone(project); bad.vfx![0].actorId = "missing"; expect(() => validateProject(bad)).toThrow(/actor/);
    bad.vfx![0].actorId = project.actors[0].id; bad.vfx![0].joint = "not-a-joint"; expect(() => validateProject(bad)).toThrow(/joint/);
    const result = exportAnimationProject(project), frame = result.sequences[0].sequence.children.find(f => f.properties.Time === .713)!;
    expect(frame.children.some(c => c.className === "KeyframeMarker" && c.name === "BuildKitVFX_impact")).toBe(true);
    const files = animationProjectFiles(project);
    expect(files.map(f => f.name)).toContain("Vfx_impact.luau");
    expect(files.find(f => f.name === "VfxTimelinePlayer.luau")!.source).toContain("track.TimePosition");
    expect(JSON.parse(files.find(f => f.name === "vfx-cues.json")!.source)[0].time).toBe(.713);
    const { LuauState } = await import("../viewer/vendor/luau-web/src/index.js?runtime=asyncify"); const state = await LuauState.createAsync();
    try {
      for (const file of files.filter(f => f.name.endsWith(".luau"))) expect(typeof state.loadstring(file.source, file.name, true)).toBe("function");
      expect(typeof state.loadstring(vfxRuntimeSource(energySequencePreset()), "EnergyVfx", true)).toBe("function");
      expect(typeof state.loadstring(await readFile(new URL("../plugin/src/140-vfx.luau", import.meta.url), "utf8"), "VfxPlugin", true)).toBe("function");
    } finally { state.destroy(); }
  });
});
