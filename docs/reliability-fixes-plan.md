# Reliability review: audit and fix plan

Audit of the external review of `style-packs` @ c108d35. Every finding was re-checked
against the source. Baseline confirmed: 149 tests pass, 12 files.

## Audit verdict

| # | Finding | Verdict | Note |
|---|---------|---------|------|
| 1 | Timed-out commands still execute | **Confirmed** | Fix as proposed is only half the story — see below |
| 2 | Failed regen erases a model | **Confirmed** | Proposed fix ("rethrow") introduces a stuck `_regenBusy` flag |
| 3 | Style scan sampling is biased | **Confirmed** | `partsOf()` already exists; the fix is smaller than implied |
| 4 | Env transfer/check is not verbatim | **Confirmed** | The `c === undefined` skip is deliberate; needs a distinction, not deletion |
| 5 | Operation style overrides bypass validation | **Confirmed** | Exactly as described |
| 6 | GUI theme tokens untyped | **Confirmed, understated** | It is a hard Luau crash, not just weak typing; a test asserts the broken behavior |
| 7 | Map stages uncoordinated across clients | **Confirmed** | Real TOCTOU, but partly mitigated already; cheap fix available via bridge ownership |

No finding was wrong. No finding was fabricated. Line references are all accurate.

### Corrections to the review

**Finding 2 — the suggested fix breaks regen.** `recorded()` (`plugin/BuildKitPlugin.luau:138`)
re-raises on failure. `regenBuildKit` sets `_regenBusy[model] = true` *before* the call and
clears it *after* (`:2527`, `:2533`). Removing the inner `pcall` so the error propagates
means the clear line never runs, and that model can never be regenerated again for the
session. Any fix must clear the flag on the failure path.

**Finding 1 — dequeueing is necessary but not sufficient.** Removing the command from
`queue` on timeout closes the window only for commands *still queued*. A command already
handed to a poller (`bridge.ts:212-214`) is in flight in Studio and the bridge cannot
recall it. Full coverage needs a deadline stamped on the `Cmd` that the plugin checks
before executing.

**Finding 4 — the `c === undefined` skip is intentional.** The comment at `style.ts:1138`
says so, and it exists because `style_scan` property reads are `pcall`-guarded and can
legitimately fail (`plugin/BuildKitPlugin.luau:4652`, `envWarnings`). The fix is not to
delete the skip but to separate "the candidate scan could not read this" (skip, and
surface it) from "the candidate genuinely lacks this block" (drift). The scan already
returns `warnings` for exactly this purpose.

