import { afterEach, describe, expect, it, vi } from "vitest";
import { Bridge } from "../src/bridge.js";
import { RUNTIME_IDENTITY } from "../src/runtime-info.js";

const { registrations } = vi.hoisted(() => ({ registrations: new Map<string, any>() }));
vi.mock("@modelcontextprotocol/sdk/server/mcp.js", () => ({
  McpServer: class {
    registerTool(name: string, config: any, handler: any) { registrations.set(name, { ...config, handler }); }
  },
}));
await import("../src/index.js");
afterEach(() => vi.restoreAllMocks());

describe("rbx_status runtime evidence", () => {
  it("distinguishes the loaded MCP server, bridge owner and each loaded plugin revision", async () => {
    const revision = "c".repeat(64);
    vi.spyOn(Bridge.prototype, "getStatus").mockResolvedValue({
      endpoint: "http://127.0.0.1:40001", mode: "client", owner: { ...RUNTIME_IDENTITY, pid: 1234, build: { ...RUNTIME_IDENTITY.build, expectedPluginRevision: revision } },
      connectedPlaces: ["A", "B", "C"], runtimePlaces: [],
      plugins: [
        { sessionId: "a", place: "A", context: "edit", lastSeenAt: "2026-09-12T00:00:00Z", build: { ...RUNTIME_IDENTITY.build, revision } },
        { sessionId: "b", place: "B", context: "edit", lastSeenAt: "2026-09-12T00:00:00Z", build: { ...RUNTIME_IDENTITY.build, revision: "d".repeat(64) } },
        { sessionId: null, place: "C", context: "edit", lastSeenAt: "2026-09-12T00:00:00Z", build: null },
      ],
    });
    vi.spyOn(Bridge.prototype, "sendCommand").mockResolvedValue({ pong: true, place: "A" });
    const result = JSON.parse((await registrations.get("rbx_status").handler({})).content[0].text);
    expect(result).toMatchObject({ connected: true, server: RUNTIME_IDENTITY, bridge: { mode: "client", owner: { pid: 1234 } }, connectedPlaces: ["A", "B", "C"] });
    expect(result.loadedPlugins.map((plugin: any) => plugin.matchesBridgeBuild)).toEqual([true, false, null]);
  });

  it("returns useful build/endpoint information when Studio is disconnected", async () => {
    vi.spyOn(Bridge.prototype, "getStatus").mockResolvedValue({ endpoint: "http://127.0.0.1:40001", mode: "owner", owner: RUNTIME_IDENTITY, plugins: [], connectedPlaces: [], runtimePlaces: [] });
    vi.spyOn(Bridge.prototype, "sendCommand").mockRejectedValue(new Error("Studio disconnected"));
    const result = JSON.parse((await registrations.get("rbx_status").handler({})).content[0].text);
    expect(result).toMatchObject({ connected: false, server: RUNTIME_IDENTITY, bridge: { endpoint: "http://127.0.0.1:40001" }, loadedPlugins: [] });
    expect(result.hint).toContain("Studio disconnected");
  });
});
