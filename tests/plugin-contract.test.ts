import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { assetDeliveryUrl } from "../src/assets.js";
import { avatarInsertRequest } from "../src/avatar-catalog.js";
import { BUILD_SPEC, EDIT_ARGS, targetReference } from "../src/schemas.js";
import { Bridge } from "../src/bridge.js";
import { StageRenderer } from "../src/stage-render.js";
import { z } from "zod";

type Registration = {
  inputSchema?: { safeParse(value: unknown): { success: boolean } };
  handler?: (args: any) => Promise<any>;
};

const fixture = JSON.parse(
  readFileSync(new URL("./fixtures/scene-build-boundary.json", import.meta.url), "utf8"),
) as any;
const geometrySource = readFileSync(new URL("../plugin/src/10-geometry.luau", import.meta.url), "utf8");
const pollSource = readFileSync(new URL("../plugin/src/110-poll.luau", import.meta.url), "utf8");
const mirrorOptionsSource = readFileSync(new URL("../src/mirror-options.ts", import.meta.url), "utf8");
const buildersSource = readFileSync(new URL("../plugin/src/80-builders.luau", import.meta.url), "utf8");
const fxPartsSource = readFileSync(new URL("../plugin/src/50-fx-parts.luau", import.meta.url), "utf8");
const handlersSource = readFileSync(new URL("../plugin/src/100-handlers.luau", import.meta.url), "utf8");
const avatarSource = readFileSync(new URL("../viewer/avatar.js", import.meta.url), "utf8");
const avatarHtml = readFileSync(new URL("../viewer/avatar.html", import.meta.url), "utf8");
const indexSource = readFileSync(new URL("../src/index.ts", import.meta.url), "utf8");

// Register the production rbx_place schema without invoking its handler. Calling the
// handler would require a live Studio plugin and would mutate a real place.
const { registrations } = vi.hoisted(() => ({ registrations: new Map<string, Registration>() }));
vi.mock("@modelcontextprotocol/sdk/server/mcp.js", () => ({
  McpServer: class {
    registerTool(name: string, config: Registration, handler: Registration["handler"]) {
      registrations.set(name, { ...config, handler });
    }
  },
}));
await import("../src/index.js");
const placeRegistration = registrations.get("rbx_place");
if (!placeRegistration?.inputSchema) throw new Error("rbx_place was not registered with an input schema");

