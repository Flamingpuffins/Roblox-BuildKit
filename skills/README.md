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
| `buildkit-animation-craft` | Fluid motion, ranked pose advisories, rig-aware bending and VFX staging |
| `buildkit-director` | Character staging, pose/contact, backgrounds and clean composition references for thumbnails or AI image generation |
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
| Avatar / Animator | `buildkit-character-animation`; `buildkit-animation-craft` for motion quality |
| Director | `buildkit-director` |
| Forge / isolated model images | [`buildkit-forge`](buildkit-forge/SKILL.md) |
| Mesh Studio / editable meshes / UVs | [`buildkit-mesh-studio`](buildkit-mesh-studio/SKILL.md) |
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

All twelve navigation modes are covered above; Avatar and Animator share rig
guidance, while Connections and Positioning share HUD guidance. The legacy
`index.html` is a Mirror viewer, not another authoring mode. Universal Settings is
the shared brand-menu modal: use tooling/bridge guidance for credentials and
connection setup, never print secrets or place them in saved assets.
For visual detail work, read [generalized detail craft](buildkit/references/detail-craft.md)
and the selected page's specialist references. Keep personal examples out of skills.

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
catalog, then enable an exact returned name (for example,
`rbx_enable_tools({names:["rbx_stage_build"]})`) before calling that specialist tool.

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

Run `npm ci`, `npm run build`, then `npm run setup`. The client-neutral default
installs all skills/companions into `~/.agents/skills`, installs the checked Studio
plugin, and prints the server command/arguments as a standard MCP JSON configuration.
Add it to your client's settings; generic setup does not modify unknown client configs.
Use `--skills-dir <directory>` for the agent's actual or existing legacy location.
Clients without local skills can read the same content through `rbx_guidance`.

Optional registration: `npm run setup -- --client codex` or `--client claude`.
The selected CLI must be on PATH. Codex reuses existing BuildKit skill locations and
preserves unrelated MCP settings; Claude uses its user scope and `~/.claude/skills`.
Select a subset with `--skills buildkit,roblox-building`; required companions are included.
Use `--plugin-dir <directory>` for Studio's **Plugins Folder**, or `--no-plugin` and
`--no-skills` to skip those installation steps. Changed installed files are backed up.
Setup neither starts Studio nor installs the separate official Studio MCP.

After rebuilding, repeat setup with the same flags. `npm run setup -- --print`
previews without writes or client CLI calls. Reconnect MCP, reload skills, and restart
Studio to load the installed plugin. The separate **Forge** button opens the
selection-copy window; the main **BuildKit** button still toggles bridge polling.

A development skill junction/symlink pointing to its exact packaged source folder
is already current: setup and the installed check retain it without writing through
it. Links to other locations and linked installation ancestors remain rejected.

The server starts when the agent session starts and stops when it ends — it is not tied to
Studio. The plugin long-polls it and auto-reconnects, so order of launch doesn't matter.

## Config / credentials

Credentials are **never** committed. The Open Cloud key (for asset upload) lives only in
your user-local `~/.buildkit/config.json` (or `BUILDKIT_CONFIG_DIR`) — set it via
**BUILDKIT → Universal Settings** on any Workbench page, not a Studio plugin settings panel. Runtime
data defaults to the checkout's ignored `.buildkit/`; 3D presets use `library/`.
Worktrees do not automatically share those stores. Never include credentials in exports.
