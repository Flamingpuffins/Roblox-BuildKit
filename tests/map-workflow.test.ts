import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { diffMapRules, loadMaps, runMapSource } from "../src/map-workflow.js";

const directories: string[] = [];
afterEach(async () => {
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

describe("map source sandbox and validation", () => {
  it("accepts place exports and the simple default/function fallbacks", () => {
    expect(runMapSource(`export function place() { return [{ id: "lamp-row", prefab: "Lamp", line: { from: [0, 0, 0], to: [10, 0, 0], spacing: 5 } }]; }`, "downtown.js")).toHaveLength(1);
    expect(runMapSource(`export default function() { return [{ id: "crate", prefab: "Crate", at: [1, 2, 3] }]; }`, "default.js")[0].id).toBe("crate");
    expect(runMapSource(`module.exports = function() { return [{ id: "ring", prefab: "Lamp", ring: { center: [0, 0, 0], radius: 4, count: 4 } }]; }`, "function.js")[0].id).toBe("ring");
  });

  it("does not expose Node capabilities and rejects unsafe or conflicting rules", () => {
    expect(() => runMapSource(`export function place() { return [{ id: "x", prefab: process.version, at: [0, 0, 0] }]; }`, "sandbox.js")).toThrow(/sandbox.js/);
    expect(() => runMapSource(`export function place() { return require("fs"); }`, "require.js")).toThrow(/require/);
    expect(() => runMapSource(`export function place() { return [{ id: "bad/id", prefab: "Lamp", at: [0, 0, 0] }]; }`, "id.js")).toThrow(/id.js/);
    expect(() => runMapSource(`export function place() { return [{ id: "same", prefab: "Lamp", at: [0, 0, 0] }, { id: "same", prefab: "Lamp", at: [1, 0, 0] }]; }`, "duplicate.js")).toThrow(/duplicate/);
    expect(() => runMapSource(`export function place() { return [{ id: "mixed", prefab: "Lamp", at: [0, 0, 0], line: { from: [0, 0, 0], to: [1, 0, 0], count: 2 } }]; }`, "verbs.js")).toThrow(/exactly one/);
    expect(() => runMapSource(`export function place() { return [{ id: "scatter", prefab: "Lamp", scatter: { region: { center: [0, 0, 0], radius: 4 }, count: 2 } }]; }`, "seed.js")).toThrow(/seed/);
  });

  it("keeps rule and payload caps bounded", () => {
    const tooMany = Array.from({ length: 257 }, (_, index) => ({ id: `lamp-${index}`, prefab: "Lamp", at: [0, 0, 0] }));
    expect(() => runMapSource(`export function place() { return ${JSON.stringify(tooMany)}; }`, "cap.js")).toThrow(/256-rule/);
  });
});

describe("map rule diffs and file loading", () => {
  it("is idempotent and counts stable additions, changes, and removals", () => {
    const previous = runMapSource(`export function place() { return [
      { id: "a", prefab: "Lamp", at: [0, 0, 0] },
      { id: "b", prefab: "Crate", at: [2, 0, 0] }
    ]; }`, "map.js");
    const next = runMapSource(`export function place() { return [
      { id: "a", prefab: "Lamp", at: [1, 0, 0] },
      { id: "c", prefab: "Crate", at: [3, 0, 0] }
    ]; }`, "map.js");
    expect(diffMapRules(previous, previous)).toMatchObject({ added: 0, changed: 0, removed: 0, unchanged: 2 });
    expect(diffMapRules(previous, next)).toMatchObject({ added: 1, changed: 1, removed: 1, unchanged: 0, addedIds: ["c"], changedIds: ["a"], removedIds: ["b"] });
  });

  it("retains the last good rules while a file edit is invalid", async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), "buildkit-map-"));
    directories.push(directory);
    await mkdir(directory, { recursive: true });
    const filename = path.join(directory, "downtown.js");
    await writeFile(filename, `export function place() { return [{ id: "lamp", prefab: "Lamp", at: [0, 0, 0] }]; }`);
    const first = await loadMaps(directory);
    await writeFile(filename, `export function place() { return [{ id: "broken", prefab: "Lamp", line: { from: [0, 0, 0], to: [1, 0, 0] } }]; }`);
    const second = await loadMaps(directory, new Map(first.map((state) => [state.name, state])));
    expect(second[0].error).toMatch(/line needs exactly one/);
    expect(second[0].rules).toEqual(first[0].rules);
  });
});

describe("map MCP tool surface", () => {
  it("registers short status, apply, and explicit auto-apply schemas", async () => {
    const registrations = new Map<string, { inputSchema?: Record<string, unknown>; handler?: () => Promise<unknown> }>();
    vi.doMock("@modelcontextprotocol/sdk/server/mcp.js", () => ({
      McpServer: class {
        registerTool(name: string, config: { inputSchema?: Record<string, unknown> }, handler: () => Promise<unknown>) {
          registrations.set(name, { ...config, handler });
        }
      },
    }));
    await import("../src/index.js");
    expect(registrations.get("rbx_map_status")?.inputSchema).toEqual({});
    expect(Object.keys(registrations.get("rbx_map_apply")?.inputSchema ?? {})).toEqual(["file"]);
    expect(Object.keys(registrations.get("rbx_map_auto_apply")?.inputSchema ?? {})).toEqual(["enabled"]);
  });
});
