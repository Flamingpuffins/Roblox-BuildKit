# Style Packs — implementation plan

Give BuildKit the ability to take an existing Roblox map, distill it into a reusable
**style pack**, and then build new maps that look like it.

A style pack has three layers, and all three matter:

| Layer | What it captures | Format |
|-------|------------------|--------|
| **Profile** | Numbers: palette, materials, proportions, density, environment | `profile.json` |
| **Shots** | Vibe: what the place actually looks like | `shots/*.png` |
| **Brief** | Judgment: prose the agent wrote while looking at the shots | `brief.md` |

The profile alone produces builds that are technically on-palette and soulless. The shots
alone produce builds that drift within an hour. The brief is the bridge — it names the
things a histogram can't (*"every surface is either wet or dusty; nothing is clean"*).
Ship all three or the feature doesn't work.

Four deliverables, in dependency order:

- **A — Extract**: scan a reference map → profile
- **B — Persist**: profile + shots + brief on disk, reloadable in a later session
- **C — Apply**: push the style into a new build (environment exactly, geometry by default)
- **D — Check**: lint a build against the profile and report drift

---

## 0. Design decisions (read before writing code)

**0.1 — The plugin walks, the server does the math.** `handlers.style_scan` in Luau does a
single `GetDescendants()` pass and returns *tallies*, no analysis. All clustering,
statistics, and conformance logic lives in a new `src/style.ts` as pure functions.

Reason: the repo's test story is exactly this split — "tests cover the pure-TypeScript
layer... The Luau plugin needs Studio and isn't covered" (README). Every interesting
decision in this feature is math. Put the math where vitest can reach it.

**0.2 — Collapse before transmitting.** A 20k-part map must not send 20k JSON records over
the bridge. The plugin keys a table on the tuple `(colorR,colorG,colorB, material, shape,
classQuantized)` and accumulates `{count, totalArea, sizeSamples[]}`. Real maps collapse to
a few hundred unique tuples. Everything downstream works off tuples, not parts.

**0.3 — Weight by surface area, not part count.** A map's palette is what the eye sees.
One 400×200 wall outweighs 300 greebles. For a Block, `area = 2*(x*y + y*z + x*z)`; use the
same formula on the bbox for other shapes (close enough — nothing downstream needs better).
Report both `areaPct` and `partPct`; they diverge in informative ways.

**0.4 — Every derived number carries a confidence.** Wall thickness, floor-to-floor, and
openings are *heuristics*. They are reliable on rectilinear architecture and meaningless on
a forest or a racetrack. Each such field gets `confidence: "high" | "low" | "none"`, and
`check` skips low-confidence fields instead of generating noise. Never let a heuristic
present itself as a measurement.

**0.5 — Pack shots must go through BuildKit's own capture, not the official one.**
`mcp__Roblox_Studio__screen_capture` returns the image to the *agent*; the server never
holds the bytes and cannot write them to disk. Only `captureWindow()` in
[`src/capture.ts`](../src/capture.ts) produces bytes server-side. The usual objection —
"but the OS grab includes Studio chrome" — is already solved: `capture.ps1` accepts
`-VpW/-VpH` and crops to the plugin-reported viewport ([capture.ts:12-21](../src/capture.ts)).
Pass `saved.viewport` and the shots come out clean.

Consequence: **extraction requires Studio in the foreground.** Say so in the tool
description; it's a one-time cost per pack, not a per-build cost.

**0.6 — Packs live in `~/.buildkit/styles/`, not in the repo.** They contain PNGs of the
user's own places, they're large, and `~/.buildkit/` is already the durable store
([src/config.ts](../src/config.ts)). Allow `BUILDKIT_STYLES_DIR` to override.

**0.7 — Screenshots the user supplies are first-class.** BuildKit can only profile a place
you can open in Studio. If the reference is someone else's live game, the numeric half is
unavailable — but the vibe half isn't. `mode:'shots'` imports arbitrary PNGs from disk into
a pack. A pack with shots + brief and no profile is **valid and useful**; make sure every
code path tolerates `profile: null`. This is not an edge case, it's a primary workflow.

---

## 1. Pack layout

```
~/.buildkit/styles/<slug>/
  profile.json        # nullable — absent for shots-only packs
  brief.md            # model-authored prose (see §5)
  shots/
    manifest.json     # [{file, label, kind, source}]
    iso-front.png
    interior-eye.png
    ...
```

`manifest.json` entries:

```json
{ "file": "iso-front.png", "label": "main street, 3/4 from SE",
  "kind": "exterior|interior|detail|floorplan|user",
  "source": "capture|import" }
```

