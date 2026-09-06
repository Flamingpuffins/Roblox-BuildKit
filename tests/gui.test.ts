// Theme resolution for rbx_gui. normalizeGuiSpec is what decides which token table the
// plugin receives, and it deliberately never throws — an unknown theme silently falls
// back to noir. That makes the fallback behaviour worth pinning down explicitly.
import { describe, it, expect } from "vitest";
import { normalizeGuiSpec, guiNode, THEME_PRESETS, THEME_NAMES, UI_FONT_NAMES } from "../src/gui.js";

const root = { type: "panel" as const };

describe("guiNode schema", () => {
  it("validates a tree nested several levels deep", () => {
    // The node schema is recursive through a memoized z.lazy. These cases exist because
    // that memoization is what lets zod-to-json-schema emit the node once and $ref it
    // rather than inlining a second full copy — recursion must keep working regardless.
    const tree = {
      type: "panel",
      title: "Stats",
      children: [
        { type: "list", children: [{ type: "label", text: "HP" }, { type: "bar", value: 0.5 }] },
        { type: "grid", cellSize: "40,40", children: [{ type: "icon", image: "123" }] },
      ],
    };
    expect(() => guiNode.parse(tree)).not.toThrow();
  });

  it("rejects an unknown component type at any depth", () => {
    expect(() => guiNode.parse({ type: "hologram" })).toThrow();
    expect(() =>
      guiNode.parse({ type: "panel", children: [{ type: "panel", children: [{ type: "hologram" }] }] })
    ).toThrow();
  });

  it("accepts the canonical node font set and rejects names outside it", () => {
    expect(UI_FONT_NAMES).toContain("GothamBlack");
    expect(UI_FONT_NAMES).toContain("RobotoMono");
    expect(guiNode.parse({ type: "label", text: "mono", font: "RobotoMono" })).toMatchObject({ font: "RobotoMono" });
    expect(() => guiNode.parse({ type: "label", font: "Montserrat" })).toThrow();
    expect(() => guiNode.parse({ type: "label", font: "" })).toThrow();
  });

  it("accepts the two-stop whole-node gradient contract and gates unsupported targets", () => {
    const gradient = { colors: [[12, 34, 56], [210, 220, 230]], rotation: 270 };
    expect(guiNode.parse({ type: "label", gradient })).toMatchObject({ gradient });
    expect(guiNode.parse({ type: "button", gradient: false })).toMatchObject({ gradient: false });
    expect(() => guiNode.parse({ type: "input", gradient })).toThrow(/supported only/);
    expect(() => guiNode.parse({ type: "panel", scroll: true, gradient })).toThrow(/supported only/);
    expect(() => guiNode.parse({ type: "button", gradient: { colors: [[0, 0, 0]], rotation: 0 } })).toThrow();
    expect(() => guiNode.parse({ type: "button", gradient: { colors: [[0, 0, 0], [255, 255, 255]], rotation: 361 } })).toThrow();
  });

  it("keeps legacy node RGB overrides permissive while gradients stay strict", () => {
    expect(guiNode.parse({ type: "label", color: [12.5, 34.25, 56.75] })).toMatchObject({ color: [12.5, 34.25, 56.75] });
    expect(() => guiNode.parse({
      type: "label",
      gradient: { colors: [[12.5, 34, 56], [210, 220, 230]], rotation: 90 },
    })).toThrow();
  });

  it("accepts manualLayout only on flow containers", () => {
    expect(guiNode.parse({ type: "panel", fill: "vertical", title: "Stats", manualLayout: true })).toMatchObject({ manualLayout: true });
    expect(guiNode.parse({ type: "grid", cellSize: "40,40", manualLayout: false })).toMatchObject({ manualLayout: false });
    expect(() => guiNode.parse({ type: "label", manualLayout: true })).toThrow(/manualLayout/);
    expect(() => guiNode.parse({ type: "button", manualLayout: false })).toThrow(/manualLayout/);
  });

  it("restricts alignment and padding to the approved ranges", () => {
    expect(guiNode.parse({ type: "input", align: "center", padding: 1_000 })).toMatchObject({ align: "center", padding: 1_000 });
    expect(() => guiNode.parse({ type: "label", align: "justify" })).toThrow(/align/);
    expect(() => guiNode.parse({ type: "panel", padding: -1 })).toThrow(/padding/);
    expect(() => guiNode.parse({ type: "panel", gap: 1_001 })).toThrow(/gap/);
  });

  it("keeps unknown props via passthrough (the plugin may understand more than we model)", () => {
    const parsed = guiNode.parse({ type: "label", text: "hi", someFuturePlugin: true }) as any;
    expect(parsed.someFuturePlugin).toBe(true);
  });

  it("resolves to a single shared instance", () => {
    // Directly pins the memoization: two accesses of the lazy must yield the same object,
    // or the emitted JSON schema silently doubles again.
    const a = (guiNode as any)._def.getter();
    const b = (guiNode as any)._def.getter();
    expect(a).toBe(b);
  });
});

describe("normalizeGuiSpec", () => {
  it("defaults to the noir preset when no theme is given", () => {
    const s = normalizeGuiSpec({ name: "HUD", root });
    expect(s.themeName).toBe("noir");
    expect(s.theme).toEqual(THEME_PRESETS.noir);
  });

  it("resolves every named preset", () => {
    for (const name of THEME_NAMES) {
      const s = normalizeGuiSpec({ name: "HUD", theme: name, root });
      expect(s.themeName).toBe(name);
      expect(s.theme).toEqual(THEME_PRESETS[name]);
    }
  });

  it("falls back to noir (not a crash) on an unknown theme name", () => {
    const s = normalizeGuiSpec({ name: "HUD", theme: "vaporwave", root });
    expect(s.themeName).toBe("noir");
    expect(s.theme).toEqual(THEME_PRESETS.noir);
  });

  it("defaults enabled to true but respects an explicit false", () => {
    expect(normalizeGuiSpec({ name: "HUD", root }).enabled).toBe(true);
    expect(normalizeGuiSpec({ name: "HUD", root, enabled: false }).enabled).toBe(false);
  });

  it("passes the root node through untouched", () => {
    const tree = { type: "panel", children: [{ type: "label", text: "hi" }] };
    expect(normalizeGuiSpec({ name: "HUD", root: tree }).root).toBe(tree);
  });

  it("merges a partial token object over noir, per token group", () => {
    const s = normalizeGuiSpec({
      name: "HUD",
      theme: { palette: { accent: [1, 2, 3] } },
      root,
    });
    expect(s.themeName).toBe("custom");
    expect(s.theme.palette.accent).toEqual([1, 2, 3]);
    // Sibling keys in the same group survive the merge...
    expect(s.theme.palette.bg).toEqual(THEME_PRESETS.noir.palette.bg);
    // ...and untouched groups are unchanged.
    expect(s.theme.font).toEqual(THEME_PRESETS.noir.font);
  });

  it("does not mutate the shared preset objects", () => {
    // mergeTheme structuredClones its base; if it ever stopped doing so, one custom-theme
    // call would permanently corrupt noir for every later call in the process.
    const before = structuredClone(THEME_PRESETS.noir);
    normalizeGuiSpec({ name: "HUD", theme: { palette: { accent: [9, 9, 9] } }, root });
    normalizeGuiSpec({ name: "HUD", theme: { shape: { corner: 99 } }, root });
    expect(THEME_PRESETS.noir).toEqual(before);
  });

  it("lets a non-object token value replace the whole group", () => {
    const s = normalizeGuiSpec({ name: "HUD", theme: { effects: 0 as any }, root });
    expect(s.theme.effects).toBe(0);
  });
});
