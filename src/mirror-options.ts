import { MAX_SYNC_PARTS, normalizeSyncScope, type SyncScope } from "./sync-scope.js";

export type MirrorOptions = {
  ok: true;
  maxParts: number;
  minParts: 1;
  maxPartsLimit: number;
  enabled: boolean;
  intervalMs: number;
  scope: SyncScope;
  diagnostics?: Record<string, unknown>;
};

type MirrorBridge = { sendCommand(action: string, args: unknown, timeoutMs: number): Promise<any> };

export function parseMirrorMaxParts(value: unknown) {
  if (!Number.isInteger(value) || (value as number) < 1 || (value as number) > MAX_SYNC_PARTS) {
    throw new Error(`maxParts must be an integer from 1 to ${MAX_SYNC_PARTS}`);
  }
  return value as number;
}

export function parseMirrorIntervalMs(value: unknown) {
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n)) throw new Error("intervalMs must be a number from 100 to 60000");
  return Math.min(60000, Math.max(100, Math.floor(n)));
}

// Website-owned live-sync controls (the Studio Settings panel is gone): forwards
// enabled/interval to the plugin's live_sync command. maxParts keeps its old path,
// which also refreshes the renderer snapshot.
export async function configureMirrorSync(
  bridge: MirrorBridge,
  input: { enabled?: unknown; intervalMs?: unknown; maxParts?: unknown },
  writeMirror: (dump: unknown, notify: boolean) => Promise<unknown>,
) {
  const payload: Record<string, unknown> = {};
  if (input.enabled !== undefined) {
    if (typeof input.enabled !== "boolean") throw new Error("enabled must be boolean");
    payload.enabled = input.enabled;
  }
  if (input.intervalMs !== undefined) payload.intervalMs = parseMirrorIntervalMs(input.intervalMs);
  let status: any = null;
  if (Object.keys(payload).length) status = await bridge.sendCommand("live_sync", payload, 30_000);
  if (input.maxParts !== undefined) {
    return configureMirrorMaxParts(bridge, parseMirrorMaxParts(input.maxParts), writeMirror);
  }
  if (!status) status = await bridge.sendCommand("live_sync", { readOnly: true }, 30_000);
  return mirrorOptions(status);
}

export function mirrorOptions(status: any): MirrorOptions {
  if (!status || typeof status !== "object" || !Number.isInteger(status.maxParts) || status.maxParts < 1 || status.maxParts > MAX_SYNC_PARTS || typeof status.enabled !== "boolean" || !Number.isInteger(status.intervalMs)) {
    throw new Error("connected Studio plugin is stale; restart Studio with the updated BuildKit plugin and retry");
  }
  const scope = normalizeSyncScope({ target: status.target, region: status.region, lod: status.lod, maxParts: status.maxParts });
  return { ok: true, maxParts: status.maxParts, minParts: 1, maxPartsLimit: MAX_SYNC_PARTS, enabled: status.enabled, intervalMs: status.intervalMs, scope,
    ...(status.diagnostics && typeof status.diagnostics === "object" ? { diagnostics: status.diagnostics } : {}) };
}

export async function getMirrorOptions(bridge: MirrorBridge) {
  return mirrorOptions(await bridge.sendCommand("live_sync", { readOnly: true }, 30_000));
}

export async function configureMirrorMaxParts(
  bridge: MirrorBridge,
  maxParts: number,
  writeMirror: (dump: unknown, notify: boolean) => Promise<unknown>,
) {
  const status = await bridge.sendCommand("live_sync", { maxParts }, 30_000);
  if (!status || status.maxParts !== maxParts) {
    const actual = Number.isInteger(status?.maxParts) ? ` (plugin applied ${status.maxParts})` : "";
    throw new Error(`connected Studio plugin is stale; restart Studio with the updated BuildKit plugin and retry${actual}`);
  }
  const options = mirrorOptions(status);
  try {
    const dump = await bridge.sendCommand("scene_dump", options.scope, 30_000);
    await writeMirror(dump, true);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const failure = new Error(`mirror options applied, but the fresh renderer snapshot failed: ${message}`) as Error & { applied?: MirrorOptions };
    failure.applied = options;
    throw failure;
  }
  return options;
}
