---
name: buildkit-tooling
description: Set up or maintain a portable BuildKit checkout and Roblox file workflow, including builds, script sync, generated artifacts, and React-Lua export integration.
---

# BuildKit tooling

For installation and updates, build the checkout, then use `npm run setup`.
The default installs skills/companions and the checked Studio plugin and prints a
standard local-stdio MCP configuration for any client; it does not auto-register
unknown clients. `-- --client codex` or `-- --client claude` opts into CLI registration.
`-- --print` previews without writes. Use `--skills-dir` for the agent's actual
installation, `--plugin-dir` for a nonstandard Studio Plugins folder, and
`--no-skills`/`--no-plugin` to skip either installation. Prior changed copies are
backed up; matching files are reused and unrelated installations preserved. Run
`npm run skills:check` for source packaging; use its installed-directory option
to compare actual installed files with the source. See the checkout README or
read `skills/README.md` through `rbx_guidance` for supported flags.

For geometry conversion changes, read
[primitive translation](references/primitive-translation.md), including the
versioned fixture and native observation probe. A precise scene dump preserves
geometry and explicit readback fields; it is not a full archive of every Instance
attribute, flag, script, constraint, pivot, or hierarchy state.

## Respect the existing source of truth

Mesh Studio uses the existing BuildKit renderer and an allowlisted Blender 5.1+
geometry worker. Check its `status` before authoring; `BUILDKIT_BLENDER` selects a
nonstandard executable. Do not install Blender silently during ordinary setup.
Its project/library/history live in local runtime storage. Read
`skills/buildkit-mesh-studio/SKILL.md` through MCP for geometry and export workflows.
The public quick start is in README; detailed controls and architecture are in GUIDE.

For stale components or build identity, read
[running component versions](references/runtime-versions.md). Status reports the
code loaded by each process/plugin, including shared bridge/viewer owners.

Locate the requested checkout and inspect `package.json`, lockfile, project maps,
and dirty changes first. Reuse installed tools and repository scripts. Do not add
Rojo, a package manager, a toolchain manager, or a formatter just because this
skill mentions them. Preserve the user's Studio-first or files-first workflow.

- Resolve repository assets relative to the module/script location when independent
  of the launch directory. Resolve user-supplied paths according to their documented
  base. Use the platform home/temp/config APIs for per-user data, not personal paths.
- Read script behavior before running it: builds may regenerate or install a Studio
  plugin. Prefer scoped checks when installation/restart is outside the request.
- Use the checkout's setup command for MCP registration instead of copying another
  machine's absolute server path. Never commit credentials, local agent settings,
  caches, browser profiles, test results, or runtime state.
- Retain intentional source and validation files. An ignore rule does not untrack
  existing files; don't delete or broadly untrack them as incidental cleanup.

## Script sync and exported UI

BuildKit `rbx_sync` maps service-named ancestors and Luau suffixes. It is not a
general Rojo project-map interpreter. Inspect `default.project.json` before using
it on package trees: a `$path` mapping to `src` or `lib` is not equivalent to
copying those directories verbatim into Studio. Respect the existing mapped sync
workflow or prepare an explicitly scoped mapping. Verify ModuleScript/LocalScript/
Script classes and require paths after sync; do not flatten packages blindly.

React-Lua UI export generates source, not its dependencies or a live installation.
Resolve React and ReactRoblox through the project's actual package layout. Review
diagnostics, mount location, cleanup, state ownership, and image availability.
Browser interaction is a simulation; run the exported UI in Roblox before claiming
runtime compatibility. Do not replace the user's package versions without need.

React Stories can preview an absolute synced workspace or the shared HUD document.
Workspace library entries store a root/story/controls link, not a source snapshot;
include the source project in a handoff that needs portability. HUD JSON export is
the portable document route. Keep generated React companion modules beside their
component and distinguish generated files from handwritten source before regeneration.

Avatar, VFX, Animator, Director, Forge, UI libraries, and test telemetry are local
BuildKit state, not repository source. Use their model save/export operations and
returned artifact paths; don't edit private JSON stores as a shortcut. Exporting
source or images does not install or publish them. Preserve unsaved browser drafts
when reloading to pick up model saves.

Runtime data defaults to the checkout's `.buildkit/`; 3D presets default to its
`library/`. Worktrees do not automatically share them. Inspect `BUILDKIT_DATA_DIR`,
`BUILDKIT_LIBRARY_DIR`, and `BUILDKIT_UI_DIR` before diagnosing missing saved assets.
An installed plugin file is not loaded Studio code: restart/reload Studio only
when authorized, then verify its reported revision. The Forge toolbar opens
a read-only selection-copy workflow; it does not transfer ownership of live instances.

For portability changes, scan tracked files and intended new files for personal
absolute paths, launch-directory assumptions, and leaked artifacts. Test from a
different working directory where applicable. Report static checks separately
from a clean-machine or alternate-OS run; never infer the latter from a path scan.
