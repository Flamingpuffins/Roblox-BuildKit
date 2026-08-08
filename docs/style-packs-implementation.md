# Style Packs — implementation report (for review)

Implementation of [`docs/style-packs-plan.md`](style-packs-plan.md). This document records
my thought process, the exact choices made per phase, the deviations from the plan, and
the places I want a reviewer to push back on. **Read the "Review questions" section last**
— it lists every spot where I made a judgment call rather than following the plan
literally.

## What shipped (one line each)

| Piece | Where | What it is |
|-------|-------|------------|
| `src/style.ts` (new) | pure math layer | palette clustering, stats, heuristics, `buildProfile`, `parseProfile`, `checkProfile`, C.2 fills |
| `src/styles.ts` (new) | store I/O | `~/.buildkit/styles/<slug>/` pack persistence, manifest, imports, list |
| `handlers.style_scan` | plugin | one `GetDescendants()` pass → collapsed tuples/slabs/assets/env/terrain |
| `handlers.style_apply_env` | plugin | verbatim environment apply, one undo step, pcall-guarded |
| `handlers.set_camera` | plugin | absolute camera placement (interior shots) — **not in the plan, see Q9** |
| `captureWindow(..., keepAt)` | `src/capture.ts` | optional persist path, returns `{base64, path}` |
| `rbx_style` tool | `src/index.ts` | modes: extract / shots / list / load / use / save_brief / apply / check |
| `style:` on `rbx_build`/`rbx_batch` | `src/index.ts` | C.2 fill-omitted-only defaults |
| tests | `tests/style.test.ts`, `tests/styles.test.ts`, `tests/fixtures/scan-noir.json`, `tests/index.test.ts` | 45 new/updated tests |
| docs | skill + README | `## Building from a style reference` + tool-table rows |

Verification: `tsc --noEmit` clean, **117/117 tests pass** (110 at first review, +7 regression tests added by the review fixes below), selene 0 parse errors (the one
remaining error is the pre-existing `Enum.CollisionFidelity.Precise` in `handlers.optimize`),
`npm run build` regenerates + installs the `.rbxmx`.

## Review round 2 — fixes applied

A second review pass found four real bugs and one missing guard; all fixed, each with a
test that fails on the old code (verified by re-introducing the bug and watching the test
fail before restoring the fix):

| # | Bug | Fix | Test |
|---|-----|-----|------|
| 1 | **Seed aliasing corrupted the palette.** `seeds.push(p)` pushed a *reference* into `points`; Lloyd's step rewrote `seeds[s].lab`, so a seed tuple's own color was replaced by its cluster centroid and the final RGB was computed from corrupted positions (dominant dragged toward the minority member). Deterministic → every test passed. | `seeds.push({ ...p, lab: [...p.lab] })` — copy, don't alias. | Exact area-weighted-centroid assertion; weights are 75:25 on purpose — at 99:1 the corruption is smaller than RGB rounding and hides again. |
| 2 | **`foreign-material` dead leg.** `!(x?.areaPct ?? 0 >= 0.5)` parses as `?? (0 >= 0.5)` (coalescing binds looser than relational) — a reference material at 0.2% was never flagged. | `(ref === undefined \|\| ref.areaPct < 0.5)` with parens and a comment. | Reference uses WoodPlanks at 0.33% → fires; at 1.3% → doesn't. |
| 3 | **`floorToFloor.values[0]` is the minimum, not the mode.** `values` was deduped+sorted ascending, so storeys 14/14/12 became `[12,14]` and the room-height fill built every room at 12 — the least common height — "at high confidence". | `values` is now per-storey in Y order (plan §2: `[14,14,12]`); new `mode` field (top bin) is what `fillSpecFromProfile` consumes. | Storeys at 10/24/38/50 → `values [14,14,12]`, `mode 14`, fill height 14. |
| 4 | **`off-palette` silently no-oped without paths.** The finding was gated on `offenders.length`, which only filled when `t.paths?.[0]` existed — a scan without `collectPaths` reported "clean" no matter the drift ("check says clean" is the worst failure mode). | Gate on drifted area (`pct > 0`); evidence is optional; the pathless message says to re-scan with `collectPaths`. | Pathless scan still fires the finding, `evidence` undefined. |
| Q6 | **Density scope mismatch.** Checking one house against a whole-city pack fires `under-detailed` every time — the city bbox is mostly air. | Scope guard: if the two bbox volumes differ >5×, skip the density check and push a `skipped` line saying why. | House bbox (24×14×24, 5 parts) vs office (100×40×100) → no finding, skipped line present. |

