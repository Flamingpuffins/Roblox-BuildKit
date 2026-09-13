import http from "node:http";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Bridge } from "../src/bridge.js";
import type { RuntimeIdentity } from "../src/runtime-info.js";

const open: Bridge[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(open.splice(0).map(bridge => bridge.stop()));
});
const build = { schemaVersion: 1 as const, packageVersion: "0.1.0", gitCommit: "a".repeat(40), gitDirty: false,
  revision: "b".repeat(64), builtAt: "2026-09-12T00:00:00.000Z", expectedPluginRevision: "c".repeat(64) };
function runtime(pid: number): RuntimeIdentity {
  return { pid, startedAt: "2026-09-12T01:00:00.000Z", artifactDirectory: `fixture-${pid}`, metadataStatus: "verified", build };
}
async function port() {
  const server = http.createServer();
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const value = (server.address() as import("node:net").AddressInfo).port;
  await new Promise<void>(resolve => server.close(() => resolve()));
  return value;
}
async function start(value: number, pid: number) {
  const bridge = new Bridge(runtime(pid));
  open.push(bridge);
  await bridge.start(value, "test-status-token");
  return bridge;
}
function request(value: number, route: string, init: RequestInit = {}) {
  return fetch(`http://127.0.0.1:${value}${route}`, { ...init, headers: { "X-BuildKit-Token": "test-status-token", ...init.headers } });
}
function poll(value: number, sessionId?: string, place = "Same Place", signal?: AbortSignal) {
  return request(value, `/poll?place=${encodeURIComponent(place)}`, { signal,
    headers: sessionId ? { "X-BuildKit-Plugin": Buffer.from(JSON.stringify({ sessionId, build: { ...build, revision: "c".repeat(64) } })).toString("hex") } : {} });
}
async function answer(value: number, response: Response) {
  const cmd = await response.json() as any;
  await request(value, "/result", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id: cmd.id, ok: true, result: cmd }) });
  return cmd;
}
async function announce(value: number, bridge: Bridge, sessionId?: string, place?: string) {
  const command = bridge.sendCommand("ping", {}, 1000);
  await answer(value, await poll(value, sessionId, place));
  await command;
}

describe("runtime bridge status and exact Studio identities", () => {
  it("accepts legacy JSON while leaving malformed or oversized encoded metadata unknown", async () => {
    const value = await port();
    const owner = await start(value, 101);
    for (const [header, expected] of [[JSON.stringify({ sessionId: "legacy" }), "legacy"], ["7bzz", null], ["ab".repeat(2049), null]] as const) {
      const command = owner.sendCommand("ping", {}, 1000);
      const response = await request(value, "/poll?place=Fixture", { headers: { "X-BuildKit-Plugin": header } });
      await answer(value, response);
      await command;
      expect((await owner.getStatus()).plugins.some(plugin => plugin.sessionId === expected)).toBe(true);
    }
  });
  it("reports owner provenance and actual poll metadata through shared clients", async () => {
    const value = await port();
    const owner = await start(value, 101);
    await announce(value, owner, "studio-a");
    const client = await start(value, 202);
    expect(await client.getStatus()).toMatchObject({ mode: "client", endpoint: `http://127.0.0.1:${value}`, owner: runtime(101),
      plugins: [{ sessionId: "studio-a", place: "Same Place", build: { revision: "c".repeat(64) } }] });
    expect(await client.resolveEditTarget()).toEqual({ sessionId: "studio-a", place: "Same Place" });
    const denied = await request(value, "/status", { headers: { Origin: "https://example.org" } });
    expect(denied.status).toBe(403);
    const unauthenticated = await fetch(`http://127.0.0.1:${value}/status`);
    expect(unauthenticated.status).toBe(401);
  });

  it("rejects ambiguous same-name Studios and routes a reviewed command to its exact session", async () => {
    const value = await port();
    const owner = await start(value, 101);
    await announce(value, owner, "studio-a");
    await announce(value, owner, "studio-b");
    const client = await start(value, 202);
    await expect(client.resolveEditTarget()).rejects.toThrow(/found 2/);
    const command = client.sendCommand("stage_commit", {}, 2000, "edit", "studio-a");
    const abort = new AbortController();
    const wrong = poll(value, "studio-b", "Same Place", abort.signal).then(() => "received", () => "aborted");
    const right = await answer(value, await poll(value, "studio-a"));
    expect(right.targetSession).toBe("studio-a");
    await expect(command).resolves.toMatchObject({ targetSession: "studio-a" });
    abort.abort();
    expect(await wrong).toBe("aborted");
    await expect(client.sendCommand("stage_commit", {}, 1000, "edit", "missing")).rejects.toThrow(/missing, stale/);
    client.setActivePlace("another place");
    await expect(client.sendCommand("stage_commit", {}, 1000, "edit", "studio-a")).rejects.toThrow(/outside the active place filter/);
  });

  it("reports legacy metadata as unknown and refuses legacy or stale guarded targets", async () => {
    const value = await port();
    const owner = await start(value, 101);
    await announce(value, owner);
    expect((await owner.getStatus()).plugins[0]).toMatchObject({ sessionId: null, build: null });
    await expect(owner.resolveEditTarget()).rejects.toThrow(/no session identity/);
    await announce(value, owner, "studio-a", "Fresh Place");
    owner.setActivePlace("Fresh");
    expect(await owner.resolveEditTarget()).toEqual({ sessionId: "studio-a", place: "Fresh Place" });
    vi.spyOn(Date, "now").mockReturnValue(Date.now() + 31_000);
    await expect(owner.resolveEditTarget()).rejects.toThrow(/found 0/);
    await expect(owner.sendCommand("stage_commit", {}, 1000, "edit", "studio-a")).rejects.toThrow(/missing, stale/);
  });
});
