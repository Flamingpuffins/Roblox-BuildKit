import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createUiWorkbench, type UiDocument } from "../src/ui-workbench.js";
import { UiService } from "../src/ui-service.js";
import type { Bridge } from "../src/bridge.js";

const directories: string[] = [];
const services: UiService[] = [];

function documentFixture(): UiDocument {
  return {
    version: 1,
    id: "starter-hub",
    name: "Starter Hub",
    theme: "noir",
    root: {
      id: "root",
      type: "panel",
      children: [
        { id: "status", type: "label", text: "Ready" },
        { id: "launch", type: "button", text: "Launch" },
      ],
    },
    initialState: { status: "Ready" },
    interactions: [{ nodeId: "launch", event: "click", actions: [{ type: "set", key: "status", value: "Launched!" }] }],
    bindings: [{ nodeId: "status", property: "text", key: "status" }],
    images: [],
  };
}

async function createService() {
  const config: Record<string, unknown> = {};
  const bridge = {
    getConfig: () => config,
    persistConfig: vi.fn(async (incoming: Record<string, unknown>) => {
      Object.assign(config, incoming);
      return true;
    }),
    sendCommand: vi.fn(),
  } as unknown as Bridge;
  const directory = await mkdtemp(path.join(tmpdir(), "buildkit-ui-export-"));
  directories.push(directory);
  const workbench = createUiWorkbench(directory);
  const service = new UiService({ bridge, workbench });
  services.push(service);
  return { directory, workbench, service };
}