Also applied from review round 2: **Q1** — the sweep now writes through
`captureWindow(ps1, viewport, keepAt)` + `recordShot` (one persist path); `saveShot` was
deleted. **Q4** — `wallThickness` modes are the area-weighted mean of the slabs in the
winning bin, so a literal 1.5-stud wall reports 1.5, not 1.625. **Q6** — density formula
confirmed (`partCount * 100 / bboxVolume`). **Q2/Q3/Q5/Q7/Q8/Q9/Q12/Q13** — agreed as
shipped. The near-neighbour seed-spacing note (SEED_MIN_DELTAE 15 vs MERGE_MIN_DELTAE 8)
is now a comment at the constants.

---

## Phase 1 — schema + pure functions (`src/style.ts`)

**The plan:** §2 schema v1, `clusterPalette` (LAB, weighted k-means, deterministic seeding,
ΔE-8 merge), confidence-laddered heuristics, vitest against a hand-written fixture.

**What I did and why:**

- **Profile schema** — typed exactly as §2, `schema: 1` exported as
  `PROFILE_SCHEMA_VERSION`, `parseProfile()` throws on any other version
  (`"schema v0 is not supported (this BuildKit reads v1)"`). The fixture round-trip test
  asserts `schema === 1`.
- **CIELAB** — sRGB→linear→XYZ(D65)→Lab, CIE76 ΔE (euclidean). Deliberately not
  CIEDE2000: nothing downstream needs the correction, and the k-means does ~50×k×n
  distance computations.
- **Deterministic k-means** — the seed order is *sorted by area desc*, then a tuple is a
  seed only if it's ≥ 15 ΔE from every earlier seed. Iterate ≤50 Lloyd steps with
  area-weighted centroids; empty clusters drop out. The determinism test shuffles the
  input with a seeded PRNG 100 times and asserts byte-identical JSON output.
- **Merge** — greedy pairwise merge of the closest centroid pair below ΔE 8 (merging
  shifts centroids, so it loops until stable). `members` are index arrays, so merging is
  O(n²) worst-case — fine for the ≤8 clusters we're merging.
