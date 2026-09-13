---
name: buildkit
description: Route Roblox BuildKit tasks to the relevant building, Mirror, avatar, animation, VFX, Director, UI, React, testing, gameplay, or tooling skills. Use as the general BuildKit entrypoint or when the right specialist is unclear.
---

# BuildKit skill index

Route custom vertex/face modeling, UVs, texture baking and optimized mesh assets to
`buildkit-mesh-studio` (`skills/buildkit-mesh-studio/SKILL.md` through MCP).
Stage is for scene construction; Forge is for isolated model images. Mesh Studio
exports are not automatic Stage transfers or published Roblox assets.

For visual creation/refinement, read [deliberate detail](references/detail-craft.md)
after selecting the page skill. It applies to meshes, Stage, Director/Forge,
avatars, VFX and HUDs; routine inspection does not require it.

Locate guidance through the active environment, not a remembered checkout path:

- With BuildKit MCP, call `rbx_guidance` without a path for the current feature-to-skill index. Read the selected entrypoint and task-relevant references through the same tool using the returned repo-relative paths.
- With a checkout, read its `AGENTS.md` and `skills/README.md`. Resolve their links relative to those files, not the shell's working directory. The packaged specialist entrypoint is `skills/<skill-name>/SKILL.md` relative to that checkout.
- With installed skills only, find the specialist by name in the session's available-skill catalog and use its supplied location. Do not assume sibling installations or a particular agent's configuration directory. If neither a specialist nor its source is available, ask for the checkout or MCP connection.

Use the current index's **Feature coverage** table to choose the smallest relevant set. Read each selected `SKILL.md` before acting; follow only its task-relevant references. `rbx_list_tools` supplies page/tool skill paths; enable a specialist tool with `rbx_enable_tools` when required. A tool schema is not a substitute for authoring guidance.

Typical routes: Stage/maps to `roblox-building`; existing-place inspection to `buildkit-mirror`; avatars and animation to `buildkit-character-animation`; shot composition to `buildkit-director`; effects to `buildkit-vfx`; HUDs to `roblox-gui` plus `buildkit-ui-design` for visual design; stories to `buildkit-react`; runtime evidence to `buildkit-testing`; scripts and game systems to `buildkit-gameplay`; setup/source maintenance to `buildkit-tooling`; live tool/place boundaries to `buildkit-studio-mcp`. Prefer the current index when these evolve.

Preserve the requested scope. Preview, local save/export, Stage edits, Studio insertion, upload, and publication are separate actions. This index does not authorize any of them. Report static, browser, and native Roblox verification separately.