## 2. `profile.json` schema (v1)

```jsonc
{
  "schema": 1,
  "name": "noir-precinct",
  "created": "2026-08-08T12:00:00Z",
  "source": {
    "place": "NoirCity", "target": "Downtown",
    "partsScanned": 18432, "sampled": false, "tuples": 287
  },

  "palette": [                      // ordered by areaPct desc, k<=8
    { "rgb": [34,34,38], "hex": "#222226", "areaPct": 41.2, "partPct": 33.0,
      "topMaterials": ["Concrete","Slate"], "role": "dominant" }
    // role: dominant | secondary | accent  (accent = areaPct < 3 but partPct > 1)
  ],
  "materials": [ { "name": "Concrete", "areaPct": 38.1, "partPct": 30.2 } ],
  "surface": {
    "neonAreaPct": 1.2, "glassAreaPct": 4.0,
    "transparentPartPct": 6.1, "meanReflectance": 0.04
  },

  "assets": {                       // the reusable kit — IDs transfer between places
    "meshes":  [ { "id": "rbxassetid://123", "uses": 40 } ],
    "textures":[ { "id": "rbxassetid://456", "uses": 12,
                   "studsPerTileU": 4, "studsPerTileV": 4 } ],
    "surfaceAppearances": [ { "colorMap": "...", "uses": 8 } ]
  },

  "environment": {                  // applied VERBATIM by mode:'apply' — no interpretation
    "technology": "Future",
    "lighting": { "ClockTime": 2.5, "Brightness": 1, "Ambient": [12,12,18],
                  "OutdoorAmbient": [30,30,42], "ExposureCompensation": 0.4,
                  "FogEnd": 400, "FogColor": [20,20,28], "GeographicLatitude": 41.7,
                  "EnvironmentDiffuseScale": 0.6, "EnvironmentSpecularScale": 0.4 },
    "atmosphere": { "Density": 0.42, "Offset": 0.1, "Color": [180,180,190],
                    "Decay": [90,90,110], "Glare": 0.3, "Haze": 1.8 },
    "sky": { "SkyboxUp": "rbxassetid://...", "StarCount": 3000, "SunAngularSize": 11 },
    "effects": [ { "class": "ColorCorrectionEffect",
                   "props": { "Saturation": -0.3, "Contrast": 0.15,
                              "TintColor": [200,205,255] } } ]
  },

  "terrain": { "materialsPainted": ["Asphalt","Mud"], "hasWater": true },

  "geometry": {
    "partCount": 18432,
    "shapeMix": { "Block": 71.2, "Cylinder": 8.0, "Wedge": 6.1,
                  "Ball": 1.2, "MeshPart": 13.5 },
    "sizeQuantiles": { "p10": [0.4,0.4,0.4], "p50": [4,6,4], "p90": [24,14,20] },
    "wallThickness": { "modes": [1.5, 0.5], "confidence": "high" },
    "floorToFloor":  { "values": [14,14,12], "confidence": "high" },
    "openings":      { "door": [[7,10]], "window": [[8,6]], "confidence": "low" },
    "density": { "partsPer100Studs3": 3.4, "bboxStuds": [420,90,380] }
  },

  "tolerance": {                    // consumed by mode:'check'; user-editable
    "paletteDeltaE": 15, "minMaterialAreaPct": 1.0,
    "densityLowRatio": 0.5, "densityHighRatio": 2.0
  }
}
```

**Version it from day one.** `schema: 1` gates every reader; a pack from an older BuildKit
must fail loudly, not silently mis-apply.

---

## A. Extract

### A.1 — Plugin: `handlers.style_scan(args)`

New handler in `plugin/BuildKitPlugin.luau`, modeled on `handlers.optimize` (line ~4437) —
same shape: resolve root via `findInst`, one `GetDescendants()` loop, return a table.
Register it in the handler table like its neighbors.

```
args: { target?: string, sampleLimit?: number }   -- default 60000
```

Single pass, accumulating:

1. **Tuples** — key `r,g,b|Material|shape` (shape from `ClassName`, plus `Part.Shape` for
   Block/Ball/Cylinder). Value `{count, area, sizes[] (first 20 only), transparency sum,
   reflectance sum}`.
2. **Slab candidates** for the wall/floor heuristics — for each Block whose
   `max(size)/min(size) >= 4`, push `{minDim, isVertical (sizeY > minDim*3), centerY,
   footprintArea}`. Cap at 4000; the modes are stable well before that.
