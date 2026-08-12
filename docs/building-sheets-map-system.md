# Building sheets and the full-map build system

Research rationale and the improvement waves are recorded in
[`build-system-research.md`](build-system-research.md).

Style sheets describe visual language. Building sheets describe construction language.
The map system combines both, but keeps their evidence separate so a palette histogram
cannot masquerade as structural understanding.

## Artifact model

### Style sheet

Stored in `~/.buildkit/styles/<name>/` as the existing profile, shots, and brief. Extract
accepts `sources:[{target,label,weight}]`. Every source is normalized independently before
weighting; otherwise a large reference would dominate a small hero model solely because
it has more parts. When environments disagree, the highest-weight source is used and the
sheet records a warning.

Several saved style sheets can be blended by an `rbx_map` plan. Palette, material,
surface, shape, density, and tolerance values are blended; the highest-weight environment
is authoritative.

### Building sheet

Stored in `~/.buildkit/building-sheets/<name>/`:

```text
sheet.json   # construction grammar, schema-versioned
brief.md     # judgment and non-numeric invariants
```

The Studio plugin returns hierarchy-aware raw evidence:

- assembly paths, parents, depth, bounding boxes, primary parts, and simple attributes;
- each sampled part's nearest assembly, local position/rotation, size, shape, anchoring,
  and collision behavior.

The TypeScript layer derives reusable templates with normalized recipes, contact/inside
relations, repeated module spacing, construction categories, child categories, and
variation ranges across sources. It also aggregates a graph grammar: weighted
parent-to-child production rules and recurring semantic part relations. High-support
rules are construction invariants; lower-support rules remain controlled alternatives.
It intentionally omits colors, materials, and lighting.

Building-sheet artifacts are V2 construction authority. They may carry authored semantic
manifests, high-confidence `constructionDefaults` (`wallThickness`, `floorHeight`, `roomSize`),
and reference `metrics`. Use `rbx_building_sheet(mode:'save_manifest')` to persist or edit these
optional fields. Required manifest roles/counts/capacities/routes block candidate checks; an absent
manifest or unavailable metric is a warning. Budget comparisons are advisory only and never block
execution. A style sheet remains visual-only and cannot populate construction dimensions.

Use `rbx_building_sheet extract`, then write a brief naming construction order, invariant
joins, allowed variation, functional implications, and instant failure modes. Use `check`
against a candidate model to catch category, hierarchy, join, anchoring, and rhythm drift.

## Map plan

Stored in `~/.buildkit/maps/<name>/`:

```text
plan.json    # immutable design input until explicitly resaved
state.json   # validation digest, stage results, verification evidence
```

A plan contains:

- site bounds and gameplay/design intent;
- weighted style-sheet and building-sheet references;
- zones with purposes, density roles, and explicit entry points;
- typed road/path/bridge/transit connections between zones;
- macro structures with zone, bounds, role, and optional building template;
- ordered stages and dependencies;
- atomic build/edit operations;
- evidence required before a built stage may advance;
- connectivity, spacing, part, and per-stage operation budgets.

Plan geometry is cross-checked rather than trusted independently: every macro structure
must have a build operation, each operation must fit its declared structure, rotated
footprints must remain inside their zones, and every zone must be reachable from an
entry unless the plan explicitly disables that constraint.

A stage operation may use `action:"template"`. The structure's selected building-sheet
template is compiled into an ordinary proportional `prop` build at the structure bounds,
then receives the same blended visual-style defaults on every generated part and the
same plan identity tags as a hand-authored build. Reference recipes are centered on the
observed bounding box rather than assuming a model pivot is centered, and planned
rotation transforms both positions and orientations. `mirrorX` and `omitRoles` provide
controlled variants without changing the learned recipe.

## Enforced lifecycle

1. `save` persists the plan but does not authorize building.
2. `check` resolves every referenced sheet/template and validates geometry, dependencies,
   operation schemas, structure coverage, rotated bounds, zone connectivity, budgets,
   required shell/QA stages, and plan bounds. It stores a
   SHA-256 digest of the checked plan.
3. `start` recomputes validation. A changed digest, any error, or an unverified prior
   stage blocks execution. Exactly one dependency-ready stage runs through one atomic
   Studio batch.
4. Every generated model is tagged with `BuildKitPlanId`, `BuildKitStageId`,
   `BuildKitOpId`, `BuildKitStructureId`, the checked plan digest, and planned rotation.
5. The agent performs the stage's real visual, geometry, navigation, room/floor/side, and
   performance checks.
6. `verify` requires typed V2 evidence records (`id`, plan digest, stage, target, timestamp,
   pass state, kind, and metrics) and live reconciliation of all expected build-operation tags.
   Free-text evidence and an affirmative `passed` flag are not accepted. Template bounds and
   rotation are checked against the macro plan; missing, duplicate, stale-revision, shifted, or
   oversized builds fail. Only then does the next stage unlock. V1 migrated evidence is retained
   only for stages already verified in the legacy state; pending stages require current records.

The navigation/geometry gate uses editor-time proxies: `rbx_navcheck` (PathfindingService),
`rbx_cast` raycasts/overlap checks, protected-clearance volumes, visibility captures, and QA/fit
reports. This is geometry/navigation validation, not live playtesting; avatar walking or Play mode
is not required for update 9 evidence.

Before a stage starts, live tags are also checked. A complete stage left behind after a
lost bridge result is recovered into persisted state; a partial or stale-revision stage
is blocked instead of being duplicated.

This does not pretend that a deterministic server can judge screenshots. Visual critique
remains an agent responsibility, but the workflow makes that judgment explicit,
persisted, and impossible to skip accidentally.

## Example plan skeleton

```json
{
  "name": "market-district",
  "intent": "Walkable dense core, quiet edges, one readable landmark",
  "site": { "center": [0, 20, 0], "size": [400, 100, 400] },
  "styleSheets": [{ "name": "noir-city", "weight": 2 }, { "name": "industrial" }],
  "buildingSheets": [{ "name": "tenement-grammar" }],
  "zones": [{ "id": "core", "purpose": "market", "center": [0, 20, 0], "size": [180, 80, 180], "density": "dense", "entry": true }],
  "connections": [],
  "structures": [{ "id": "market-hall", "role": "landmark", "zone": "core", "center": [0, 20, 0], "size": [60, 40, 80], "buildingSheet": "tenement-grammar", "template": "building-1" }],
  "stages": [
    { "id": "site", "kind": "site", "description": "grade, roads, and paths", "operations": [], "requiredEvidence": ["capture"] },
    { "id": "shell", "kind": "shell", "description": "all envelopes", "dependsOn": ["site"], "operations": [{ "id": "market-hall-shell", "action": "template", "structure": "market-hall", "args": { "mirrorX": false } }], "requiredEvidence": ["qa", "capture"] },
    { "id": "circulation", "kind": "circulation", "description": "connect every zone and floor", "dependsOn": ["shell"], "operations": [], "requiredEvidence": ["navcheck"] },
    { "id": "final-qa", "kind": "qa", "description": "whole-map audit", "dependsOn": ["circulation"], "operations": [], "requiredEvidence": ["qa", "capture", "navcheck"] }
  ]
}
```
