import { describe, expect, it } from "vitest";
import { runPlaytest, type StudioToolClient } from "../src/playtest-harness.js";

function fakeClient(calls: Array<[string, Record<string, unknown>]>): StudioToolClient {
  return { callTool: async (name, args) => { calls.push([name, args]); return { ok: true, name }; } };
}

describe("playtest harness", () => {
  it("uses the official input and Luau tools and records outputs", async () => {
    const calls: Array<[string, Record<string, unknown>]> = [];
    const report = await runPlaytest(fakeClient(calls), [{ id: "move", keyboard: [{ action: "keyPress", key_code: "W" }], assertLuau: { code: "return true", datamodel_type: "Client" }, assert: (outputs) => outputs.length === 2 }], { studioId: "studio-1" });
    expect(report.status).toBe("passed");
    expect(calls.map(([name]) => name)).toEqual(["user_keyboard_input", "execute_luau"]);
    expect(calls[0][1]).toMatchObject({ studio_id: "studio-1", datamodel_type: "Client", actions: [{ action: "keyPress", key_code: "W" }] });
    expect(report.steps[0].durationMs).toBeGreaterThanOrEqual(0);
  });

  it("fails on a real assertion and releases only acknowledged held keys after cancellation", async () => {
    const calls: Array<[string, Record<string, unknown>]> = [];
    const client: StudioToolClient = { callTool: async (name, args) => {
      calls.push([name, args]);
      const actions = args.actions as Array<Record<string, unknown>>;
      if (name === "user_keyboard_input" && actions?.[0]?.action === "keyDown") return { ok: true };
      return { ok: true };
    } };
    const controller = new AbortController();
    const pending = runPlaytest(client, [{ id: "hold", keyboard: [{ action: "keyDown", key_code: "W" }], assert: () => new Promise<boolean>(() => {}) }], { studioId: "studio-1", signal: controller.signal });
    setTimeout(() => controller.abort(), 5);
    const cancelled = await pending;
    expect(cancelled.status).toBe("cancelled");
    expect(calls.at(-1)).toEqual(["user_keyboard_input", { actions: [{ action: "keyUp", key_code: "W" }], studio_id: "studio-1", datamodel_type: "Client" }]);

    const failed = await runPlaytest(fakeClient([]), [{ id: "bad", assert: () => "expected state was absent" }], { studioId: "studio-1" });
    expect(failed.status).toBe("failed");
    expect(failed.steps[0].error).toContain("expected state");
  });

  it("passes SDK cancellation and applies one deadline across input and assertion", async () => {
    const signals: AbortSignal[] = [];
    const client: StudioToolClient = { callTool: async (name, args, options) => {
      if (options?.signal) signals.push(options.signal);
      return { ok: true, name, args };
    } };
    const report = await runPlaytest(client, [{ id: "budget", keyboard: [{ action: "keyPress", key_code: "A" }], assert: () => new Promise<boolean>(() => {}) }], { studioId: "studio-1", defaultTimeoutMs: 10 });
    expect(report.status).toBe("failed");
    expect(signals.length).toBe(1);
    expect(signals[0].aborted).toBe(true);
  });

  it("attempts release when a remote keyDown was recorded but its response rejects", async () => {
    const calls: string[] = [];
    const client: StudioToolClient = { callTool: async (name, args, options) => {
      const action = (args.actions as Array<Record<string, unknown>> | undefined)?.[0]?.action;
      calls.push(`${name}:${String(action)}`);
      if (action === "keyDown") return new Promise((_, reject) => setTimeout(() => reject(new Error("request cancelled")), 20));
      return { ok: true, signal: options?.signal?.aborted === false };
    } };
    const report = await runPlaytest(client, [{ id: "uncertain", keyboard: [{ action: "keyDown", key_code: "W" }] }], { studioId: "studio-1", defaultTimeoutMs: 5 });
    expect(calls).toEqual(["user_keyboard_input:keyDown", "user_keyboard_input:keyUp"]);
    expect(report.status).toBe("failed");
    expect(report.uncertainInput).toBe(true);
    expect(report.steps[0].error).toContain("may have reached Studio");
  });

  it("does not dispatch after the outer signal is already aborted", async () => {
    const controller = new AbortController(); controller.abort(new Error("already cancelled"));
    const calls: string[] = [];
    const client: StudioToolClient = { callTool: async (name) => { calls.push(name); return { ok: true }; } };
    const report = await runPlaytest(client, [{ id: "none", keyboard: [{ action: "keyPress", key_code: "A" }] }], { studioId: "studio-1", signal: controller.signal });
    expect(calls).toEqual([]);
    expect(report.status).toBe("cancelled");
  });

  it("emits the official mouse contract and rejects missing studio identity", async () => {
    const calls: Array<[string, Record<string, unknown>]> = [];
    await runPlaytest(fakeClient(calls), [{ id: "click", mouse: [{ action: "moveTo", x: 10, y: 20 }, { action: "mouseButtonClick", mouse_button: "left" }] }], { studioId: "studio-2" });
    expect(calls.map(([name]) => name)).toEqual(["user_mouse_input", "user_mouse_input"]);
    expect(calls[0][1]).toEqual({ actions: [{ action: "moveTo", x: 10, y: 20 }], studio_id: "studio-2", datamodel_type: "Client" });
    await expect(runPlaytest(fakeClient([]), [{ id: "bad", assert: () => true }])).rejects.toThrow("studioId");
    await expect(runPlaytest(fakeClient([]), [{ id: "bad", keyboard: [{ action: "key_down", key: "W" }] }], { studioId: "studio-2" })).rejects.toThrow("unsupported keyboard action");
  });
});
