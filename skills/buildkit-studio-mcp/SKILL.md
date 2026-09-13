---
name: buildkit-studio-mcp
description: Operate or troubleshoot BuildKit MCP and its Roblox Studio bridge, including tool discovery, place targeting, staged edits, publication, and runtime verification.
---

# BuildKit Studio MCP

Use the [verification contract](../buildkit-mirror/references/verification.md) for
spatial, appearance, and runtime claims. If the companion is not installed, call
`rbx_guidance` with `{"path":"skills/buildkit-mirror/references/verification.md"}`.

## Discover before acting

Search `rbx_list_tools` and enable exact results with `rbx_enable_tools`. Read the
current schemas rather than guessing arguments from another bridge. Check
`rbx_status` before Studio operations and resolve the requested place. A BuildKit
place-name filter is not another MCP server's Studio ID. When multiple places
match, resolve ambiguity before mutation. Never bootstrap a second bridge merely
because a specialist tool is initially hidden.

`rbx_list_tools({query:"rbx_stage_commit",schemas:true})` returns authoritative
JSON inputs even when a tool is disabled. Server enablement does not establish
that the client refreshed `tools/list`. Use the always-available `rbx_stage_invoke`
for a listed Stage operation when that refresh is unavailable; it uses the same
schemas, shared owner and commit guards, including native target identity.

## Match the surface to the task

- Stage is a construction preview; Mirror reflects Studio. `rbx_stage_render`
  does not modify Studio, and a Stage edit is not a committed place edit.
- For existing-place layout, pair `rbx_map` data with `rbx_mirror_render` images.
  `rbx_scene_dump` refreshes the browser snapshot but does not return an image.
  Follow the verification contract for scope, coverage, and freshness. Read the
  installed `buildkit-mirror` skill for camera controls, or request
  `skills/buildkit-mirror/SKILL.md` through `rbx_guidance`. Choose native checks
  from the requested outcome and task authorization already established.
- Use `rbx_map` for bounded inspection and `rbx_apply` for scoped existing-object
  changes. Check coverage/truncation before treating returned parts as exhaustive.
- UI Workbench uses `rbx_ui`, separate from Stage state. Read current revisions
  before guarded mutations. Exporting UI is not publishing it.
- Use explicit isolated Stage sessions for parallel workers. A shared viewer
  process can share state; never assume a worker gets an independent default bench.
- Use an available official Studio bridge for operations BuildKit cannot perform,
  including appropriate runtime tests. Discover its schema and select its target
  separately. Distinguish Edit, client, and server execution contexts.

Before a destructive replacement or commit, inspect exact targets and establish
the authorized scope. Keep checkpoints for risky edits, but do not treat undo as
permission or assume every batch is atomic. Read back the hierarchy/properties
after mutation; screenshots alone cannot prove scripts, authority, or collision.

## Other Workbench surfaces

The tool catalog includes page-to-tool guidance. Use it to find the supported model
entry point, not browser globals or an invented generic command relay:

| Page | Model entry point | State boundary |
|---|---|---|
| Avatar | `rbx_avatar_library`, `rbx_avatar_insert` | Saved outfits; insertion is separate |
| Mesh Studio | `rbx_mesh_studio` | Shared revision-checked project; inspect before edits, accept optimization candidates explicitly; Publish is separate from export |
| Forge | Browser/plugin controls | Isolated image scenes; no dedicated MCP authoring tool |
| Director | `rbx_director` | Explicit scenes/saved shots; unsaved page draft stays local |
| VFX | `rbx_vfx` | Shared saved presets; export and insert are distinct |
| Animation | `rbx_animation` | Saved document; reload must not discard unsaved edits |
| Connections / Positioning | `rbx_ui` | One shared revision-guarded HUD document |
| React | `rbx_react_preview` | Shared workspace selection or generated HUD story |
| Analytics | `rbx_telemetry` | Local test-session samples, not production analytics |

Script search/edit preview/apply and system inspection operate the selected place's
editor source. Data/purchase scaffolds generate source for review; they do not wire
or execute it. Static input QA does not inject input. `rbx_playtest` uses a separately
selected official Studio ID and already running session. Resolve that target rather
than reusing the BuildKit place-name filter.

## Troubleshooting and evidence

Classify failures before retrying:

- `Transport closed` means the host's MCP connection is unavailable, before tool
  argument validation. Reconnect it through the host; `rbx_dev_reload` cannot repair
  a dead transport. Do not repeatedly call it or launch a replacement bridge merely
  to conceal the connection failure.
- An unknown/hidden tool needs fresh discovery and enablement, not guessed arguments.
  An input-validation error needs the current `schemas:true` contract and its action
  constraints. JSON Schema does not express every server-side refinement.
- `artifact-mismatch` means compiled files do not match their build stamp; it does
  not prove they are old. Rebuild/stamp and refresh the authorized process, then verify
  its loaded identity. Do not stamp arbitrary stale files just to make status green.
- A revision conflict needs read/reconcile before retrying. A timeout after a mutation
  needs readback because the operation may already have completed.

If MCP status is unavailable but the known viewer is reachable, its read-only
`/runtime/status` reports viewer-owner identity. The bridge uses `/status`; they
are different endpoints. A healthy viewer does not prove the host MCP reconnected.

On stale/disconnected results, inspect connection and process ownership before
repeating writes. A timeout does not prove that a mutation failed: read back first.
`rbx_status` distinguishes the local MCP process from bridge/viewer owners and
reports build commit/time and loaded plugin revisions. Unknown metadata or a
`matchesBridgeBuild:false` result identifies a component needing investigation;
the current source HEAD alone does not establish which code a running process uses.
Use `rbx_dev_reload` only for an authorized server-code refresh, not as a default
repair for every tool error. Do not kill unrelated listeners or restart Studio
without scope to do so.

Resolve viewer URLs and checkout paths from the active installation. If a client
cannot expose newly enabled tools, report that limitation; use another documented
available route only within the same task scope. Never invent a callable tool.
Label results as previewed, read-back verified, or runtime tested; list missing
checks rather than claiming browser rendering proves Roblox parity.