- **Weights** — `weight = tuple.area` (decision 0.3). The "one big grey wall vs 300 red
  greebles" test asserts grey is dominant *and* that the dominant entry's channels are
  near-equal (it's grey, not a red-ish centroid).
- **Roles** — `dominant` = largest area; `accent` = `areaPct < 3 && partPct > 1`;
  `secondary` otherwise. The dominant entry wins the role even if it would qualify as
  accent (the largest-area thing on the map shouldn't be called an accent).
- **Confidence ladders** — the one design question was *what "the same confidence ladder"
  means for `floorToFloor`*, since there are no vertical slabs to histogram. My choice:
  floor clusters are centerY binned at 0.5, kept at ≥20% of the largest footprint; each
  storey interval is weighted by the *smaller* of its two adjacent footprints (so a
  mezzanine doesn't pollute a clean 14-stud grid); the top Δdiff bin's share sets
  high(≥40%)/low(≥15%)/none. **Review: Q3.**
- **`wallThickness` mode value** — bins at 0.25 studs, reported as bin *center*. A
  literal 1.5-stud wall reports 1.625. Within the check's 0.5 tolerance, but it reads odd
  in a profile. **Review: Q4.**
- **`openings`** — named-instance-only (v1 scope, per plan) with the "do not assume this
  is finished" comment. Confidence rule: total ≥5 **and** the top (W×H) pair holds ≥60%
  → high, else low, none when empty. The plan says "low unless ≥5 consistent samples" —
  I read "consistent" as needing a dominant mode, hence the 60% leg. **Review: Q5.**
- **`density`** — `partCount * 100 / bboxVolume` (parts per 100 cubic studs, literal
  reading of `partsPer100Studs3`). **The plan's §2 example (18432 parts, bbox
  420×90×380, density 3.4) does not reconcile with any formula I tried** — 3.4 implies an
  interior-scale bbox, the given bbox is air-dominated. `check` compares candidate and
  reference with the *same* formula, so ratios are consistent and the drift signal is
  sound; the absolute number just isn't comparable across maps with different bbox
  philosophies (whole-city vs building-interior). **Review: Q6.**
- **`checkProfile`** — returns `{findings, skipped}` (not `Finding[]`) so the tool can
  "say so" about skipped low-confidence checks (plan D). Signature is
  `checkProfile(candidate, reference, scan?)` — the optional scan feeds the off-palette
  worst-offender **paths** (the plugin's `collectPaths`). Without a scan it degrades to
  palette-entry-level findings. **Review: Q7.**
- **Severities** are my assignment (the plan's table lists codes, not severities):
  `off-palette`/`under-detailed` = high, `env-drift`/`foreign-material`/
  `missing-material`/`over-detailed`/`no-curves` = medium, `wall-thickness` = low.
  **Review: Q8.**
- **env-drift** — recursive numeric comparison of the candidate vs reference environment:
  scalars at |Δ| > 0.02, color channels at > 2 (they round-trip through ints). A key the
  candidate lacks entirely is *not* drift (it just wasn't set).

**Fixture** (`scan-noir.json`): a realistic trimmed `style_scan` payload — 11 tuples
(1035 parts), 40×1.5-stud vertical wall slabs + 12 horizontal slabs at y=7/21/35/49
(footprints 14400 each), 16 named openings (12 doors 7×10, 4 windows 8×6), a Future-tech
environment block, terrain, bbox 420×50×380. Hand-built so the derived numbers are
known: Concrete ≈ 71.5% area, wall mode ~1.625 @ high, floorToFloor 14 @ high, door
modes `[[7,10]]`, neon 0.36% area.

---

## Phase 2 — plugin `style_scan` + `rbx_style(extract)`

**The plan:** one `GetDescendants()` pass returning tallies; no math in Luau; `rbx_style`
tool with `target/name/save`.

**What I did and why:**

- **Tuple collapse** — key `"r,g,b|Material|shape"`, `shape` = ClassName with `Part.Shape`
  resolved (Block/Ball/Cylinder). Accumulate `{count, area, sizes (≤20), transparency,
  reflectance}`. Area uses the block formula on `Size` for every shape (decision 0.3).
- **Sampling** — `stride = ceil(n / sampleLimit)`, walk `for i = 1, n, stride` (so the
  sample is deterministic across runs of the same scene). `partCount` when sampled =
  `scannedParts * stride` (an estimate; `n` would overcount because descendants include
  Models/Scripts). **Review: Q2.**
- **Slabs** — computed inline in the same pass, capped at 4000. `isVertical` =
  `sizeY > minDim * 3`; footprint = `sizeX * sizeZ` for both orientations (the plan says
  "footprint" without a formula; X×Z is the top-down area either way).
- **Assets** — `MeshPart.MeshId`, `Texture`/`Decal.Texture` (StudsPerTileU/V read only
  off `Texture`, pcall'd), `SurfaceAppearance.ColorMap`. Deduped by id with insertion
  order preserved (deterministic JSON).
- **Environment** — hardcoded prop lists per class (`LIGHT_PROPS`, `ATMO_PROPS`,
  `SKY_PROPS`, `EFFECT_PROPS` for the five PostEffects). Values serialized by `typeof`:
  Color3→`[r,g,b]` ints, Vector3→`[x,y,z]`, EnumItem→`.Name`, numbers rounded to 3dp.
  **This is the weakest link for forward-compat**: a property added by a newer Studio
  isn't captured at all (it would be pcall-skipped on apply, but it's absent from the
  profile). Roblox property reflection from a plugin is genuinely hard; hardcoding is the
  pragmatic v1. **Review: Q10.**
- **Terrain** — `MaxExtents` region sampled as sub-regions (`GetCells` needs a contiguous
  region; you can't request sparse cells), 8×2×8 cells per call, stride scaled so the
  call count stays ≤ ~512, Air/Empty resolved via pcall (selene's stdlib doesn't know
  `Enum.CellMaterial.Air`, and this keeps older clients working). Water → `hasWater`.
  Note: an *untouched* terrain still has full-region MaxExtents, so a scan costs ~512
  GetCells of all-Air reads. One-time per scan; acceptable, but flagging the cost.
  **Review: Q11.**
- **`openings`** — matched inline in the same pass via plain-substring `door|window|
  frame|opening` on the lowercased name.
- **The tool** — `extract` sends `style_scan`, runs `buildProfile`, saves via `savePack`
  when `save !== false`, then the B.3 sweep (below, Phase 3) when `shots !== false`, and
  returns summary + profile JSON + shots. Response always nudges the agent to write the
  brief (§5).

---

## Phase 3 — store, capture-to-disk, sweep, load/list

**The plan:** `styles.ts` mirroring `config.ts`, `captureWindow` keepAt, the 5-shot sweep
with save/restore discipline, `list`/`load`.

**What I did and why:**

- **`styles.ts`** — `STYLES_DIR` read at module load from `BUILDKIT_STYLES_DIR` (tests
  set it before a dynamic `import()`). `packDir()` **rejects** names containing `/`, `\`,
  or `..` outright rather than silently slugifying them away (the plan says "reject
  traversal"; `"../../etc"` → `"etc"` via silent slugify would be a footgun), while
  spaces/case are normalized (`"Noir City"` → `noir-city`). Every reader tolerates a
  missing `profile.json`/`brief.md`/`manifest.json`; a *present but corrupt* profile
  throws (fail loudly, never mis-apply).
- **`saveShot` / `recordShot`** — `saveShot(name, base64, label, kind)` writes base64 →
  `shots/<ts>-<label>.png` + manifest entry. `recordShot` appends to the manifest for a
  file already on disk.
- **`captureWindow keepAt`** — returns `{base64, path}` now; all 6 existing call sites
  destructure `.base64`. **But: the extract sweep does NOT actually pass keepAt** — it
  calls `saveShot` with the base64 directly. So `keepAt` is implemented-but-unexercised.
  This is the one place I knowingly shipped a plan-mandated feature nobody calls.
  **Review: Q1 — I'd rather wire the sweep to keepAt (write once via capture, then
  recordShot) or drop keepAt; I chose plan-faithful API over dead-code-free.**
- **The sweep** — `save_camera` → 4 shots (`iso` zoom 1.2, azimuths 120/240 at el 20,
  `top`) + optional `interiorAt` eye-level shot (camera at `[x, y+5, z]` looking +Z via
  the new `set_camera` handler), each `frame`/`frame_dir` → `captureWindow(ps1,
  viewport)` → `saveShot`, teardown in `finally`. Each shot is returned as image content
  because the agent must *look* to write the brief (B.3's justification).
- **`load`** — profile JSON + brief + up to 8 shots, exterior→interior→rest preference,
  with an explicit "(omitted N more shots)" line. **`use`** sets the session default
  without dumping the payload. **`use` errors on a shots-only pack** (nothing to drive
  defaults with) — load/list/check tolerate `profile: null` fine; that's the intended
  split, see **Q12**.

---

## Phase 4 — C.1 environment apply

**The plan:** `style_apply_env`, verbatim, one undo step, pcall per property.

**What I did and why:**

- `envValueOf` converts by **sniffing the property's current type** (`typeof(inst[prop])`)
  — Color3 from `[r,g,b]`, Vector3 from `[x,y,z]`, scalars/bools/strings pass through.
  This avoids sending type hints from the server (the profile stores no types) and
  handles `TintColor` (Color3) vs `FogEnd` (number) vs `SkyboxUp` (string) uniformly.
- `Technology` is assigned via `Enum.Technology[value]` under pcall.
- Atmosphere/Sky/effects are find-or-create; a class `Instance.new` fails → recorded in
  `skipped`, never fatal (newer-profile-class protection).
- Everything inside one `recorded("BuildKit style apply", ...)` so Ctrl+Z undoes the
  whole thing.
- The tool's `apply` mode sends the whole profile; the handler only reads
  `profile.environment`. Skipped props are reported back in the result.

---

## Phase 5 — shots import + brief

**The plan:** `mode:'shots'` (magic-byte validation), `mode:'save_brief'`, §5's prompt
structure.

**What I did and why:**

- `addShots` validates PNG/JPEG/GIF by magic bytes (not extension), copies into the pack,
  manifest entries marked `source:"import"`, and **creates the pack if absent** — that's
  how a shots-only pack is born.
- `save_brief` writes `brief.md`. The §5 six-part prompt lives in the tool description,
  the extract response, and the skill section — three places so it's impossible to miss.
- I put the "three things that would instantly read as wrong" line first-class in all
  three too — it's the highest-value line in the pack.

---

## Phase 6 — C.2 build defaults

**The plan:** server-side only; `style?: string` on `rbx_build`/`rbx_batch`; fill only
omitted color/material/thickness/room-height; report every substitution.

**What I did and why:**

- `fillSpecFromProfile(spec, profile)` is a pure function in `style.ts` (testable) —
  fills `color` (dominant, or `accent:true` → accent), `material` via a small
  kind→material-**class** map (so a `bed` never gets Concrete; falls back to the
  builder's default), `thickness` (room/slab, only high confidence), and room `size`
  height (only high confidence).
- **The schema problem I had to solve:** `room` height lives in `size[1]`, but
  `BUILD_SPEC.size` was *required*, so the plan's height-fill could never fire. I made
  `size` optional. This incidentally fixes a pre-existing contradiction: the tool docs
  already said "Furniture auto-sizes to real proportions when `size` is omitted" while
  zod rejected size-less furniture. The plugin's `prepSpec`/`DEFAULT_SIZE` already
  supported it. `room`/`slab`/`stairs` have no default, so those get a hard server-side
  error when size-less and unfilled (with the *reason* in the message: no active style /
  style had no high-confidence floor-to-floor). **Review: Q13 — this is a public schema
  change beyond the plan.**
- `validateBatchOps` now takes the style and fills *inside* validation, so batch builds
  don't drift from single builds; the fill test asserts `color` lands on the op args.
- The fill is applied for `style:"active"` (session default) or a named pack for that one
  call; named packs don't change the session default. `mode:'use'`/`mode:'apply'`
  (defaults) set the session default.

---

## Phase 7 — check

**The plan:** `checkProfile` findings table, `collectPaths` for off-palette paths,
headline + list, skip low-confidence fields and say so.

**What I did and why:**

- All eight codes implemented per the table. Off-palette severity is *data-driven*: the
  offender's share of surface area sets high(>10%)/medium(>3%)/low.
- The tool (`mode:'check'`) reuses the exact `style_scan` handler with `collectPaths:
  true`, builds a candidate profile, diffs, and prints
  `"N findings, M high — build vs pack"` followed by findings with indented evidence and
  the skipped list.
- "Fires nothing on a perfect match" is an explicit test — the false-positive regression
  guard. `no-curves` uses *area* mix (what you see), not part count.
- Per the plan: no 0-100 score anywhere.

---

## Phase 8 — skill + README

- `## Building from a style reference` placed immediately after *Core workflow:
  see-as-you-build* (its step 1 says "study the reference first" — this is the durable
  version). Covers: extract → brief → use → build → **check after every stage** → fix →
  check; re-open the shots for each new area; the shots-only path.
- `rbx_style` row added to the skill's tool table and the README's "Building & editing"
  table; README's Development paragraph now mentions the style suites.

---

## Verification

- `npx tsc --noEmit` — clean.
- `npx vitest run` — 110/110 pass (was 65 before: style +28, styles +11, index +5
  net-new, gui/sync/bridge untouched).
- selene — 0 parse errors; the only error is pre-existing (`Enum.CollisionFidelity.Precise`,
  `handlers.optimize`); my code added 1 net warning (the file's established one-liner
  style; the two `shadowing` warnings I introduced were renamed away).
- `npm run build` — tsc + rbxmx regenerated and installed to
  `%LOCALAPPDATA%\Roblox\Plugins\` (byte-deterministic, so CI's drift check will pass).

---

## Review questions (the honest list)

Resolved in review round 2 (see the table above): **Q1** (sweep now uses keepAt +
recordShot, `saveShot` deleted), **Q4** (area-weighted mean inside the winning bin),
**Q6** (formula confirmed; scope guard added). Agreed as shipped: **Q2** (sampled
partCount), **Q3** (floorToFloor confidence ladder), **Q5** (openings 60% leg), **Q7**
({findings, skipped}), **Q8** (severities), **Q9** (set_camera), **Q10** (hardcoded env
prop lists), **Q11** (terrain GetCells cost), **Q12** (use rejects shots-only), **Q13**
(size optional + room/slab/stairs hard error).

1. **`keepAt` is dead code in the extract sweep** (Q1/Phase 3). Plan mandates it (B.2);
   the sweep writes via `saveShot(base64)` instead. Options: (a) wire the sweep to
   `captureWindow(ps1, viewport, packDest)` + `recordShot` (single write), (b) drop
   `keepAt`. I shipped (c): both exist, sweep uses base64. Which do you want?
2. **Sampled `partCount`** — `scannedParts * stride` (estimate) vs the true descendant
   count `n` (overcounts, includes non-parts). Density and source.partsScanned use the
   estimate. OK?
3. **`floorToFloor` confidence** — footprint-weighted storey intervals, top-bin share
   ladder (40/15). The plan's "same confidence ladder" is ambiguous for this stat; this
   is my reading.
4. **`wallThickness` mode = bin center** — a literal 1.5-stud wall reports 1.625. Fine,
   or should the bin report its floor edge (1.5)?
5. **`openings` high-confidence rule** — total ≥5 AND top pair ≥60% of samples. The plan
   says "low unless ≥5 consistent samples"; I added the 60% leg. Good or too strict?
6. **`density` formula** — parts per 100 cubic studs, whole-bbox volume. The plan's §2
   numbers don't reconcile with its own bbox (3.4 implies interior-scale volume). Check
   ratios are consistent, but absolute values are air-dominated on city-scale scans.
   Confirm the formula or did you intend something else (e.g. parts per 1000 studs³,
   or density over a non-air estimate)?
7. **`checkProfile` signature** — `{findings, skipped}` + optional `scan` param for
   off-palette paths, rather than the plan's `Finding[]`.
8. **Severity assignment** — my mapping (off-palette/under-detailed high, rest medium,
   wall-thickness low). Any you'd move?
9. **`set_camera` handler added** — needed for the `interiorAt` sweep shot; the plan
   didn't list it. It forces CameraType=Scriptable like `frame`, paired with
   save/restore. OK?
10. **Environment capture is hardcoded-prop-lists** — a newer Studio's new Lighting
    property is invisible to the profile (and silently absent on apply). Acceptable for
    v1, or worth reflecting properties some other way?
11. **Terrain sampling cost** — untouched terrain still triggers ~512 `GetCells` calls of
    Air. Bounded, one-time, but flagging.
12. **`mode:'use'` rejects shots-only packs** — right call (nothing to drive defaults),
    or should it silently no-op?
13. **`size` became optional in `BUILD_SPEC`** — beyond the plan; also fixes the
    pre-existing "furniture auto-sizes" doc/schema contradiction. Confirm you're happy
    with the relaxation + the room/slab/stairs hard-error.
