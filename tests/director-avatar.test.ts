import { afterEach, describe, expect, it, vi } from "vitest";
import * as THREE from "three";
import { createDirectorAvatarPreview } from "../viewer/director-avatar.js";
import { loadStageAvatar, disposeStageAvatar } from "../viewer/stage-avatar.js";

vi.mock("../viewer/stage-avatar.js", async importOriginal => ({ ...(await importOriginal()), loadStageAvatar: vi.fn(), disposeStageAvatar: vi.fn() }));
const cast = { name: "Hero", position: [3, 0, 5], facing: 90, scale: 2, pose: "idle" };
function model() {
  const object = new THREE.Mesh(new THREE.BoxGeometry(2, 6, 1), new THREE.MeshStandardMaterial());
  object.position.set(0, 3, 0); object.updateMatrixWorld(true);
  return { object, bounds: new THREE.Box3().setFromObject(object) };
}
afterEach(() => { vi.clearAllMocks(); vi.unstubAllGlobals(); });

describe("Director 3D cast", () => {
  it("exports actual joint poses and reuses geometry for placement edits", async () => {
    const pose = { poses: { RightShoulder: { rotation: [0, 0, .5] } } };
    vi.mocked(loadStageAvatar).mockImplementation(async () => ({ ...model(), joints: [{ name: "RightShoulder", part1: "RightUpperArm", transform: [1, 2, 3, Math.cos(.5), -Math.sin(.5), 0, Math.sin(.5), Math.cos(.5), 0, 0, 0, 1] }] }));
    const root = new THREE.Group(), preview = createDirectorAvatarPreview({ root });
    await preview.render({ cast: [{ ...cast, pose }] });
    const group = root.children[0], joint = group.userData.joints[0];
    expect(joint.name).toBe("RightShoulder"); expect(joint.part1).toBe("RightUpperArm");
    expect(joint.pose.position).toEqual([1, 2, 3]); expect(joint.pose.rotation[2]).toBeCloseTo(.5);
    await preview.render({ cast: [{ ...cast, pose, name: "Moved", position: [6, 7, 8], scale: 1 }] });
    expect(loadStageAvatar).toHaveBeenCalledOnce(); expect(root.children[0]).toBe(group);
    expect(group.name).toBe("Moved"); expect(group.position.toArray()).toEqual([6, 7, 8]); expect(group.scale.x).toBe(1);
    preview.dispose();
  });
  it("loads textured geometry with outfit/pose and keeps it unchanged on camera movement", async () => {
    vi.mocked(loadStageAvatar).mockImplementation(async () => model());
    const outfit = { assets: [], rigType: "R15" };
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, json: async () => ({ outfits: [{ id: "saved", outfit }] }) })));
    const root = new THREE.Group(), preview = createDirectorAvatarPreview({ root });
    const scene = { cast: [cast, { ...cast, outfitId: "saved" }] };
    expect(await preview.render(scene)).toEqual({ stale: false, count: 2 });
    expect(loadStageAvatar).toHaveBeenNthCalledWith(1, undefined, "idle");
    expect(loadStageAvatar).toHaveBeenNthCalledWith(2, outfit, "idle");
    const group = root.children[0];
    expect(group.position.toArray()).toEqual([3, 0, 5]);
    expect(group.rotation.y).toBeCloseTo(Math.PI / 2); expect(group.scale.x).toBe(2);
    expect(group.children[0].isMesh).toBe(true); expect(group.children[0].isSprite).not.toBe(true);
    await preview.render({ ...scene, camera: { position: [99, 3, 8] } });
    expect(root.children[0]).toBe(group); expect(loadStageAvatar).toHaveBeenCalledTimes(2);
    preview.dispose(); expect(root.children).toHaveLength(0); expect(disposeStageAvatar).toHaveBeenCalledTimes(2);
  });
  it("disposes a stale load instead of resurrecting a removed cast", async () => {
    let release: (value: any) => void;
    vi.mocked(loadStageAvatar).mockImplementationOnce(() => new Promise(resolve => { release = resolve; }));
    const root = new THREE.Group(), preview = createDirectorAvatarPreview({ root });
    const old = preview.render({ cast: [cast] });
    await preview.render({ cast: [] }); release!(model());
    expect(await old).toEqual({ stale: true }); expect(root.children).toHaveLength(0);
    expect(disposeStageAvatar).toHaveBeenCalledOnce();
  });
  it("fails closed on a missing saved outfit and permits retry", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, json: async () => ({ outfits: [] }) })));
    const root = new THREE.Group(), preview = createDirectorAvatarPreview({ root });
    const scene = { cast: [{ ...cast, outfitId: "missing" }] };
    await expect(preview.render(scene)).rejects.toThrow("not found");
    await expect(preview.render(scene)).rejects.toThrow("not found");
    expect(loadStageAvatar).not.toHaveBeenCalled(); expect(root.children).toHaveLength(0);
  });
});
