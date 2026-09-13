import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const geometry = readFileSync(new URL("../plugin/src/10-geometry.luau", import.meta.url), "utf8");
const poll = readFileSync(new URL("../plugin/src/110-poll.luau", import.meta.url), "utf8");
const handlers = readFileSync(new URL("../plugin/src/100-handlers.luau", import.meta.url), "utf8");
const index = readFileSync(new URL("../src/index.ts", import.meta.url), "utf8");

describe("read-path coverage contracts", () => {
  it("filters before the shared serialization cap", () => {
    const filter = geometry.indexOf("elseif not includePart or includePart(part) then");
    const cap = geometry.indexOf("local limit =", filter);
    expect(filter).toBeGreaterThanOrEqual(0);
    expect(cap).toBeGreaterThan(filter);
    expect(geometry).toMatch(/totalParts = #parts,[\s\S]*dumped = #out,[\s\S]*truncated = #parts > limit,[\s\S]*coverage =/);
  });

  it("uses the shared scoped predicate for live sync and map", () => {
    expect(poll).toMatch(/sceneDump\(inst, scope\.maxParts, scope\.region and function\(part\)/);
    expect(poll).not.toMatch(/local filtered = \{\}/);
    expect(handlers).toMatch(/sceneDump\(root, cap, region and function\(part\)/);
    expect(handlers).toMatch(/totalParts = total,[\s\S]*dumped = #shown,[\s\S]*coverage = dump\.coverage/);
  });

  it("forwards precise readback and preserves nil scope arguments", () => {
    const start = poll.indexOf("local function scopedSceneDump");
    const end = poll.indexOf("-- Extend the existing command", start);
    expect(start).toBeGreaterThanOrEqual(0);
    expect(end).toBeGreaterThan(start);
    const scoped = poll.slice(start, end);
    expect(scoped).toContain("local scope = normalizeScope(args or {},");
    expect(scoped).toMatch(/local dump = sceneDump\([\s\S]*?end or nil, args ~= nil and args\.precise == true, cache, timings\)/);
    expect(handlers).toMatch(/function handlers\.scene_dump\(args\)[\s\S]*?return sceneDump\(inst, 800, nil, args\.precise == true\)/);
  });

  it("preserves partial coverage through the TypeScript map path", () => {
    expect(index).not.toMatch(/dump\.parts\.slice\(0, scope\.maxParts\)/);
    expect(index).toMatch(/const truncated = dumps\.some\([\s\S]*dump\?\.coverage === "truncated"/);
    expect(index).toMatch(/coverage: dumps\.some\([\s\S]*coverage === "missing"\)[\s\S]*truncated \? "truncated" : "complete"/);
  });
});
