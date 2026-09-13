import { getMirrorOptions } from "./mirror-options.js";

export type MirrorTransform = {
  target: string;
  position: number[];
  rotation: number[]; // Studio edit requests use YXZ degrees.
  size: number[];
};

export async function refreshStudioMirror(
  bridge: { sendCommand(action: string, args: unknown, timeoutMs: number): Promise<any> },
  publish: (dump: unknown) => Promise<unknown>,
) {
  const { scope } = await getMirrorOptions(bridge);
  const dump = await bridge.sendCommand("scene_dump", scope, 30_000);
  if (!dump || !Array.isArray(dump.parts)) throw new Error("invalid Studio scene dump");
  await publish(dump);
  return dump;
}

export async function applyStudioMirrorTransforms(
  bridge: { sendCommand(action: string, args: unknown, timeoutMs: number): Promise<any> },
  transforms: readonly MirrorTransform[],
  publish: (dump: unknown) => Promise<unknown>,
) {
  const ops = transforms.map(transform => ({ action: "edit", args: { ...transform, op: "transform" } }));
  const result = ops.length === 1
    ? await bridge.sendCommand("edit", ops[0].args, 60_000)
    : await bridge.sendCommand("batch", { ops }, 120_000);
  try {
    await refreshStudioMirror(bridge, publish);
  } catch (error) {
    throw new Error(`Studio edit applied, but Mirror refresh failed: ${error instanceof Error ? error.message : String(error)}`);
  }
  return result;
}
