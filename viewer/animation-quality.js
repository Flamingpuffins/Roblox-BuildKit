import { toAnimationProject, sampleJointTrack, rotationQuaternion } from './animation-project.js';

// Artistic thresholds for standard BuildKit R15 local axes; not medical limits or IK.
export function animationQuality(input) {
  const project = toAnimationProject(input), findings = new Map();
  let sampledPoses = 0;
  function flag(actor, joint, time, code, rank, measured, message) {
    const id = actor.id + ':' + joint + ':' + code, previous = findings.get(id);
    if (!previous || rank > previous.rank || (rank === previous.rank && Math.abs(measured) > Math.abs(previous.measured)))
      findings.set(id, {rank, severity:['','info','warning','review'][rank], actorId:actor.id, joint, time, code, measured:Number(measured.toFixed(2)), message, confidence:'heuristic'});
  }
  for (const actor of project.actors) {
    if (actor.rig === 'R6') flag(actor,'Torso',0,'limited-articulation',1,0,'R6 has no independent elbows or knees; inspect the whole-limb silhouette.');
    for (const [joint, frames] of Object.entries(actor.tracks)) {
      const times = new Set(frames.map(key => key.time));
      for (let i=1;i<frames.length;i++) for (const fraction of [.25,.5,.75]) times.add(frames[i-1].time + (frames[i].time-frames[i-1].time)*fraction);
      for (const time of times) {
        sampledPoses++;
        const pose = sampleJointTrack(frames,time), degrees = pose.rotation.map(value => ((value*180/Math.PI+180)%360+360)%360-180);
        if (actor.rig === 'R15' && /LowerArm|LowerLeg/.test(joint)) {
          const bend = degrees[0] * (joint.endsWith('LowerArm') ? 1 : -1);
          if (bend < -8) flag(actor,joint,time,'reverse-hinge',bend < -25 ? 3 : 2,bend,'Possible backwards hinge. Verify local axes; standard elbows bend +X, knees -X.');
          if (bend > 145) flag(actor,joint,time,'deep-flexion',bend > 165 ? 3 : 2,bend,'Deep hinge flexion; inspect overlap and reduce compression if unintended.');
          const offAxis = Math.max(Math.abs(degrees[1]),Math.abs(degrees[2]));
          if (offAxis > 20) flag(actor,joint,time,'hinge-off-axis',offAxis > 45 ? 3 : 2,offAxis,'Possible sideways elbow/knee bend or twist. Move most rotation to shoulder/hip.');
        }
        if (joint === 'Head' && Math.max(...degrees.map(Math.abs)) > 75) flag(actor,joint,time,'neck-extreme',2,Math.max(...degrees.map(Math.abs)),'Large neck rotation; share the turn with the torso.');
        const displacement = Math.hypot(...pose.position);
        if (!['HumanoidRootPart','LowerTorso','Torso'].includes(joint) && displacement > .15) flag(actor,joint,time,'joint-separation',displacement > .5 ? 3 : 2,displacement,'Joint-local translation may separate body pieces; prefer rotation unless stretch is intentional.');
      }
      for (let i=1;i<frames.length;i++) {
        const speed = rotationQuaternion(frames[i-1].rotation).angleTo(rotationQuaternion(frames[i].rotation))*180/Math.PI/(frames[i].time-frames[i-1].time);
        if (speed > 720) flag(actor,joint,frames[i].time,'fast-transition',speed > 1440 ? 3 : 2,speed,'High average angular speed (degrees/second); inspect for a pop or retain for a deliberate impact.');
      }
    }
  }
  const warnings = [...findings.values()].sort((a,b) => b.rank-a.rank || a.time-b.time);
  return {profile:'standard-buildkit-r15-v1', advisory:true, highestRank:warnings[0]?.rank || 0, sampledPoses, totalFindings:warnings.length,
    limitations:'Artistic review aid. Checks keys and quarter-interval samples, not every instant. Custom bind axes may invalidate hinge signs. No collision, foot-contact, balance or anatomical certification.', warnings};
}
