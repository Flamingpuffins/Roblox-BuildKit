# Generator authoring and geometry conventions

Use this reference when writing generator files or diagnosing primitive placement
and translation. Use the active schemas for accepted fields and limits.

## File-driven construction

The checkout's watched `generators/` directory accepts JavaScript files exporting
a synchronous, pure `generate(args)` function. It returns validated build/batch
operations. The sandbox supports neither imports nor `require`; use its frozen
`buildkit` helper namespace. Local generators are ignored work artifacts by
default; explicitly export or share intended sources instead of assuming they
will be included in a repository handoff.

```js
export function generate() {
  return [{
    action: "build",
    args: {
      kind: "prop",
      name: "DisplayPlinth",
      center: [0, 1, 0],
      parts: [{
        id: "plinth", name: "Plinth", shape: "box",
        size: [4, 2, 4], color: [120, 110, 100], material: "Concrete",
      }],
    },
  }];
}
```

The server debounces saves and rebuilds generator output. A syntax, runtime, or
validation error retains the file's last good operations; a visible scene can
therefore predate the current source. Check generator errors, enabled state, and
the intended session before inspecting the render or committing.

Watched files can contribute to active Stage state. A file-only task should use
the user-designated non-watched location, or an agreed output artifact, when live
Stage changes are outside scope. Do not open/reset a shared bench merely to
validate source. `rbx_stage_render` previews construction; `.bkstage` exports
geometry intent without guaranteeing renderer parity or preserving every native
Instance property.

Use parameters for dimensions, origin, palette, repeated bays, and seeds. Derive
positions from those dimensions. Give reusable modules and parts meaningful,
stable identities. Keep persistent placed assets outside the subtree replaced
by regeneration or commit; sibling folders inside a fully replaced managed root
are not sufficient protection. Inspect the actual replacement scope.

## Endpoint and connection helpers

Use `buildkit.beamBetween`, `buildkit.railingPath`, and `buildkit.bridgeBetween`
instead of reimplementing endpoint rotations. They return raw prop parts in the
enclosing prop's coordinate frame, not build operations. Every call in one prop
needs a unique `name` prefix so generated IDs stay unique.

```js
export function generate() {
  const connections = [];
  const parts = buildkit.bridgeBetween({
    name: "crossing", from: [0, 2, 0], to: [20, 5, 8], width: 8,
    connections,
  });
  parts.push(buildkit.beamBetween({
    name: "brace", from: [0, 0, 0], to: [20, 1, 8],
    width: 0.3, shape: "cylinder",
  }));
  return [{ action: "build", args: {
    kind: "prop", name: "Crossing", center: [0, 0, 0], parts, connections,
  }}];
}
```

- Beam endpoints are end-face centers. Zero-length or nonfinite geometry fails.
- Railing points specify post feet. The caller supplies support along the path.
- Bridge endpoints specify walking-surface centers at the outer landing edges.
  Total width includes edge rails; it is not the unobstructed walking width.
  The helper does not infer terrain/abutment support or structural load capacity.
- The optional `connections` output records declared geometric relationships;
  it does not certify contacts to unspecified external terrain or buildings.
  Connection points are part-local coordinates transformed by part rotation.

The checkout's `generators/README.md` and `viewer/build-primitives.d.ts` provide
full helper arguments. Read those from the active checkout when additional
options are needed. Helper source is loaded with the server; a browser refresh
alone does not reload it.

## Coordinates and shapes

Roblox and the browser use a right-handed, Y-up coordinate system. Do not negate
Z to translate between them. `CFrame.LookVector` points along local -Z; a prop's
functional front may use a different declared axis.

Build-spec `rot` is **XYZ degrees**, consumed as `CFrame.Angles`. Snapshot
`CFrame:ToOrientation()` rotations are **YXZ radians**. Converting between these
requires a matrix/quaternion and re-decomposition, not only radians-to-degrees.
Cylinders run along local X. For a tilted hinge, transform its world pivot into
the part's local frame; subtracting centers works only when axes align.

Read normalization warnings. Nonuniform balls can normalize differently from the
browser preview; use an appropriately oriented cylinder or supported alternative
for flattened round forms. Compare authored shape, size, transform, and color
with native readback before claiming faithful translation. A display-oriented
rounded color record is not a full-precision source archive.

For static geometry, set anchoring deliberately. Set collision/query/touch flags
by function: visual-only trim usually needs no collision, while selectable or
raycast-driven decoration may still need queries. Budget parts, lights, mesh
complexity, and surface detail for actual viewing distance and device targets.
Avoid coplanar faces: inset trim/glass and tuck slab edges inside walls. Use a
declared small separation or overlap appropriate to the joint, not arbitrary
whole-part offsets that break contacts.

## CSG and regeneration

Build props use `csg:true` with per-part `op:"union"`, `"subtract"`, or
`"intersect"`; legacy `negate:true` means subtract. Inspect current per-prop
CSG budgets and warnings in both Stage and Studio. Exceeding a cap can leave
unmerged primitives; a successful envelope does not certify the intended solid.

Mirror may reconstruct a BuildKit union from stored source parts. A union with no
recoverable sources can be an approximate/translucent bound. Treat unsupported
geometry as incomplete spatial evidence under the
[verification contract](../../buildkit-mirror/references/verification.md), or read
`skills/buildkit-mirror/references/verification.md` through `rbx_guidance` if the
companion is absent.

Native parametric props may contain `BuildKitRegen` and canonical specification
attributes. Direct part edits can be overwritten by later Scale changes or
regeneration. Inspect the regeneration script and metadata before detaching or
hand-rigging a prop; preserve the canonical source or deliberately remove its
regeneration ownership within the authorized target. Do not leave a live
regenerator attached to manually authored geometry accidentally.
