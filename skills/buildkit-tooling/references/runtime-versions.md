# Running component versions

Use `rbx_status` to inspect the code actually loaded by BuildKit. The package version
alone does not identify a development build.

- `server` identifies this MCP process: PID, startup time, artifact directory and
  build metadata containing Git commit, source dirty flag, UTC build timestamp and
  compiled artifact revision.
- `bridge` identifies the active localhost endpoint, whether this process owns it
  or forwards to another process, and the actual owner's runtime identity. A newly
  built MCP client may still be forwarding Studio commands to an older owner.
- `viewer` identifies the browser-workbench endpoint and its actual owner process.
  It describes server ownership; it does not check the browser's cached assets.
- `loadedPlugins` describes recent Studio pollers, including each loaded plugin's
  session ID, place, last poll time and embedded Git/build/revision metadata.
  `matchesBridgeBuild` compares the loaded revision with the plugin expected by the
  bridge owner's build; `null` means one side lacks metadata. A matching revision
  is a code identity check, not proof of runtime correctness.

The plugin reports its metadata through its own poll requests and ping response.
Replacing the installed `.rbxmx` file does not change a plugin already loaded in
Studio. Rebuilding files also does not change the server identity already cached
inside a running process. Refresh only the components authorized by the task.

The normal build stamps server metadata at `scripts/postbuild.mjs`, after TypeScript
compilation and plugin generation. Runtime startup verifies the compiled file digest
against that stamp. `metadataStatus: artifact-mismatch` means files changed without
a matching build stamp, for example a bare `tsc` run; `unavailable` means the stamp
is absent or invalid. These states report unknown commit/build information instead
of substituting the current checkout HEAD. Source archives can have valid artifact
revisions and build timestamps with unknown Git metadata.

`npm run build` does not install the plugin; `npm run setup` installs the checked
artifact with a backup of a changed prior copy. For individual build steps, run
compilation, `node scripts/gen-rbxmx.mjs --no-install`, `node scripts/check-plugin.mjs`,
and `node scripts/postbuild.mjs` in order. Tests and
file builds do not imply that the user's running server or loaded Studio plugin
were refreshed.