describe("portable TypeScript-Luau contract fixture", () => {
  it("routes Mirror images through a fresh read-only snapshot with honest coverage and bounded input", async () => {
    const registration=registrations.get('rbx_mirror_render')!;
    expect(registration).toBeTruthy();
    const schema=z.object(registration.inputSchema as any);
    expect(schema.safeParse({maxParts:20001}).success).toBe(false);
    expect(schema.safeParse({width:0}).success).toBe(false);
    expect(schema.safeParse({angles:[]}).success).toBe(false);
    const dump={parts:[{class:'Terrain',path:'Workspace.Terrain'}],dumped:1,totalParts:2,truncated:true,coverage:'truncated'};
    const read=vi.spyOn(Bridge.prototype,'sendCommand').mockResolvedValue(dump);
    const render=vi.spyOn(StageRenderer.prototype,'renderMirror').mockResolvedValue([Buffer.from('png')]);
    try {
      const args={target:'Workspace.Map',maxParts:2000,focusPath:'Workspace.Map.Bridge'};
      const result=await registration.handler!(args);
      expect(read).toHaveBeenCalledExactlyOnceWith('scene_dump',{target:'Workspace.Map',maxParts:2000,lod:'parts'},30000);
      expect(render).toHaveBeenCalledExactlyOnceWith(dump,undefined,args);
      expect(result.content[1]).toEqual({type:'image',data:Buffer.from('png').toString('base64'),mimeType:'image/png'});
      expect(JSON.parse(result.content[0].text)).toMatchObject({coverage:'truncated',totalParts:2,omittedTerrain:1});
      read.mockResolvedValueOnce({...dump,terrainStream:{autoBounds:true,estimatedCells:437730,region:{min:[0,0,0],max:[128,128,128]}}});
      const streamed=await registration.handler!({});
      expect(JSON.parse(streamed.content[0].text).terrain).toMatchObject({resolution:4,estimatedCells:437730,coverage:'automatic bounds; native cell-count estimate, not exact whole-world coverage'});
      read.mockRejectedValueOnce(new Error('Studio disconnected'));
      expect(await registration.handler!({})).toMatchObject({isError:true});
      expect(render).toHaveBeenCalledTimes(2);
    } finally {read.mockRestore();render.mockRestore();}
  });
  it("validates build, edit, and asset records through production helpers", () => {
    expect(BUILD_SPEC.safeParse(fixture.build.request).success).toBe(true);
    expect(EDIT_ARGS.safeParse(fixture.edit.request).success).toBe(true);
    expect(targetReference({ fullPath: fixture.sceneDump.complete.parts[0].fullPath })).toBe("Workspace.OakTree.Trunk");
    expect(assetDeliveryUrl(fixture.sceneDump.complete.parts[0].assets[0].id)).toBe(
      "https://assetdelivery.roblox.com/v1/asset/?id=123456789",
    );
  });

  it("pins complete and truncated scene coverage and stable fullPath identity", () => {
    const complete = fixture.sceneDump.complete;
    const part = complete.parts[0];
    const required = [
      "name", "class", "shape", "pos", "rot", "size", "color", "material", "anchored",
      "path", "fullPath", "relativePath", "parentPath", "relativeParentPath", "assets",
    ];
    expect(Object.keys(part)).toEqual(expect.arrayContaining(required));
    expect(part.path).toBe(part.fullPath);
    expect(complete.coverage).toBe("complete");
    expect(complete.truncated).toBe(false);
    expect(complete.dumped).toBe(complete.totalParts);
    expect(fixture.sceneDump.truncated.coverage).toBe("truncated");
    expect(fixture.sceneDump.truncated.truncated).toBe(true);
    expect(fixture.sceneDump.truncated.dumped).toBe(fixture.sceneDump.truncated.parts.length);
    expect(fixture.sceneDump.truncated.totalParts).toBeGreaterThan(fixture.sceneDump.truncated.dumped);
  });

  it("pins scene radians/ToOrientation YXZ against build and edit degrees/CFrame.Angles", () => {
    const sceneRotation = fixture.sceneDump.complete.parts[0].rot;
    const buildRotation = fixture.build.request.parts[0].rot;
    expect(sceneRotation).toEqual([0.174533, 0.349066, -0.523599]);
    expect(sceneRotation.every((value: number) => Math.abs(value) <= Math.PI * 2)).toBe(true);
    expect(buildRotation).toEqual([10, 20, -30]);
    expect(buildRotation.some((value: number) => Math.abs(value) > Math.PI * 2)).toBe(true);
    expect(geometrySource).toContain("local rx, ry, rz = p.CFrame:ToOrientation()");
    expect(geometrySource).toContain("rot = { rx, ry, rz }");
    expect(buildersSource).toContain("CFrame:ToOrientation() (YXZ order)");
    expect(fxPartsSource).toContain("CFrame.Angles(math.rad(ps.rot[1]), math.rad(ps.rot[2]), math.rad(ps.rot[3]))");
    expect(handlersSource).toContain("CFrame.Angles(math.rad(args.degrees[1]), math.rad(args.degrees[2]), math.rad(args.degrees[3]))");
  });

  it("keeps avatar accessory and R6 dynamic-head assembly contracts intact", () => {
    expect(handlersSource).toContain('[30] = "LeftLeg", [31] = "RightLeg"');
    expect(handlersSource).toContain("local layeredOrder = 0");
    expect(handlersSource).toContain("if AVATAR_LAYERED_TYPES[typeId] == true then");
    expect(handlersSource).toContain("accessory.Order = tonumber(entry.order) or layeredOrder");
    expect(handlersSource).not.toContain("Order = tonumber(entry.order) or (#accessories + 1)");
    expect(handlersSource).toContain("local function repairRigidAccessories(model)");
    expect(handlersSource).toContain("local function refreshRigidAccessories(model)");
    expect(handlersSource).toContain("humanoid:AddAccessory(accessory)");
    expect(handlersSource).toContain("repairRigidAccessories(model)");
    expect(handlersSource).toContain("task.wait()");
    expect(handlersSource).toContain("weld.C1 = bodyPart.CFrame:ToObjectSpace(target) * weld.C0");
    expect(handlersSource).toContain("local function findSeatingAttachment(model, name)");
    expect(handlersSource).toContain("local function seatHandleOnTarget(handle, weld, bodyPart, target)");
    expect(handlersSource).toContain("local function seatHandleFromAttachments(model, handle)");
    expect(handlersSource).not.toContain("seatHandleFromDonorWeld");
    expect(handlersSource).not.toContain("donorAccessoriesReady");
    expect(handlersSource).toContain("local function seatAllAccessories(model)");
    expect(handlersSource).toContain("local seated, seatIssues, seatDebug = seatAllAccessories(model)");
    expect(handlersSource).toContain("seatIssues = seatIssues,");
    expect(handlersSource).toContain("seatDebug = seatDebug,");
    expect(handlersSource).toContain('via = "forced"');
    expect(handlersSource).toContain('via = "engine"');
    expect(handlersSource).toContain("entry.targetPos = cfPos(target)");
    expect(handlersSource).toContain("torsoPos = torsoPos,");
    expect(handlersSource).toContain("local function refitLayeredAccessories(model)");
    expect(handlersSource).toContain("local refit = refitLayeredAccessories(model)");
    expect(handlersSource).toContain("refit = refit,");
    expect(handlersSource).toContain("seated = seated,");
    expect(handlersSource).toContain("requestedRigType = requestedRigType.Name");
    expect(handlersSource).toContain("rigAdjusted = rigAdjusted");
    expect(handlersSource).toContain("model.Parent = (args.parent and workspace:FindFirstChild(args.parent)) or workspace");
    expect(handlersSource).toContain("local AVATAR_R6_ADAPTER = {");
    expect(handlersSource).toContain("local function mountR6Adapter(model, donor)");
    expect(handlersSource).toContain("local function portLayeredAccessories(model, donor)");
    expect(handlersSource).toContain("BuildKitAdapterWeld");
    expect(handlersSource).toContain("adapterParts = adapterParts");
    expect(handlersSource).toContain("layeredPorted = layeredPorted");
    expect(handlersSource).toContain('IsA("JointInstance")');
    expect(handlersSource).not.toContain("piece.Size = Vector3.new(size[1], size[2], size[3])");
  });

  it("persists avatar state and carries visibility controls through preview and Studio", () => {
    expect(avatarInsertRequest.safeParse({ assets: [], hideHead: true, hideFace: true }).success).toBe(true);
    expect(avatarHtml).toContain('id="hide-head"');
    expect(avatarHtml).toContain('id="hide-face"');
    expect(avatarSource).toContain('"buildkit.avatar.last.v1"');
    expect(avatarSource).toContain("localStorage.setItem");
    expect(avatarSource).toContain("hideHead,");
    expect(avatarSource).toContain("hideFace,");
    expect(avatarSource).toContain("DEFAULT_ANIMATION_IDS");
    expect(avatarSource).toContain("dance1: 507772104");
    expect(avatarSource).toContain("renderer.animatorW.loadAnimation");
    expect(handlersSource).toContain("local function applyAvatarVisibility(model, hideHead, hideFace)");
    expect(handlersSource).toContain("applyAvatarVisibility(model, args.hideHead, args.hideFace)");
  });

  it("keeps the visible Mirror part-limit contract live in source", () => {
    expect(indexSource).toContain('eventPath === "/mirror/options"');
    expect(indexSource).toContain('getMirrorOptions(bridge)');
    expect(mirrorOptionsSource).toContain("maxPartsLimit: MAX_SYNC_PARTS");
    expect(mirrorOptionsSource).toContain("restart Studio with the updated BuildKit plugin");
    expect(pollSource).toContain("local DEFAULT_SYNC_PARTS = 800");
    expect(pollSource).toContain("local MAX_SYNC_PARTS = 20000");
    expect(pollSource).toContain("if args.readOnly == true then return liveSyncStatus() end");
    expect(geometrySource).toContain("math.min(20000, math.max(0, math.floor(cap or 800)))");
  });

  it("validates the representative rbx_place request and pins its response shape without Studio", () => {
    expect(placeRegistration!.inputSchema!.safeParse(fixture.place.request).success).toBe(true);
    expect(placeRegistration!.inputSchema!.safeParse({ ...fixture.place.request, ground: true, groundTarget: "Workspace.Ground" }).success).toBe(true);
    const { ground: _ground, ...placeWithoutGround } = fixture.place.request;
    expect(placeRegistration!.inputSchema!.safeParse({ ...placeWithoutGround, groundTarget: "Workspace.Ground" }).success).toBe(false);
    expect(fixture.place.response).toMatchObject({
      verb: "line",
      prefab: "OakTrunk",
      placed: 3,
      skipped: 0,
      group: "Placements/OakLine",
    });
    expect(fixture.place.response.bounds.center).toHaveLength(3);
    expect(fixture.place.response.bounds.size).toHaveLength(3);
    expect(fixture.place.response.sample).toEqual(["OakTrunk_001", "OakTrunk_003"]);
    expect(handlersSource).toContain("verb = verb");
    expect(handlersSource).toContain("prefab = source.Name");
    expect(handlersSource).toContain("placed = #names");
    expect(handlersSource).toContain('group = (placementRoot and placementRoot.Name or "Placements") .. "/" .. groupName');
    expect(handlersSource).toContain("bounds = { center = p4Array(center), size = p4Array(size) }");
    expect(handlersSource).toContain("sample = sample");
  });

  it("keeps declarative map placement inside its dedicated ownership boundary", () => {
    expect(handlersSource).toContain("function handlers.map_apply(args)");
    expect(handlersSource).toContain('root = workspace:FindFirstChild("MapPlacements")');
    expect(handlersSource).toContain('prefix = "Map_" .. mapName .. "_"');
    expect(handlersSource).toContain('if #rules > 0 then palette = p4Palette() end');
    expect(handlersSource).toContain('if string.sub(child.Name, 1, #prefix) == prefix then');
    expect(handlersSource).toContain('placementArgs.name = prefix .. item.rule.id');
    expect(handlersSource).toContain('return recorded("BuildKit map " .. mapName');
  });

  it("pins the in-memory ground target surface and scoped placement contract", () => {
    const groundRegistration = registrations.get("rbx_ground_part");
    expect(groundRegistration?.inputSchema).toBeDefined();
    expect(groundRegistration?.inputSchema!.safeParse({ mode: "get" }).success).toBe(true);
    expect(groundRegistration?.inputSchema!.safeParse({ mode: "clear" }).success).toBe(true);
    expect(groundRegistration?.inputSchema!.safeParse({ mode: "set", target: "Workspace.Ground" }).success).toBe(true);
    expect(groundRegistration?.inputSchema!.safeParse({ mode: "set" }).success).toBe(false);
    expect(groundRegistration?.inputSchema!.safeParse({ mode: "clear", target: "Workspace.Ground" }).success).toBe(false);
    expect(indexSource).toContain('bridge.sendCommand("describe", { target: requested, depth: 0 }');
    expect(indexSource).toContain('eventPath === "/ground-part"');
    expect(indexSource).toContain('eventPath === "/mirror/ground-target"');
    expect(indexSource).toContain("groundTarget: groundTarget?.target ?? null");
    expect(indexSource).toContain("if (storedPlace !== activePlace) currentGroundTarget = null");
    expect(handlersSource).toContain('result.path = inst:GetFullName()');
    expect(handlersSource).toContain('result.isBasePart = inst:IsA("BasePart")');
    expect(handlersSource).toContain("result.hasGeometry = #partsOf(inst) > 0");
    expect(handlersSource).toContain("local function p4GroundTarget(value, label)");
    expect(handlersSource).toContain("local groundTarget = resolvedGroundTarget");
    expect(handlersSource).toContain("if doGround and not groundTarget and args.groundTarget ~= nil then");
    expect(handlersSource).toContain("Enum.RaycastFilterType.Include");
    expect(handlersSource).toContain("params.FilterDescendantsInstances = { groundTarget }");
    expect(handlersSource).toContain("if groundTarget then result.groundTarget = groundTarget:GetFullName() end");
    expect(handlersSource).toContain("p4PlacementRun(placementArgs, item.source, false, root, groundTarget)");
  });
});
