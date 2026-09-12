# BuildKit verification contract

Use this contract for building, Mirror inspection, and Studio bridge evidence.
Choose checks from the requested outcome and existing task authorization. A map
layout task does not automatically require Play or native appearance review. A
request to fix an interaction or match Roblox lighting already includes relevant
runtime or appearance checks; do not demand a second request for them.

## Match the claim to the evidence

| Claim | Evidence | Limits |
|---|---|---|
| Authored source is valid | File/schema checks and generated operations | Does not establish a visual result or a live place change |
| Staged construction has the intended composition | Current `rbx_stage_render`, `rbx_stage_inspect`, and scoped Stage QA | Stage is a separate artifact; placeholders and normalization may differ in Studio |
| Current Studio geometry has the intended layout | Fresh `rbx_mirror_render` plus `rbx_map` or current native geometry/property readback | Verify scope, coverage, supported shapes, and measurements; pictures alone do not prove contact |
| Native appearance matches the brief | Roblox engine images under the intended camera, lighting, and settings | Mirror/Stage shading cannot certify materials, textures, shadows, color, or transparency in Roblox |
| Behavior works | Relevant native runtime evidence: interactions, traversal, physics, scripts, streaming, or performance | Spatial clearance and screenshots cannot prove runtime behavior |

The spatial verification path for existing or committed maps is Mirror first.
Use its images and current geometry/property readback for gaps, supports, placement,
orientation, dimensions, overlaps, module joins, and route envelopes. Studio
screenshots and Play are not substitutes or additional gates for that spatial
claim. During construction, Stage remains the preview surface.

## Freshness, coverage, and measurements

- Resolve the intended connected place and exact root. Record the artifact
  identity/revision where available and the snapshot's `capturedAt`, `scope`,
  `coverage`, `dumped`, and `totalParts`. Repeat affected reads after a mutation;
  an older snapshot does not certify the new revision. A disconnected saved
  snapshot is historical evidence only.
- Keep enough surrounding geometry to assess joins and occlusion. Scope large
  maps by model or region and maintain a coverage ledger. Check terrain coverage,
  resolution, asset-loading errors, truncation, and QA budgets separately; full
  part coverage does not establish full terrain or shape fidelity.
- Record target paths, measured separation/contact, intended relationship, and
  tolerance. Inspect relevant sides, undersides, and player-height views. A shadow
  is not a gap; intersecting axis-aligned bounds do not prove rotated, curved, or
  mesh surfaces touch. Query results also depend on query flags and world scope.
  Distinguish intended clearance between assemblies from an unintended detachment.
- If geometry is unsupported, missing, stale, or capped, narrow/refresh the scope
  or inspect available geometry data. Leave unresolved checks explicitly
  unverified. Do not turn an approximate box, an empty warning list, or a native
  screenshot into a clean spatial result.

Mirror camera and snapshot procedures are in [the Mirror skill](../SKILL.md).
When using MCP guidance, read `skills/buildkit-mirror/SKILL.md` through
`rbx_guidance` instead of assuming an installed sibling folder.

## Appearance and runtime scope

Compare authored materials/colors/lighting with the brief during spatial work;
do not retune correct scene settings to compensate for browser rendering. Native
appearance checks are appropriate when Roblox fidelity is part of the requested
deliverable or when investigating an engine-specific visual issue.

Run bounded native tests when the requested outcome includes functional
interactions, player/NPC traversal, physics, streaming, or performance. Select
the intended Studio target and execution context, preserve unrelated work, and
restore owned temporary test state. If these checks are outside the task, report
their absence without making them a completion gate for geometry alone.

Preview, export, Stage edits, Studio insertion/replacement, and publication remain
separate mutation scopes. Use authorization already established in the session;
ask only when a necessary action extends or ambiguously exceeds it. Inspection
and file-only work do not authorize an incidental commit or live test setup.

## Report the result

State what passed for which artifact and scope, how it was checked, and any
missing or approximate coverage. Use precise labels such as source validated,
Stage previewed, Studio spatially verified, native appearance reviewed, or runtime
tested. Recheck changed geometry and affected joins; reuse unchanged evidence when
its identity and coverage still apply. Do not claim committed or runtime success
from a staged save, a clean file check, or an unobserved test.