3. **Assets** — `MeshPart.MeshId`, `Texture`/`Decal.Texture` (+ `StudsPerTileU/V`),
   `SurfaceAppearance.ColorMap`, counted.
4. **Environment** — read `Lighting` + its children (`Atmosphere`, `Sky`, `*Effect`) and
   `Lighting.Technology`. Serialize Color3 as `[r,g,b]` 0-255, Vector3 as `[x,y,z]`,
   enums as `.Name`. Everything else passes through.
5. **Terrain** — `workspace.Terrain`: which materials appear (sample the region grid, or
   just report `hasWater` + a coarse material list; do not attempt a full voxel read).
6. **bbox + partCount** for density.

If `#descendants > sampleLimit`, walk every Nth descendant deterministically and set
`sampled: true` with the stride. Never sample the environment or asset lists.

Return raw tallies. **No percentages, no clustering, no mode-finding in Luau.**

### A.2 — Server: `src/style.ts` (new, pure, unit-tested)

```ts
export function buildProfile(scan: ScanResult, opts): Profile
```

Composed of exported sub-functions so each is testable alone:

- `clusterPalette(tuples, k=8)` — convert RGB→**CIELAB**, weighted k-means (weight =
  tuple area), fixed seeding (sort tuples by area desc, take the first k spread by ΔE)
  so **the same input always yields the same output**. Determinism is a test requirement,
  not a nicety. Merge clusters closer than ΔE 8. Assign `role` per §2.
- `materialHistogram(tuples)` — area% and part%.
- `shapeMix(tuples)`, `sizeQuantiles(tuples)`, `surfaceStats(tuples)`.
- `wallThickness(slabs)` — histogram `minDim` of *vertical* slabs, bin 0.25, take up to 2
  modes each holding ≥15% of vertical slab area. `confidence: "high"` if the top mode
  holds ≥40%, `"low"` if ≥15%, else `"none"`.
- `floorToFloor(slabs)` — cluster `centerY` of *horizontal* slabs (bin 0.5), keep clusters
  whose summed footprint ≥ 20% of the largest, diff consecutive centers. Same confidence
  ladder. Returns `none` for anything under 2 storeys.
- `openings(namedInstances)` — **v1 scope: named instances only.** Match
  `/door|window|frame|opening/i` and record bbox W×H. Confidence is `"low"` unless ≥5
  consistent samples. Real gap-detection (finding holes in wall geometry) is deliberately
  out of scope — it's a much bigger problem and the named-instance version covers most
  hand-built maps. Say this in the code comment so nobody assumes it's finished.
- `density(partCount, bbox)` — parts per 100 studs³. **The single most useful number in
  the profile**: it's the best available proxy for "how detailed is this," and it's what
  agents undershoot most reliably.

### A.3 — Tool: `rbx_style(mode:'extract')`

```
target?: string     omit = whole workspace
name: string        pack slug
save?: boolean      default true → §B
```

Returns the profile as JSON text plus a short human summary line. On `save:true` it writes
the pack and returns the path.

---

## B. Persist

### B.1 — `src/styles.ts` (new — store I/O, mirrors `config.ts`)

```ts
export const STYLES_DIR = process.env.BUILDKIT_STYLES_DIR
  ?? path.join(os.homedir(), ".buildkit", "styles");

savePack(name, {profile?, brief?}): Promise<string>
loadPack(name): Promise<Pack>          // tolerates missing profile.json
listPacks(): Promise<PackSummary[]>    // name, created, hasProfile, shotCount
addShots(name, files: {path,label,kind}[]): Promise<manifest>
saveShot(name, base64, label, kind): Promise<string>
```

Slugify names (`[a-z0-9-]`), reject traversal, `mkdir -p`. No secrets here, so no `chmod`
dance — unlike `config.ts`.

### B.2 — Capture to disk

`captureWindow()` currently unlinks its temp PNG ([capture.ts:27](../src/capture.ts)). Add
an optional `keepAt?: string`: when set, copy the PNG there before unlinking and return
`{base64, path}`. Do not change the existing signature's behavior — `rbx_capture`,
`rbx_orbit`, and `rbx_watch` all depend on it.

### B.3 — `mode:'extract'` shot sweep

After a successful scan, when `shots !== false`, run a bracketed capture sequence — same
save/restore-camera discipline as `rbx_capture` ([index.ts:84-127](../src/index.ts)), with
the teardown in a `finally`:

1. `iso` exterior, `zoom 1.2`
2. two more orbit azimuths (120°, 240°) at elevation 20
3. `top` (whole-map plan)
4. if `interiorAt: [x,y,z]` was passed, one eye-level interior at y+5

