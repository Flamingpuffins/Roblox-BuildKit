import { createServer } from "node:net";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { ToolListChangedNotificationSchema } from "@modelcontextprotocol/sdk/types.js";
import { expect, it } from "vitest";

async function freePort() {
  const server = createServer();
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as { port: number }).port;
  await new Promise<void>(resolve => server.close(() => resolve()));
  return port;
}

it("discovers schemas and invokes isolated Stage tools across a shared owner without client refresh", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "buildkit-invocation-"));
  const bridgePort = await freePort(), viewerPort = await freePort();
  const clients: Client[] = [];
  const start = async () => {
    const client = new Client({ name: "invocation-test", version: "1" });
    clients.push(client);
    const transport = new StdioClientTransport({ command: process.execPath, args: [fileURLToPath(new URL("../dist/index.js", import.meta.url))], stderr: "pipe", env: {
      ...process.env, BUILDKIT_PORT: String(bridgePort), BUILDKIT_VIEWER_PORT: String(viewerPort), BUILDKIT_CONFIG_DIR: path.join(dir, "config"), BUILDKIT_DATA_DIR: path.join(dir, "data"), BUILDKIT_LIBRARY_DIR: path.join(dir, "library"),
    } });
    transport.stderr?.on("data", () => {});
    await client.connect(transport);
    return client;
  };
  const call = async (client: Client, name: string, args: any) => client.callTool({ name, arguments: args }) as Promise<any>;
  const invoke = async (client: Client, name: string, args: any) => call(client, "rbx_stage_invoke", { name, args });
  const parsed = (result: any) => { expect(result.isError, JSON.stringify(result.content)).not.toBe(true); return JSON.parse(result.content[0].text); };
  try {
    const owner = await start(), agent = await start();
    const catalog = parsed(await call(agent, "rbx_list_tools", { query: "rbx_stage_build", schemas: true }));
    expect(catalog.tools[0]).toMatchObject({ name: "rbx_stage_build", enabled: false, invoke: "rbx_stage_invoke", inputSchema: { type: "object", required: ["ops"] } });
    const initial = await agent.listTools();
    expect(initial.tools.some(tool => tool.name === "rbx_stage_build")).toBe(false);
    expect(initial.tools.some(tool => tool.name === "rbx_stage_invoke")).toBe(true);
    expect(parsed(await invoke(agent, "rbx_stage_session", { action: "status", session: "missing" }))).toMatchObject({ exists: false });
    const session = "isolated";
    const opened = parsed(await invoke(agent, "rbx_stage_session", { session, initialization: "empty" }));
    expect(opened.ops.total).toBe(0);
    expect(opened.generators.every((g: any) => !g.enabled)).toBe(true);
    const ops = [{ action: "build", args: { id: "fixture-op", kind: "prop", center: [0, 0, 0], parts: [{ id: "fixture-part", size: [2, 2, 2] }] } }];
    const post = async (route: string, body: unknown) => {
      const response = await fetch(`http://127.0.0.1:${viewerPort}${route}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      return { status: response.status, body: await response.json() as any };
    };
    const saved = await post("/library", { action: "save", name: "User snapshot", ops });
    expect(saved.status).toBe(200);
    expect((await post("/library", { action: "save", name: "User snapshot", ops })).status).toBe(400);
    parsed(await call(owner, "rbx_enable_tools", { names: ["rbx_library_save"] }));
    const updatedOps = structuredClone(ops); updatedOps[0].args.parts[0].size = [4, 4, 4];
    const replacementPreset = parsed(await call(owner, "rbx_library_save", { name: "Ignored", overwriteFile: saved.body.preset.file, ops: updatedOps, detail: true }));
    expect(replacementPreset).toMatchObject({ name: "User snapshot", origin: "user", ops: updatedOps });
    const updated = await post("/library", { action: "overwrite", filename: saved.body.preset.file, name: "Ignored", ops });
    expect(updated.status).toBe(200); expect(updated.body.preset.ops).toEqual(ops);
    const snapshot = (await (await fetch(`http://127.0.0.1:${viewerPort}/stage/snapshot?session=${session}`)).json() as any).snapshot;
    const source = snapshot.generations.find((g: any) => !g.error && g.ops.length && g.ops.length < 10);
    if (source) {
      const copied = parsed(await invoke(owner, "rbx_stage_session", { session: "copied", initialization: "empty", generators: [source.name] }));
      expect(copied.ops.total).toBe(source.ops.length);
      expect(copied.generators.every((g: any) => !g.enabled)).toBe(true);
      const remove = parsed(await invoke(owner, "rbx_stage_patch", { session: "copied", instanceEpoch: copied.instance, expectedRevision: copied.revision, patches: [{ id: source.ops[0].args.id, remove: true }] }));
      expect(remove).toBeTruthy();
      expect(parsed(await invoke(owner, "rbx_stage_status", { session: "copied" })).ops.total).toBe(source.ops.length - 1);
      parsed(await invoke(owner, "rbx_stage_session", { session: "copied", action: "close", discard: true }));
    }
    expect((await invoke(agent, "rbx_stage_build", { session, ops })).isError).not.toBe(true);
    const status = parsed(await invoke(owner, "rbx_stage_status", { session }));
    expect(status).toMatchObject({ dirty: true, ops: { total: 1 } });
    expect(parsed(await invoke(agent, "rbx_stage_session", { session, initialization: "inherit" })).ops.total).toBe(1);
    expect((await invoke(agent, "rbx_stage_build", { session, ops: "invalid" })).isError).toBe(true);
    expect((await invoke(agent, "rbx_apply", { patches: [] })).isError).toBe(true);
    expect((await invoke(agent, "rbx_stage_invoke", {})).isError).toBe(true);
    expect((await invoke(agent, "rbx_stage_commit", { session, mode: "append", buildId: "fixture" })).isError).toBe(true);
    expect(parsed(await invoke(owner, "rbx_stage_status", { session })).revision).toBe(status.revision);
    const foreign = await fetch(`http://127.0.0.1:${viewerPort}/stage/tool`, { method: "POST", headers: { "Content-Type": "application/json", Origin: "https://foreign.example" }, body: JSON.stringify({ name: "rbx_stage_status", args: { session } }) });
    expect(foreign.status).toBe(403);
    for (let i = 0; i < 5; i++) {
      const name = `dirty-${i}`;
      parsed(await invoke(agent, "rbx_stage_session", { session: name }));
      expect((await invoke(agent, "rbx_stage_build", { session: name, ops })).isError).not.toBe(true);
    }
    expect((await invoke(agent, "rbx_stage_session", { session: "overflow" })).isError).toBe(true);
    expect(parsed(await invoke(owner, "rbx_stage_status", { session })).ops.total).toBe(1);
    expect((await invoke(agent, "rbx_stage_session", { action: "close", session })).isError).toBe(true);
    expect(parsed(await invoke(agent, "rbx_stage_session", { action: "close", session, discard: true })).closed).toBe(true);
    const recreated = parsed(await invoke(agent, "rbx_stage_session", { session, initialization: "empty" }));
    expect(recreated.instance).not.toBe(status.instance);
    expect((await invoke(agent, "rbx_stage_build", { session, ops })).isError).not.toBe(true);
    const replacement = parsed(await invoke(agent, "rbx_stage_status", { session }));
    expect(replacement.revision).toBe(status.revision);
    expect((await invoke(agent, "rbx_stage_patch", { session, instanceEpoch: status.instance, expectedRevision: status.revision, patches: [{ id: "fixture-part", changes: { size: [4, 4, 4] } }] })).isError).toBe(true);
    expect(parsed(await invoke(agent, "rbx_stage_status", { session })).revision).toBe(replacement.revision);
    parsed(await invoke(agent, "rbx_stage_session", { action: "close", session, discard: true }));
    parsed(await invoke(agent, "rbx_stage_session", { session: "overflow" }));
    let notifications = 0;
    agent.setNotificationHandler(ToolListChangedNotificationSchema, () => { notifications++; });
    parsed(await call(agent, "rbx_enable_tools", { names: ["rbx_stage_build"] }));
    expect((await agent.listTools()).tools.some(tool => tool.name === "rbx_stage_build")).toBe(true);
    expect(notifications).toBeGreaterThan(0);
    // Audit every advertised input against the SDK's callable schema, without
    // executing any additional tools (enabling alone must not mutate Studio).
    const discovered: any[] = [];
    let offset: number | null = 0;
    while (offset !== null) {
      const page = parsed(await call(agent, "rbx_list_tools", { schemas: true, offset, limit: 100 }));
      discovered.push(...page.tools);
      offset = page.nextOffset;
      expect(discovered.length).toBeLessThanOrEqual(page.total);
    }
    expect(new Set(discovered.map(tool => tool.name)).size).toBe(discovered.length);
    for (let start = 0; start < discovered.length; start += 50) {
      expect(parsed(await call(agent, "rbx_enable_tools", { names: discovered.slice(start, start + 50).map(tool => tool.name) })).unknown).toEqual([]);
    }
    const callable = (await agent.listTools()).tools;
    expect(callable.length).toBe(discovered.length);
    for (const tool of discovered) {
      expect(callable.find(entry => entry.name === tool.name)?.inputSchema, tool.name).toEqual(tool.inputSchema);
    }
  } finally {
    for (const client of clients.reverse()) await client.close();
    expect(path.dirname(dir)).toBe(tmpdir());
    expect(path.basename(dir)).toMatch(/^buildkit-invocation-/);
    await rm(dir, { recursive: true, force: true });
  }
}, 60_000);
