export const RIG_JOINTS = {
  R6: ["HumanoidRootPart", "Torso", "Head", "Left Arm", "Right Arm", "Left Leg", "Right Leg"],
  R15: [
    "HumanoidRootPart", "LowerTorso", "UpperTorso", "Head", "LeftUpperArm", "LeftLowerArm", "LeftHand",
    "RightUpperArm", "RightLowerArm", "RightHand", "LeftUpperLeg", "LeftLowerLeg", "LeftFoot",
    "RightUpperLeg", "RightLowerLeg", "RightFoot",
  ],
};

export const RIG_PARENTS = {
  R6: { HumanoidRootPart: null, Torso: "HumanoidRootPart", Head: "Torso", "Left Arm": "Torso", "Right Arm": "Torso", "Left Leg": "Torso", "Right Leg": "Torso" },
  R15: {
    HumanoidRootPart: null, LowerTorso: "HumanoidRootPart", UpperTorso: "LowerTorso", Head: "UpperTorso",
    LeftUpperArm: "UpperTorso", LeftLowerArm: "LeftUpperArm", LeftHand: "LeftLowerArm",
    RightUpperArm: "UpperTorso", RightLowerArm: "RightUpperArm", RightHand: "RightLowerArm",
    LeftUpperLeg: "LowerTorso", LeftLowerLeg: "LeftUpperLeg", LeftFoot: "LeftLowerLeg",
    RightUpperLeg: "LowerTorso", RightLowerLeg: "RightUpperLeg", RightFoot: "RightLowerLeg",
  },
};

// Joint-local bind pivots are represented as Motor6D-style C0/C1 transforms.
// Geometry offsets are from the joint pivot, not from the rig origin.
const part = (position, geometry, geometryOffset = [0, 0, 0], visible = true) => ({
  c0: { position, rotation: [0, 0, 0] },
  c1: { position: [0, 0, 0], rotation: [0, 0, 0] },
  position, geometry, geometryOffset, visible,
});
export const RIG_BINDINGS = {
  R6: {
    HumanoidRootPart: part([0, 0, 0], [0, 0, 0], [0, 0, 0], false), Torso: part([0, 0, 0], [2, 2, 1]), Head: part([0, 1.5, 0], [1.2, 1.2, 1.2], [0, .6, 0]),
    "Left Arm": part([-1.5, .8, 0], [.8, 2.8, .8], [0, -1.0, 0]), "Right Arm": part([1.5, .8, 0], [.8, 2.8, .8], [0, -1.0, 0]),
    "Left Leg": part([-.5, -1.1, 0], [.9, 3.2, .9], [0, -1.6, 0]), "Right Leg": part([.5, -1.1, 0], [.9, 3.2, .9], [0, -1.6, 0]),
  },
  R15: {
    HumanoidRootPart: part([0, 0, 0], [0, 0, 0], [0, 0, 0], false), LowerTorso: part([0, 0, 0], [2, 1.3, 1], [0, .65, 0]), UpperTorso: part([0, 1.3, 0], [2.2, 1.4, 1], [0, .7, 0]), Head: part([0, 1.4, 0], [1.25, 1.25, 1.25], [0, .6, 0]),
    LeftUpperArm: part([-1.3, 1.0, 0], [.7, 1.1, .7], [0, -.55, 0]), LeftLowerArm: part([0, -1.1, 0], [.65, 1.1, .65], [0, -.55, 0]), LeftHand: part([0, -1.0, 0], [.7, .7, .7], [0, -.35, 0]),
    RightUpperArm: part([1.3, 1.0, 0], [.7, 1.1, .7], [0, -.55, 0]), RightLowerArm: part([0, -1.1, 0], [.65, 1.1, .65], [0, -.55, 0]), RightHand: part([0, -1.0, 0], [.7, .7, .7], [0, -.35, 0]),
    LeftUpperLeg: part([-.65, 0, 0], [.85, 1.4, .85], [0, -.7, 0]), LeftLowerLeg: part([0, -1.4, 0], [.75, 1.5, .75], [0, -.75, 0]), LeftFoot: part([0, -1.5, -.25], [.8, .55, 1.35]),
    RightUpperLeg: part([.65, 0, 0], [.85, 1.4, .85], [0, -.7, 0]), RightLowerLeg: part([0, -1.4, 0], [.75, 1.5, .75], [0, -.75, 0]), RightFoot: part([0, -1.5, -.25], [.8, .55, 1.35]),
  },
};

export const IDENTITY_POSE = { position: [0, 0, 0], rotation: [0, 0, 0], easing: { style: "Linear", direction: "Out" } };
export const clone = (value) => structuredClone(value);

export function defaultAnimation(rig = "R15") {
  const poses = Object.fromEntries(RIG_JOINTS[rig].map((joint) => [joint, clone(IDENTITY_POSE)]));
  const wave = clone(poses);
  (wave.RightUpperArm || wave["Right Arm"]).rotation = [0, 0, -0.9];
  return { version: 1, name: "Wave", rig, duration: 1.6, looping: true, priority: "Action", keyframes: [{ time: 0, poses }, { time: .8, poses: wave }, { time: 1.6, poses: clone(poses) }] };
}

export function ease(value, easingValue = IDENTITY_POSE.easing) {
  const t = Math.max(0, Math.min(1, value));
  let curve = t;
  if (easingValue.style === "Cubic") curve = t ** 3;
  else if (easingValue.style === "Sine") curve = 1 - Math.cos(t * Math.PI / 2);
  else if (easingValue.style === "Back") curve = t * t * (2.7 * t - 1.7);
  if (easingValue.direction === "Out") return 1 - ease(1 - t, { ...easingValue, direction: "In" });
  if (easingValue.direction === "InOut") return t < .5 ? ease(t * 2, { ...easingValue, direction: "In" }) / 2 : 1 - ease((1 - t) * 2, { ...easingValue, direction: "In" }) / 2;
  return curve;
}

const blend = (a, b, t) => a.map((value, index) => value + (b[index] - value) * t);
export function sampleAnimation(document, time) {
  const frames = document.keyframes;
  const t = document.looping ? ((time % document.duration) + document.duration) % document.duration : Math.max(0, Math.min(document.duration, time));
  const index = frames.findIndex((frame) => frame.time >= t);
  const right = index < 0 ? frames.at(-1) : frames[index];
  const left = index <= 0 ? frames[0] : frames[index - 1];
  const rawAmount = right.time === left.time ? 0 : (t - left.time) / (right.time - left.time);
  return Object.fromEntries(RIG_JOINTS[document.rig].map((joint) => {
    const a = left.poses[joint] || IDENTITY_POSE, b = right.poses[joint] || a, amount = ease(rawAmount, b.easing);
    return [joint, { position: blend(a.position, b.position, amount), rotation: blend(a.rotation, b.rotation, amount), easing: b.easing }];
  }));
}
