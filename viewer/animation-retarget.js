import { Euler, Quaternion, Vector3 } from 'three';
import { createActor, sampleActor, rotationQuaternion, validateProject } from './animation-project.js';

const chains = {
  HumanoidRootPart:['HumanoidRootPart'], Torso:['LowerTorso','UpperTorso'], Head:['Head'],
  'Left Arm':['LeftUpperArm','LeftLowerArm','LeftHand'], 'Right Arm':['RightUpperArm','RightLowerArm','RightHand'],
  'Left Leg':['LeftUpperLeg','LeftLowerLeg','LeftFoot'], 'Right Leg':['RightUpperLeg','RightLowerLeg','RightFoot'],
};
export function retargetAnimation(input, actorId, rig) {
  const project = structuredClone(validateProject(input)), actor = project.actors.find(item => item.id === actorId);
  if (!actor || !['R6','R15'].includes(rig)) throw Error('Choose an avatar and a supported rig');
  if (actor.rig === rig) return project;
  const tracks = createActor(rig).tracks;
  for (const [r6, chain] of Object.entries(chains)) {
    if (rig === 'R15') { tracks[chain[0]] = structuredClone(actor.tracks[r6] || []); continue; }
    const active = chain.filter(joint => actor.tracks[joint]?.length);
    if (active.length <= 1) { tracks[r6] = structuredClone(actor.tracks[active[0]] || []); continue; }
    // Best-effort local-delta collapse, not bind-pose IK: R6 cannot retain elbow/knee articulation.
    const times = [...new Set(active.flatMap(joint => actor.tracks[joint].map(key => key.time)))].sort((a,b) => a-b);
    if (times.length > 500) throw Error('Converted track exceeds 500 keys; simplify it before converting');
    tracks[r6] = times.map(time => {
      const pose = sampleActor(actor, time), rotation = new Quaternion(), position = new Vector3();
      for (const joint of active) {
        position.add(new Vector3(...pose[joint].position).applyQuaternion(rotation));
        rotation.multiply(rotationQuaternion(pose[joint].rotation));
      }
      const euler = new Euler().setFromQuaternion(rotation, 'XYZ');
      const comment = active.flatMap(joint => actor.tracks[joint].filter(key => key.time === time && key.comment).map(key => joint + ': ' + key.comment)).join('\n');
      return {time, position:position.toArray(), rotation:[euler.x,euler.y,euler.z], easing:{style:'Linear',direction:'In'}, ...(comment ? {comment} : {})};
    });
  }
  for (const cue of project.vfx || []) if (cue.actorId === actorId) {
    cue.joint = rig === 'R15' ? chains[cue.joint][0] : Object.entries(chains).find(([, chain]) => chain.includes(cue.joint))[0];
  }
  actor.rig = rig; actor.tracks = tracks;
  if (actor.outfit) actor.outfit.rigType = rig;
  return validateProject(project);
}