Each goes through `captureWindow(..., saved.viewport)` → cropped, chrome-free → `saveShot`.
Return every shot to the agent as image content in the same response, because the agent
must **look at them to write the brief** (§5). This is the one call where returning 4-5
images at once is justified.

### B.4 — `mode:'shots'` — import user screenshots

```
name: string
files: [{ path: string, label: string, kind?: string }]
```

Copies PNG/JPG from anywhere on disk into the pack, appends to the manifest, marks
`source:"import"`. Creates the pack if absent — this is how a shots-only pack is born.
Validate that the file is actually an image (magic bytes, not extension).

### B.5 — `mode:'list'` / `mode:'load'`

`list` → one line per pack. `load` → **profile JSON as text + every shot as image content +
brief.md as text, in one response.** That combined payload is the whole point of the
feature: it's what makes a style survive a session boundary. Cap at 8 images; if the pack
has more, prefer `kind:"exterior"` then `"interior"` then the rest, and say what was
omitted.

`mode:'use'` sets the server-side session default (see C.2) without dumping the payload.

---

## C. Apply

### C.1 — Environment (exact, high value, easy)

`rbx_style(mode:'apply', name, what:['env'])` → new `handlers.style_apply_env(args)`.

Take `profile.environment` verbatim: set `Lighting.Technology` and each scalar property;
find-or-create `Atmosphere`, `Sky`, and each effect class under `Lighting` and set their
properties. Wrap the whole thing in the existing `recorded("BuildKit style apply", ...)`
helper so it's **one undo step**, matching every other mutating handler.

Guard each property with `pcall` — a profile from a newer Studio may name a property this
client doesn't have. Skipped properties get reported back, never silently dropped.

This alone gets most of the perceived "vibe" transfer. Build it first and demo it before
touching C.2.

### C.2 — Build defaults (`what:['defaults']`)

Server-side only, no plugin change. Hold the active profile in a module-level variable
(set by `mode:'use'` or `mode:'apply'`). Add `style?: string` to `rbx_build` and
`rbx_batch` (`"active"` or a pack name).

When a style is active, fill **only omitted** fields before the spec goes over the bridge:

- `color` → the dominant palette entry, or the accent if the spec sets `accent: true`
- `material` → the highest-area material compatible with that kind (keep a small
  kind→material-class map so a `bed` doesn't get `Concrete` because the map is concrete —
  fall back to the existing hardcoded default when nothing fits)
- `room`/`slab` wall thickness ← `wallThickness.modes[0]` (only if confidence `high`)
- `room` height ← `floorToFloor.values[0]` (only if confidence `high`)

**Explicit user values always win.** The style fills blanks; it never overrides. Every
substitution is listed in the tool's response so the agent can see what the style did.

### C.3 — Out of scope for v1

Terrain repainting, and auto-inserting the reference's mesh/texture assets. The profile
*records* asset IDs (§2 `assets`) so the agent can `rbx_insert` them by hand, which is the
90% case. Automating it is a separate piece of work.

---

## D. Check

`rbx_style(mode:'check', name, target?)` — scan `target` with the *same* `style_scan`
handler, build a profile, diff against the pack's. All logic in `src/style.ts`:

```ts
export function checkProfile(candidate: Profile, reference: Profile): Finding[]
```

Findings, each `{severity, code, message, evidence}`:

| Code | Fires when |
|------|-----------|
| `off-palette` | Area% whose nearest palette ΔE > `tolerance.paletteDeltaE`. Report the worst offenders **with instance paths** — a finding you can't act on is noise. |
| `foreign-material` | Material ≥1% area in candidate, absent (or <0.5%) in reference |
| `missing-material` | Reference material ≥10% area, absent in candidate |
| `under-detailed` | `density` < reference × `densityLowRatio` — **the most common real defect** |
| `over-detailed` | `density` > reference × `densityHighRatio` (part-budget risk) |
| `no-curves` | Reference non-Block ≥15%, candidate <5% — the "everything is boxes" tell |
| `wall-thickness` | Candidate wall mode differs >0.5 studs (skipped unless both `high`) |
| `env-drift` | Live `Lighting` differs from `profile.environment` beyond epsilon |

For `off-palette`, the plugin needs to return worst-offender paths — extend `style_scan`
with `collectPaths?: boolean` that records up to 20 instance paths per tuple. Keep it off
by default so extraction stays cheap.

Return a headline (`"7 findings, 2 high"`) then the list, ordered by severity. Do **not**
return a single 0-100 "style score" — it invites optimizing the number instead of the map.

