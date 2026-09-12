---
name: roblox-extreme-quality
description: Reference-driven Roblox building for hero assets or explicit high-quality work. Convert references to a checkable spec, build, verify the requested artifact, and iterate within the user's scope and budget.
---

# Extreme Quality

A method, not a feature. Slower and more expensive than a normal build, and it produces
noticeably better objects — but only if the loop is run properly. Run it badly and it costs
several times as much for the same result.

## The one rule

**Look at references ONCE. Convert them to a written spec. Then iterate against the spec,
never against the images.**

```
references ──(once)──► SPEC (countable, checkable)
                          │
              build ──► verify vs SPEC ──► revise ──► repeat
```

### Why — this is not an optimisation, it's the thing that makes it work

Holistic visual judgement ("does this look right?") is the least reliable thing a model
does. Real failure from this codebase: a tree was rendered, inspected, and called good while
its branches were geometrically wrong the entire time — the error was obvious in the numbers
and invisible to the eye-check. An iteration loop built on vibes confidently converges on
the wrong object.

Checkable criteria don't have that failure mode. *"Trunk is ~1/3 of total height"* and
*"5–7 primary limbs"* are either true or false, and `rbx_map` answers both without a render.

A compact spec also reduces repeated image inspection. Actual image token use and
context retention depend on the model and client; do not promise a fixed token saving.

## Before starting: establish scope

Use the quality goal, authorization and budget already established by the task. State
the expected iteration count (default cap 4); clarify only a material scope or cost
ambiguity. Do not require a second confirmation when the user requested this workflow.

---

## Phase 1 — References

Get 2–4 references. In order of preference: user-provided > web search > generated.

Look at each **once**. Do not re-open them later in the loop — everything needed must be in
the spec by the end of this phase. If you find yourself wanting to re-check an image, that
means the spec is missing a criterion: add the criterion instead.

**References are for study, not shipping.** Don't reproduce a specific copyrighted design;
extract what makes the *class* of object read correctly.

## Phase 2 — The spec (load-bearing; do this properly)

Write to `specs/<object>-spec.md`. Every line must be checkable by counting, measuring, or
looking at a silhouette. If a line can't be checked, it isn't a criterion — cut it.

```markdown
# <object> — build spec

## Style target
<e.g. "Roblox-readable oak: chunky, reads as an oak at 20 studs. NOT photoreal.">

## Proportions        (ratios, never absolute studs — they must survive rescaling)
- trunk height ≈ 0.35 × total height
- canopy width ≈ 1.2 × canopy height
- trunk base diameter ≈ 2.5 × top diameter (visible taper)

## Part inventory     (countable via rbx_map)
- 1 trunk, 5–7 stacked segments, tapering
- 5–7 primary limbs, attached above 40% height
- 6+ root flares at the base

## Silhouette landmarks   (must be visible in a FLAT/isolated render)
- root flare bulges wider than the trunk
- canopy overhangs the trunk on every side
- gaps between canopy clusters — not one solid blob

## Colour roles
- bark: mid-brown, darker in crevices
- foliage: 3+ distinct greens, lighter toward the top

## Anti-features      (the known ways this object goes wrong)
- "lollipop": one sphere on a stick
- uniform canopy: a single flat green
- branches radiating at one height like a wheel
```

**Anti-features matter as much as features.** They are the failure modes for this object
class, and they're easier to detect than judging quality in the abstract.

## Phase 3 — Build

Build normally (see `roblox-building` — generator file → stage → port). Nothing special
here; the method is in what surrounds it.

Preserve the best candidate using source history or Stage/library snapshots. Use a
native checkpoint for authorized live changes where recovery matters. File-only or
Stage work does not require an incidental Studio mutation.

## Phase 4 — Verify against the spec

Follow the [verification contract](../buildkit-mirror/references/verification.md), or
read `skills/buildkit-mirror/references/verification.md` through `rbx_guidance` when
the companion is absent. Use Stage evidence during construction, then fresh Mirror
images plus native readback for existing/committed spatial geometry. Native appearance
and runtime checks apply when those outcomes are part of the brief.

| Check | How | Catches |
|---|---|---|
| Part inventory | `rbx_map` counts | missing/extra structure |
| Proportions | `rbx_map` bounds arithmetic | wrong ratios — the most common real defect |
| Silhouette | Focused Stage or Mirror render | lollipop, blob, bad massing |
| All sides | Relevant Stage or Mirror camera angles | missing backs, supports, or joins |
| Anti-features | the silhouette render | the known failure modes |
| Structural QA | `rbx_qa` (region-scoped) | real overlaps, z-fights, floating parts, unjoined assemblies |

Check the actual snapshot/QA coverage and tolerances. Query flags, truncation, unsupported
surfaces and an unparented candidate can make a query inconclusive. Empty results or
overlapping bounding boxes do not certify physical contact. Narrow the exact target or
region and use current measurements; historical tool bug notes are not live evidence.

Write the result as a **pass/fail line per criterion**, not prose:

```
PASS trunk ≈ 0.35H (measured 0.33)
FAIL 5-7 primary limbs (found 3)
PASS root flare visible
FAIL canopy has gaps (reads as one blob)
```

**Never soften a FAIL.** The whole method depends on the check being honest — a generous
self-assessment here is worse than not running the loop at all.

## Phase 5 — Iterate

Fix **only the FAIL lines.** Do not "improve" passing criteria; that's how iterations churn
without converging.

After each pass, re-verify and compare scores:
- **Improved** → checkpoint again, continue
- **Worse** → restore the checkpoint, try a different fix (not the same fix harder)
- **Unchanged** → see termination

## Termination — stop rules, all mandatory

Stop when **any** of these is true, and report the final scorecard:

1. All criteria pass.
2. **Iteration cap reached** (default 4). Say what still fails.
3. **No criterion flipped for two consecutive passes.** Two passes with no change means the approach can't
   fix it — stop and say what's blocking, rather than burning the budget.
4. Score got worse twice in a row — restore the best checkpoint and stop.

A loop without stop rules is the main way this mode wastes money.

## Cost discipline

- References: **once**, then never again. Work from the spec.
- Prefer bounded measurements for structural checks; use renders for appearance and silhouette. Response size depends on query scope and image resolution.
- Render small for checks; full resolution only for the final look.
- One silhouette + one 4-angle sheet per iteration. Not more.

## Style target vs accuracy target

A photo reference copied faithfully often looks **wrong** in Roblox. The engine has its own
visual language: chunky proportions, silhouettes that read at distance, a limited material
vocabulary, no fine surface detail.

So the spec always carries a style line. "Realistic oak" and "Roblox oak that reads as an
oak" are different builds, and the second is almost always what's wanted.

## When NOT to use this

- Blocking-out, greyboxing, layout tests — quality isn't the constraint yet
- Background/filler props seen at distance
- Anything the user wants quickly
- Briefs with no agreed visual target yet: establish the target first. Fantasy and
  stylised objects can still use checkable proportions, silhouettes and reference criteria.

## See also

- `roblox-building` — the actual build loop, QA rules, proportion standards
- Silhouette-first judging and raw-pixel verification are general lessons; they apply here
  and are why Phase 4 leads with the isolated render rather than a lit one.
