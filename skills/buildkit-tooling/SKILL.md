---
name: buildkit-tooling
description: Set up or maintain a portable BuildKit checkout and Roblox file workflow, including builds, script sync, generated artifacts, and React-Lua export integration.
---

# BuildKit tooling

## Respect the existing source of truth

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

For portability changes, scan tracked files and intended new files for personal
absolute paths, launch-directory assumptions, and leaked artifacts. Test from a
different working directory where applicable. Report static checks separately
from a clean-machine or alternate-OS run; never infer the latter from a path scan.
