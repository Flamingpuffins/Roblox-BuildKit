---
name: buildkit-character-animation
description: Build and save avatar outfits and author R6/R15 joint animations in BuildKit Avatar and Animation workspaces, including export and scoped Studio insertion.
---

# BuildKit characters and animation

Discover and enable `rbx_avatar_library`, `rbx_avatar_insert`, and `rbx_animation`
as needed. Use the running Avatar/Animation pages for visual authoring. An outfit,
an authored animation document, an inserted rig, and a published animation asset
are different artifacts; name which one the user wants.

## Avatar outfits

For custom cosmetic geometry, use `buildkit-mesh-studio` (guidance path
`skills/buildkit-mesh-studio/SKILL.md`). Its Avatar Library/user imports are locked,
non-exported static fitting references, not rigging, skinning or multi-pose fit
certification. Keep outfit authoring here; verify cosmetic fit in native poses.

- Read `rbx_avatar_library({action:"list"})` before recreating an outfit. Save with
  `action:"save", name, outfit`. Saving the same name, case-insensitively, replaces
  that saved outfit. Do not overwrite unrelated entries to make a temporary test.
- Outfit `assets` contain numeric `id`, `typeId`, optional layered `order`, and
  optional display `name` for library entries. Use actual catalog metadata; bundle
  IDs must be resolved to their contents, not passed as wearable asset IDs.
- Select `rigType:"R6"|"R15"` intentionally. `bodyColors` contains optional head,
  torso, leftArm/rightArm/leftLeg/rightLeg hex colors. Size scales height/width/head/
  depth use 0.1–3; proportion/bodyType are 0–1 blends. These are validation limits,
  not a guarantee every avatar body supports every combination.
- `hideHead` and `hideFace` are separate controls. Gear can appear in catalog search
  but is not a wearable HumanoidDescription slot. Animation/emote items play rather
  than becoming accessories. Preserve those distinctions when handling results.
- Inspect front, side, and a pose for layering, head/face behavior, silhouette,
  scale, and clipping. A browser failure or placeholder is not a valid final outfit.

Saving only updates the outfit library. To insert, pass the supported outfit fields
to `rbx_avatar_insert`, stripping library-only metadata such as each asset's name,
and choose `name`, `parent`, `position`, and anchoring deliberately. Check `rbx_status`
and the intended place first. Read back the rig, appearance, and asset failures.
Previewing an outfit neither purchases items nor proves experience permissions.

## Animation document

`rbx_animation` supports `state`, `save`, `validate`, `export`, and `insert`.
Read `state` first. It is the saved document, not an open browser's unsaved edit.
Model saves load when the page reloads; don't reload over user work silently.

The page is named **Animator**. Select an existing actor, select an Avatar Library
preset, then Replace selected avatar to retain animation. R6/R15 conversion is
approximate: preserve the original, inspect intermediate poses, and do not claim
lossless round-tripping. Actor rows collapse and selected actors highlight in the
renderer. History supports undo/redo and ranked pose advisories.

The browser's Animator Library saves named projects and imports avatar, Stage/Mirror
prop, and VFX snapshots. Those project-library actions are not `rbx_animation` actions;
its `save` updates the current saved document. Keep explicit source/export checkpoints
when working only through MCP. Prop/VFX snapshots do not update when their source changes.

The editor uses `version:2`: `name`, `duration` (seconds), `fps` (1–60), `looping`,
`actors` (1–8), and `camera:{keyframes:[]}`. Each actor has a unique safe `id`,
`name`, `rig`, `priority`, world `position`/`rotation`, optional saved `outfit`, and
`tracks` keyed by body part. Each joint track contains ordered, unique keys with
`time`, joint-local `position`/`rotation`, optional `easing`, and optional `comment`
(up to 2,000 characters). Rotations use XYZ radians; the editor shows degrees.
Each joint has its own timing. Do not key every limb merely to change one hand.

```json
{
  "version": 2, "name": "Shoulder shot", "duration": 2, "fps": 30, "looping": false,
  "actors": [{
    "id": "speaker", "name": "Speaker", "rig": "R6", "priority": "Action",
    "position": [0,0,0], "rotation": [0,0,0],
    "tracks": {"Head": [
      {"time": 0, "position": [0,0,0], "rotation": [0,0,0]},
      {"time": 1, "position": [0,0,0], "rotation": [0,0.4,0],
       "easing": {"style":"Sine","direction":"InOut"}, "comment":"Look toward the listener"}
    ]}
  }],
  "camera": {"keyframes": [
    {"time":0,"position":[2,4,-3],"quaternion":[0,0,0,1],"fov":60,"comment":"Opening camera"}
  ]}
}
```

