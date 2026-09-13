---
name: roblox-building
description: Build or improve Roblox structures, interiors, props, terrain, and maps with BuildKit generators, Stage construction previews, and Mirror spatial verification. Use for Studio geometry and environment work; use specialist skills for gameplay, UI, and runtime systems.
---

# Roblox Building

Use BuildKit to author reusable geometry, inspect each meaningful change, and
verify the artifact the user requested. Preserve the project's art direction,
source of truth, and task scope; a prop, blockout, furnished building, and whole
map need different levels of detail.

## Guidance and verification

Read the [verification contract](../buildkit-mirror/references/verification.md)
before choosing checks. For existing-place inspection, read
[buildkit-mirror](../buildkit-mirror/SKILL.md) for cameras and snapshot coverage.
These links resolve in the checkout or a companion skill installation. If the
companion is absent, use `rbx_guidance` with
`{"path":"skills/buildkit-mirror/references/verification.md"}` and, as needed,
`{"path":"skills/buildkit-mirror/SKILL.md"}`. Do not assume a sibling folder
exists in the agent's skills directory. If neither source nor MCP is available,
report the missing guidance and obtain it before claiming verification.

The contract distinguishes Stage construction, current Studio spatial evidence,
native appearance, and runtime behavior. Use Mirror plus fresh geometry/property
readback for committed-map spatial verification. Choose native appearance/runtime
checks from the requested outcome and authorization already established.

Read only the references relevant to the work:

| Task | Reference |
|---|---|
| Generator files, primitives, transforms, CSG, reusable endpoint helpers | [Generator authoring](references/generator-authoring.md) |
| Existing Stage edits, stable IDs, connections, libraries, commit boundaries | [Stage editing](references/stage-editing.md) |
| Floor plans, stairs, furnishings, terrain, composition, example dimensions | [Architecture and layout](references/architecture-layout.md) |
| Imported/generated assets, forward axes, bounds, persistent placement | [Asset workflows](references/asset-workflows.md) |
| Hero props, furnished environments, complete maps, native translation QA | [Quality validation](references/quality-validation.md) |

## Establish the build

For custom mesh silhouettes, topology, UVs or material baking, use the available
`buildkit-mesh-studio` skill (or `rbx_guidance` path
`skills/buildkit-mesh-studio/SKILL.md`). Keep primitive/generator assemblies in
Stage when they meet the brief. Mesh Studio's project/history is separate from
Stage; export, authorized publication and scene insertion each need verification.

1. Inspect the requested checkout/place, existing generators, models, and reusable
   library pieces. For live work, check `rbx_status`, resolve the intended place,
   and scope `rbx_map` readback. Use `rbx_list_tools` and `rbx_enable_tools` for
   unfamiliar capabilities; live schemas take precedence over examples.
2. Establish the owned root, origin, footprint, scale, routes, references, and
   acceptance criteria. Honor actual avatar/camera dimensions and the requested
   style. A complete map needs purposeful destinations and circulation, not only
   a polished representative scene.
3. Prefer generator files for new geometry and scoped `rbx_apply` operations for
   existing Studio objects. Use an available native Luau route only where the
   supported building tools cannot express the operation. Resolve checkout and
   viewer locations from the active installation, not assumed paths or ports.

## Iterate on the correct surface

- Author dimensions, palette, origin, and repeated spacing as named parameters.
  Use reusable modules and stable names/IDs. Keep canonical sources and persistent
  assets separate from replaceable generated output.
- Preview new construction with `rbx_stage_render`; inspect relevant sides and
  use scoped QA to check the changed assembly before multiplying it. Fix the
  canonical part/module and cross-module joins instead of patching every clone.
- For existing Stage state, read its session, revision, instance epoch, and stable
  IDs before patching. Placed generator/library objects are independent editable
  snapshots; generator edits affect future copies, not existing scene objects.
- Build in useful increments: shell/openings/circulation, then functional
  assemblies, detail, and dressing as the brief requires. Evaluate silhouette,
  support contacts, intentional clearance, and player-height sightlines. If a
  repair repeatedly fails, inspect evidence and revise the approach before retrying.
- Isolate parallel workers by explicit Stage session and file/region ownership.
  Read the installed `roblox-build-subagents` skill, or request
  `skills/roblox-build-subagents/SKILL.md` through `rbx_guidance`, for session and
  handoff procedures. Workers deliver candidates; the coordinator owns live
  integration. A shared viewer does not imply independent default Stage state.

## Preserve scope and asset authorization

Use asset sources already authorized by the user or reasonably included in the
requested work. Do not ask again merely because an asset comes from a library,
Creator Store, or generator. Clarify only material ambiguity, a new cost, an
external disclosure, or a live mutation beyond the established task scope. Check
the selected asset's permissions, real geometry, style, scale, pivot, orientation,
collision, and scripts before integrating it.

File edits, previews, library saves/exports, Stage changes, Studio commits, and
publication are distinct actions. Before an authorized commit or replacement,
inspect the enabled payload and exact target/ownership, and keep a checkpoint
where recovery matters. Do not install plugins, restart Studio, clear terrain,
or replace unrelated roots as incidental building steps. A timeout needs readback
before retrying a mutation.

## Finish and report

Check structural anchoring, intended collision/query behavior, meaningful support
contacts, coplanar surfaces, clear routes, and the requested detail/theme. Read
every relevant QA/commit warning and coverage limit; clean counts alone are not
proof. After authorized live changes, read back the exact owned root and perform
the applicable checks in the verification contract. State which artifact was
validated and what remains unverified; a Stage save does not prove a Studio edit.