Skip every check whose backing field is `confidence: "low" | "none"` and say so in the
output, so a forest scene doesn't get lectured about wall thickness.

---

## 5. The brief — where screenshots actually pay off

Numbers can't encode composition, silhouette, wear, or layout logic. Shots can, but only
while something is looking at them. So extraction ends with an authoring step, and it is
**not optional** — a pack whose `brief.md` is empty will drift.

After `mode:'extract'` returns its shots, the agent writes `brief.md` and saves it via
`mode:'save_brief'`. Prompt it for, at most a paragraph each:

1. **Silhouette & massing** — what shapes dominate; how buildings meet the sky
2. **Surface story** — clean/worn/wet/dusty; where grime collects
3. **Repetition & rhythm** — the module that repeats; how often it varies
4. **Density gradient** — what's lavished with detail, what's left plain
5. **Light & time** — where light comes from, what it does to the palette
6. **Three things that would instantly read as wrong** in this world

That last item is the highest-value line in the entire pack. "A clean white surface", "a
right angle in the rockwork", "a sans-serif sign" — those are what a `check` pass can never
catch and what a human notices in two seconds.

`mode:'load'` returns the brief alongside the shots, so a later session gets the judgment
back, not just the pixels.

---

## 6. Skill + docs

**`skills/roblox-building/SKILL.md`** — new section `## Building from a style reference`,
placed right after *Core workflow: see-as-you-build* (its step 1 already says "Study the
reference first" at line 77 — this section is the durable version of that). Content:

- The workflow: `extract` → write brief → `use` → build → `check` → fix → `check`
- **`check` after every stage**, not once at the end. Drift compounds; a stage built on a
  drifted stage can't be fixed by recoloring.
- The honest limit: the profile governs palette/material/proportion/density/atmosphere.
  Composition and layout come from the shots and the brief, and the agent must
  **re-open the shots** (`mode:'load'`) when starting a new area — not work from memory of
  a description it read an hour ago.
- The shots-only pack path, for reference maps that can't be opened in Studio.

Add the `rbx_style` row to the tool table in the same file, and to the README tool tables.

---

## 7. Build order

Each phase ends in something demonstrable. Don't reorder — B.2 and C.1 are what make the
feature *feel* real, and both are cheap once A lands.

| Phase | Work | Demo |
|-------|------|------|
| 1 | §2 schema + `src/style.ts` pure functions + vitest against a hand-written fixture | Tests green, no Studio needed |
| 2 | `handlers.style_scan` + `rbx_style(extract)` (no save) | Profile of a real map printed |
| 3 | B.1 store, B.2 capture-to-disk, B.3 sweep, B.5 load/list | Pack survives a session restart |
| 4 | C.1 env apply | New place instantly *looks* like the reference |
| 5 | B.4 shots import, §5 brief + `save_brief` | Shots-only pack works end to end |
| 6 | C.2 build defaults | `rbx_build` emits on-palette geometry |
| 7 | D check + `collectPaths` | Drift report with actionable paths |
| 8 | §6 skill + README | — |

## 8. Testing

`tests/style.test.ts` — the whole numeric layer, driven by a checked-in
`tests/fixtures/scan-noir.json` (a real `style_scan` payload, captured once and trimmed):

- `clusterPalette` is **deterministic** across 100 runs on shuffled input — this is the
  test that matters most; non-deterministic clustering makes `check` produce different
  findings on identical input
- area-weighting actually dominates count-weighting (one big grey wall vs 300 red greebles
  → grey is `dominant`)
- confidence ladders: a 3-storey office yields `high` wall thickness; a scattered rock
  field yields `none`
- `checkProfile` fires each code on a purpose-built candidate, and **fires nothing** when
  candidate == reference (no false positives on a perfect match)
- schema version mismatch throws

`tests/styles.test.ts` — store I/O against a temp `BUILDKIT_STYLES_DIR`: round-trip,
shots-only pack loads with `profile: null`, slug traversal (`../../etc`) rejected.

The Luau handler stays untested, which is exactly why decision 0.1 keeps it dumb.

## 9. Known limits — state these in the tool descriptions

- Requires a map you can **open in Studio**. Someone else's published place is unreachable;
  use a shots-only pack (B.4).
- Extraction needs **Studio foregrounded** for the shot sweep (0.5). The scan itself
  doesn't; `shots:false` works headless.
- `openings` is named-instance-only in v1 (A.2).
- Heuristics assume rectilinear architecture. On organic maps they report `confidence:
  "none"` and `check` skips them — by design, not by failure.
- A profile cannot capture composition. That's the brief's job, and the brief is only as
  good as the model that wrote it.
