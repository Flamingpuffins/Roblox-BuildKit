---
name: buildkit-director
description: Compose and capture BuildKit Director scenes with avatar outfits, poses, props, lighting, and saved shots. Use for thumbnails and staged portraits, not live gameplay camera control.
---

# BuildKit Director

Discover `rbx_director` with `rbx_list_tools`, then `rbx_enable_tools`; use the
running installation's Director page rather than assuming a port. This is a
composition workspace, not a Studio camera controller or a cinematic timeline.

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

## Saved output and boundaries

`capture` saves the image and scene and returns an inline image plus shot metadata.
Use returned paths/URLs. `get` supports editing and recapture without reconstructing
the scene from a screenshot. `delete` removes saved output: use only for a requested
cleanup, not as part of ordinary iteration. There is no generic `save` action.

Model calls do not overwrite an open browser's unsaved scene or mutate Studio.
Browser composition is not Roblox renderer parity. Asset upload, Studio insertion,
and a live client camera/restore lifecycle are separate tasks requiring their own
target and verification. Never claim a Director still proves runtime animation.
