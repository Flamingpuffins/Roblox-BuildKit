import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { MAX_SYNC_PARTS } from "../src/sync-scope.js";

type Registration = {
  inputSchema?: Record<string, any>;
  handler?: (args: any) => Promise<any>;
};

const { registrations } = vi.hoisted(() => ({ registrations: new Map<string, Registration>() }));
vi.mock("@modelcontextprotocol/sdk/server/mcp.js", () => ({
  McpServer: class {
    registerTool(name: string, config: Registration, handler: (args: any) => Promise<any>) {
      registrations.set(name, { ...config, handler });
    }
  },
}));

await import("../src/index.js");

describe("rbx_conformance MCP tool", () => {
  it("registers the bounded capture/check surface", () => {
    const registration = registrations.get("rbx_conformance");
    expect(registration).toBeDefined();
    expect(Object.keys(registration?.inputSchema ?? {})).toEqual([
      "mode", "target", "referenceTarget", "profile", "maxParts", "tolerance",
    ]);

    const schema = z.object(registration!.inputSchema!);
    expect(schema.safeParse({ mode: "capture", profile: "tree" }).success).toBe(true);
    expect(schema.safeParse({ mode: "check", profile: "tree", maxParts: 800 }).success).toBe(true);
    expect(schema.safeParse({ mode: "check", profile: "tree", maxParts: 1200 }).success).toBe(true);
    expect(schema.safeParse({ mode: "check", referenceTarget: "Workspace.Reference", tolerance: { bounds: 0.1 } }).success).toBe(true);
    expect(schema.safeParse({ mode: "capture", profile: "tree", maxParts: MAX_SYNC_PARTS + 1 }).success).toBe(false);
  });

  it("rejects unsafe profile names and incomplete check references before Studio I/O", async () => {
    const handler = registrations.get("rbx_conformance")?.handler;
    expect(handler).toBeDefined();

    const unsafe = await handler!({ mode: "capture", profile: "../escape" });
    expect(unsafe.isError).toBe(true);
    expect(unsafe.content[0].text).toMatch(/safe name/);

    const missingReference = await handler!({ mode: "check" });
    expect(missingReference.isError).toBe(true);
    expect(missingReference.content[0].text).toMatch(/exactly one of profile or referenceTarget/);
  });
});
