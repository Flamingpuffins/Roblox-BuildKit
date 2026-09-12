import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createUiWorkbench, type UiDocument } from "../src/ui-workbench.js";
import { UiService } from "../src/ui-service.js";
import type { Bridge } from "../src/bridge.js";
import * as uiImages from "../src/ui-images.js";

const directories: string[] = [];
const services: UiService[] = [];

const imageBytes = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64",
);
const imageData = imageBytes.toString("base64");

function documentFixture(): UiDocument {
  return {
    version: 1,
    id: "inventory",
    name: "Inventory",
    theme: "noir",
    root: {
      id: "root",
      type: "panel",
      children: [{ id: "hero", type: "icon", image: "image:hero" }],
    },
    initialState: { selected: "none" },
    interactions: [],
    bindings: [],
    images: [{ id: "hero", name: "Hero.png", mimeType: "image/png", dataBase64: imageData }],
  };
}

async function createService() {
  const config: Record<string, unknown> = { creatorId: "123", creatorType: "user" };
  const bridge = {
    getConfig: () => config,
    persistConfig: vi.fn(async (incoming: Record<string, unknown>) => {
      Object.assign(config, incoming);
      return true;
    }),
    sendCommand: vi.fn(),
  } as unknown as Bridge;
  const directory = await mkdtemp(path.join(tmpdir(), "buildkit-ui-corrections-"));
  directories.push(directory);
  const workbench = createUiWorkbench(directory);
  const service = new UiService({ bridge, workbench });
  services.push(service);
  return { config, bridge, workbench, service };
}

