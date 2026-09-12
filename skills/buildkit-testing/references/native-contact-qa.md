# Native box contacts and declared assemblies

Use `rbx_qa` with `contacts` when checking geometric connectivity or required
attachments in native-readback box geometry. Read exact part paths first. This
check is independent of `CanQuery`, `CanCollide`, and Workspace membership; the
ordinary Studio query diagnostics remain separate evidence.

```json
{
  "target": "Workspace.Build",
  "contacts": {
    "tolerance": 0.01,
    "maxPairs": 50000,
    "assemblies": [
      {"id": "left", "parts": ["Workspace.Build.Left.Post"]},
      {"id": "right", "parts": ["Workspace.Build.Right.Post"]},
      {"id": "frame", "parts": ["Workspace.Build.Beam"], "includes": ["left", "right"]}
    ],
    "attachments": [{
      "id": "post-to-beam",
      "a": {"part": "Workspace.Build.Left.Post", "point": [0, 2, 0]},
      "b": {"part": "Workspace.Build.Beam", "point": [-4, -0.5, 0]}
    }]
  }
}
```

The example paths, dimensions, and local points are illustrative: derive them
from the intended geometry. Assembly `parts` are exact full instance paths;
`includes` refers to another declared assembly ID. Each declaration is checked
independently. A parent can connect several separately named child groups through
its own parts. No declaration is inferred from a leaf Model's name or hierarchy.
Duplicate native paths are ambiguous and stay unverified.

Every attachment is required. Its `a.point`/`b.point` are **part-local XYZ surface
points**, transformed by the exact native CFrame. Endpoints must lie on supported
box surfaces and meet within the declared tolerance. A chain touching somewhere
else cannot satisfy an attachment's specified endpoints. An attachment can
override the overall tolerance; bounds are 0-0.5 studs, with 0.01 as the default.
The report also exposes the small numerical comparison epsilon.

## Read the result

- `contacts.status` is `passed`, `failed`, or `unverified`; `clean` is true only
  when every declared assembly and required attachment passes. Inspect per-item
  reasons and disconnected components, not only the MCP success envelope.
- Only precise `Part`/`Block` shapes without mesh overrides are certified. The
  algorithm checks all oriented-box separating axes and, for separated boxes,
  vertex/face and edge distances. Axis-aligned bounds are never a contact proof.
  Tolerance is Euclidean distance; per-axis padding cannot hide a diagonal gap.
- Missing precision, unknown or duplicate paths, unsupported wedges/balls/
  cylinders/meshes/CSG, incomplete snapshots, and exhausted pair budgets leave
  affected checks unverified. Narrow the target/region rather than increasing
  tolerance to suppress a defect. Native QA captures at most 1200 selected parts.
- `coverage` identifies scope, capture time, referenced and unreferenced counts,
  unsupported records, omitted terrain, tolerance, and pair budget. A clean
  declaration says nothing about unreferenced parts or external surfaces. Region
  filtering can omit a required part; that cannot pass as an empty/clean result.
- Query diagnostics in `coverage.queryEvidence` describe the native query scan.
  `filtered-or-incomplete` flags nonqueryable parts, parts outside Workspace,
  Default collision-group filters, or query failures. `RespectCanCollide=false`
  avoids excluding a part merely for `CanCollide=false`, but other query filters
  still apply. Query hits describe collision volumes, not exact rendered mesh
  surfaces. When fixes run, query evidence precedes the fixes and contact
  geometry is captured after them.

Explicit `contacts` replaces inferred leaf-model assembly checking for that call.
Legacy overlap, fit, anchoring, and coplanarity diagnostics remain available and
may have partial query coverage even when supported declared box contacts pass.
Older loaded plugins without precise contact readback return `unverified` with
an update message; they cannot silently certify the new check.

This is spatial evidence under the shared
[verification contract](../../buildkit-mirror/references/verification.md). If the
companion is absent, read `skills/buildkit-mirror/references/verification.md`
through `rbx_guidance`. Connected volumes do not prove intended joint strength,
collision behavior, physical constraints, runtime stability, or walkability.

## Private candidate limitation

Source inspection shows that `plugin/src/105-stage-commit.luau` constructs its
candidate under an unparented Model. `handlers.build` can run `qaScan` before
that candidate enters Workspace. Its `Workspace:GetPartsInPart` evidence is
therefore not proof of coverage for those private parts; `outsideWorkspace`
now makes that limitation visible in the automatic QA report.

The extracted Luau query helper and pure native-box fixtures exercise evidence
classification and geometry independently. A separate native probe on Studio
`0.738.0.7381393` at `2026-09-12T04:42:41Z` placed two temporary unparented boxes
at the same rotated CFrame and queried with an Include filter containing both.
`GetPartsInPart` succeeded with zero hits for both CanQuery=true and false.
See `tests/fixtures/native-contact-query-observed-0.738.json` in the checkout.
This reproduces the unparented-query limitation; it does not execute the full
plugin candidate transaction. Re-read the committed target for current map
acceptance; do not treat a candidate report as committed-place evidence.
