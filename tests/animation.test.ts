import { describe, expect, it } from "vitest";
import { animationHttpHandler, animationOperations, defaultAnimation, exportKeyframeSequence, sampleAnimation, validateAnimationDocument } from "../src/animation.js";

describe("animation authoring", () => {
  it("ships a usable authored R15 sequence with real joint poses", () => {
    const document = defaultAnimation("R15");
    expect(document.keyframes).toHaveLength(3);
    expect(document.keyframes[1].poses.RightUpperArm.rotation[2]).toBeCloseTo(-0.9);
    expect(sampleAnimation(document, 0.4).RightUpperArm.rotation[2]).toBeCloseTo(-0.45);
  });

  it("exports a timed hierarchical KeyframeSequence", () => {
    const sequence = exportKeyframeSequence(defaultAnimation("R6"));
    expect(sequence.className).toBe("KeyframeSequence");
    expect(sequence.children.map((frame) => frame.properties.Time)).toEqual([0, 0.8, 1.6]);
    const root = sequence.children[0].children.find((pose) => pose.name === "HumanoidRootPart");
    const torso = root?.children.find((pose) => pose.name === "Torso");
    expect(torso?.children.some((pose) => pose.name === "Head")).toBe(true);
  });

  it("applies easing independently per pose", () => {
    const document = defaultAnimation("R6");
    document.keyframes[1].poses.Torso.easing = { style: "Cubic", direction: "In" };
    document.keyframes[1].poses.Torso.rotation = [1, 0, 0];
    document.keyframes[1].poses["Right Arm"].easing = { style: "Linear", direction: "Out" };
    const sample = sampleAnimation(document, 0.4);
    expect(sample.Torso.rotation[0]).toBeCloseTo(0.125);
    expect(sample["Right Arm"].rotation[2]).toBeCloseTo(-0.45);
  });

  it("returns the registered plugin command and preserves local CFrame rotation", () => {
    const document = defaultAnimation();
    const operations = animationOperations(document, "ServerStorage");
    expect(operations.command.action).toBe("animation_apply");
    expect(operations.command.args.parent).toBe("ServerStorage");
    expect(operations.command.args.rig).toBe("R15");
    expect(operations.sequence.children[1].properties.Time).toBe(0.8);
    const arm = operations.sequence.children[1].children.find((pose) => pose.name === "HumanoidRootPart")?.children.find((pose) => pose.name === "LowerTorso")?.children.find((pose) => pose.name === "UpperTorso")?.children.find((pose) => pose.name === "RightUpperArm");
    expect(arm?.properties.CFrame).toEqual({ position: [0, 0, 0], rotation: [0, 0, -0.9] });
    expect(() => validateAnimationDocument({ ...document, keyframes: [{ ...document.keyframes[0], poses: { Nope: document.keyframes[0].poses.HumanoidRootPart } }] })).toThrow(/unknown R15 joint/);
    expect(animationHttpHandler("GET", {}).status).toBe(405);
  });

  it("matches browser/server sampling and clamps non-looping clips", async () => {
    const document = defaultAnimation("R15");
    document.looping = false;
    document.keyframes[1].poses.RightUpperArm.easing = { style: "Cubic", direction: "In" };
    const serverPose = sampleAnimation(document, 2);
    // This module is the browser's source of truth; import it here to prevent drift.
    // @ts-expect-error shared browser/server ESM module intentionally has no declaration file.
    const model = await import("../viewer/animation-model.js");
    const browserPose = model.sampleAnimation(document, 2);
    expect(serverPose.RightUpperArm.rotation).toEqual(browserPose.RightUpperArm.rotation);
    expect(serverPose.RightUpperArm.rotation[2]).toBeCloseTo(0);
    expect(model.RIG_BINDINGS.R15.RightUpperArm.position).toEqual([1.3, 1, 0]);
    expect(model.RIG_BINDINGS.R15.RightLowerArm.position).toEqual([0, -1.1, 0]);
    expect(model.RIG_BINDINGS.R15.RightUpperArm.c0.position).toEqual([1.3, 1, 0]);
    expect(model.RIG_BINDINGS.R15.RightUpperArm.c1.position).toEqual([0, 0, 0]);
  });
});
