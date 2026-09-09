---
name: buildkit-studio-mcp
description: Operate or troubleshoot BuildKit MCP and its Roblox Studio bridge, including tool discovery, place targeting, staged edits, publication, and runtime verification.
---

# BuildKit Studio MCP

## Discover before acting

Search `rbx_list_tools` and enable exact results with `rbx_enable_tools`. Read the
current schemas rather than guessing arguments from another bridge. Check
`rbx_status` before Studio operations and resolve the requested place. A BuildKit
place-name filter is not another MCP server's Studio ID. When multiple places
match, resolve ambiguity before mutation. Never bootstrap a second bridge merely
because a specialist tool is initially hidden.

## Match the surface to the task

- Stage is a construction preview; Mirror reflects Studio. `rbx_stage_render`
  does not modify Studio, and a Stage edit is not a committed place edit.
- For existing-place layout, pair `rbx_map` data with `rbx_mirror_render` images.
  `rbx_scene_dump` refreshes the browser snapshot but does not return an image.
  For map gaps, placement, contacts, and clearances, use only Mirror plus current
  renderer/snapshot data; do not substitute Studio screenshots. Browser appearance
  is not an in-game quality verdict. Native visual/runtime tests require a separate
  user request. Read `buildkit-mirror` for camera controls and coverage limitations.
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

On stale/disconnected results, inspect connection and process ownership before
repeating writes. A timeout does not prove that a mutation failed: read back first.
Use `rbx_dev_reload` only for an authorized server-code refresh, not as a default
repair for every tool error. Do not kill unrelated listeners or restart Studio
without scope to do so.

Resolve viewer URLs and checkout paths from the active installation. If a client
cannot expose newly enabled tools, report that limitation; use another documented
available route only within the same task scope. Never invent a callable tool.
Label results as previewed, read-back verified, or runtime tested; list missing
checks rather than claiming browser rendering proves Roblox parity.
