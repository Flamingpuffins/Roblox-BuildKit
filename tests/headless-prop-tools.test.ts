import { mkdtemp } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { ZodType } from "zod";
import { Bridge } from "../src/bridge.js";

type Registration = { inputSchema?: Record<string, ZodType>; handler?: (args: any) => Promise<any> };

describe("headless prop MCP tool contracts", () => {
  it("registers session-scoped stage and library schemas without changing rbx_batch", async () => {
    const registrations = new Map<string, Registration>();
    vi.stubEnv("BUILDKIT_LIBRARY_DIR", await mkdtemp(path.join(os.tmpdir(), "buildkit-mcp-library-")));
    vi.doMock("@modelcontextprotocol/sdk/server/mcp.js", () => ({
      McpServer: class {
        registerTool(name: string, config: Registration, handler: Registration["handler"]) {
          registrations.set(name, { ...config, handler });
        }
      },
    }));

    await import("../src/index.js");

    const stageSchemas = {
      rbx_stage_build: ["session", "ops"],
      rbx_stage_clear: ["session"],
      rbx_stage_commit: ["session", "mode", "buildId", "rootName", "action", "expectedExisting", "instanceEpoch", "expectedRevision", "reviewToken", "detail"],
      rbx_stage_status: ["session", "detail"],
      rbx_stage_render: ["session", "angles", "width", "height", "opIndex"],
      rbx_stage_inspect: ["session", "instanceEpoch", "sinceRevision", "offset", "limit", "details", "render"],
      rbx_stage_patch: ["session", "instanceEpoch", "expectedRevision", "patches", "details"],
      rbx_stage_connect: ["session", "action", "intent", "source", "target", "expectedRevision", "tolerance"],
    } as const;
    for (const [name, keys] of Object.entries(stageSchemas)) {
      const schema = registrations.get(name)?.inputSchema;
      expect(schema, `${name} is registered`).toBeDefined();
      expect(Object.keys(schema ?? {})).toEqual(keys);
      expect(schema?.session.safeParse(undefined).success).toBe(true);
      expect(schema?.session.safeParse("prop-agent-1").success).toBe(true);
      expect(schema?.session.safeParse(1).success).toBe(false);
    }
    expect(stageSchemas.rbx_stage_commit).toContain("mode");
    expect(stageSchemas.rbx_stage_commit).toContain("buildId");
    const commitSchema = registrations.get("rbx_stage_commit")?.inputSchema;
    expect(commitSchema?.mode.safeParse("append").success).toBe(true);
    expect(commitSchema?.mode.safeParse("replace").success).toBe(false);
    expect(commitSchema?.buildId.safeParse("prop-agent-build").success).toBe(true);
    expect(commitSchema?.buildId.safeParse(1).success).toBe(false);

    const batch = registrations.get("rbx_batch")?.inputSchema;
    expect(Object.keys(batch ?? {})).toEqual(["ops"]);
    expect(batch).not.toHaveProperty("session");

    const save = registrations.get("rbx_library_save")?.inputSchema;
    expect(Object.keys(save ?? {})).toEqual(["name", "overwriteFile", "ops", "sockets", "category", "detail"]);
    expect(save?.name.safeParse("").success).toBe(false);
    expect(save?.name.safeParse("Oak Tree").success).toBe(true);
    expect(save?.category.safeParse(undefined).success).toBe(true);

    const saved = await registrations.get("rbx_library_save")!.handler!({
      name: "AI Crate",
      ops: [{ action: "build", args: { kind: "prop", center: [5, 0, 7], parts: [{ pos: [0, 0, 0], size: [2, 2, 4], color: [20, 40, 60] }] } }],
    });
    const entry = JSON.parse(saved.content[0].text);
    expect(entry.origin).toBe("ai");
    expect(entry).toMatchObject({opCount:1,partCount:1,hasPreview:true});
    expect(entry).not.toHaveProperty('ops');
    expect(entry).not.toHaveProperty('preview');
    const detailed = JSON.parse((await registrations.get('rbx_library_list')!.handler!({file:entry.file,detail:true})).content[0].text).entries[0];
    expect(JSON.parse(detailed.preview)).toMatchObject({
      minX: 4, maxX: 6, minZ: 5, maxZ: 9,
      parts: [{ x: 5, z: 7, w: 2, h: 4, color: [20, 40, 60] }],
    });

    const list = registrations.get("rbx_library_list")?.inputSchema;
    expect(Object.keys(list ?? {})).toEqual(["origin", "kind", "category", "file", "detail"]);
    const compact = JSON.parse((await registrations.get('rbx_library_list')!.handler!({file:entry.file})).content[0].text).entries[0];
    expect(compact).toEqual(entry);
    expect(JSON.stringify(compact).length).toBeLessThan(JSON.stringify(detailed).length);
    const command = vi.spyOn(Bridge.prototype,'sendCommand').mockResolvedValue({count:1,results:[{model:'AI Crate',parts:1,qa:{counts:{fitGaps:1},coverage:{status:'partial'},warnings:['check gap'],issues:[{gap:.25}]}}]});
    const target = vi.spyOn(Bridge.prototype, 'resolveEditTarget').mockResolvedValue({ sessionId: 'test-studio', place: 'Test' });
    try {
      await registrations.get('rbx_stage_build')!.handler!({session:'compact-commit',ops:detailed.ops});
      const status = JSON.parse((await registrations.get('rbx_stage_status')!.handler!({session:'compact-commit'})).content[0].text);
      const commit = async (mode: string, detail = false) => {
        const args = { session:'compact-commit', mode, buildId:'compact-commit', rootName:'Crate', expectedExisting: mode === 'update-existing', instanceEpoch: status.instance, expectedRevision: status.revision };
        command.mockResolvedValueOnce({targetToken:'native-review',root:{name:'Crate'}});
        const review = JSON.parse((await registrations.get('rbx_stage_commit')!.handler!({...args,action:'preview'})).content[0].text);
        return JSON.parse((await registrations.get('rbx_stage_commit')!.handler!({...args,reviewToken:review.reviewToken,detail})).content[0].text);
      };
      const committed=await commit('append');
      expect(command).toHaveBeenCalledWith('stage_commit',expect.objectContaining({mode:'append',buildId:'compact-commit'}),120_000,'edit','test-studio');
      expect(committed.recent).not.toHaveProperty('ops');
      expect(committed.result.results[0].qa).toEqual({counts:{fitGaps:1},coverage:{status:'partial'},warnings:['check gap']});
      const full=await commit('update-existing',true);
      expect(full.recent.ops).toHaveLength(1);
      expect(full.result.results[0].qa.issues).toEqual([{gap:.25}]);
    } finally {command.mockRestore();target.mockRestore();}
    expect(list?.origin.safeParse("user").success).toBe(true);
    expect(list?.origin.safeParse("ai").success).toBe(true);
    expect(list?.origin.safeParse("other").success).toBe(false);
    expect(list?.kind.safeParse("saved").success).toBe(true);
    expect(list?.kind.safeParse("recent").success).toBe(true);
    expect(list?.kind.safeParse("temporary").success).toBe(false);
    expect(list?.category.safeParse(undefined).success).toBe(true);

    const categoryCreate = registrations.get("rbx_library_category_create")?.inputSchema;
    expect(Object.keys(categoryCreate ?? {})).toEqual(["name"]);
    expect(categoryCreate?.name.safeParse("").success).toBe(false);
    expect(categoryCreate?.name.safeParse("Trees").success).toBe(true);

    const status = registrations.get("rbx_stage_status")!.handler!;
    for (let index = 0; index < 7; index += 1) {
      const result = await status({ session: `sequential-${index}` });
      expect(result.isError).not.toBe(true);
    }
  });
});