afterEach(async () => {
  await Promise.all(services.splice(0).map((service) => service.close()));
  vi.restoreAllMocks();
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

describe("UI service correction contract", () => {
  it("retries thrown uploads and preserves a pending operation after a polling exception", async () => {
    const { service } = await createService();
    const upload = vi.spyOn(uiImages, "uploadUiImage").mockRejectedValueOnce(new Error("temporary failure"))
      .mockResolvedValue({ status: "pending", operationPath: "operations/test" });
    const poll = vi.spyOn(uiImages, "pollUiImage").mockRejectedValueOnce(new Error("poll failure"))
      .mockResolvedValue({ status: "pending", operationPath: "operations/test" });
    await service.action({ action: "setDocument", document: documentFixture(), expectedRevision: 0 });
    const request = { action: "upload", imageId: "hero", expectedRevision: 1 };
    await expect(service.action(request)).rejects.toThrow("temporary failure");
    await service.action(request);
    await expect(service.action(request)).rejects.toThrow("poll failure");
    await service.action(request);
    expect(upload).toHaveBeenCalledTimes(2);
    expect(poll).toHaveBeenCalledTimes(2);
  });
  it("redacts source bytes without changing the canonical document and hydrates a same-revision edit", async () => {
    const { bridge, workbench, service } = await createService();
    const applied = await service.action({ action: "setDocument", document: documentFixture(), expectedRevision: 0 });
    expect(applied.snapshot.revision).toBe(1);
    const redacted = (await service.action({ action: "state" })).snapshot;
    expect(redacted.document.images[0].dataBase64).toBeUndefined();
    expect(redacted.document.theme).toBe("noir");

    const edited = structuredClone(redacted.document);
    edited.name = "Inventory edited";
    const changed = await service.action({ action: "setDocument", document: edited, expectedRevision: redacted.revision });
    expect(changed.snapshot.document.name).toBe("Inventory edited");
    expect((await service.action({ action: "state" })).snapshot.document.images[0].dataBase64).toBeUndefined();
    const canonical = (await service.action({ action: "state" }, { includeImageData: true })).snapshot.document;
    expect(canonical.images[0].dataBase64).toBe(imageData);
    expect(canonical).toEqual(workbench.get().document);
    expect(bridge.sendCommand).not.toHaveBeenCalled();
  });

  it("refuses redacted images for a different document id and restores exported preview state", async () => {
    const { service } = await createService();
    await service.action({ action: "setDocument", document: documentFixture(), expectedRevision: 0 });
    await expect(service.action({
      action: "setDocument",
      document: { ...(await service.action({ action: "state" })).snapshot.document, id: "other" },
      expectedRevision: 1,
    })).rejects.toThrow(/current document id/);

    const exported = { ...documentFixture(), previewState: { selected: "sword" } };
    const restored = await service.action({ action: "setDocument", document: exported, expectedRevision: 1 });
    expect(restored.snapshot.state).toEqual({ selected: "sword" });
  });

  it("serializes authoring history actions with revision guards", async () => {
    const { service } = await createService();
    const first = await service.action({ action: "setDocument", document: documentFixture(), expectedRevision: 0 });
    expect(first.snapshot.history).toEqual({
      entries: [{ index: 0, label: "Inventory" }],
      index: 0,
      canUndo: false,
      canRedo: false,
    });

    const edited = documentFixture();
    edited.name = "Inventory edited";
    const second = await service.action({
      action: "setDocument",
      document: edited,
      expectedRevision: first.snapshot.revision,
      historyLabel: "Inspector updated",
    });
    expect(second.snapshot.history.entries).toEqual([
      { index: 0, label: "Inventory" },
      { index: 1, label: "Inspector updated" },
    ]);

    const preview = await service.action({
      action: "setState",
      state: { selected: "sword" },
      expectedRevision: second.snapshot.revision,
    });
    const undone = await service.action({ action: "undo", expectedRevision: preview.snapshot.revision });
    expect(undone.snapshot.document.name).toBe("Inventory");
    expect(undone.snapshot.state).toEqual({ selected: "none" });
    expect(undone.snapshot.history).toMatchObject({ index: 0, canUndo: false, canRedo: true });

    const redone = await service.action({ action: "redo", expectedRevision: undone.snapshot.revision });
    expect(redone.snapshot.document.name).toBe("Inventory edited");
    expect(redone.snapshot.state).toEqual({ selected: "none" });

    const baselineIndex = redone.snapshot.history.entries[0].index;
    const restored = await service.action({
      action: "restoreHistory",
      index: baselineIndex,
      expectedRevision: redone.snapshot.revision,
    });
    expect(restored.snapshot.document.name).toBe("Inventory");
    expect(restored.snapshot.history).toMatchObject({ index: baselineIndex, canRedo: true });

    const beforeConflict = (await service.action({ action: "state" })).snapshot;
    await expect(service.action({ action: "undo", expectedRevision: beforeConflict.revision - 1 })).rejects.toThrow(/expected revision/);
    await expect(service.action({ action: "restoreHistory", index: 999_999, expectedRevision: beforeConflict.revision })).rejects.toThrow(/not found/);
    expect((await service.action({ action: "state" })).snapshot).toEqual(beforeConflict);
  });

  it("rebaselines history when creator changes after approvals were removed", async () => {
    const { service } = await createService();
    const approved = documentFixture();
    approved.images[0].assetId = "123";
    const first = await service.action({ action: "setDocument", document: approved, expectedRevision: 0 });

    const unapproved = documentFixture();
    unapproved.name = "Inventory without approval";
    const second = await service.action({ action: "setDocument", document: unapproved, expectedRevision: first.snapshot.revision });
    const oldApprovedIndex = second.snapshot.history.entries[0].index;
    expect(second.snapshot.document.images[0].assetId).toBeUndefined();

    await service.updateSettings({ creatorId: "456" }, second.snapshot.revision);
    const rebased = (await service.action({ action: "state" })).snapshot;
    expect(rebased.history).toMatchObject({ canUndo: false, canRedo: false, entries: [{ label: "Inventory without approval" }] });
    expect(rebased.document.images[0].assetId).toBeUndefined();
    await expect(service.action({ action: "restoreHistory", index: oldApprovedIndex, expectedRevision: rebased.revision })).rejects.toThrow(/not found/);
    await expect(service.action({ action: "undo", expectedRevision: rebased.revision })).rejects.toThrow(/cannot undo/);
  });
});
