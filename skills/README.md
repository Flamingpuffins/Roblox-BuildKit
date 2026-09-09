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

Copy the individual skill folder, including its license, into your agent's skill directory.
No skill depends on a particular checkout path or a globally installed sibling skill.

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
remind the agent to read the guidance. No duplicate skill copies are maintained.

This is instruction-based routing, not an enforcement gate. A file-only agent
working outside this checkout needs its project's instructions to point here, or
the relevant skills installed in that agent's configured skills directory. MCP
registration alone cannot inject instructions into an unrelated, disconnected
file-authoring session. Rebuild and reconnect MCP to load the new tool/instructions.

**1. Install the Studio plugin** — copy `plugin/BuildKitPlugin.rbxmx` into your local
Roblox Studio **Plugins** folder (Studio → Plugins → Plugins Folder), then enable it.
Keep Studio open for live-place readback. Mirror images do not need Studio in the
foreground; Studio captures are for final appearance and runtime checks.

**2. Install the skill** — copy the individual skill folders you need into your
agent's configured skills directory, including `buildkit-mirror` for existing-place
inspection. Installing the Studio plugin or registering the MCP server does not
automatically install these folders. The MCP server exposes their contents through
`rbx_guidance` and advertises the routing instructions without a separate skill install.

**3. Register the MCP server** — build it first (`npm install && npm run build` in the repo
root), then run `npm run setup`. The setup command resolves this checkout's absolute
`dist/index.js` path and registers it with the supported local agent integration. If that
integration is not on `PATH`, it prints the exact command to adapt; `npm run setup -- --print`
always prints without changing configuration. No path editing is required.

The server starts when the agent session starts and stops when it ends — it is not tied to
Studio. The plugin long-polls it and auto-reconnects, so order of launch doesn't matter.

## Config / credentials

Credentials are **never** committed. The Open Cloud key (for asset upload) lives only in
your user-local `~/.buildkit/config.json` — set it via the plugin's **Settings** panel,
which pushes values to the server over the bridge. `~/.buildkit/` is gitignored.
