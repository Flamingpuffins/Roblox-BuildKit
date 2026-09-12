import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { UI_FONT_NAMES } from "../src/gui.js";

const guiSource = readFileSync(new URL("../plugin/src/90-gui.luau", import.meta.url), "utf8");
const handlersSource = readFileSync(new URL("../plugin/src/100-handlers.luau", import.meta.url), "utf8");
const checkPluginSource = readFileSync(new URL("../scripts/check-plugin.mjs", import.meta.url), "utf8");
const seleneCandidates = [process.env.SELENE_PATH].filter((candidate): candidate is string => Boolean(candidate));
const luauPath = process.env.LUAU_PATH && existsSync(process.env.LUAU_PATH) ? process.env.LUAU_PATH : undefined;

function findSelene(): string | undefined {
  for (const candidate of seleneCandidates) {
    if (existsSync(candidate)) return candidate;
  }
  const command = process.platform === "win32" ? "where.exe" : "which";
  const result = spawnSync(command, ["selene"], { encoding: "utf8" });
  if (result.status !== 0) return undefined;
  return String(result.stdout ?? "").trim().split(/\r?\n/)[0] || undefined;
}

function extractRuntime(source: string): string {
  const startMarker = "local UI_RUNTIME_SOURCE = [==[";
  const endMarker = "]==]";
  const start = source.indexOf(startMarker);
  const end = source.indexOf(endMarker, start + startMarker.length);
  if (start < 0 || end < 0) throw new Error("UI_RUNTIME_SOURCE markers are missing");
  return source.slice(start + startMarker.length, end);
}

function extractValidator(source: string): string {
  const start = source.indexOf("local UI_LIMITS = {");
  const end = source.indexOf("local function findManagedUiGui", start);
  if (start < 0 || end < 0) throw new Error("UI validator markers are missing");
  return `${source.slice(start, end)}\n__validateUiDocument = validateUiDocument\n`;
}

const selenePath = findSelene();
const runtimeSource = extractRuntime(handlersSource);

