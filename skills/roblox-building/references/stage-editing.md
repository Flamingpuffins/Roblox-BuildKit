# BuildKit Stage editing and asset workflows

## Stable-ID edits

Read `rbx_stage_status` or `rbx_stage_inspect` for the intended session. Inspect
returns canonical IDs, revision, and `instance` (passed as `instanceEpoch`). Use
bounded pagination and `details:true` only when full operation fields are needed.
Do not derive identity from names, op indices, or a stale browser selection.

`rbx_stage_patch` takes session, instanceEpoch, expectedRevision, and up to 50
`patches:[{id,changes? ,remove?}]`. Use actual returned IDs and supported change
fields. Identity/action/parts-array replacement is not a patch operation. Locked,
ambiguous, stale, or partially invalid batches fail without changing Stage/history.
Reinspect and reconcile on conflicts; don't drop guards or retry removals blindly.

To inspect changes since a read, supply `sinceRevision` and matching instanceEpoch
to `rbx_stage_inspect`. Check added/removed/changed and QA new/resolved deltas.
Optional focused render needs an explicit opIndex or a changed operation. A render
marked stale must be repeated before relying on it. Stage IDs are not Studio paths.

Generator-owned changes can promote output into manual Stage state and disable the
generator. Decide whether the file or manual stage should remain the source of truth
before editing. A generator save can rebuild output; don't alternate both owners
without checking the resulting enabled state. Detach intentionally, not incidentally.

## Connections, libraries, and surface conformance

`rbx_socket_align` computes placement from socket definitions; `rbx_stage_connect`
uses stable source/target part IDs to connect staged pieces. Read schemas for the
socket/placement options and revision guards. Names or numeric indices do not stand
in for those IDs. Verify orientation and joins from useful angles after alignment.

Reuse `rbx_library_list` before authoring another prop. `rbx_library_save` saves
validated staged operations and `rbx_library_category_create` organizes them. This
3D library is separate from the HUD/React UI library, Avatar outfits, and VFX presets.
Saved `.bkstage`/library operations contain geometry intent, not a Studio publication.

For map/surface workflows, discover `rbx_map_status`, `rbx_map_apply`,
`rbx_map_auto_apply`, `rbx_ground_part`, and `rbx_conformance`. Inspect their actual
target and current settings first: apply/auto-apply/grounding can change geometry.
Check normals, scale, and contact after placement; don't treat a ground-height
sample as proof that an entire footprint clears a slope or another model.

`rbx_gen_mesh` is a separate asset-generation workflow: inspect its available backend,
configuration, cost, and output before running it. `rbx_insert` inserts an existing
asset into Studio, not Stage. Check asset permission, real geometry, pivot, orientation,
collision, and hidden scripts before integrating external models. Preserve authored
assets outside regenerable roots. Never invent an asset ID or assume a placeholder
has become usable geometry.

## Verify the right artifact

Use `rbx_stage_qa`/`rbx_stage_render` for construction feedback and `rbx_stage_verify`
for its documented verification mode. Comparisons needing a Studio target must use
the intended connected place. Preview placeholders, CSG caps, and approximate
materials are not engine certification; inspect warnings and coverage.

`rbx_stage_commit` is explicit live insertion/replacement, not a save operation.
Inspect the current enabled payload and exact target before an authorized commit.
Then verify Studio hierarchy/properties and relevant collision/navigation/play
behavior. Do not claim a staged patch fixed live geometry before committing it.
