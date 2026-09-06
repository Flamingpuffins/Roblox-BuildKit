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
