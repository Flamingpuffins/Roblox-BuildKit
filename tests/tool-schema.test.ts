import { expect, it, vi } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { WORKBENCH_TOOLS } from "../src/workbench-catalog.js";

const { registrations } = vi.hoisted(() => ({ registrations: new Map<string, any>() }));
// Exercise the optional local mesh tool's schema without running its GPU pipeline.
vi.mock("node:fs", async importOriginal => {
  const fs = await importOriginal<typeof import("node:fs")>();
  return { ...fs, existsSync: (file: any) => String(file).replaceAll('\\', '/').endsWith('/pipeline/gen_to_roblox.py') || fs.existsSync(file) };
});
vi.mock("@modelcontextprotocol/sdk/server/mcp.js", () => ({
  McpServer: class {
    registerTool(name: string, config: any, handler: any) {
      registrations.set(name, { ...config, handler });
      return { enabled: true, enable() { this.enabled = true; }, disable() { this.enabled = false; } };
    }
  },
}));
await import("../src/index.js");

it("can advertise every registered tool's input schema without losing object refinements", async () => {
  expect(registrations.size).toBeGreaterThan(0);
  const errors: string[] = [];
  for (const [name] of registrations) {
    try {
      const result = await registrations.get("rbx_list_tools").handler({ query: name, schemas: true });
      if (result.isError) throw new Error(result.content[0].text);
      expect(JSON.parse(result.content[0].text).tools.some((tool: any) => tool.name === name && tool.inputSchema.type === "object")).toBe(true);
    }
    catch (error) { errors.push(`${name}: ${String(error)}`); }
  }
  expect(errors).toEqual([]);
  const ground = registrations.get("rbx_ground_part").inputSchema;
  expect(ground.safeParse({ mode: "set" }).success).toBe(false);
  expect(ground.safeParse({ mode: "get", target: "Workspace.Floor" }).success).toBe(false);
  expect(ground.safeParse({ mode: "get" }).success).toBe(true);
});

it("keeps documented exact tool names and Workbench routes in the live registry", () => {
  const missing = new Set<string>();
  const check = (name: string, source: string) => {
    if (!name.endsWith("_") && !registrations.has(name)) missing.add(`${source}: ${name}`);
  };
  for (const page of WORKBENCH_TOOLS) for (const name of page.tools) check(name, page.page);
  const root = fileURLToPath(new URL("../skills", import.meta.url));
  function visit(directory: string) {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const file = path.join(directory, entry.name);
      if (entry.isDirectory()) visit(file);
      else if (entry.isFile() && entry.name.endsWith(".md")) {
        for (const match of readFileSync(file, "utf8").matchAll(/\brbx_[a-z0-9_]+\b/g)) check(match[0], path.relative(root, file));
      }
    }
  }
  visit(root);
  for (const match of readFileSync(path.join(root, '..', 'README.md'), 'utf8').matchAll(/\brbx_[a-z0-9_]+\b/g)) check(match[0], 'README.md');
  expect([...missing]).toEqual([]);
});
