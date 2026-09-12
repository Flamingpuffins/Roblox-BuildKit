import { readFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { RequestOptions } from "@modelcontextprotocol/sdk/shared/protocol.js";

const MAX_STEPS = 128;
const MAX_ACTIONS = 64;
const MAX_STEP_MS = 5 * 60_000;
const REMOTE_SETTLE_GRACE_MS = 250;
const REQUIRED_TOOLS = ["user_keyboard_input", "user_mouse_input", "execute_luau"] as const;

export type StudioToolClient = {
  callTool(name: string, args: Record<string, unknown>, options?: RequestOptions): Promise<unknown>;
  listTools?(): Promise<{ tools: Array<{ name: string }> }>;
  close?(): Promise<void>;
};

export type PlaytestStep = {
  id: string;
  label?: string;
  keyboard?: Record<string, unknown>[];
  mouse?: Record<string, unknown>[];
  assertLuau?: { code: string; datamodel_type: "Client" | "Server" };
  assert?: (outputs: unknown[]) => boolean | string | Promise<boolean | string>;
  timeoutMs?: number;
};

export type StepReport = {
  id: string;
  label?: string;
  status: "passed" | "failed" | "cancelled";
  durationMs: number;
  outputs: unknown[];
  error?: string;
  inputUncertain?: boolean;
};

export type PlaytestReport = {
  status: "passed" | "failed" | "cancelled";
  steps: StepReport[];
  durationMs: number;
  error?: string;
  uncertainInput?: boolean;
};

export type StudioMcpConfig = {
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  cwd?: string;
  url?: string;
};

export type PlaytestOptions = { studioId?: string; signal?: AbortSignal; defaultTimeoutMs?: number };

function errorText(error: unknown) { return error instanceof Error ? error.message : String(error); }
function now() { return performance.now(); }
function abortError(signal?: AbortSignal) { return signal?.reason instanceof Error ? signal.reason : new Error("playtest cancelled"); }
function withTimeout<T>(promise: Promise<T>, ms: number, signal?: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    let done = false;
    const finishResolve = (value: T) => { if (done) return; done = true; clearTimeout(timer); signal?.removeEventListener("abort", onAbort); resolve(value); };
    const finishReject = (value: unknown) => { if (done) return; done = true; clearTimeout(timer); signal?.removeEventListener("abort", onAbort); reject(value); };
    const onAbort = () => finishReject(abortError(signal));
    const timer = setTimeout(() => finishReject(new Error(`step timed out after ${ms}ms`)), ms);
    if (signal?.aborted) return onAbort();
    signal?.addEventListener("abort", onAbort, { once: true });
    promise.then(finishResolve, (error) => finishReject(error instanceof Error ? error : new Error(String(error))));
  });
}

function validateSteps(steps: PlaytestStep[]) {
  if (!Array.isArray(steps) || steps.length === 0 || steps.length > MAX_STEPS) throw new Error(`steps must contain 1-${MAX_STEPS} entries`);
  for (const [index, step] of steps.entries()) {
    if (!step || typeof step.id !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,95}$/.test(step.id)) throw new Error(`step ${index + 1} has an invalid id`);
    for (const [kind, actions] of [["keyboard", step.keyboard], ["mouse", step.mouse]] as const) {
      if (actions !== undefined && (!Array.isArray(actions) || actions.length > MAX_ACTIONS || actions.some((a) => !a || typeof a !== "object" || Array.isArray(a)))) throw new Error(`${kind} actions for ${step.id} must be bounded records`);
      for (const action of actions ?? []) {
        const verb = String(action.action ?? "");
        if (kind === "keyboard" && !["keyDown", "keyUp", "keyPress", "textInput", "wait"].includes(verb)) throw new Error(`unsupported keyboard action for ${step.id}: ${verb}`);
        if (kind === "mouse" && !["moveTo", "mouseButtonDown", "mouseButtonUp", "mouseButtonClick", "scrollUp", "scrollDown", "wait"].includes(verb)) throw new Error(`unsupported mouse action for ${step.id}: ${verb}`);
        if (["keyDown", "keyUp", "keyPress"].includes(verb) && typeof action.key_code !== "string") throw new Error(`${verb} requires key_code for ${step.id}`);
        if (["mouseButtonDown", "mouseButtonUp", "mouseButtonClick"].includes(verb) && !["left", "right"].includes(String(action.mouse_button))) throw new Error(`${verb} requires mouse_button for ${step.id}`);
      }
    }
    if (!step.keyboard?.length && !step.mouse?.length && !step.assertLuau && !step.assert) throw new Error(`step ${step.id} has no input or assertion`);
    if (step.assertLuau && (typeof step.assertLuau.code !== "string" || !step.assertLuau.code.trim())) throw new Error(`step ${step.id} has empty Luau assertion`);
    if (step.timeoutMs !== undefined && (!Number.isInteger(step.timeoutMs) || step.timeoutMs < 1 || step.timeoutMs > MAX_STEP_MS)) throw new Error(`step ${step.id} timeout is out of range`);
  }
}

