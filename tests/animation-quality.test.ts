import { it, expect } from 'vitest';
import { animationQuality } from '../viewer/animation-quality.js';
import { createActor, toAnimationProject } from '../viewer/animation-project.js';
import { animationToolHandler } from '../src/animation.js';
it('ranks suspicious hinges without changing or rejecting artistic animation', () => {
  const project = toAnimationProject(); project.actors = [createActor('R15')];
  const actor = project.actors[0], key = (rotation: number[]) => ({time:0,position:[0,0,0],rotation});
  actor.tracks.RightLowerArm = [key([-.7,0,0])];
  actor.tracks.LeftLowerLeg = [key([0,0,.5])];
  const before = structuredClone(project), report = animationQuality(project);
  expect(report.highestRank).toBe(3);
  expect(report.warnings.map(w => w.code)).toEqual(expect.arrayContaining(['reverse-hinge','hinge-off-axis']));
  expect(project).toEqual(before);
  expect(animationToolHandler({action:'validate',document:project})).toMatchObject({ok:true,quality:{advisory:true,highestRank:3}});
  actor.tracks.RightLowerArm = [key([.7,0,0])]; actor.tracks.LeftLowerLeg = [key([-.7,0,0])];
  expect(animationQuality(project).totalFindings).toBe(0);
});
