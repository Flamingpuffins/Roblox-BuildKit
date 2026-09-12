---
name: buildkit-testing
description: Verify BuildKit work with static input QA, bounded Studio keyboard/mouse playtests, test-session telemetry, and release evidence. Use for QA and performance diagnosis, not automatic publishing.
---

# BuildKit testing and evidence

Discover the needed tools with `rbx_list_tools` and `rbx_enable_tools`. Choose the
check that can actually observe the claim; no single green tool result proves a
feature complete. Record the place, exact payload, scenario, and tested device.

Use the shared [verification contract](../buildkit-mirror/references/verification.md)
for Stage construction, committed spatial geometry, native appearance, and runtime
claims. If that companion is not installed, call
`rbx_guidance({path:"skills/buildkit-mirror/references/verification.md"})`.
Choose checks using the existing task authorization; geometry-only work does not
require an incidental Play session, and an authorized runtime fix needs no second
request to run its relevant checks.

For non-queryable boxes, connected assemblies across nested groups, or required
attachment endpoints, read [native contact QA](references/native-contact-qa.md).
It separates geometric contact from native query eligibility and unsupported surfaces.

| Claim | Evidence |
|---|---|
| Stage shape/layout | `rbx_stage_inspect`, `rbx_stage_qa`, `rbx_stage_render` |
| Committed geometry | Fresh Mirror images plus current native readback, scoped `rbx_qa` and `rbx_stage_verify`; check coverage |
| UI layout/preview flow | `rbx_ui` render/interact plus real browser input |
| Static input readiness | `rbx_input_qa` and its unresolved/skipped checks |
| Runtime behavior | Selected Studio test session, assertions, runtime output |
| Sampled performance trend | `rbx_telemetry` with matched scenarios |

## Input QA is static

`rbx_input_qa` takes `document`, optional `compiledOps`, optional
`target:{width,height}`, and `failOnWarnings`. It checks document validity and
resolvable control sizes; compiled control data can support selection checks.
Unknown/auto/flow bounds and missing compiled readback remain unresolved, not passes.
There is no touch injection or gamepad simulation. Do not put invented focus
properties into UiDocument to satisfy a warning; inspect the real compiled UI.
Read the report's `ok`, `issues`, and `skipped` fields: a successful MCP transport
can contain a failed QA report. Static size checks do not detect every overlap.
After pointer input, wait for an acknowledged revision change and assert the
resulting state; connection readiness alone does not prove the click took effect.

Call `rbx_ui` `hudLayout` separately for safe-area estimates. Actual device testing
must check focus entry/order, activate/back, modal containment, scrolling, and touch
reachability. A desktop mouse test does not establish mobile or console support.

## Bounded Studio playtest

`rbx_playtest` requires the configured official Studio MCP and an explicitly chosen
`studioId` with an **already running** test session. A BuildKit place filter is not
that ID. Resolve both surfaces; do not start another bridge or alter security
settings merely because the test cannot connect.

Provide 1–128 ordered `steps`, each with `id`, optional label, `keyboard`/`mouse`
action arrays, and/or `assertLuau:{code,datamodel_type:"Client"|"Server"}`. Use real
Luau `assert(...)` failures, not `return false`, which need not fail execution.
The MCP JSON route cannot carry JavaScript assertion callbacks.

Keyboard verbs: keyDown/keyUp/keyPress/textInput/wait; key actions use `key_code`.
Mouse verbs: moveTo/mouseButtonDown/mouseButtonUp/mouseButtonClick/scrollUp/scrollDown/
wait; buttons use `mouse_button:"left"|"right"`. Read the connected official schema
for coordinates, text, and timing fields rather than guessing them. Keyboard actions
precede mouse actions within a step: split steps to interleave them deliberately.

Use scoped readback assertions on the intended client or server and bounded waits.
Keep test input away from purchase prompts and persistent production mutations
unless explicitly in scope. Held inputs are released on failure/cancellation, but
timeouts can leave uncertain outcomes. Read back before retrying; report
`uncertainInput`/cleanup failures. Tests do not implicitly stop the running session.

## Analytics and telemetry

`rbx_telemetry` has `status`, `configure`, `list`, and `read` (with `sessionId`).
Inspect current configuration before changing persisted test logging. `configure`
accepts enabled, intervalSeconds (0.1–60), and maxSamples (1–100000). Restore the
prior settings when temporary collection is finished, within the authorized scope.

The Analytics page reads local test-session samples and custom events. These are
sampled Stats, **not raw MicroProfiler traces**, production funnels, revenue truth,
or proof of a causal bottleneck. Compare the same scenario, duration, graphics,
player count, and device; measure memory after repeated creation/cleanup. Sampling
can miss spikes. Use actual profiler tools when attribution needs finer evidence.

The timeline displays available frame, memory and network send/receive samples,
memory categories, explicitly instrumented timing regions, and nearby events.
Per-script heap memory is not collected. Temporal proximity is correlation, not
causal script attribution. Copy sample evidence for investigation. Session checkboxes
support confirmed bulk deletion in the browser; the MCP telemetry actions do not delete.

Use collector field names when testing Analytics: `FrameTime` is seconds and
`totalMemoryMb` feeds the memory card. Other numeric stat keys may be accepted but
not displayed there. Label generated fixtures in their session IDs and keep them
in an isolated store; never mix them with real Studio measurements or report them
as evidence of engine performance.

## Completion and release checks

Test normal completion, denial, repeat/rapid input, cancellation, and relevant
leave/rejoin/respawn paths. For multiplayer ownership or remotes, use enough clients
to exercise the boundary. Preserve data/store isolation; a test place name alone
does not make shared DataStores or webhooks safe.

Report checks as passed, failed, unverified, or not applicable with evidence. Keep
successful edits separate from observed runtime behavior. Data loss, duplicate
purchase grants, and authority failures block a readiness claim. State asset or
platform permission gaps explicitly. A release report does not authorize publishing,
uploading, deleting data, or replacing live content.
