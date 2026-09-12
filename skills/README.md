# Skills for roblox-buildkit

Skills for any AI agent, packaged to pair with the
**roblox-buildkit** MCP server + Studio plugin in this repo.

## What's here

Start with the portable [`buildkit`](buildkit/SKILL.md) skill when the task spans
features or the right specialist is unclear. It resolves guidance from the active
checkout, installed skill catalog, or MCP connection without machine-specific paths.
Each specialist below lives at `skills/<skill-name>/SKILL.md` relative to this
checkout; pass that same path to `rbx_guidance` when accessing it through MCP.

The existing `roblox-building` and `roblox-gui` folders cover BuildKit building
and UI workflows. Additional focused skills:

| Skill | Use for |
|-------|---------|
| `buildkit-ui-design` | UI hierarchy, responsive layout, interaction states, and Workbench visual review |
| `buildkit-studio-mcp` | Live tool discovery, place targeting, Stage/Studio boundaries, and verification |
| `buildkit-mirror` | Existing-place spatial inspection, fresh Mirror images, hierarchy, coverage, and fidelity limits |
| `buildkit-tooling` | Portable checkout setup, source-of-truth and script-sync workflows, React-Lua integration |
| `buildkit-character-animation` | Avatar outfits, R6/R15 joint animation documents, export and scoped rig/sequence insertion |
| `buildkit-director` | Cast, poses, props, lighting, composition, saved thumbnail/portrait captures |
| `buildkit-vfx` | ParticleEmitter/Beam/Trail curves, reusable presets, export and runtime integration |
| `buildkit-react` | Workspace stories, generated HUD stories, linked React library items, preview limitations |
| `buildkit-testing` | Static input QA, bounded official-Studio playtests, Analytics telemetry, release evidence |
| `buildkit-gameplay` | Script inspection and guarded edits, authority/lifecycle, data/purchase scaffolds and economy probes |

The [package manifest](manifest.json) declares required companion skills. Install through
the setup command below so those companions and all references travel together. No skill
depends on a particular checkout path. Manual or older installations missing a companion
can read it through `rbx_guidance` with its documented `skills/...` path.

| Skill | Use for |
|-------|---------|
| `roblox-building` | Build/improve structures, interiors, props, whole scenes — drives the generator-file build loop, the browser stage/mirror editor, and the BuildKit capture loop |
| `roblox-gui` | Build, animate, and debug Roblox GUI elements — HUDs, menus, world-space UI, player labels, UDim2 sizing, TweenService animations |
| `roblox-extreme-quality` | Reference-driven iterative building when quality matters more than speed — spec first, verify against the spec, iterate with checkpoints |
| `roblox-build-subagents` | Coordinate parallel subagents through isolated headless Stage sessions to build, render, review, and combine props or map regions, without letting workers touch Studio |

Each skill describes its relevant `rbx_*` tools and mutation boundaries (see the
root [`README.md`](../README.md) for the full server/plugin design). Instructions
are BuildKit-specific and standalone; no external skill collection is required.

## Feature coverage

| Workbench page or workflow | Start here |
|---|---|
| Stage | `roblox-building` and its stable-ID Stage editing reference |
| Mirror | `buildkit-mirror` |
| Avatar / Animation | `buildkit-character-animation` |
| Director | `buildkit-director` |
| VFX | `buildkit-vfx` |
| Connections / Positioning | `roblox-gui` Workbench reference; `buildkit-ui-design` for composition |
| React | `buildkit-react` |
| Analytics | `buildkit-testing` |
| HUD shapes, textures, masks, motion | `roblox-gui` effects reference |
| Shared HUD/React library, images, exports | `roblox-gui` Workbench reference and `buildkit-react` |
| Script search/edit, system inventory, onboarding | `buildkit-gameplay` |
| Data/purchases/economy | `buildkit-gameplay` scaffold reference |
| Input QA and runtime tests | `buildkit-testing` |
| Setup, source sync, process/plugin updates | `buildkit-tooling`, `buildkit-studio-mcp` |

