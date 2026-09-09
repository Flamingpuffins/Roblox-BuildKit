import { describe, expect, it } from "vitest";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { LibraryStore } from "../src/library.js";
import { MeshImportService, MAX_MESH_TRIANGLES, validateMeshPreview } from "../src/mesh-import.js";

const preview = { version: 1 as const, triangles: 1, meshes: [{ name: "Cube", vertices: [0, 0, 0, 1, 0, 0, 0, 1, 0], indices: [0, 1, 2], transform: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1], color: [100, 120, 140] as [number, number, number] }], bounds: { min: [0, 0, 0], max: [1, 1, 0], center: [0.5, 0.5, 0], size: [1, 1, 0] }, pivot: [0, 0, 0] };
const fbx = new TextEncoder().encode("Kaydara FBX Binary  \u0000\u001a\u0000fixture");

async function makeService(upload: any, poll: any = async () => ({ status: "pending", operationPath: "operations/test" as const })) {
  const root = await mkdtemp(path.join(os.tmpdir(), "buildkit-mesh-"));
  const library = new LibraryStore(path.join(root, "library"));
  await library.start();
  return { root, service: new MeshImportService({ getConfig: () => ({}) }, library, path.join(root, "imports.json"), { upload, poll }) };
}

describe("FBX mesh import", () => {
  it("validates bounded multi-mesh previews", () => {
    expect(validateMeshPreview(preview).triangles).toBe(1);
    expect(() => validateMeshPreview({ ...preview, triangles: MAX_MESH_TRIANGLES + 1 })).toThrow("triangle count");
    expect(() => validateMeshPreview({ ...preview, meshes: [{ ...preview.meshes[0], indices: Array.from({ length: MAX_MESH_TRIANGLES * 3 + 3 }, () => 0) }] })).toThrow("triangles");
  });

  it("saves to the shared library only after approval", async () => {
    const { root, service } = await makeService(async () => ({ status: "ready", assetId: "123" }));
    const result = await service.import({ name: "house.fbx", bytes: fbx, preview });
    expect(result.status).toBe("approved");
    expect(result.libraryFile).toMatch(/^house-[0-9a-f]{12}\.json$/);
    const files = await readFile(path.join(root, "library", result.libraryFile!), "utf8");
    expect(files).toContain('"assetId":"123"');
  });

  it("persists pending state and resumes without uploading again", async () => {
    let uploads = 0;
    const pending = await makeService(async () => { uploads += 1; return { status: "pending", operationPath: "operations/pending" }; }, async () => ({ status: "ready", assetId: "456", operationPath: "operations/pending" }));
    const first = await pending.service.import({ name: "tree.fbx", bytes: fbx, preview });
    const second = await pending.service.import({ name: "tree.fbx", bytes: fbx, preview });
    expect(first.status).toBe("pending");
    expect(second.status).toBe("approved");
    expect(uploads).toBe(1);
  });

  it("keeps rejected imports retryable and enforces FBX/preview bounds", async () => {
    const rejected = await makeService(async () => ({ status: "rejected", reason: "moderation" }));
    expect((await rejected.service.import({ name: "bad.fbx", bytes: fbx, preview })).reason).toBe("moderation");
    await expect(rejected.service.import({ name: "bad.fbx", bytes: new Uint8Array([1]), preview })).rejects.toThrow("recognized");
    await expect(rejected.service.import({ name: "bad.fbx", bytes: fbx, preview: { ...preview, meshes: [] } })).rejects.toThrow("preview");
    const state = JSON.parse(await readFile(path.join(rejected.root, "imports.json"), "utf8"));
    expect(state[0].status).toBe("rejected");
    await rejected.service.clearRetry(state[0].hash);
    expect(await rejected.service.list()).toHaveLength(0);
  });
});
