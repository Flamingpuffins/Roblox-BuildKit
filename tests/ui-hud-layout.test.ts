import { expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { hudLayout } from "../src/ui-hud-layout.js";
import { WORKBENCH_TOOLS } from "../src/workbench-catalog.js";

it("reserves default HUD, checks screen-space placements, and only opts out explicitly", () => {
  const placements = [{ id: "blocked", x: 0, y: 0, width: 20, height: 20 }, { id: "clear", x: 450, y: 220, width: 100, height: 50 }];
  const report = hudLayout({ device: "mobile", placements });
  expect(report).toMatchObject({ width: 736, height: 414, avoidDefaultHud: true, approximation: true });
  expect(report.overlaps).toContainEqual({ nodeId: "blocked", region: "topbar" });
  expect(report.overlaps.some(hit => hit.nodeId === "clear")).toBe(false);
  expect(report.reserved.map(r => r.id)).toEqual(expect.arrayContaining(["movement", "jump", "health", "chat", "hotbar"]));
  expect(hudLayout({ ignoreInset: true }).reserved.length).toBeGreaterThan(0);
  expect(hudLayout({ ignoreInset: true }).previewContentOrigin.y).toBe(0);
  expect(hudLayout({ avoidDefaultHud: false, placements })).toMatchObject({ reserved: [], overlaps: [] });
  for (const device of ["pc", "console"]) expect(hudLayout({ device }).reserved.some(r => ["movement", "jump"].includes(r.id))).toBe(false);
  for (const device of ["pc", "mobile", "console"]) for (const [width, height] of [[256, 256], [736, 414], [1920, 1080], [16384, 256]]) {
    for (const r of hudLayout({ device, width, height }).reserved) {
      expect(r.x).toBeGreaterThanOrEqual(0); expect(r.y).toBeGreaterThanOrEqual(0);
      expect(r.width).toBeGreaterThan(0); expect(r.height).toBeGreaterThan(0);
      expect(r.x + r.width).toBeLessThanOrEqual(width); expect(r.y + r.height).toBeLessThanOrEqual(height);
    }
  }
  for (const args of [{ device: "tablet" }, { width: NaN }, { height: 0 }, { placements: [{ id: "x", x: 0, y: Infinity, width: 10, height: 10 }] }]) expect(() => hudLayout(args)).toThrow();
});

it("provides model entry points for every workbench navigation page and removes the NPC surface", () => {
  const nav = readFileSync(new URL("../viewer/workbench-nav.js", import.meta.url), "utf8");
  const ids = [...nav.matchAll(/\['(stage|mirror|avatar|director|vfx|animation|mesh-studio|forge|connections|positioning|react|analytics)', '[^']+'\]/g)].map(m => m[1]);
  expect([...new Set(ids)].sort()).toEqual(WORKBENCH_TOOLS.map(p => p.page).sort());
  expect(WORKBENCH_TOOLS.filter(p => !p.tools.length).map(p => p.page)).toEqual(['forge']);
  const server = readFileSync(new URL("../src/index.ts", import.meta.url), "utf8");
  expect(server).not.toContain('registerTool("rbx_npc_behavior"');
  expect(server).not.toContain('eventPath === "/npc/action"');
  expect(readFileSync(new URL("../viewer/stage.html", import.meta.url), "utf8")).not.toContain("npc-behavior");
});
