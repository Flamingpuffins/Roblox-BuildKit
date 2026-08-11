import { readFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { canRecoverMapStageFromBuildMarkers } from "../src/index.js";

describe("batch recording contract", () => {
  it("requires an owned or enclosing recording before batch mutation", async () => {
    const source = await readFile(path.resolve("plugin", "BuildKitPlugin.luau"), "utf8");
    const wrapperStart = source.indexOf("local function runRecorded(name, fn, requireRecording)");
    const wrapperEnd = source.indexOf("-- ---------- geometry helpers", wrapperStart);
    const wrapper = source.slice(wrapperStart, wrapperEnd);
    const batchStart = source.indexOf("function handlers.batch(args)");
    const batchEnd = source.indexOf("-- Insert a marketplace", batchStart);
    const batch = source.slice(batchStart, batchEnd);

    expect(wrapperStart).toBeGreaterThanOrEqual(0);
    expect(wrapper).toContain("if recordingDepth == 0 then");
    expect(wrapper).toContain("elseif requireRecording then");
    expect(wrapper.indexOf("elseif requireRecording then")).toBeLessThan(wrapper.indexOf("local ok, res = pcall(fn)"));
    expect(wrapper).toContain("local finishOperation = ok and Enum.FinishRecordingOperation.Commit or Enum.FinishRecordingOperation.Cancel");
    expect(wrapper).toContain("if participatesInRecording then recordingDepth -= 1 end");
    expect(batch).toContain('return requiredRecorded("BuildKit batch (" .. #ops .. ")"');
  });

  it("preserves nested recorded operations under the active outer recording", async () => {
    const source = await readFile(path.resolve("plugin", "BuildKitPlugin.luau"), "utf8");
    const wrapperStart = source.indexOf("local function runRecorded(name, fn, requireRecording)");
    const wrapperEnd = source.indexOf("-- ---------- geometry helpers", wrapperStart);
    const wrapper = source.slice(wrapperStart, wrapperEnd);

    expect(wrapper).toContain("local nestedRecording = recordingDepth > 0 and recordingOwner == currentThread");
    expect(wrapper).toContain("elseif not nestedRecording then");
    expect(wrapper.indexOf("elseif not nestedRecording then")).toBeLessThan(wrapper.indexOf("local ok, res = pcall(fn)"));
    expect(wrapper).toContain("local participatesInRecording = ownsRecording or nestedRecording");
    expect(wrapper).toContain("if participatesInRecording then recordingDepth += 1 end");
    expect(wrapper).toContain("if ownsRecording then recordingOwner = nil end");
    expect(wrapper).toContain("local function recorded(name, fn)");
    expect(wrapper).toContain("return runRecorded(name, fn, false)");
  });

  it("attests completed map builds only after every batch operation succeeds", async () => {
    const source = await readFile(path.resolve("plugin", "BuildKitPlugin.luau"), "utf8");
    const batchStart = source.indexOf("function handlers.batch(args)");
    const batchEnd = source.indexOf("-- Insert a marketplace", batchStart);
    const batch = source.slice(batchStart, batchEnd);

    expect(batch).toContain("matchesMapBuildIdentity(inst, op.args)");
    expect(batch).toContain('inst:SetAttribute("BuildKitBatchComplete", true)');
    expect(batch.indexOf("results[i] = handlers[action](op.args or {})"))
      .toBeLessThan(batch.indexOf('inst:SetAttribute("BuildKitBatchComplete", true)'));
  });

  it("treats completion and map identity attributes as internal watcher metadata", async () => {
    const source = await readFile(path.resolve("plugin", "BuildKitPlugin.luau"), "utf8");
    expect(source).toContain('return string.sub(attr, 1, 8) == "BuildKit"');
    expect(source).toContain("if isInternalBuildKitAttribute(attr) or _regenBusy[model] or _pending[model] then return end");
    expect(source).toContain('batchComplete = inst:GetAttribute("BuildKitBatchComplete") == true');
  });
});

describe("map stage recovery", () => {
  it("retains marker-only recovery for stages without edits", () => {
    expect(canRecoverMapStageFromBuildMarkers([
      { id: "shell", action: "build" },
      { id: "doors", action: "template" },
    ])).toBe(true);
  });

  it("recovers mixed stages only when every expected model is attested", () => {
    const operations = [
      { id: "shell", action: "build" },
      { id: "doors", action: "template" },
      { id: "paint", action: "edit" },
    ];
    expect(canRecoverMapStageFromBuildMarkers(operations, [
      { opId: "shell", batchComplete: true },
      { opId: "doors", batchComplete: true },
    ])).toBe(true);
    expect(canRecoverMapStageFromBuildMarkers(operations, [
      { opId: "shell", batchComplete: true },
      { opId: "doors", batchComplete: false },
    ])).toBe(false);
    expect(canRecoverMapStageFromBuildMarkers(operations, [
      { opId: "shell" },
      { opId: "doors" },
    ])).toBe(false);
  });

  it("guards persisted built-state recovery with the pure predicate", async () => {
    const source = await readFile(path.resolve("src", "index.ts"), "utf8");
    const recoveryStart = source.indexOf("if (currentOps.size) {");
    const recoveryEnd = source.indexOf("const compiled:", recoveryStart);
    const recovery = source.slice(recoveryStart, recoveryEnd);

    expect(recovery).toContain("if (!canRecoverMapStageFromBuildMarkers(next.operations, currentModels))");
    expect(recovery).toContain("without a complete atomic batch attestation");
    expect(recovery.indexOf("if (!canRecoverMapStageFromBuildMarkers(next.operations, currentModels))"))
      .toBeLessThan(recovery.indexOf('stored.state.stages[next.id] = { status: "built"'));
  });
});