afterEach(async () => {
  await Promise.all(services.splice(0).map((service) => service.close()));
  vi.restoreAllMocks();
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

describe("UiService: exportReact action", () => {
  it('retains the public cookie status without exposing the cookie through settings', async () => {
    const {service}=await createService();
    const cookie='TEST_ONLY_COOKIE_'.repeat(4);
    const result=await service.updateSettings({robloSecurity:cookie});
    expect(result.robloSecuritySet).toBe(true);
    expect(JSON.stringify(result)).not.toContain(cookie);
    expect((await service.updateSettings({robloSecurity:''})).robloSecuritySet).toBe(false);
  });
  it("includes default HUD guidance in model state and supports explicit placement checks", async () => {
    const { service } = await createService();
    expect((await service.action({ action: "state" })).hudLayout.avoidDefaultHud).toBe(true);
    await service.action({ action: "setDocument", document: documentFixture(), expectedRevision: 0 });
    const report = await service.action({ action: "hudLayout", device: "mobile", placements: [{ id: "blocked", x: 0, y: 0, width: 40, height: 40 }] });
    expect(report.hudLayout.overlaps).toContainEqual({ nodeId: "blocked", region: "topbar" });
    expect((await service.action({ action: "document", avoidDefaultHud: false })).hudLayout.reserved).toEqual([]);
    expect(service.revision()).toBe(1);
  });
  it("rejects when no document is set", async () => {
    const { service } = await createService();
    await expect(service.action({ action: "exportReact" })).rejects.toThrow(/set a UI document/);
  });

  it("returns generated files and diagnostics for the current document", async () => {
    const { service } = await createService();
    await service.action({ action: "setDocument", document: documentFixture(), expectedRevision: 0 });
    const result = await service.action({ action: "exportReact" });
    expect(result.documentId).toBe("starter-hub");
    expect(result.diagnostics).toEqual([]);
    expect(result.files.map((f: { name: string }) => f.name)).toEqual([
      "StarterHub.generated.luau",
      "StarterHub.example.client.luau",
    ]);
    expect(result.files[0].source).toContain("Launch");
  });

  it("exports a runnable story wrapper on request without changing the default export", async () => {
    const { service } = await createService();
    await service.action({ action: "setDocument", document: documentFixture(), expectedRevision: 0 });
    const result = await service.action({ action: "exportReact", includeStory: true, includeMountExample: false });
    expect(result.files.map((file: { name: string }) => file.name)).toEqual(["StarterHub.generated.luau", "StarterHub.story.luau"]);
    expect(result.files[1].source).toContain('WaitForChild("StarterHub.generated")');
    expect(result.files[1].source).toContain("React.createElement(Hud.StarterHubDemo)");
    expect(service.revision()).toBe(1);
  });

  it("rejects an expectedRevision mismatch instead of silently exporting a different document", async () => {
    const { service } = await createService();
    await service.action({ action: "setDocument", document: documentFixture(), expectedRevision: 0 });
    await expect(service.action({ action: "exportReact", expectedRevision: 999 })).rejects.toThrow(/UI changed/);
  });

  it("does not require expectedRevision (read-only export)", async () => {
    const { service } = await createService();
    await service.action({ action: "setDocument", document: documentFixture(), expectedRevision: 0 });
    const result = await service.action({ action: "exportReact" });
    expect(result.files).toHaveLength(2);
  });

  it("omits the mount example when includeMountExample is false", async () => {
    const { service } = await createService();
    await service.action({ action: "setDocument", document: documentFixture(), expectedRevision: 0 });
    const result = await service.action({ action: "exportReact", includeMountExample: false });
    expect(result.files).toHaveLength(1);
  });

  it("bakes the current live preview state when includePreviewState is set, matching the JSON export contract", async () => {
    const { service } = await createService();
    const applied = await service.action({ action: "setDocument", document: documentFixture(), expectedRevision: 0 });
    await service.action({ action: "interact", nodeId: "launch", event: "click", expectedRevision: applied.snapshot.revision });
    // "Launched!" also appears as the click action's baked literal regardless of
    // initial state, so check the INITIAL_STATE table entry specifically.
    const withPreview = await service.action({ action: "exportReact", includePreviewState: true });
    expect(withPreview.files[0].source).toContain('["status"] = "Launched!"');
    const withoutPreview = await service.action({ action: "exportReact" });
    expect(withoutPreview.files[0].source).toContain('["status"] = "Ready"');
    expect(withoutPreview.files[0].source).not.toContain('["status"] = "Launched!"');
  });

  it("does not mutate the document or bump the revision (read-only)", async () => {
    const { service } = await createService();
    const applied = await service.action({ action: "setDocument", document: documentFixture(), expectedRevision: 0 });
    await service.action({ action: "exportReact" });
    const after = await service.action({ action: "state" });
    expect(after.snapshot.revision).toBe(applied.snapshot.revision);
  });
});

describe("UiService: export settings (separate from openCloud/creator settings)", () => {
  it("defaults to json", async () => {
    const { service } = await createService();
    const result = await service.action({ action: "exportSettings" });
    expect(result.settings).toEqual({ defaultExportFormat: "json" });
  });

  it("persists a valid preference and reflects it on the next read", async () => {
    const { service } = await createService();
    const updated = await service.action({ action: "updateExportSettings", defaultExportFormat: "react" });
    expect(updated.settings).toEqual({ defaultExportFormat: "react" });
    const read = await service.action({ action: "exportSettings" });
    expect(read.settings).toEqual({ defaultExportFormat: "react" });
  });

  it("survives across a new UiService instance backed by the same workbench directory", async () => {
    const { directory, service } = await createService();
    await service.action({ action: "updateExportSettings", defaultExportFormat: "react" });
    const workbench2 = createUiWorkbench(directory);
    const bridge2 = { getConfig: () => ({}), persistConfig: vi.fn(async () => true), sendCommand: vi.fn() } as unknown as Bridge;
    const service2 = new UiService({ bridge: bridge2, workbench: workbench2 });
    services.push(service2);
    const read = await service2.action({ action: "exportSettings" });
    expect(read.settings).toEqual({ defaultExportFormat: "react" });
  });

  it("rejects an invalid format", async () => {
    const { service } = await createService();
    await expect(service.action({ action: "updateExportSettings", defaultExportFormat: "roact" })).rejects.toThrow();
  });

  it("never mutates the document or bumps the revision", async () => {
    const { service } = await createService();
    const applied = await service.action({ action: "setDocument", document: documentFixture(), expectedRevision: 0 });
    await service.action({ action: "updateExportSettings", defaultExportFormat: "react" });
    const after = await service.action({ action: "state" });
    expect(after.snapshot.revision).toBe(applied.snapshot.revision);
    expect(after.snapshot.document).toEqual(applied.snapshot.document);
  });

  it("does not touch the openCloud/creator settings surface", async () => {
    const { service } = await createService();
    await service.action({ action: "updateExportSettings", defaultExportFormat: "react" });
    const openCloudSettings = await service.settings();
    expect(openCloudSettings).toEqual({ openCloudKeySet: false, robloSecuritySet: false, creatorId: null, creatorType: null, autoUploadImages: false, comfyUrl: null, hunyuanUrl: null, bridgeTokenSet: false, autoQA: true });
  });
});
