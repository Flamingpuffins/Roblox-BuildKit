# BuildKit Stage editing and asset workflows

## Sessions and callable discovery

For isolated work, open `rbx_stage_session` with a unique `session` and
`initialization:"empty"`; optional `generators` copies the named files' current
output once as editable snapshots. `initialization:"inherit"` copies initially
visible sources once. Later file changes never change placed objects. Reopening never resets a session. Use `action:"status"`
for a lookup without creation. Dirty headless drafts are not automatically evicted;
save wanted output before explicitly closing an owned session with `discard:true`.

Discover current inputs with `rbx_list_tools({query:"rbx_stage_commit",schemas:true})`.
If a client does not refresh its catalog after enabling a tool, use
`rbx_stage_invoke({name:"rbx_stage_status",args:{session:"your-session"}})` with the
same discovered inputs. This narrow route retains schema validation, owner routing,
text/images and commit guards. Server enablement alone does not prove client refresh.

For evidence and scope, use the shared
[verification contract](../../buildkit-mirror/references/verification.md). If the
companion is not installed, read `skills/buildkit-mirror/references/verification.md`
through `rbx_guidance`.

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

Placed objects are independent snapshots. Edit or delete them directly, with Undo;
there is no Detach prerequisite. Generator files update library source previews,
not existing scene copies. Add a source again to place its newer output.

## Connections, libraries, and surface conformance

`rbx_socket_align` computes placement from socket definitions; `rbx_stage_connect`
uses stable source/target part IDs to connect staged pieces. Read schemas for the
socket/placement options and revision guards. Names or numeric indices do not stand
in for those IDs. Verify orientation and joins from useful angles after alignment.

Reuse `rbx_library_list` before authoring another prop. `rbx_library_save` saves
validated staged operations and `rbx_library_category_create` organizes them. This
save rejects filename collisions. To deliberately update a saved My Library item,
read its exact `file` using `rbx_library_list`, then pass `overwriteFile:file` and
the replacement `ops` to `rbx_library_save`. Name/category are preserved and other
scene copies remain untouched. Never overwrite without the user's intent to update.
This 3D library is separate from the HUD/React UI library, Avatar outfits, and VFX presets.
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
Read current status, then call commit `action:"preview"` with `instanceEpoch` from
status `instance`, `expectedRevision`, `mode`, `buildId`, and `expectedExisting`.
Use `expectedExisting:false` for append and `true` for update-existing. Review the
returned root/path, loaded Studio session, enabled generators, operation count,
payload digest, and complete replacement scope. Call `action:"commit"` with the
same inputs, returned `rootName`, and `reviewToken`. A changed payload, revision,
instance, target or native root invalidates the review. Missing update roots fail;
they never turn into a new root. An ambiguous Studio target must be resolved first.

Updating replaces the complete owned payload of that managed Workspace root, not
one nested Model. Foreign descendants inside owned content fail the ownership gate;
unrelated root siblings stay intact. The temporary rollback buffer is not an archive.
Then verify Studio hierarchy/properties and relevant collision/navigation/play
behavior when those checks belong to the requested outcome, following the shared
contract. Do not claim a staged patch fixed live geometry before committing it.
