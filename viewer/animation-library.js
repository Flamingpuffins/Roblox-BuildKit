import { toAnimationProject, validateProject, createActor } from './animation-project.js';
import { retargetAnimation } from './animation-retarget.js';

export function emptyAnimationProject() {
  return validateProject({version:2,name:'Untitled animation',duration:3,fps:30,looping:false,actors:[createActor()],camera:{keyframes:[]},editorCamera:{position:[0,3,-12],target:[0,3,0],fov:60},props:[],vfx:[]});
}

export function animationOntoAvatar(current, saved, targetId, sourceId) {
  const result = validateProject(current), source = toAnimationProject(saved);
  const target = result.actors.find(actor => actor.id === targetId);
  const actor = source.actors.find(actor => actor.id === sourceId);
  if (!target || !actor) throw Error('Select a target avatar and a saved animation actor first');
  const retargeted = retargetAnimation(source, actor.id, target.rig);
  const converted = retargeted.actors.find(item => item.id === actor.id);
  target.tracks = structuredClone(converted.tracks); target.priority = converted.priority;
  // Replace this avatar's cues; keep other actors and destination world effects.
  result.vfx = (result.vfx || []).filter(cue => cue.actorId !== targetId);
  const ids = new Set(result.vfx.map(cue => cue.id));
  for (const cue of retargeted.vfx || []) {
    if (cue.actorId !== null && cue.actorId !== actor.id) continue;
    const copy = structuredClone(cue); copy.actorId = cue.actorId === null ? null : targetId;
    const base = copy.id.slice(0,48); let suffix = 1;
    while (ids.has(copy.id)) copy.id = `${base}-${suffix++}`;
    ids.add(copy.id); result.vfx.push(copy);
  }
  result.props = [...(result.props || []), ...structuredClone(source.props || [])];
  if (source.camera.keyframes.length) result.camera = structuredClone(source.camera);
  // Outfit and scene placement belong to the selected destination avatar.
  result.duration = Math.max(result.duration, source.duration);
  return validateProject(result);
}
