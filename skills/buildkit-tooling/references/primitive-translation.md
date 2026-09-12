# Primitive translation and regeneration

BuildKit primitive normalization v1 applies to raw prop parts on initial construction,
editor regeneration and the self-contained `BuildKitRegen` Script's `Scale` callback.
Use the same authored source and scale when comparing these paths.

1. Scale the authored size and position offsets.
2. Replace each scaled size axis at or below `0.001` studs with `0.05` studs.
3. For balls whose resulting largest and smallest axes differ by more than `0.05`
   studs, set all axes to their arithmetic mean. Smaller differences remain as
   authored. This is BuildKit's normalization policy, not a claim that native balls
   render as arbitrary ellipsoids.
4. Assign the resulting size to native `Part` or `WedgePart`. Cylinder length uses
   local X. Authored rotations are degrees passed to `CFrame.Angles` in XYZ order.

Normalization occurs **after scaling** on every rebuild. A small ball-axis difference
can cross the uniformization threshold after a Scale change; a small size can cross
the degenerate-axis threshold. Compare the declared normalized values for that scale,
not an assumed scale multiple of the previously normalized geometry. Stored
`BuildKitParts` remains the unscaled authored source.

Some low-level fixtures include nonpositive sizes to exercise legacy constructor
and regeneration normalization. Normal MCP build schemas still reject those
authored dimensions; this fixture does not expand accepted public inputs.

## Color and scene serialization

Authored RGB channels accept fractional and integer values in `0..255` and pass to
`Color3.fromRGB`. BuildKit does not pre-floor those channels. Editor regeneration
preserves the native Color attribute's precision when reconstructing its RGB input.
Native storage and engine rounding must be measured with the Studio version rather
than inferred from the JSON display fields.

Scene dumps preserve the existing `color` field: each native Color3 channel multiplied
by 255 and rounded to the nearest integer. With `precise: true`, `colorNormalized`
additionally returns the native `R/G/B` values without that display rounding.
`cframe` carries the native 12-component transform and `exactSize` the native size.
The ordinary `rot` field uses `ToOrientation` YXZ radians; it is not directly reusable
as authored XYZ degrees. Prefer `cframe` for exact transform comparisons.

Precise readback also includes `canQuery`, `canCollide`, `canTouch`, and `inWorkspace`
to explain contact-query eligibility. `hasGeometryOverride` identifies a native
DataModelMesh child, including SpecialMesh, BlockMesh or CylinderMesh; these parts
are not certified as plain boxes even when their Part shape says Block. Missing
override readback is unverified rather than evidence that no mesh exists.
These narrowly scoped fields do not make a
scene dump a complete Instance archive: arbitrary attributes, pivots, scripts and
every property are not preserved.

## Evidence and regression fixtures

In a checkout, `tests/fixtures/primitive-translation-v1.json` records authored inputs,
expected BuildKit normalization, scale boundaries and serialization conventions.
`tests/primitive-translation.test.ts` executes the real initial part constructor and
the embedded regeneration Script, including Scale signals, in the vendored Luau
runtime with explicit Roblox stubs. This verifies assignments and control flow; it
does not measure engine quantization or rendering.

The companion `tests/fixtures/primitive-translation-native.luau` returns an observation
function accepting the decoded JSON fixture. In an authorized disposable Studio
test environment it creates unparented temporary native parts, reads their sizes,
colors and transforms, destroys them, and returns observations with Studio version
and timestamp. Save the returned evidence separately; do not replace the fixture's
expected values with results merely to make a failing comparison pass.

The checked-in `tests/fixtures/primitive-translation-observed-0.738.json` records
14 native assignments on Studio `0.738.0.7381393` at `2026-09-12T04:41:22Z`, using
temporary unparented Parts; the Workspace descendant count was unchanged. Assigned
sizes matched float32 storage of the normalized sizes. In these cases fractional
RGB `[12.25,127.5,254.75]` read back as display RGB `[12,127,254]`, while integer
`[17,128,255]` was preserved. The evidence retains raw normalized native channels
and CFrames. This is a measured fixture for that Studio build, not a universal
flooring rule or a reason to quantize source colors. It does not test a loaded
BuildKit plugin's complete initial-build/Scale runtime path in Roblox.

Use current native readback plus fresh Mirror for existing-place spatial evidence;
Stage shows authored preview geometry. Native rendering/appearance and runtime
behavior remain separate checks within the task's authorization. Report which
checks actually ran and retain coverage, revision and target identity with evidence.
