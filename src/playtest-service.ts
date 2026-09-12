import { assertStudioInputTools, connectStudioMcp, runPlaytest, type PlaytestStep, type StudioToolClient } from "./playtest-harness.js";

const MAX_STEPS = 128;
const MAX_ACTIONS = 64;
const MAX_STEP_MS = 5 * 60_000;
const MAX_RUN_MS = 10 * 60_000;
const MAX_CODE_BYTES = 128 * 1024;
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,95}$/;
const KEYBOARD_ACTIONS = new Set(["keyDown", "keyUp", "keyPress", "textInput", "wait"]);
const MOUSE_ACTIONS = new Set(["moveTo", "mouseButtonDown", "mouseButtonUp", "mouseButtonClick", "scrollUp", "scrollDown", "wait"]);
const KEY_FIELDS = new Set(["action", "instance_path", "key_code", "text_inputs", "wait_time_ms"]);
const MOUSE_FIELDS = new Set(["action", "instance_path", "mouse_button", "wait_time_ms", "x", "y"]);
const STEP_FIELDS = new Set(["id", "label", "keyboard", "mouse", "assertLuau", "timeoutMs"]);
const LUA_FIELDS = new Set(["code", "datamodel_type"]);

export type PlaytestRequest = {
  studioId: string;
  steps: unknown[];
  defaultTimeoutMs?: number;
  maxDurationMs?: number;
};

export type PlaytestServiceOptions = {
  signal?: AbortSignal;
  connect?: typeof connectStudioMcp;
};

function record(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`${label} must be an object`);
  return value as Record<string, unknown>;
}
function exact(value: Record<string, unknown>, allowed: Set<string>, label: string) {
  for (const key of Object.keys(value)) if (!allowed.has(key)) throw new Error(`${label} has unknown field: ${key}`);
}
function boundedString(value: unknown, label: string, max: number, nonEmpty = true): string {
  if (typeof value !== "string" || (nonEmpty && !value.trim()) || value.length > max) throw new Error(`${label} must be a${nonEmpty ? " non-empty" : ""} string of at most ${max} characters`);
  return value;
}
function finite(value: unknown, label: string): number {
  if (typeof value !== "number" || !Number.isFinite(value)) throw new Error(`${label} must be finite`);
  return value;
}
function integerRange(value: unknown, label: string, min: number, max: number): number {
  if (!Number.isInteger(value) || (value as number) < min || (value as number) > max) throw new Error(`${label} must be an integer from ${min} to ${max}`);
  return value as number;
}
function optionalWait(action: Record<string, unknown>, label: string) {
  if (action.wait_time_ms !== undefined) integerRange(action.wait_time_ms, `${label}.wait_time_ms`, 0, 10_000);
}
function validateAction(value: unknown, kind: "keyboard" | "mouse", label: string): Record<string, unknown> {
  const action = record(value, label);
  exact(action, kind === "keyboard" ? KEY_FIELDS : MOUSE_FIELDS, label);
  const verb = boundedString(action.action, `${label}.action`, 32);
  if (!(kind === "keyboard" ? KEYBOARD_ACTIONS : MOUSE_ACTIONS).has(verb)) throw new Error(`${label}.action is not supported: ${verb}`);
  optionalWait(action, label);
  if (action.instance_path !== undefined) boundedString(action.instance_path, `${label}.instance_path`, 512);
  if (kind === "keyboard") {
    if (["keyDown", "keyUp", "keyPress"].includes(verb)) boundedString(action.key_code, `${label}.key_code`, 64);
    if (verb === "textInput") boundedString(action.text_inputs, `${label}.text_inputs`, 4096);
  } else {
    if (["mouseButtonDown", "mouseButtonUp", "mouseButtonClick"].includes(verb) && action.mouse_button !== "left" && action.mouse_button !== "right") throw new Error(`${label}.mouse_button must be left or right`);
    if (["moveTo"].includes(verb)) { finite(action.x, `${label}.x`); finite(action.y, `${label}.y`); }
    if (action.x !== undefined) finite(action.x, `${label}.x`);
    if (action.y !== undefined) finite(action.y, `${label}.y`);
  }
  return action;
}
function assertionCode(code: string) {
  // execute_luau returning false is an assertion failure, not a successful tool call.
  return `local __buildkit_assert_result = (function()\n${code}\nend)()\nif __buildkit_assert_result == false then error("playtest assertion returned false") end\nreturn __buildkit_assert_result`;
}
function validateSteps(value: unknown): PlaytestStep[] {
  if (!Array.isArray(value) || value.length < 1 || value.length > MAX_STEPS) throw new Error(`steps must contain 1-${MAX_STEPS} entries`);
  return value.map((raw, index) => {
    const source = record(raw, `steps[${index}]`); exact(source, STEP_FIELDS, `steps[${index}]`);
    const id = boundedString(source.id, `steps[${index}].id`, 96); if (!ID_RE.test(id)) throw new Error(`steps[${index}].id is invalid`);
    const keyboard = source.keyboard === undefined ? undefined : (Array.isArray(source.keyboard) ? source.keyboard.map((item, actionIndex) => validateAction(item, "keyboard", `steps[${index}].keyboard[${actionIndex}]`)) : (() => { throw new Error(`steps[${index}].keyboard must be an array`); })());
    const mouse = source.mouse === undefined ? undefined : (Array.isArray(source.mouse) ? source.mouse.map((item, actionIndex) => validateAction(item, "mouse", `steps[${index}].mouse[${actionIndex}]`)) : (() => { throw new Error(`steps[${index}].mouse must be an array`); })());
    if ((keyboard?.length ?? 0) > MAX_ACTIONS || (mouse?.length ?? 0) > MAX_ACTIONS) throw new Error(`steps[${index}] exceeds ${MAX_ACTIONS} actions per input kind`);
    const assertion = source.assertLuau === undefined ? undefined : record(source.assertLuau, `steps[${index}].assertLuau`);
    let assertLuau: PlaytestStep["assertLuau"];
    if (assertion) {
      exact(assertion, LUA_FIELDS, `steps[${index}].assertLuau`);
      const code = boundedString(assertion.code, `steps[${index}].assertLuau.code`, MAX_CODE_BYTES);
      if (assertion.datamodel_type !== "Client" && assertion.datamodel_type !== "Server") throw new Error(`steps[${index}].assertLuau.datamodel_type must be Client or Server`);
      assertLuau = { code: assertionCode(code), datamodel_type: assertion.datamodel_type };
    }
    if (!keyboard?.length && !mouse?.length && !assertLuau) throw new Error(`steps[${index}] has no input or assertion`);
    const timeoutMs = source.timeoutMs === undefined ? undefined : integerRange(source.timeoutMs, `steps[${index}].timeoutMs`, 1, MAX_STEP_MS);
    return { id, ...(source.label === undefined ? {} : { label: boundedString(source.label, `steps[${index}].label`, 200, false) }), ...(keyboard ? { keyboard } : {}), ...(mouse ? { mouse } : {}), ...(assertLuau ? { assertLuau } : {}), ...(timeoutMs === undefined ? {} : { timeoutMs }) };
  });
}
function abortError(signal: AbortSignal) { return signal.reason instanceof Error ? signal.reason : new Error("playtest cancelled"); }
function awaitAbortable<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(abortError(signal));
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(abortError(signal));
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then((value) => { signal.removeEventListener("abort", onAbort); resolve(value); }, (error) => { signal.removeEventListener("abort", onAbort); reject(error); });
  });
}
async function closeBounded(client: StudioToolClient | undefined, timeoutMs = 2_000) {
  if (!client?.close) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([
    Promise.resolve().then(() => client.close!()).catch(() => undefined),
    new Promise<void>((resolve) => { timer = setTimeout(resolve, timeoutMs); }),
  ]);
  if (timer) clearTimeout(timer);
}
function combinedSignal(external: AbortSignal | undefined, maxDurationMs: number) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error(`playtest exceeded max duration of ${maxDurationMs}ms`)), maxDurationMs);
  const abort = () => controller.abort(abortError(external!));
  if (external?.aborted) abort(); else external?.addEventListener("abort", abort, { once: true });
  return { signal: controller.signal, dispose: () => { clearTimeout(timer); external?.removeEventListener("abort", abort); } };
}

