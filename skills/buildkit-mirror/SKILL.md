---
name: buildkit-mirror
description: Inspect an existing Roblox Studio place through BuildKit Mirror, locate objects and understand spatial layout, or troubleshoot missing/stale Mirror geometry. Use Stage instead when constructing props or maps.
---

# BuildKit Mirror

Mirror answers "what is in the current Studio place, and where?" Stage is a
separate prop/map construction workbench. Neither a Stage render nor a successful
Stage save proves that those objects exist in Studio.

## Inspect the place

- Check `rbx_status` and resolve the intended connected place. Discover unfamiliar
  tools with `rbx_list_tools({query:"mirror"})`, then enable exact names with
  `rbx_enable_tools` if needed. Do not start a second server because a tool is hidden.
- Use `rbx_map` for paths, counts, bounds, and positions. Request `detail:"parts"`
  for full part records in a scoped target. Its cap is 800; do not mistake samples
  or a truncated result for the whole place. Narrow by model or world region.
- Use `rbx_mirror_render` for images of the **current Studio place**, without
  foregrounding Studio. It reads one fresh snapshot and pins all requested angles
  to it. It does not alter Stage, live-sync settings, or Studio geometry/camera.
- Start with an overview, then use an exact `focusPath` from the map readback to
  frame an object/model while keeping surrounding geometry visible. `target`
  scopes which objects are loaded; `focusPath` only frames within that scope.

Example after resolving real paths from `rbx_map`:

```json
{"target":"Workspace.Map","focusPath":"Workspace.Map.Bridge","width":800,"height":600,"angles":[{"azimuth":45,"elevation":30}],"maxParts":2000}
```

For model-controlled eye-height views, close-ups, or a specific sightline, use
`cameras` instead of `angles`/`focusPath`. Each camera has a world-space `position`
and `lookAt` point in Roblox studs (Y up), plus optional vertical `fov` in degrees
(10–120, default 60). Supply 1–8 cameras for corresponding images from one fresh
snapshot. Move by changing position; aim by changing lookAt; zoom by changing fov.
Resolve coordinates from map readback, not guessed object locations. This controls
only the renderer camera; Studio's camera and scene stay untouched. There is no
collision avoidance—keep the camera out of walls. `target` still controls scope,
not where the camera looks; retain nearby geometry so occlusion remains visible.

```json
{"target":"Workspace.Map","cameras":[{"position":[0,6,30],"lookAt":[0,5,0],"fov":70}],"maxParts":2000}
```

Check returned `scope`, `capturedAt`, `coverage`, `dumped`, and `totalParts` before
claiming exhaustive coverage. Mirror defaults to 800 parts and supports at most
20,000 per snapshot. For larger places, inspect model/region slices rather than
claiming one image shows everything. Use `lod:"parts"` for inspection; `bbox`
is just a scope bounding box, not the scene's detailed geometry.

## Interactive Mirror and freshness

Use `rbx_scene_dump` to refresh the browser Mirror snapshot; it returns confirmation,
**not an image**. Open the viewer URL reported by the active installation, in Mirror
mode (`stage.html?mirror=1`). Explorer preserves instance hierarchy and paths.

When continuous updates are wanted, use `rbx_live_sync_start` with the intended
scope/interval. `rbx_live_sync_stop` leaves the last snapshot available but stops
updates. A visible browser snapshot can therefore be stale; a fresh
`rbx_mirror_render` is preferable for a one-shot AI inspection. It does not require
enabling continuous autosync. Never use a saved snapshot as proof of current Studio
state when the bridge is disconnected.

## Fidelity and editing boundaries

For map making, **Mirror is the only visual verification surface**. Pair its
images with renderer/snapshot geometry and `rbx_map` property readback to check
gaps, support contacts, placement, orientation, dimensions, overlaps, module joins,
and avatar-sized route clearances. Use the camera controls above for both sides of
joints, undersides, and player-height sightlines. Record paths, measured separation
or contact, tolerance, and coverage. A shadow is not a measured gap; intersecting
axis-aligned bounds are not proof that rotated or curved surfaces intersect.

Images help identify and explain spatial issues; they are **not the visual-quality
oracle**. Material, texture, lighting, shadow, color, and transparency rendering
can differ in-game. Compare authored properties with the brief; do not change
correct scene settings just to improve browser shading. Missing or approximate
geometry leaves that check unverified. Refresh/narrow scope or inspect available
geometry data; do not automatically fall back to Studio screenshots. Stage is for
construction, not committed-map verification.

Terrain can be captured as bounded occupancy voxels or streamed tiles and rendered
as a smooth browser approximation. Inspect returned terrain bounds, resolution,
coverage/error fields and loading warnings; part coverage does not certify terrain
coverage. Terrain's container bounds are intentionally not shown as a giant gray
block. Unsupported meshes, materials, lighting, and CSG can
be approximations; complete **part coverage** is not complete visual fidelity.
Do not certify native appearance from these images. Actual scripts, physics,
navigation, streaming, and performance require separate runtime evidence, not
Mirror pictures or clearance measurements. Perform native appearance/runtime
tests only when the user separately requests them, not as a map-building gate.

Mirror's viewport is read-only. For construction, copy selected supported objects
to Stage, edit and inspect with `rbx_stage_render`, then publish only through an
explicitly authorized Stage commit/Port to Roblox. For authorized live-instance
edits, use scoped `rbx_apply` and fresh readback. Inspection alone authorizes neither.

If `rbx_mirror_render` is absent from the full catalog, report that the installed
server needs updating. Use available map data/browser inspection as a labeled
fallback; do not invent the missing tool or silently substitute a Stage image.