function releaseAction(action: Record<string, unknown>, kind: "keyboard" | "mouse") {
  const verb = String(action.action ?? "");
  if (kind === "keyboard" && verb === "keyDown") return { action: "keyUp", key_code: action.key_code, ...(action.instance_path ? { instance_path: action.instance_path } : {}) };
  if (kind === "mouse" && verb === "mouseButtonDown") return { action: "mouseButtonUp", mouse_button: action.mouse_button };
  return null;
}
async function callChecked(client: StudioToolClient, name: string, args: Record<string, unknown>, signal?: AbortSignal) {
  const output = await client.callTool(name, args, signal ? { signal } : undefined);
  if (output && typeof output === "object" && (output as { isError?: boolean }).isError === true) throw new Error(JSON.stringify(output));
  return output;
}
async function callWithDeadline(client: StudioToolClient, name: string, args: Record<string, unknown>, ms: number, outerSignal?: AbortSignal) {
  const controller = new AbortController();
  if (outerSignal?.aborted) throw abortError(outerSignal);
  const forwardAbort = () => controller.abort(outerSignal?.reason instanceof Error ? outerSignal.reason : new Error("playtest cancelled"));
  if (outerSignal?.aborted) forwardAbort(); else outerSignal?.addEventListener("abort", forwardAbort, { once: true });
  const timer = setTimeout(() => controller.abort(new Error(`tool call timed out after ${ms}ms`)), ms);
  const remote = callChecked(client, name, args, controller.signal);
  try { return await withTimeout(remote, ms, outerSignal); }
  catch (error) {
    controller.abort(error instanceof Error ? error : new Error(String(error)));
    // Give the SDK a bounded chance to report cancellation before cleanup is
    // sent. The remote action may still have happened; callers receive that
    // uncertainty explicitly in the playtest report.
    await Promise.race([remote.then(() => undefined, () => undefined), new Promise<void>((resolve) => setTimeout(resolve, REMOTE_SETTLE_GRACE_MS))]);
    throw error;
  }
  finally { clearTimeout(timer); outerSignal?.removeEventListener("abort", forwardAbort); controller.abort(); }
}

export async function runPlaytest(client: StudioToolClient, steps: PlaytestStep[], options: PlaytestOptions = {}): Promise<PlaytestReport> {
  validateSteps(steps);
  if (!options.studioId) throw new Error("playtest requires studioId for official Studio MCP tools");
  const started = now();
  const reports: StepReport[] = [];
  const timeout = Math.min(MAX_STEP_MS, Math.max(1, Math.floor(options.defaultTimeoutMs ?? 30_000)));
  if (options.signal?.aborted) return { status: "cancelled", steps: [], durationMs: now() - started, error: abortError(options.signal).message };
  for (const step of steps) {
    const stepStarted = now();
    const outputs: unknown[] = [];
    const heldKeyboard: Record<string, unknown>[] = [];
    const heldMouse: Record<string, unknown>[] = [];
    let inputUncertain = false;
    const budget = step.timeoutMs ?? timeout;
    const deadline = stepStarted + budget;
    const remaining = () => Math.max(1, Math.floor(deadline - now()));
    const dispatch = async (name: "user_keyboard_input" | "user_mouse_input", actions: Record<string, unknown>[] | undefined, kind: "keyboard" | "mouse") => {
      for (const action of actions ?? []) {
        const release = releaseAction(action, kind);
        const held = kind === "keyboard" ? heldKeyboard : heldMouse;
        if (release) held.unshift(release);
        try {
          const output = await callWithDeadline(client, name, { actions: [action], studio_id: options.studioId, datamodel_type: "Client" }, remaining(), options.signal);
          outputs.push(output);
        } catch (error) {
          if (release) inputUncertain = true;
          throw error;
        }
        if (action.action === (kind === "keyboard" ? "keyUp" : "mouseButtonUp")) {
          const index = held.findIndex((item) => item.key_code === action.key_code && item.mouse_button === action.mouse_button && item.instance_path === action.instance_path);
          if (index >= 0) held.splice(index, 1);
        }
      }
    };
    let status: StepReport["status"] = "passed";
    let error: string | undefined;
    try {
      await dispatch("user_keyboard_input", step.keyboard, "keyboard");
      await dispatch("user_mouse_input", step.mouse, "mouse");
      if (step.assertLuau) outputs.push(await callWithDeadline(client, "execute_luau", { ...step.assertLuau, studio_id: options.studioId }, remaining(), options.signal));
      if (step.assert) {
        const result = await withTimeout(Promise.resolve().then(() => step.assert!(outputs)), remaining(), options.signal);
        if (result !== true && result !== undefined) throw new Error(typeof result === "string" ? result : "state assertion failed");
      }
    } catch (caught) {
      status = options.signal?.aborted ? "cancelled" : "failed";
      error = errorText(caught);
    } finally {
      // Release only keys/buttons this step explicitly held. Cleanup is best effort but never omitted.
      try { if (heldKeyboard.length) await callWithDeadline(client, "user_keyboard_input", { actions: heldKeyboard, studio_id: options.studioId, datamodel_type: "Client" }, 2_000); } catch (caught) { error = `${error ? `${error}; ` : ""}input cleanup: ${errorText(caught)}`; status = "failed"; }
      try { if (heldMouse.length) await callWithDeadline(client, "user_mouse_input", { actions: heldMouse, studio_id: options.studioId, datamodel_type: "Client" }, 2_000); } catch (caught) { error = `${error ? `${error}; ` : ""}mouse cleanup: ${errorText(caught)}`; status = "failed"; }
    }
    const uncertainty = inputUncertain ? "input state uncertain: a key/button-down may have reached Studio before cancellation; best-effort release was attempted" : undefined;
    reports.push({ id: step.id, label: step.label, status, durationMs: now() - stepStarted, outputs, ...(error ? { error: `${error}${uncertainty ? `; ${uncertainty}` : ""}` } : uncertainty ? { error: uncertainty } : {}), ...(inputUncertain ? { inputUncertain: true } : {}) });
    if (status !== "passed") return { status, steps: reports, durationMs: now() - started, error: error ? `${error}${uncertainty ? `; ${uncertainty}` : ""}` : uncertainty, ...(inputUncertain ? { uncertainInput: true } : {}) };
  }
  return { status: "passed", steps: reports, durationMs: now() - started };
}