export async function handlePlaytestRequest(args: unknown, options: PlaytestServiceOptions = {}) {
  const request = record(args, "playtest request");
  exact(request, new Set(["studioId", "steps", "defaultTimeoutMs", "maxDurationMs"]), "playtest request");
  const studioId = boundedString(request.studioId, "studioId", 256);
  const steps = validateSteps(request.steps);
  const defaultTimeoutMs = request.defaultTimeoutMs === undefined ? 30_000 : integerRange(request.defaultTimeoutMs, "defaultTimeoutMs", 1, MAX_STEP_MS);
  const maxDurationMs = request.maxDurationMs === undefined ? MAX_RUN_MS : integerRange(request.maxDurationMs, "maxDurationMs", 1, MAX_RUN_MS);
  const connect = options.connect ?? connectStudioMcp;
  const run = combinedSignal(options.signal, maxDurationMs);
  let client: StudioToolClient | undefined;
  try {
    if (run.signal.aborted) return { status: "cancelled", steps: [], durationMs: 0, error: abortError(run.signal).message };
    const connection = connect();
    // If cancellation wins the race, a stdio/HTTP connect can still resolve later.
    // Attach cleanup to that late result so it cannot leak a Studio transport.
    void connection.then((lateClient) => { if (run.signal.aborted) void closeBounded(lateClient); }, () => undefined);
    client = await awaitAbortable(connection, run.signal);
    await awaitAbortable(assertStudioInputTools(client), run.signal);
    return await runPlaytest(client, steps, { studioId, defaultTimeoutMs, signal: run.signal });
  } finally {
    run.dispose();
    await closeBounded(client);
  }
}
