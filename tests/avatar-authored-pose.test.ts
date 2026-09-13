import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { expect, it } from "vitest";

it('treats an empty Studio pose as neutral and converts authored degrees at the avatar boundary',()=>{
  const source=readFileSync(new URL('../viewer/stage-avatar.js',import.meta.url),'utf8');
  const body=source.slice(source.indexOf('export function stagePoseToRadians('),source.indexOf('export function stagePoseFromRadians(')).replace('export ','');
  const context:any={THREE:{MathUtils:{degToRad:(v:number)=>v*Math.PI/180}},invertPose:(pose:any)=>pose};
  runInNewContext(body,context);
  expect(context.stagePoseToRadians({})).toBeUndefined();
  expect(context.stagePoseToRadians(undefined)).toBeUndefined();
  expect(context.stagePoseToRadians({Elbow:{rotation:[90,0,0]}}).poses.Elbow.rotation[0]).toBeCloseTo(Math.PI/2);
});

it("restores the original pose across edits and rejects ambiguous joints and repeated aliases atomically", () => {
  const source = readFileSync(new URL("../viewer/avatar.js", import.meta.url), "utf8");
  const body = source.slice(source.indexOf("function currentMotors("), source.indexOf("function listAuthoredJoints("));
  const motor = (name = "Shoulder") => {
    const values: any = { Name: name, Transform: 0, Part1: { PropOrDefault: () => "Arm" } };
    return { className: "Motor6D", HasProperty: () => true, PropOrDefault: (key: string) => values[key], Prop: (key: string) => values[key], setProperty: (key: string, value: unknown) => { values[key] = value; } };
  };
  const first = motor();
  const descendants = [first];
  const context: any = { renderer: { currentRig: { GetDescendants: () => descendants } }, authoredJointState: new Map(), authoredCFrame: (value: unknown) => value };
  runInNewContext(body, context);
  context.applyAuthoredJointTransforms({ Shoulder: 1 });
  context.applyAuthoredJointTransforms({ Arm: 2 });
  context.clearAuthoredJointTransforms();
  expect(first.Prop("Transform")).toBe(0);
  expect(context.applyAuthoredJointTransforms({ Shoulder: 1, Arm: 2 }).applied).toHaveLength(0);
  expect(first.Prop("Transform")).toBe(0);
  descendants.push(motor());
  expect(context.applyAuthoredJointTransforms({ Shoulder: 1 }).rejected[0].reason).toMatch(/ambiguous/);
  expect(context.applyAuthoredJointTransforms({ Arm: 1 }).rejected[0].reason).toMatch(/ambiguous/);
});