describe("publish_ui plugin contract", () => {
  it("keeps publish validation and the live-play guard before mutation", () => {
    const publish = handlersSource.slice(
      handlersSource.indexOf("function handlers.publish_ui"),
      handlersSource.indexOf("local function clearPreview"),
    );
    expect(publish).toContain('error("Stop Play before publishing UI")');
    expect(publish).toContain("local doc = validateUiDocument(spec)");
    expect(publish).not.toContain("camera()");
    expect(handlersSource).toContain("function validateUiDocument");
    expect(handlersSource).toContain("BuildKitUiDocumentId");
  });

  it("pins fixed runtime data, ownership, rollback, and declarative actions", () => {
    expect(handlersSource).toContain("local UI_RUNTIME_SOURCE = [==[");
    expect(handlersSource).toContain('runtime.Source = UI_RUNTIME_SOURCE');
    expect(handlersSource).toContain('data.Value = doc.runtimeJson');
    expect(handlersSource).toContain("rollbackUiInstall");
    expect(handlersSource).toContain('runtime = "simulation"');
    expect(handlersSource).toContain("$input");
    expect(handlersSource).toContain('actionType ~= "set" and actionType ~= "increment" and actionType ~= "toggle"');
    expect(checkPluginSource).toContain("publish_ui");
    expect(runtimeSource).toContain("local nextState = copyState(state)");
    expect(runtimeSource).toContain("if not applyAction(nextState, action, input) then");
    expect(runtimeSource).toContain("delta = 1");
    expect(runtimeSource).toContain("isFiniteNumber");
    expect(runtimeSource).toContain("local MAX_RUNTIME_STRING_LENGTH = 4096");
    expect(runtimeSource).toContain("isEffectivelyVisible(item)");
    expect(runtimeSource).not.toContain("tonumber(");
    expect(guiSource).toContain("local function ownBuildInstance");
    expect(guiSource).toContain("local function cleanupBuildOwner");
    expect(guiSource).toContain("buildNode(child, theme, layoutDir, cleanupOwner)");
    expect(handlersSource).toContain("applyUiBindings(newGui, doc.bindings, doc.initialState)");
    expect(handlersSource).toContain("applying = true");
    expect(handlersSource).toContain("local function uiString(value, label, allowEmpty, maxLength, allowControls)");
    expect(handlersSource).toContain("interaction target is statically invisible");
    expect(handlersSource).toContain("local function isUiNodeStaticallyVisible(nodeId, visible, parents, visibleBindings)");
    expect(handlersSource).toContain("if visible[current] == false and not visibleBindings[current] then");
    expect(handlersSource.indexOf("local bindingCount = uiArrayLength(spec.bindings"))
      .toBeLessThan(handlersSource.lastIndexOf("isUiNodeStaticallyVisible(nodeId, visible, parents, validatedVisibleBindings)"));
  });

  it.skipIf(!luauPath)("accepts a hidden branch controlled by a validated visible binding and rejects an unbound one", () => {
    if (!luauPath) return;
    const tempDir = mkdtempSync(path.join(tmpdir(), "buildkit-ui-validator-"));
    const validatorPath = path.join(tempDir, "validator.luau");
    const script = `local HttpService = { JSONEncode = function(_) return "{}" end }
${extractValidator(handlersSource)}
local function document(bindings)
  return {
    version = 1,
    documentId = "visibility-check",
    name = "Visibility check",
    root = { id = "panel2", type = "panel", visible = false, children = {
      { id = "back", type = "button" },
    } },
    initialState = { open = false },
    interactions = { { nodeId = "back", event = "click", actions = {} } },
    bindings = bindings,
  }
end
assert(pcall(__validateUiDocument, document({
  { nodeId = "panel2", property = "visible", key = "open" },
})), "validated visible binding must permit a later-open hidden branch")
assert(not pcall(__validateUiDocument, document({})), "unbound hidden ancestor must remain rejected")
`;
    try {
      writeFileSync(validatorPath, script, "utf8");
      const result = spawnSync(luauPath, [validatorPath], { cwd: path.resolve("."), encoding: "utf8" });
      const output = `${String(result.stdout ?? "")}\n${String(result.stderr ?? "")}`.trim();
      expect(result.status, output).toBe(0);
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it.skipIf(!selenePath)("lints the extracted fixed runtime, including code hidden from top-level Selene", () => {
    if (!selenePath) return;
    const tempDir = mkdtempSync(path.join(tmpdir(), "buildkit-ui-runtime-"));
    const runtimePath = path.join(tempDir, "BuildKitUiRuntime.luau");
    try {
      writeFileSync(runtimePath, extractRuntime(handlersSource), "utf8");
      const result = spawnSync(selenePath, [runtimePath, "--config", path.resolve("selene.toml"), "--allow-warnings"], {
        cwd: path.resolve("."),
        encoding: "utf8",
      });
      const output = `${String(result.stdout ?? "")}\n${String(result.stderr ?? "")}`.trim();
      expect(result.status, output).toBe(0);
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it("supports resolved asset ids, stable node ids, and directional scrolling", () => {
    expect(guiSource).toContain('inst:SetAttribute("BuildKitUiNodeId", tostring(node.id))');
    expect(handlersSource).toContain('uiAssetId(node.image, "node.image")');
    expect(handlersSource).toContain("images and base64 are not accepted");
    expect(handlersSource).not.toContain("imageAssets");
    expect(guiSource).toContain('Enum.AutomaticSize.XY');
    expect(guiSource).toContain('Enum.AutomaticSize.X');
    expect(guiSource).toContain('Enum.AutomaticSize.Y');
    expect(guiSource).toContain('Enum.ScrollingDirection.XY');
    expect(guiSource).toContain('Enum.ScrollingDirection.X');
    expect(guiSource).toContain('Enum.ScrollingDirection.Y');
  });

  it("keeps the node.font allowlist and renderer fallback contract aligned", () => {
    expect(handlersSource).toContain("font = true");
    expect(handlersSource).toContain("local function uiFont");
    for (const name of UI_FONT_NAMES) expect(handlersSource).toContain(`${name} = true`);
    expect(guiSource).toContain("fontOf(node.font or theme.font.heading)");
    expect(guiSource).toContain("fontOf(node.font or theme.font.body)");
  });

  it("keeps manualLayout container-only and disables native flow without dropping authored children", () => {
    expect(handlersSource).toContain("manualLayout = true");
    expect(handlersSource).toContain('uiError("node.manualLayout is only allowed on panel, list, or grid nodes")');
    expect(guiSource).toContain("local manualLayout = node.manualLayout == true");
    expect(guiSource).toContain("if t == \"grid\" and not manualLayout then");
    expect(guiSource).toContain("if not manualLayout then");
    expect(guiSource).toContain("t.Position = UDim2.fromOffset(padding, padding)");
    expect(guiSource).toContain("buildNode(child, theme, layoutDir, cleanupOwner)");
    const applyChildrenStart = guiSource.indexOf("local function applyChildren");
    const applyChildrenEnd = guiSource.indexOf("local function ownBuildInstance", applyChildrenStart);
    const applyChildrenSource = guiSource.slice(applyChildrenStart, applyChildrenEnd);
    expect(applyChildrenSource).toContain("local layoutDir = node.fill");
    expect(applyChildrenSource).toContain("if manualLayout then");
    expect(applyChildrenSource).toContain("layoutDir = nil");
    expect(applyChildrenSource).not.toContain("manualLayout and nil or node.fill");
  });

  it("keeps gradient arrays strict and preserves legacy gradient exceptions", () => {
    expect(handlersSource).toContain("local colorCount = uiArrayLength(colors, \"node.gradient.colors\", 2)");
    expect(handlersSource).toContain("local channelCount = uiArrayLength(color, \"node.gradient.colors[\" .. tostring(colorIndex) .. \"]\", 3)");
    expect(handlersSource).toContain("node.align must be left, center, or right");
    expect(handlersSource).toContain('field == "padding" or field == "gap"');
    expect(handlersSource).toContain('" must be between 0 and 1000"');
    expect(guiSource).toContain('applyNodeGradient(inst, node, theme, node.variant ~= "ghost")');
  });

  it("keeps gradient button text solid and clone-safe", () => {
    expect(guiSource).toContain("local function addButtonTextOverlay");
    expect(guiSource).toContain('overlay.Name = "BuildKitUiButtonText"');
    expect(guiSource).toContain("overlay.Active = false");
    expect(guiSource).toContain('inst:FindFirstChildOfClass("UIGradient")');
    expect(guiSource).not.toContain("padding:Clone().Parent = overlay");
    expect(guiSource).toContain("inst.TextTransparency = 1");
    expect(guiSource).toContain('inst:GetPropertyChangedSignal("Text"):Connect');
    expect(guiSource).toContain("addButtonTextOverlay(inst)");
    expect(runtimeSource).toContain('item.Text = displayValue(value)');
    expect(runtimeSource).toContain('local overlay = item:FindFirstChild("BuildKitUiButtonText")');
    expect(runtimeSource).toContain("overlay.Text = item.Text");
    const overlayMirror = 'local overlay = item:FindFirstChild("BuildKitUiButtonText")';
    expect(handlersSource.split(overlayMirror).length - 1).toBe(2);
    expect(runtimeSource).toContain("item.Activated:Connect");
  });
});
