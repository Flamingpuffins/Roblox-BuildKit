---
name: buildkit-mesh-studio
description: Create reference-driven, optimized custom meshes in BuildKit Mesh Studio, including weapons, hard-surface props and organic assets; inspect geometry, UVs, textures, export round trips and explicit Roblox publishing.
---

# Mesh Studio

Use `rbx_mesh_studio` and the `mesh-studio.html` workbench. Both edit the same
project. Blender 5.1+ is a local geometry worker, not the viewport renderer.
Use `status` to check availability; `inspect` returns bounded geometry and
diagnostics. MCP `read` returns compact metadata, diagnostics and revision;
use `details:true` for the complete document and previews. Read full details before
whole-document replacement; use paginated `inspect` for scoped geometry edits.
Summaries are not editable backups. Browser responses and stored projects stay full.

## Authoring

### Reference-driven craft

Read [generalized detail craft](../buildkit/references/detail-craft.md) for primary,
secondary and tertiary detail, purposeful wear and presentation-scale review.

For original assets, study a small reference set once and write a local spec:
silhouette ratios, structural connections, material roles, intended viewing size,
triangle/texture budgets and explicit anti-features. Borrow construction principles,
not a recognizable design. Keep personal specs, meshes and captures in ignored
`.buildkit/` output, never in the distributable skill.

State the art direction explicitly: realistic, stylized, hand-painted or another
reference-supported target. Low polygon count does not require cartoon proportions,
bright colors or oversized fittings. For a diverse set, vary material treatment and
construction language as well as object category; do not reuse one palette by default.

Block out first, then refine in at most four review passes. Each pass captures a
silhouette view and up to four angles in BuildKit's renderer. Judge against the
written spec: recognition at thumbnail size, credible thickness, connected fittings,
clean shading, controlled highlights and readable material separation. Fix the
largest visible failure first. Stop when criteria pass, at the pass cap, or after
two unchanged passes; restore the better version if revisions regress.

Choose construction by category rather than repeating one primitive recipe:

- Weapons/tools: design the cutting profile and edge thickness separately from
  the socket and grip. Use sparse profile loops; bevel only highlight-bearing
  edges. A blade must visibly meet its socket; bindings must touch the shaft.
  For a sharp sword, distinguish a thin cutting ridge, bevel shoulders, medial
  ridge and thickness taper toward the tip. Check edge-on; a pointed silhouette
  alone does not make a thick slab sharp. Add reference-supported secondary forms
  such as a ricasso, forged guard, fitted ferrules, wrapped grip or worked pommel
  before surface noise. Use geometry for visible silhouette/assembly details and
  textures or normal maps for fine scratches, tooling and shallow engraving.
- Hard-surface props: establish a stable base, functional assembly and useful
  negative space. Reuse radial segments for collars/caps. A lantern needs an
  attached handle and protective frame, not merely stacked opaque cylinders.
- Organic props: use tapered, gently asymmetric loops and deliberate curvature.
  Spend segments on the outer contour, not uniformly on hidden surfaces. Separate
  cap, underside and stem material roles; texture fine gills instead of hundreds
  of thin intersecting planes. Avoid random displacement as a substitute for form.

Use an initial whole-asset target around 500-2,000 triangles for a small stylized
prop, adjusted to its actual screen size and purpose, not a universal limit.
Count evaluated/exported triangles, material slots and texture memory across the
whole asset. Start with one shared 256/512 texture atlas where appropriate; reuse
UV regions only for deliberately repeated surfaces. Reserve unique UV space for
directional wear, logos or baked lighting. Test small previews before adding detail.
Increase density only where the current silhouette or shading visibly fails.

Save before optimization. Compare the candidate at matching cameras; reject it
if it damages the profile, UVs, hard edges or attachment contact. No reduction is
better than destructive reduction. Closed intersecting assembly shells may be
intentional, but `intentionalDetached` is not permission to hide floating parts.
Check topology, export and reimport; report actual counts and unresolved warnings.
Only call an asset Roblox-verified after a separately authorized native test.