**Finding 6 — worse than stated.** `mergeTheme` lets a scalar replace a whole token group,
and `gmerge` (`plugin/BuildKitPlugin.luau:2557-2575`) preserves that: with `effects: 0`,
`out.effects = 0`, and `theme.effects.gradient` (`:2784`) throws *attempt to index number*.
`tests/gui.test.ts:100-103` asserts this behavior is correct ("lets a non-object token
value replace the whole group"), so the test must be inverted as part of the fix.

**Finding 7 — a cheaper fix than a filesystem lock exists.** The bridge already elects a
single owner by port binding (`bridge.ts:70-82`). That owner is a natural lease authority;
`/submit` clients can acquire through it over HTTP. This is stronger than a lockfile
(no stale-lock reaping) and reuses existing self-promotion. A lockfile is only needed as a
fallback for the window where an owner dies holding leases.

---

## Fix plan

Ordered by risk reduction per unit of change. Items 1-3 are the ones that can silently
corrupt user data; do those first.

### 1. Cancel stale commands (`src/bridge.ts`, `plugin/BuildKitPlugin.luau`)

Bridge side:
- Add `deadline: number` to `Cmd`, set to `Date.now() + timeoutMs` in `sendLocal`.
- In the timeout handler (`:200-208`), splice the command out of `this.queue` by id before
  rejecting. Report which happened in the error message ("never dispatched" vs "dispatched,
  may still be running") so the caller knows whether Studio state is uncertain.
- In `takeFor` (`:303-308`), drop commands whose `deadline` has passed rather than serving
  them, covering the race where a poller arrives between expiry and the timer firing.

Plugin side:
- In the poll loop, skip execution when `cmd.deadline` is in the past (compare against
  `os.time() * 1000` plus a generous clock-skew allowance — both processes are local, so a
  few seconds is enough), and POST a `stale` result so the bridge does not wait.

Tests (`tests/bridge.test.ts`): a command that times out is absent from a later poll; a
command dispatched before expiry still resolves; the timeout error distinguishes the two
cases.

### 2. Transactional parametric regeneration (`plugin/BuildKitPlugin.luau:2503-2534`)

Build into a scratch model and swap only on success. `_regenTarget` (`:379-383`) already
redirects `getOrMakeModel`, so this is a small change:

```
local scratch = Instance.new("Model")
_regenTarget = scratch
local ok, err = pcall(fn, spec)
_regenTarget = nil
```

On `ok`: inside `recorded(...)`, destroy the old children, reparent `scratch`'s children
into `model`, restore `PrimaryPart`, destroy `scratch`. On failure: destroy `scratch`,
leave `model` untouched, and surface the error (warn + `error(err)` after the busy flag is
cleared) so the caller sees the failure instead of an empty model.

Wrap the whole body so `_regenBusy[model] = false` runs on every path — `pcall` the inner
work and re-raise after clearing, or use a small `finally`-style helper.

Note the ordering change: destruction must now happen *after* the builder succeeds, which
also means `recorded` no longer wraps a window where the model is empty.

### 3. Part-accurate style sampling (`plugin/BuildKitPlugin.luau:4548-4816`)

- Replace descendant-strided iteration with `partsOf(root)` (`:239`), then stride over
  that list. `scannedParts * stride` becomes an unbiased estimate of a known population,
  and `partCount` can be reported exactly as `#allParts` (the list is cheap; only the
  per-part *analysis* needs the stride).
- Return `partCount = #allParts` and keep `scannedParts` for the sampled subset. This alone
  removes the "biased or empty profile" failure.
- Compute each part's world AABB from its `CFrame`, not `Position ± Size/2`: project the
  half-extents onto world axes (`|R| * halfSize`) so rotated geometry contributes correct
  bounds.
- `maybeSlab` (`:4569`): decide `isVertical` from the part's orientation — which local axis
  the thin dimension points along after rotation — rather than assuming the thin axis is Y
  in world space. Same for `footprintArea`, which should use the two non-thin dimensions.

Tests: the plugin layer has no harness, so add coverage on the TS side
(`tests/style.test.ts`) for the profile built from a scan payload with `sampled: true` —
that `partCount` is exact and that a rotated-slab payload classifies as expected. Add a
`plugin-contract.test.ts` assertion that `style_scan` calls `partsOf`.

### 4. Honest environment semantics (`plugin/BuildKitPlugin.luau:5017`, `src/style.ts:1115`)

Two coordinated changes:

- **Apply**: implement replacement. After applying `env.effects`, destroy any
  `ColorCorrectionEffect`/`BloomEffect`/`BlurEffect`/`SunRaysEffect`/`DepthOfFieldEffect`
  under `Lighting` whose class is absent from the profile; likewise remove `Atmosphere`/
  `Sky` when the profile has none. Report removals in the returned `skipped`/new `removed`
  list so the operation stays auditable. Gate on an explicit `mode` argument
  (`"replace"` default, `"merge"` opt-in) rather than silently changing behavior for
  existing callers.
- **Check**: in `envDrifts`, compare arrays of objects element-wise by `class`, and treat a
  missing candidate key as drift *unless* the candidate scan reported a read warning for it.
  Thread the candidate's `warnings` into `checkProfile` and list suppressed comparisons in
  the report's `skipped` array so a clean check can never mean "we did not look".

If replacement semantics are rejected as too aggressive, the fallback is to rename the
operation and its description to "environment merge" and drop the word *verbatim* from
`plugin/BuildKitPlugin.luau:4999` and the tool description — but do not leave both the
current behavior and the current wording.

Tests (`tests/style.test.ts`): candidate missing an effect the reference has → drift;
candidate missing a property the scan warned about → skipped, not drift; effect arrays with
differing tint compare per-class.

### 5. Validate operation-level style overrides (`src/index.ts:1562`, `src/map-plan.ts:282`)

- In `validatePersistedPlan`, collect the union of plan-level and every operation-level
  `styleSheets` name, load each, and record which resolve to a profile-bearing pack. Feed
  that into `availableStyles` so `unknown-style-sheet` fires for overrides too, and add a
  distinct `shots-only-style-sheet` code (the current error only surfaces at execution, from
  `styleFromRefs`).
- Validate each build operation's spec against *its own* effective blend, not the plan
  default: resolve `operation.styleSheets ?? plan.styleSheets` per operation and pass the
  matching style into `validateBuildSpec`. This requires `validateBuildSpec` to take the
  operation as context, or `validateMapPlan` to accept a per-operation style resolver.
- Because blending is deterministic, cache resolved blends by sorted ref-name+weight key so
  a 40-operation plan does not re-blend 40 times.

Tests (`tests/map-plan.test.ts`, `tests/index.test.ts`): a plan whose operation override
names a missing sheet fails `check`; one whose override is shots-only fails `check`; one
whose override cannot fill a required size fails `check` rather than `start`.

### 6. Type the GUI theme (`src/gui.ts`, `src/index.ts:585`)

- Define a real Zod schema: `palette` as a record of RGB triples (`z.tuple` of three
  `z.number().int().min(0).max(255)`), `font` as known keys with string names and positive
  sizes, `shape` as non-negative numbers, `effects` as `gradient`/`gradientRotation` numbers
  in range plus `shadow` boolean. Use `.partial()`/`.catchall` so partial custom themes stay
  legal — that property is the point of the current passthrough.
- Replace `z.object({}).passthrough()` at `src/index.ts:585` with that schema.
- Make `mergeTheme` reject a scalar where the base has a group instead of substituting it.
- Invert `tests/gui.test.ts:100-103`: `{ effects: 0 }` must now be rejected at the schema
  boundary. Keep the existing "does not mutate the shared preset objects" test as-is.

This closes the crash without touching the plugin, but a defensive `type(theme.effects) ==
"table"` guard in `gmerge` is worth adding as belt-and-braces since the plugin also accepts
commands from a shared bridge.

### 7. Stage leases for multi-agent execution (`src/bridge.ts`, `src/index.ts`)

Lowest priority: the existing `plan_scan` pre-check (`src/index.ts:1678-1689`) already
refuses to duplicate a stage it can see in Studio, so the current failure mode is detected
duplication rather than silent corruption.

- Add owner-side lease state to `Bridge`: `acquireLease(key, ttlMs)` / `releaseLease(key)`,
  exposed over HTTP as `POST /lease` and `POST /unlease` (token-guarded like `/submit`), and
  routed through `submitRemote`-style forwarding in client mode.
- Key on `plan:<name>` and hold across the read-validate-build-write sequence in
  `rbx_map start` and `verify`. Release in a `finally`.
- TTL-expire leases (60s, refreshed for long builds) so a client crash cannot wedge a plan.
- On owner death the lease table dies with it; document that as accepted (the surviving
  client self-promotes and re-scans, and `plan_scan` still catches duplicates).

Tests (`tests/bridge.test.ts`): a second acquire of a held key fails; an expired lease is
re-acquirable; release makes it immediately available.

---

## Cross-cutting: plugin test coverage

The review is right that the 6,097-line `--!nocheck` plugin is the coverage hole, and items
1-4 all land in it. Rather than a speculative rewrite, do the minimum that makes these fixes
verifiable:

- Extend `tests/plugin-contract.test.ts` beyond source-string matching for the specific
  invariants above (regen builds into a scratch target before destroying; `style_scan` uses
  `partsOf`; `style_apply_env` has a removal path). Still string-based, but pinned to the
  properties that just got fixed.
- Once items 1-6 land, remove `|| true` from the Selene job and fix or `#selene: allow`
  the remaining backlog so lint failures block merges. Do this last — it will otherwise
  churn against every plugin edit above.
- Leave `--!nocheck` alone for now; converting 6k lines to strict Luau is its own project
  and is not what makes these bugs shippable.

## Suggested sequencing

1. Items 2 and 3 (single-file, plugin-only, highest data-loss risk) — one commit each.
2. Item 1 (bridge + plugin, needs both sides in one commit).
3. Item 6 (TS-only, includes a test inversion — call it out in the commit message).
4. Items 4 and 5 (behavioral, touch tool contracts — worth a README/tool-description pass).
5. Item 7, then the Selene gate.

Every plugin edit requires `npm run build` to regenerate `plugin/BuildKitPlugin.rbxmx`;
CI diffs the tracked artifact against its source and fails if it drifts.