Read only the references relevant to the task. Live schemas remain authoritative:
preview, save, export, upload, Studio insertion, and publication are distinct steps.
The packaged examples are checked with `npx vitest run tests/skills.test.ts`.
`npm run skills:check` checks relative links and declared companion closure, installs a
temporary package, and compares every installed file with source. Build and `npm pack`
run that gate automatically. `npm run skills:check -- --installed <skills-directory>`
audits an existing complete installation without changing it.
Add `--skills buildkit,roblox-building` to audit a partial installation and its companions.

For parallel map or prop work, use `roblox-build-subagents`. It defines the isolated
session, headless rendering, library handoff, and coordinator-only integration boundary.

The server lazy-loads specialist tools. Use `rbx_list_tools({query:"..."})` to search the full
catalog, then `rbx_enable_tools({names:["rbx_tool_name"]})` before calling a specialist tool.

## Install

### Automatic guidance routing

The checkout's root `AGENTS.md` directs file-authoring agents to this index before
they write generators, animation/VFX/UI documents, React stories, or Luau. Agents
connected through MCP receive the same routing in server instructions and the
always-available `rbx_guidance` tool: omit `path` for this index, then read a skill
or reference with a repo-relative path such as
`skills/buildkit-character-animation/SKILL.md`. Tool discovery and enabling also
remind the agent to read the guidance. The checkout remains the source of truth;
setup refreshes installed copies and verifies they match it.

This is instruction-based routing, not an enforcement gate. A file-only agent
working outside this checkout needs its project's instructions to point here, or
the relevant skills installed in that agent's configured skills directory. MCP
registration alone cannot inject instructions into an unrelated, disconnected
file-authoring session. Rebuild and reconnect MCP to load the new tool/instructions.

**1. Install the Studio plugin** — copy `plugin/BuildKitPlugin.rbxmx` into your local
Roblox Studio **Plugins** folder (Studio → Plugins → Plugins Folder), then enable it.
Keep Studio open for live-place readback. Mirror images do not need Studio in the
foreground; Studio captures are for final appearance and runtime checks.

**2. Build and set up the agent** — run `npm ci`, `npm run build`, then
`npm run setup:codex` for Codex or `npm run setup:claude` for Claude Code.
`npm run setup` remains the Claude alias. Both explicit setup flows register MCP and
install every skill folder, including licenses and references. Select a subset with
`--skills buildkit,roblox-building`; the manifest automatically includes Mirror.
The MCP server also exposes the same contents through `rbx_guidance` without local
skill copies. Use `--no-skills` when only MCP registration is needed.

**3. Update with the same setup command** — after rebuilding, rerun the command for
your agent. It resolves this checkout's absolute `dist/index.js`, reuses a matching
registration, and refreshes installed skill content. Codex updates preserve other MCP
settings and keep a backup of changed configuration. New Codex installs use
`~/.agents/skills`; existing BuildKit installs in `$CODEX_HOME/skills` (normally
`~/.codex/skills`) are updated in place to avoid a second copy. Claude uses
`~/.claude/skills`. Override with `--skills-dir <directory>` when needed. Existing
changed skill folders are backed up beside that directory before replacement.
Run `npm run setup:codex -- --print` (or `setup:claude -- --print`) to preview without
changing files or invoking the agent CLI. Reconnect MCP and reload skills after setup.

The server starts when the agent session starts and stops when it ends — it is not tied to
Studio. The plugin long-polls it and auto-reconnects, so order of launch doesn't matter.

## Config / credentials

Credentials are **never** committed. The Open Cloud key (for asset upload) lives only in
your user-local `~/.buildkit/config.json` — set it via the plugin's **Settings** panel,
which pushes values to the server over the bridge. `~/.buildkit/` is gitignored.
