import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { toAnimationProject, createActor, validateProject, sampleActor, sampleCamera, upsertKey, moveKey, formatTime, rotationQuaternion } from "../viewer/animation-project.js";
import { exportAnimationProject, animationProjectFiles } from "../src/animation-project.js";
import { animationOperations, animationHttpHandler } from "../src/animation.js";

describe("multi-avatar timeline", () => {
  it('copies legacy library vector strings without mutating saved parts', () => {
    const project = toAnimationProject();
    project.props = [{source:'library',name:'Legacy',position:[0,0,0],rotation:[0,0,0],scale:1,size:[2,2,2],colour:'ffffff',ops:[{action:'build',args:{center:'0 0 0',parts:[{shape:'box',pos:'1 2 3',size:'2, 3, 4',color:'100 120 140'}]}}]}] as any;
    const before = structuredClone(project);
    const normalized = validateProject(project);
    expect(normalized.props![0].ops![0].args.parts[0].pos).toEqual([1,2,3]);
    expect(normalized.props![0].ops![0].args.parts[0].size).toEqual([2,3,4]);
    expect(project).toEqual(before);
    (project.props![0].ops![0].args.parts[0] as any).pos = '1 NaN 3';
    expect(() => validateProject(project)).toThrow();
  });
  it('roundtrips isolated scene props without changing avatar tracks', () => {
    const project = toAnimationProject(), tracks = structuredClone(project.actors[0].tracks);
    project.props = [{ source:'library', name:'Crate', position:[1,2,3], rotation:[0,45,0], scale:1, size:[2,2,2], colour:'ffffff', ops:[{action:'build', args:{kind:'prop', center:[0,0,0], parts:[{shape:'box',pos:[0,0,0],size:[2,2,2],color:[100,120,140]}]}}] }];
    expect(validateProject(project).props).toEqual(project.props);
    expect(exportAnimationProject(project).project.actors[0].tracks).toEqual(tracks);
    const invalid = structuredClone(project); invalid.props![0].scale = -1;
    expect(() => validateProject(invalid)).toThrow(/scale/);
  });
  it("samples independent tracks and shortest-path quaternion rotation with easing", () => {
    const project = toAnimationProject(), actor = createActor("R6"); project.actors = [actor];
    actor.tracks.Head = [{ time: 0, position: [0, 0, 0], rotation: [0, 0, 170 * Math.PI / 180] }, { time: 1, position: [8, 0, 0], rotation: [0, 0, -170 * Math.PI / 180], easing: { style: "Cubic", direction: "In" }, comment: "Turn" }];
    const sample = sampleActor(actor, .5);
    expect(sample.Head.position[0]).toBeCloseTo(1);
    const q = rotationQuaternion(sample.Head.rotation).toArray();
    expect(Math.abs(q[2])).toBeGreaterThan(.99);
    expect(sample.Torso.position).toEqual([0, 0, 0]);
    const other = createActor("R15", "second"); project.actors.push(other);
    expect(sampleActor(other, .5).Head.rotation).toEqual([0, 0, 0]);
    expect(validateProject(project)).toEqual(project);
  });

  it("captures camera rotation/FOV and rejects invalid or duplicate keys without losing the old key", () => {
    const project = toAnimationProject();
    project.camera.keyframes = [{ time: 0, position: [2, 5, -3], quaternion: [0, 0, 0, 1], fov: 60 }, { time: 1, position: [4, 5, -3], quaternion: [0, 1, 0, 0], fov: 80, comment: "Shoulder" }];
    expect(sampleCamera(project, .5)?.position).toEqual([3, 5, -3]);
    expect(sampleCamera(project, .5)?.fov).toBe(70);
    expect(() => moveKey(project.camera.keyframes, 0, 1)).toThrow(/occupies/);
    expect(project.camera.keyframes[0].time).toBe(0);
    upsertKey(project.camera.keyframes, { ...project.camera.keyframes[1], comment: "Revised" });
    expect(project.camera.keyframes).toHaveLength(2);
    expect(project.camera.keyframes[1].comment).toBe("Revised");
    expect(formatTime(61.5, 30)).toBe("01:01:15");
    for (const bad of [() => project.actors.push(project.actors[0]), () => project.camera.keyframes[0].quaternion = [0, 0, 0, 0], () => project.camera.keyframes[0].time = NaN]) {
      const before = structuredClone(project); bad(); expect(() => validateProject(project)).toThrow(); Object.assign(project, before);
    }
  });

  it("exports each actor as a native, linear-baked sequence with comments and a camera companion", () => {
    const project = toAnimationProject(); project.actors.push(createActor("R6", "second"));
    project.actors[0].tracks.RightUpperArm[1].comment = '<note & "cue">';
    project.actors[0].tracks.RightUpperArm[1].easing = { style: "Back", direction: "InOut" };
    project.camera.keyframes = [{ time: 0, position: [1, 4, 2], quaternion: [0, 0, 0, 1], fov: 55 }, { time: 1, position: [3, 4, 2], quaternion: [0, 0, 0, 1], fov: 65 }];
    const result = exportAnimationProject(project);
    expect(result.sequences).toHaveLength(2);
    expect(result.sequences[0].sequence.properties.Loop).toBe(true);
    expect(result.sequences[0].sequence.children).toHaveLength(49);
    const all = (node: any): any[] => [node, ...node.children.flatMap(all)];
    const poses = all(result.sequences[0].sequence).filter(n => n.className === "Pose");
    expect(poses.every(n => n.properties.EasingStyle === "Linear")).toBe(true);
    expect(all(result.sequences[1].sequence).filter(n => n.className === "Pose").every(n => n.properties.Weight === 0)).toBe(true);
    const files = animationProjectFiles(project);
    expect(files.filter(f => f.name.endsWith(".rbxmx"))).toHaveLength(2);
    const xml = files.find(f => f.name.endsWith(".rbxmx"))!.source;
    expect(xml).toContain('class="KeyframeSequence"'); expect(xml).toContain('name="Loop">true');
    expect(xml).toContain('&lt;note &amp; &quot;cue&quot;&gt;'); expect(xml).not.toContain('class="Script"');
    expect(files.find(f => f.name === "CameraPlayer.luau")?.source).toContain("oldType, oldFrame, oldFov");
    expect(files.find(f => f.name === "CameraPlayer.luau")?.source).toContain("camera.FieldOfViewMode = Enum.FieldOfViewMode.Vertical");
    expect(files.find(f => f.name === "CameraPlayer.luau")?.source).toContain("camera.FieldOfViewMode = oldFovMode");
    expect(animationOperations(project).command.args.sequences).toHaveLength(2);
    expect(animationHttpHandler("POST", { action: "validate", document: project }).status).toBe(200);
  });

  it("keeps exact off-grid key times and refuses oversized baking before allocating poses", () => {
    const project = toAnimationProject(); project.actors[0].tracks.Head = [{ time: .123, position: [0, 0, 0], rotation: [0, 0, 0] }];
    expect(exportAnimationProject(project).sequences[0].sequence.children.some(frame => frame.properties.Time === .123)).toBe(true);
    project.duration = 600; project.fps = 60;
    expect(() => exportAnimationProject(project)).toThrow(/100,000/);
  });

  it("holds the old shot until a camera cut and preserves the cut in native playback", () => {
    const project = toAnimationProject();
    project.camera.keyframes = [{ time: 0, position: [0, 4, -8], quaternion: [0, 0, 0, 1], fov: 60 }, { time: .713, position: [2, 4, 0], quaternion: [0, 1, 0, 0], fov: 96, cut: true }];
    expect(sampleCamera(project, .712)?.position).toEqual([0, 4, -8]);
    expect(sampleCamera(project, .713)?.position).toEqual([2, 4, 0]);
    expect(exportAnimationProject(project).camera.find(frame => frame.time === .713)?.cut).toBe(true);
    expect(animationProjectFiles(project).find(file => file.name === "CameraPlayer.luau")?.source).toContain("if b[4] and alpha < 1 then alpha = 0 end");
    (project.camera.keyframes[1] as any).cut = "yes";
    expect(() => validateProject(project)).toThrow(/cut must be boolean/);
  });

  it("compiles the Studio bridge and generated camera module as real Luau", async () => {
    const { LuauState } = await import("../viewer/vendor/luau-web/src/index.js?runtime=asyncify");
    const state = await LuauState.createAsync();
    try {
      const project = toAnimationProject();
      project.camera.keyframes = [{ time: 0, position: [1, 4, 2], quaternion: [0, 0, 0, 1], fov: 55 }];
      for (const looping of [true, false]) {
        project.looping = looping;
        const source = animationProjectFiles(project).find(file => file.name === "CameraPlayer.luau")!.source;
        expect(typeof state.loadstring(source, "CameraPlayer", true)).toBe("function");
      }
      expect(typeof state.loadstring(readFileSync(new URL("../plugin/src/135-animation.luau", import.meta.url), "utf8"), "Animation", true)).toBe("function");
    } finally { state.destroy(); }
  });
});
