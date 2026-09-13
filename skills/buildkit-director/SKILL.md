---
name: buildkit-director
description: Stage readable character poses, relationships, props and backgrounds in BuildKit Director for thumbnails, portraits and AI image-generation composition references.
---

# BuildKit Director

For custom mesh props, route geometry/UV/material authoring to `buildkit-mesh-studio`
(MCP guidance path `skills/buildkit-mesh-studio/SKILL.md`). Director poses and stages
the resulting assets; it does not edit topology. Verify an available import route
and asset permissions instead of assuming cross-workbench transfer is automatic.

Discover `rbx_director` with `rbx_list_tools`, then `rbx_enable_tools`; use the
running installation's Director page rather than assuming a port. This is a
composition workspace, not a Studio camera controller or a cinematic timeline.

For isolated model art and transparent item icons, use the separate
[Forge workflow](references/forge.md). It has browser/bridge controls,
not Director scene fields or a dedicated MCP authoring tool.

Director's purpose is to establish the shot: who is where, what each character is
doing, what they touch or look at, and how the environment supports that action.
A clean 3D reference can be the final output or input to an image generator; it
does not need to imitate a reference's rendering style, typography or effects.

For thumbnail staging or image-generator reference work, read
[Pose and composition craft](references/pose-composition.md). It contains the
user-supplied reference breakdown, pose/contact checks and a generation handoff.
Use the current scene schema for capabilities; guidance is not a promise that
Director supports skeletal detection, depth passes, split layouts or crowds natively.

## Compose from the real scene

1. Start with `action:"defaults"`, or `list` then `get` using a saved shot ID.
   `list` is compact metadata; `get` includes the editable scene. Neither reads an
   open page's unsaved draft. Preserve that draft before loading another shot.
2. Set the output aspect and camera before dressing the shot. Compose one clear
   subject, supporting silhouettes, and intentional negative space for any title.
   Check the final thumbnail size, not just the enlarged editor view.
3. Reuse outfits returned by `rbx_avatar_library` and actual library/asset props.
   The scene supports up to four cast members and 64 props. An outfit ID is not
   a Roblox asset ID; an image sprite is not a rig or editable 3D mesh.
4. Call `validate` with the explicit scene, then `capture` with that scene and a
   meaningful name. Inspect the returned PNG for cropping, clipping, silhouettes,
   lighting, transparent edges, and missing assets. Recapture after correction.

## Schema details that matter

- `camera` has `position`, `target`, `fov`, and `aspect` (`16:9`, `1:1`, `4:3`,
  `9:16`). Positions are numeric triples. Use the defaults as a valid starting
  document rather than inventing a partial scene.
- `lighting` separates key/fill/rim, ambient, exposure, background, ground, grid,
  and shadows. Colors are six-digit hex strings without `#` (field `colour` on
  lights). Do not reuse HUD RGB-array syntax here.
- A skybox can use a 2:1 panorama in `lighting.backdrop` or six local asset faces
  in `lighting.skybox`. Image backgrounds require a backdrop. Use accepted embedded
  or BuildKit-local image URLs; arbitrary remote image URLs are not accepted.
- Cast supports `outfitId` or an inline `outfit`, position, facing, scale, and a
  named pose or `{poses:{jointName:{rotation:[x,y,z],position?:[x,y,z]}}}`.
  Authored joint rotations are **radians**; facing is in degrees. Match joint names
  to the rig. Do not treat a pose as an animation track.
- Props use `source:"library"|"asset"|"sprite"` with the corresponding saved preset,
  asset, build ops, or image. Keep source metadata and actual content consistent;
  a validated document alone does not prove its assets rendered.
- `captureTerrain` reads a bounded Studio region without modifying it; pass its
  returned data as `scene.terrain`. Inspect bounds and terrain warnings. A synthetic
  occupancy fixture tests the renderer, not live capture completeness. Do not hide
  clipped terrain edges or an occluded story prop behind a successful capture call.

## VFX in a still

Read `skills/buildkit-vfx/SKILL.md` through the current checkout or `rbx_guidance`
when authoring effect layers. Director accepts `scene.vfx`: up to eight world-space
instances, each with unique `id`, `name`, `effect` (an embedded VFX project),
`enabled`, `position`, `rotation` in degrees, `scale`, and `time` in seconds within
the effect duration. Total scene budget is 32 layers and 20,000 particle births.
The Library panel imports editable snapshots from VFX Studio; it does not link
future preset edits. Position, rotation, scale, visibility and sample time are
editable in Director; layer authoring remains in VFX Studio. These are static
samples, not Animator cues or joint attachments. Captures wait for effect textures
and retain the seed and sample time. Inspect the rendered effect and actual light
spill; additive particles alone do not illuminate nearby geometry.

## Faces and enclosed lighting

Preserve the default rounded Roblox head unless a different head is requested.
Use an expression accessory with `hideFace:true` when appropriate; inspect a
close-up for overlapping eyes or mouths. Hide Face clears baked/decal textures
and removes embedded face geometry only for the recognized default head mesh.
Custom heads may still need asset-specific work; never substitute a block head
or hide the entire head to conceal a facial artifact. Verify both frozen capture
and live pose changes when changing the shared face implementation.

Walls alone do not occlude global ambient/environment light or non-shadowing
fill. For interiors, reuse `scene.environment` local lights with shadows, reduce
global brightness, ambient and specular contribution, and disable duplicate VFX
light layers. The current renderer bounds local shadow lights to four with
512-pixel maps: use a few motivated torches, not one light per particle.
Compare shadow-enabled and disabled captures to verify real wall/contact shadows,
then inspect faces and dark clothing for readability. Place visible light sources
on connected fixtures; support coins and clutter physically before adding glow.

## Saved output and boundaries

`capture` saves the image and scene and returns an inline image plus shot metadata.
Use returned paths/URLs. `get` supports editing and recapture without reconstructing
the scene from a screenshot. `delete` removes saved output: use only for a requested
cleanup, not as part of ordinary iteration. There is no generic `save` action.

Model calls do not overwrite an open browser's unsaved scene or mutate Studio.
Browser composition is not Roblox renderer parity. Asset upload, Studio insertion,
and a live client camera/restore lifecycle are separate tasks requiring their own
target and verification. Never claim a Director still proves runtime animation.