Camera keys store world `position`, normalized `[x,y,z,w]` quaternion, FOV (10–120),
time, easing and comments. Navigate the actual editor camera to the desired view,
then use **Key current camera view**. Do not substitute the orbit target or an
avatar-relative guess for camera state. Leave playback/Preview camera track before
capturing another view. Preview interpolates position, quaternion and FOV together.

The timer is minutes:seconds:frames. Scrubbing/frame stepping uses project FPS;
select a diamond to edit its time, easing or comment. A destination key's easing
controls the interval arriving at that key. Key moves reject occupied times.
Rotation interpolates by shortest-path quaternion; add intermediate keys for spins
greater than 180 degrees. Undo/redo includes track edits, cameras and avatars.

### Legacy imports

Version 1 remains accepted and converts into the editor's independent tracks.
A legacy document has `version:1`, `name`, `rig`, `duration` in seconds, `looping`,
`priority`, and ordered `keyframes`. Each frame has `time` and `poses`, keyed by
rig part/joint name, with `position` and `rotation` numeric triples. Rotations are
joint-local radians, not world Euler degrees. Optional per-pose easing uses
`style:"Linear"|"Cubic"|"Sine"|"Back"` and `direction:"In"|"Out"|"InOut"`.

```json
{
  "version": 1, "name": "R6 wave study", "rig": "R6", "duration": 1,
  "looping": true, "priority": "Action",
  "keyframes": [
    {"time": 0, "poses": {"Right Arm": {"position": [0,0,0], "rotation": [0,0,0]}}},
    {"time": 0.5, "poses": {"Right Arm": {"position": [0,0,0], "rotation": [0,0,-0.9]}}},
    {"time": 1, "poses": {"Right Arm": {"position": [0,0,0], "rotation": [0,0,0]}}}
  ]
}
```

Pass the document under `document` to `validate` before saving/exporting. R6 uses
`Torso`, `Left Arm`, etc.; R15 uses `LowerTorso`, `UpperTorso`, segmented limbs,
hands and feet. Both include `HumanoidRootPart` and `Head`. Do not rename joints
to motor names. Duration is positive and at most 600 seconds. V1 allows 500 frames;
V2 allows 500 keys per track and 12,000 keys total. Inspect omitted joints and loop
seams, not only key poses. Actor placement is scene placement, not baked joint motion.

`export` saves one native `.rbxmx` KeyframeSequence per avatar, editable source JSON,
a placement manifest, and (when keyed) camera JSON plus `CameraPlayer.luau`.
Motion is baked using the editor sampler at project FPS plus exact authored times;
native poses use Linear easing, including for editor Sine/Back curves. Export is
bounded to 100,000 poses and 32 MiB; shorten the clip or lower FPS if rejected.
Unkeyed joints have zero weight. Joint comments become KeyframeMarkers; source JSON
also keeps all comments, including camera comments.

`insert` creates the avatar KeyframeSequences in Studio (default ReplicatedStorage),
validating the entire batch before replacing same-named sequences. It does not
insert characters or camera scripts. Neither operation publishes an animation asset
or wires gameplay. Import/publish the sequences in Studio under the intended owner
to obtain asset IDs; never report local files as published IDs. Require the generated
camera ModuleScript from a LocalScript and call `.play()`; retain its returned stop
function. The player restores prior camera settings on stop/completion. Synchronize
the separate skeletal tracks and camera in the game's own playback controller.

## Animator page library and history

Save the full project to retain avatars, scene props, motion, camera and effects.
Load All replaces the current project after a centered confirmation; preserve
unsaved work first. Load Animation onto Avatar requires a selected target: it
replaces that target's motion/attached cues, adds saved props/world effects, and
loads the saved camera track when present. Outfit, placement and other avatars
remain; cross-rig translation is approximate. Inspect attachments and framing.
Delete removes the saved entry, not merely its scene instance.

History supports undo/redo. Reset clears project content but leaves a blank base
avatar; undo restores the prior project and saved library entries remain unchanged.
These browser project workflows are distinct from MCP sequence-only insertion.

For runtime integration, reuse the project's Animator/track ownership, verify rig
and asset permissions, choose priorities deliberately, and clean up tracks and
connections on character replacement. Runtime markers can synchronize presentation
when the actual animation contains them; authoring comments are not combat authority.
Damage/rewards remain server-owned. Test start/stop/replay, interruption, respawn,
and replication in Studio before calling the animation integrated.
