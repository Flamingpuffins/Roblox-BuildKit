# Asset sourcing, orientation, and placement

## Choose a source within the task

Reuse the project's existing library and style where suitable. Procedural parts
offer repeatable geometry and control; Creator Store/library assets can provide
ready detail; generated meshes can fill a bespoke shape need. These are options,
not a required sequence.

Existing task authorization governs their use. Do not demand new confirmation
merely because an asset is external or generated. Ask only if the needed source
introduces an unresolved material choice, cost, disclosure, or live insertion
outside the authorized scope. File-only asset preparation does not authorize
inserting a Creator Store model into Studio. Follow source permissions and the
requested licensing constraints; never invent asset IDs.

Discover the available tool/backend and inspect its schema before use. BuildKit
`rbx_gen_mesh` and an official Studio generation tool can have different output
locations and job protocols. Use returned job/status identifiers and actual
readback rather than assuming a model name or polling method. An unavailable
asset or placeholder is not usable geometry. Bound retries according to evidence
and cost; switch approach or report the limitation when generation cannot satisfy
the brief.

Inspect imported/generated models before integration: hierarchy, scripts, actual
geometry, scale/style, pivot, anchoring, collision/query behavior, and supported
surface fidelity. Remove only confirmed unwanted content within the owned
target. An extreme coordinate may indicate a bad generated proxy, but distance
alone is not authority to delete it. Exclude confirmed debug/proxy geometry from
placement bounds; if it is the only geometry, the generation failed.

## Establish the functional front

Generated meshes do not have a consistent forward axis, even within a batch.
Visual geometry can be rotated inside an apparently axis-aligned MeshPart.
Identify each directional asset's front/up from its functional features: a
seat opening, display face, handle/door side, or accessible working surface.
Skip forward probing for a rotationally symmetric prop.

1. Inspect the asset from enough sides to disambiguate its front and up. Use
   Stage for a staged candidate or fresh Mirror views for existing Studio
   geometry, following the [verification contract](../../buildkit-mirror/references/verification.md).
   If the companion is absent, read that contract through
   `rbx_guidance` at `skills/buildkit-mirror/references/verification.md`.
   Start with opposing/side and top views; add views only where ambiguous.
   Do not move a live model into the sky solely to inspect it.
2. Separate engine transform from baked mesh orientation. A bounding-box
   minimum-footprint alignment does not necessarily square an internally rotated
   mesh. Correct its pose within the authorized editable artifact or use another
   asset if the intended shape cannot be recovered reliably.
3. Record the confirmed front/up in reusable local-axis metadata where the
   project supports it. A direction vector is often sufficient. If a helper Part
   is needed, keep it invisible, nonphysical, and inside the true asset bounds;
   avoid polluting placement dimensions with debug geometry.
4. Place by intended facing direction, not a universal yaw. After placement,
   transform the stored front into world space and compare it with the target
   direction, then inspect the spatial result. An unconfirmed metadata vector
   cannot prove that the mesh itself faces correctly.

## Bounds, support, and persistence

Compute placement bounds from real geometry, excluding markers, volumes, and
helper anchors. Recompute after resizing or rotation; stale bounds can float or
bury a prop. Use the actual floor/support surface and verify the relevant contact
points, especially for tilted feet, curved bases, or uneven terrain. A model AABB
touching the floor does not prove every intended support is seated.

Keep persistent assets outside the subtree a generator or managed-root commit
replaces. A `Generated`/`Placed` split works only when rebuild logic preserves
the `Placed` subtree; replacing their shared parent can delete both. Preserve
canonical sources/library exports independently of live placement.

Name and group by meaningful unit/room/assembly and keep a useful pivot. Collision
representation should suit the function; simple noncolliding dressing differs
from a seat, traversable prop, or interaction target. Recheck support, facing,
clearances, and nearby joins after furnishing or replacing an asset. Remove
owned temporary markers and preserve the user's original scene state.