### Joint finish

Contact alone is not a finished connection. At visible attachments, make the
transition look deliberately seated: align a swept handle's endpoint and tangent
with its socket, bury the cut end inside the fitting, and use a collar, taper or
small bevel/fillet where it improves the transition. For a lantern hinge, avoid
an exposed flat handle end grazing the rim of a coarse cylinder. Preserve a
readable pin/socket seam when the joint is mechanical; do not blend every assembly
into one smooth blob or weld parts solely to silence diagnostics.

Inspect close front, side and oblique views for exposed end caps, abrupt shoulders,
pinching, protruding intersections and broken highlight flow, then check at the
intended viewing size. Fix alignment and profiles before adding segments; spend
only the local geometry needed for the visible transition. Smooth normals cannot
repair a bad geometric joint. Report unresolved joint-finish issues as ranked
visual advisories (high: visibly broken attachment; medium: obvious awkward
transition; low: close-up polish), separately from automated contact diagnostics.

Practical review lessons: smooth shading across a cap's sharp shoulder can make
metal look melted; preserve flat faces or split normals at that transition rather
than adding subdivisions. Project radial underside UVs as a continuous region
when painting gills. Tiny repeated solid-color atlas islands can legitimately
trigger the UV-density heuristic; record the reason and inspect them, but never
use that exception for detailed surfaces where stretching would be visible.

For aged realism, separate construction detail from wear. Rust-colored noise alone
does not supply either. Use restrained corrosion patches, crevice accumulation,
directional scratches and contact-edge polishing where supported by the reference.
Vary roughness and metalness with corrosion rather than tinting every material
brown. Keep wear at a credible physical scale, preserve some readable metal planes,
and inspect a close-up under lighting that reveals their highlights. Give detailed
surfaces continuous, appropriately scaled UVs; per-face solid-color atlas mappings
are not suitable for directional grain or corrosion. A low-density warning needs
fresh review when a formerly plain material receives texture detail.

For curled leaves or similar thin curved forms, build explicit surface strips
around the fold/ridge rather than relying on a non-planar concave n-gon to triangulate
well. Inspect both sides and the tip. Small repeated surface scales can read as
detached studs and waste geometry; try texture relief when they do not affect the
silhouette. Re-run contact checks after reshaping fittings: a visually improved
guard can still introduce a small grip gap.

