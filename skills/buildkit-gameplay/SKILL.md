---
name: buildkit-gameplay
description: Inspect and safely edit Roblox gameplay through BuildKit script tools, wire server-owned behavior, generate player-data/purchase scaffolds, and run schema-based economy simulations.
---

# BuildKit gameplay coding

Discover `rbx_script_search`, `rbx_system_inspect`, and exact editing/scaffold tools
through `rbx_list_tools` and `rbx_enable_tools`. Respect the project's existing
Studio-first or files-first workflow and selected place; don't create another sync
owner. Read the actual callers and authoritative state before choosing a fix.

## Inspect and edit the real system

1. `rbx_system_inspect` maps client/server scripts, services, requires, and remote
   references. Dynamic references remain unresolved; the report is not a complete
   call graph or a security audit. Use `rbx_script_search` for ranked literal search
   and `rbx_script` for full source/ranges before editing.
2. For a narrow Studio source change, call `rbx_script_edit_preview` with `path`,
   current `expectedSource`, optional `expectedRevision`, and exact `oldSource` /
   `newSource` snippets. Read the diff. Use the same fields plus `confirm:true` for
   `rbx_script_edit_apply`. Ambiguous matches and stale source require another read
   and preview, not blind retries. A preview does not authorize unrelated edits.
3. For files-first work, edit the canonical local file and use the established sync.
   `rbx_sync` is a one-shot push, not a general project-map interpreter. Read back
   source, class, and require paths. A timeout may have applied: inspect first.
4. `rbx_onboarding_docs` writes fully generated Markdown to an absolute `.md` path
   and refuses handwritten destinations. Generate only when documentation output
   is requested; never replace a maintained handoff with a generated inventory.

## Ownership and lifecycle

Keep server rules/persistence in server-only code, client input/presentation on the
client, and only safe shared definitions in replicated modules. One owner mutates
each currency, inventory, profile, and receipt ledger. Prefer direct module calls
over a new event bus or service framework when one owner needs one operation.

Keep module initialization cheap. Make required startup ordering explicit; don't
spawn dependent startup work concurrently or solve circular requires with globals.
Bound replication waits and handle missing dependencies. Each connection, task,
temporary instance, and player-keyed cache needs a cleanup path on its lifecycle.

Client remotes express intent. Validate payload type/size, finite numbers, ranges,
ownership, current state, permissions, distance where relevant, and duplicate/rate
semantics before mutation. Derive prices, damage, rewards, and destinations from
trusted definitions. Preview state and client-reported success are not authority.
Handle rejection and reconciliation in UI rather than optimistically granting value.

Use `rbx_tag` and `rbx_attr` for scoped behavior discovery/configuration. Tags are
not permissions. Wire existing and newly tagged instances; make attach/cleanup
idempotent, including removal/streaming. For NPC interaction use cheap distance/FOV
checks before LOS/path work, bounded replanning, explicit cancel/stuck behavior,
and server decisions. `rbx_navcheck` checks a route; it does not install an AI brain.

## Data, purchases, and economy

Read [references/scaffolds.md](references/scaffolds.md) before using
`rbx_game_scaffold` or `rbx_economy_simulate`. Generated source is a starting point
for integration, not a production-ready persistence or commerce certification.
Reuse the project's existing data/receipt owner instead of installing a competing one.

After a change, leave one focused runnable regression check for meaningful logic.
Verify the synced code in the correct Studio context, including the failure or
duplicate path that could invalidate the fix. Separate static inspection, source
readback, and actual runtime results in the handoff.