export async function loadStudioMcpConfig(configPath = process.env.STUDIO_MCP_CONFIG): Promise<StudioMcpConfig> {
  const paths = configPath ? [configPath] : [path.join(os.homedir(), "AppData", "Roaming", "Claude", "claude_desktop_config.json"), path.join(os.homedir(), "AppData", "Roaming", "Cursor", "User", "mcp.json")];
  for (const candidate of paths) {
    try {
      const root = JSON.parse(await readFile(candidate, "utf8"));
      const config = root?.mcpServers?.Roblox_Studio;
      if (config && typeof config === "object") return config as StudioMcpConfig;
    } catch { /* try the next documented client config */ }
  }
  throw new Error("Roblox Studio MCP config not found; set STUDIO_MCP_CONFIG");
}

export async function connectStudioMcp(config?: StudioMcpConfig): Promise<StudioToolClient> {
  config ??= await loadStudioMcpConfig();
  if (config.url) {
    const client = new Client({ name: "roblox-buildkit-playtest", version: "0.1.0" });
    await client.connect(new StreamableHTTPClientTransport(new URL(config.url)));
    return checkedClient(client);
  }
  if (!config.command) throw new Error("Roblox Studio MCP config needs command or url");
  const client = new Client({ name: "roblox-buildkit-playtest", version: "0.1.0" });
  const env = { ...process.env, ...(config.env ?? {}) } as Record<string, string>;
  const args = (config.args ?? []).map((arg) => arg.replace(/%([^%]+)%/g, (_, key) => process.env[key] ?? `%${key}%`));
  await client.connect(new StdioClientTransport({ command: config.command, args, env, cwd: config.cwd }));
  return checkedClient(client);
}

function checkedClient(client: Client): StudioToolClient {
  return {
    async listTools() { return await client.listTools() as { tools: Array<{ name: string }> }; },
    async callTool(name, args, options) {
      const tools = await client.listTools();
      if (!tools.tools.some((tool) => tool.name === name)) throw new Error(`Studio MCP tool unavailable: ${name}`);
      return client.callTool({ name, arguments: args }, undefined, options);
    },
    async close() { await client.close(); },
  };
}

export async function assertStudioInputTools(client: StudioToolClient) {
  const tools = await client.listTools?.();
  if (!tools) return;
  const names = new Set(tools.tools.map((tool) => tool.name));
  const missing = REQUIRED_TOOLS.filter((name) => !names.has(name));
  if (missing.length) throw new Error(`Studio MCP input/assertion tools unavailable: ${missing.join(", ")}`);
}