Before publishing, check current Roblox [model specifications](https://create.roblox.com/docs/art/modeling/specifications)
and [texture specifications](https://create.roblox.com/docs/art/modeling/texture-specifications).
An engine maximum is not a recommended art budget.

- Start with a low-resolution primitive or closed profile sweep. Model the
  silhouette before small details. Respect the project's per-object target and
  hard triangle budget; do not raise the budget merely to make an operation pass.
- Reuse returned object, vertex and face IDs. Supply the current `revision` for
  edits. A revision conflict means read again, not retry with a guessed revision.
- `edit.operations` is an atomic batch. No selection means the whole mesh;
  explicit vertex/edge/face selections limit an operation. Use groups to name
  meaningful regions. Protect regions whose positions must not change.
- Transforms and vertices use BuildKit Y-up coordinates. Rotations are radians,
  intrinsic XYZ. UVs are per face corner, not per vertex; preserve seams.
- Use `modifier` for non-destructive stacks; apply only when topology editing
  requires it. Selection on an evaluated stack is deliberately blocked in the UI
  until applied, because generated face IDs need not identify editable base faces.
- `uv` handles projection/unwrap/packing. `material` assigns channels and slots;
  `paint` stores color layers and their optional grayscale masks, compositing a
  PNG for export. Paint images/base/masks must have matching dimensions, at most
  2048 pixels. Other imported textures allow up to 4096 pixels.
- `bake` creates `color`, `normal` or `occlusion` textures at 256–2048 pixels.
  Unwrap and apply target modifiers first. Baking is CPU-based and undoable;
  inspect the exported texture rather than assuming a clean bake.
- Checkpoint before a significant change. Undo/redo and project library copies
  persist across page reloads. Library overwrite/delete are explicit operations.

## Inspection and optimization

Contact diagnostics measure separation between disconnected shells inside each
individual mesh, using transformed, triangulated surfaces. They also report narrow
intersection spans: tiny corner contact is not sufficient visual support. Treat
these as ranked advisories, not automatic repairs or export blockers. Gap ranks use
the object's diagonal: low up to 0.1%, medium up to 1%, high above that. Numerical
contact tolerance is reported with the warning. Narrow-contact ranks use intersection
span / smaller-shell diagonal: high below 5%, medium below 20%, low below 30%.
Those support ratios are heuristics, not structural engineering or collision proof.

Read `gap` / `contactSpan`, `components`, `elements` and `confidence`; clicking a
warning selects its faces. The largest contact-connected island is the reference
assembly; other islands are possible floats, not necessarily mistakes. Nested
shells are ambiguous low advisories. Contact across separate mesh objects is not
tested. Active modifiers, more than 5,000 triangles or 64 shells, and exhausted
pair budgets produce explicit `contact-unverified`, never a clean bill of health.

The legacy `intentionalDetached` flag only acknowledges disconnected topology.
It cannot silence contact checks. For intentional separation, name a group containing
exactly one complete shell, then set `contactExceptions:[{group,reason}]` on that
object, or use Properties > Intent / collision. Exceptions remain visible as low
advisories; partial/stale groups are not honored. Never exempt an entire multipart
asset to bypass its warnings. Review each attachment in a close front and side view
before certifying it, even when intersection is detected.

Capture up to four named views with `capture.views`, optionally focused by
`objectId`. Captures use BuildKit's renderer and wait for textures. Inspect
silhouettes, attachment contact, UV seams and thin surfaces at more than one angle.

Diagnostics distinguish critical budget failures, high topology risks, medium
review and low cleanup. Unused vertices do not themselves imply holes. Mark
intentional openings or detached components instead of filling/joining them
blindly. UV-density and bounds-fit checks are heuristics; self-intersection and
internal-face detection are not exhaustive, and no browser check proves native
Roblox collision behavior.

`optimize` creates a separate conservative coplanar-dissolve candidate. It skips
locked/reference/protected meshes and modifier stacks and preserves UV/material
boundaries. Compare original/candidate captures and counts before `accept`.
This is not an automatic retopology or guaranteed perceptual-equivalence system.

## Import and publication

Import GLB/glTF, OBJ, FBX or STL with explicit companion files, using filename-only
references. External URLs/filesystem paths are rejected. Imports are copies;
avatar references should use `reference:true`, becoming locked and excluded from
export. The browser can assemble R6/R15 references from Avatar Library or a Roblox
user. These are static fitting meshes, not a rig/weight-painting pipeline.

Export creates a GLB without uploading. Publish uploads only when explicitly
requested with `autoUpload:true`; credentials and creator come from Universal
Settings. Pass the freshly checked creator as `expectedOwner` before uploading.
Review high warnings before `acknowledgeWarnings:true`. A pending
upload is not a usable asset ID. Poll `upload_status`; an uncertain interrupted
upload must be checked in Roblox before any deliberate retry. Uploads are
deduplicated by export version, canonical project and creator, not transient GLB metadata.

Do not claim native Studio insertion, layered clothing cages, rigged cosmetic
validation, advanced baking or cross-workbench transfer are implemented solely
because a GLB exported successfully. Verify those separately when available.
Export embeds color/roughness/metalness factors in textures for Roblox importer
compatibility, without modifying the editable source. Old gray uploads require
explicit republishing. Check native SurfaceAppearance maps and a Studio image;
MeshPart.Color alone does not describe a textured mesh's appearance.
