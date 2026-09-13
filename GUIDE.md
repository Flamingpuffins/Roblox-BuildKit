# BuildKit reference guide

For the quick start, see the [README](README.md). This guide keeps the longer
workflow notes, controls and technical details out of the front page.

BuildKit is an AI-first way to build Roblox scenes: it gives an agent a compact tool surface,
visual feedback, and batch edits instead of forcing it to guess coordinates through long chains
of raw Studio commands.

## Why BuildKit stands out

- **Fewer tokens at startup.** Only core tools and discovery helpers appear initially; specialist
  tools load on demand, keeping irrelevant schemas out of the agent's context.
- **More work per call.** `rbx_apply`, `rbx_batch`, and `rbx_place` combine edits, placement
  patterns, and undoable operations, reducing round trips.
- **Visual and measured feedback.** `rbx_map` reads the live place as data, `rbx_view`
  composes inspection views, and `rbx_qa` reports supported geometry checks with coverage limits.
- **A real editing loop.** Build and inspect in isolated Stage sessions, explicitly commit to
  Studio, then use Mirror and native readback to check the result. Mirror reads Studio, not Stage.
- **Repeatable and portable.** Deterministic placement seeds, scoped reads, atomic edits, history,
  and portable setup keep large scenes manageable.
- **Create interactive UI.** Design HUDs and menus in the browser UI Creator, connect
  interactions, test preview state, and export portable JSON or React-Lua source.
- **Dress avatars visually.** Search the catalog, try on clothing and accessories,
  tune body and skin tone, and insert the finished character rig into Studio.

Windows tooling for building Roblox scenes with an AI agent. The repository contains:

- a TypeScript MCP server;
- a Roblox Studio plugin;
- a browser Stage editor and read-only Studio Mirror;
- a browser Avatar builder that previews outfits and inserts character rigs;
- Director shot composition, multi-avatar Animator, layered VFX, and isolated Forge workbenches;
- a browser UI Creator with Connections, Positioning, and a personal UI/image library;
- React-Lua story previews and Insights for local Studio test-session telemetry;
- generator files, reusable library presets, and agent skills.

## Compact MCP responses

Tool JSON is compact by default. `rbx_list_tools` returns 20 matches per page; follow
`nextOffset` with `offset`, or request `limit` (up to 100). Use `details:true` for tool descriptions.
Use `schemas:true` with a narrow query for authoritative input schemas, including
disabled tools. If the client does not refresh its catalog, the always-available
`rbx_stage_invoke({name:"rbx_stage_status",args:{session:"example"}})` calls supported
Stage tools through the same validation and shared-owner routes, retaining image results
and commit guards. `rbx_enable_tools` reports server enablement; client catalog ingestion
is separate. The integration tests observe notification delivery and `tools/list`
refresh with the SDK client, without attributing another client's failure to the server.
`rbx_animation` saves/exports return summaries and artifact paths; `details:true` includes
full payloads, while `action:"state"` still returns the editable document.
`rbx_ui` omits repeated document/runtime trees by default; use `details:true` for full
responses or `action:"document"` for the document. Browser state and saved artifacts stay full.
`rbx_map` omits the hierarchy unless `includeTree:true`; `detail:"parts"` returns the
captured part list rather than its compact sample. Scope and truncation still apply.

## Requirements

- Windows 10 or 11
- Node.js 22.12+ (22 LTS) or 24 LTS
- Roblox Studio
- An MCP-compatible AI agent that can register a local stdio server
- the official Roblox Studio MCP separately installed when using its clean
  `screen_capture` and `execute_luau` tools

## Install

```powershell
git clone https://github.com/zouploop/BuildkitMCP.git
cd BuildkitMCP
npm ci
npm run build
npm run setup
```

`npm run build` compiles `src/`, regenerates `plugin/BuildKitPlugin.rbxmx`, validates the
plugin module graph, and stamps the server build. It does not install files into Studio;
setup handles installation and backups. For manual installation, copy the generated
plugin into Studio's **Plugins Folder**, preserving any previous copy first.

`npm run setup` is client-neutral. It installs all packaged skills and their companion
references into `~/.agents/skills`, installs the checked Studio plugin, and prints a
standard `mcpServers` configuration using this checkout's absolute `dist/index.js` and
the current Node executable. Add that server to your MCP client's settings; clients
with a different configuration format use the same command and arguments. Generic
setup does not claim to register an unknown client or edit its configuration.

Use `--skills-dir` for your agent's actual skill location, including an existing legacy
installation. Clients without local skill support can read the same guidance through
`rbx_guidance`. Optional CLI registration supports Codex and Claude Code with `--client`.
Those CLIs must be on PATH. Codex respects `CODEX_HOME`, reuses an existing BuildKit
skill installation, and preserves other MCP settings when updating a moved checkout.
Claude registration is user-scoped and uses `~/.claude/skills`.

```powershell
npm run setup -- --print
npm run setup -- --client codex
npm run setup -- --client claude
npm run setup -- --skills buildkit,roblox-building --skills-dir "C:\path\to\agent\skills"
npm run setup -- --plugin-dir "C:\path\to\Roblox\Plugins"
```

`--print` (or `--dry-run`) previews registration, destination, and dependency closure
without calling an agent CLI or writing files. `--skills` selects a comma-separated subset;
required companions are always included. Updated skill folders are compared byte for byte
with source, and prior changed copies are retained in `.buildkit-skill-backups` beside the
skills directory. Unrelated skill folders are left in place. `--no-skills` skips skills;
`--no-plugin` skips plugin installation. `--plugin-dir` overrides the Studio Plugins folder.
Setup creates the default Windows plugin folder if needed and retains a changed old plugin
in a sibling `.buildkit-plugin-backup-*` directory. Repeated setup reuses matching files.
On macOS it uses `~/Documents/Roblox/Plugins`; other hosts must supply `--plugin-dir` or
install the plugin on their Studio machine. Setup does not install the separate official Studio MCP.

Restart Studio after the first build. The **BuildKit** toolbar button starts enabled; its
highlighted state means the plugin is polling. A separate **Forge** button opens a
selection list with **Send copies to Forge**; it does not move or delete Studio objects.
The plugin and MCP server may start in
either order and reconnect automatically.

After updating, run `npm ci`, `npm run build`, and `npm run setup` with the same client/directory flags.
Reconnect BuildKit MCP and reload the agent's skills, restart Studio to load the regenerated
plugin, and refresh browser pages after saving unsaved drafts. For build verification without
installing the plugin, use `npm run skills:check`, `npx tsc`,
`node scripts/gen-rbxmx.mjs --no-install`, `node scripts/check-plugin.mjs`, and
`node scripts/postbuild.mjs`.

`npm run skills:check` validates the manifest, relative links, required companions, and a
temporary installation against source. The same gate runs during build and `npm pack`.
To audit an existing complete installation without modifying it, run
`npm run skills:check -- --installed "C:\path\to\agent\skills"`.
For a partial installation, add the same `--skills buildkit,roblox-building` selection;
the check includes its required companions.

## Architecture

```text
Agent --stdio--> MCP server --HTTP long-poll--> BuildKitPlugin --edits--> Studio
                         |
                         +--SSE/HTTP--> browser workbenches
```

The bridge listens on `127.0.0.1:44760`; the browser viewer listens on
`127.0.0.1:8642`. Override them with `BUILDKIT_PORT` and `BUILDKIT_VIEWER_PORT`.
`start.bat` is the self-locating standalone launcher. It force-stops any process listening
on the configured bridge port (44760 by default), verifies the port is free, then starts
BuildKit. Save Stage work first: a terminated server loses its in-memory state. If the
port cannot be released, startup stops with an error. An MCP-compatible agent normally
starts the server process itself.

## Browser workflow

Stage, Mirror, Director, Avatar, and Animation/VFX use `viewer/viewport.js` for
their 3D viewport lifecycle. Director's studio lighting and material conversion
are shared by Avatar and Animation; Stage/Mirror retain their workbench lighting.
`viewer/avatar-model.js` owns the common character-loading boundary. RoAvatar
remains an isolated asset assembler, not a second visible preview. Animation edits
the actual dressed R6/R15 character; choose Current Avatar, Base character, or a
saved outfit. HUD and React use 2D previews; React Stories also embeds the shared HUD builder.

Animation's timeline has Play/Pause, an editable **Duration (s)** field, and frame-level
zoom. Arrow keys step the playhead; focus a keyframe diamond to move it one frame at a
time. Clicking empty viewport space clears the selected track; dragging the camera does not.

The shared toolbar also opens Director, VFX, Animation, React stories, and test-session
Analytics. Mirror includes script-system tools; NPC behavior authoring has been removed
from the workbench and model API (previously saved NPC exports are preserved).
Stage accepts FBX imports into the shared prop library. FBX upload uses your configured
Open Cloud creator/key, waits for approval, and retains pending operations for retry.
Other mesh formats require conversion to FBX before import.

Specialist tools are discoverable through `rbx_list_tools` and `rbx_enable_tools`:

`rbx_list_tools` includes a `workbenches` map covering every toolbar page. Search a page
name, such as `positioning` or `avatar`, to find its model entry points. Shared documents,
saved libraries and explicit scene inputs are accessible; unsaved browser-only drafts
are not silently overwritten.

- `rbx_animation` reads/saves the current saved animation and validates/exports/inserts it.
- `rbx_avatar_library` lists/saves Avatar outfits; `rbx_vfx` lists/saves effects and exports/inserts them.
- `rbx_render_video` lets models check their own VFX, animation, Director, Avatar or
  shared Stage session as MP4, WebM or looping GIF. There is no editor capture UI.
- `rbx_script_search`, `rbx_system_inspect`, and `rbx_onboarding_docs` inspect the connected
  place. Script edits use separate preview and confirmation tools with stale-source checks.
- `rbx_game_scaffold` generates versioned player-data or purchase-flow source;
  `rbx_economy_simulate` runs a bounded seeded simulation from the same schema.
  Review generated migrations and grants before syncing them into a game.
- `rbx_telemetry` configures Studio-test-only sampling and reads locally stored sessions.
  These are sampled Stats/custom events, not MicroProfiler traces or production analytics.
  In Insights, each test session has a red delete button with an in-page confirmation.
  Deletion removes its local samples/events; an active collector may create new records afterward.
- `rbx_input_qa` checks a UI document at a target resolution. The UI Creator's Data menu
  also checks the current draft. Unresolved layout and gamepad readback are reported;
  this is not touch/gamepad emulation or a device compatibility certification.
- `rbx_playtest` runs bounded keyboard/mouse steps and Luau assertions in an already
  running Studio test session. Pass an explicit `studioId`. `STUDIO_MCP_CONFIG` may point
  to a JSON client config containing `mcpServers.Roblox_Studio` with `command`/`args` or
  `url`; otherwise the harness checks the documented Claude/Cursor config locations.
  It requires the official Studio MCP input tools and attempts held-input cleanup on exit.

Browser previews do not establish Studio rendering or gameplay parity. Reload the generated
plugin after building, then verify insertion, captures, and gameplay in a connected test place.

Open [Stage](http://localhost:8642/stage.html) while the MCP server is running.

The colored dot at the upper left shows the connection state. Use **Builder** to
switch between **Stage**, **Mirror**, **Avatar**, **Director**, **VFX creator**, and
**Animator**. **HUD** contains **Forge**, **Connections**, **Positioning**, and
**React stories**; **Insights** opens **Test-session analytics**. The Stage/Mirror toolbar
has separate **Options**, **Panels**, and **Force sync** controls.

### Stage

Stage is the editable construction bench. Every `generators/*.js` file exports a
synchronous `generate(args)` function that returns validated build operations. The server
watches those files, keeps the last good result after a bad edit, and broadcasts updates
to library source previews. Adding a source copies its current output into independent
editable Stage objects; later file changes do not alter placed copies. Clearing Stage
removes its scene objects, not saved library assets or generator files.

#### Camera and selection

- Hold the right mouse button and drag to rotate the camera. Use the mouse wheel to zoom.
- Use **W/A/S/D** to fly relative to the direction the camera is facing, and **Q/E** to
  move down or up. Hold **Shift** to move faster.
- Left-click an object to select it. Clicking empty ground, the horizon, or the sky clears
  the selection. Left-drag across the renderer to marquee-select multiple objects.
- In Explorer, click a row to select that object or group. **Alt-click** additional rows to
  add or remove whole groups from the selection. **Ctrl+A** selects everything in Stage.
- Enable **Options → Smart select** when marquee selection should include the remaining
  members of a group after at least 90% of its selectable parts were enclosed.
- Click **Frame** to center the camera on the current selection. Explorer's search box
  filters by object name or class, and its disclosure arrows expand or collapse groups.

#### Keyboard shortcuts

These shortcuts work when the renderer is focused. Camera movement works in both Stage and
Mirror; editing shortcuts are Stage-only because Mirror is read-only.

| Shortcut | Action |
|---|---|
| **W/A/S/D** | Move the camera forward/back/left/right relative to its facing direction. |
| **Q/E** | Move the camera down/up. |
| **Shift** + camera key | Move the camera faster. |
| **F** | Activate the Move gizmo. |
| **R** | Activate the Rotate gizmo. |
| **G** | Activate the Scale gizmo. |
| **L** | Lock or unlock the current Stage selection. |
| **Delete** | Delete the current Stage selection. |
| **Ctrl+A** | Select everything in Stage. |
| **Ctrl+C** | Copy the current Stage selection. |
| **Ctrl+V** | Paste the copied Stage objects. |
| **Ctrl+D** | Duplicate the current Stage selection. |
| **Ctrl+Z** | Undo the last Stage action. |
| **Ctrl+Y** or **Ctrl+Shift+Z** | Redo the last undone Stage action. |

#### Editing objects

- Press **F**, **R**, or **G** for Move, Rotate, or Scale in the renderer.
  Drag the gizmo on the selected object. A multi-selection transforms around its shared
  center; multi-object scaling is uniform.
- Edit supported values in Properties. Double-click a name in Explorer to rename it.
- **Group** combines selected parts from different props. **Ungroup** makes selected parts
  standalone. You can also drag a child part in Explorer onto another prop, or onto Stage,
  to reparent it.
- **Lock** prevents accidental editing of the selection. **Delete** removes the complete
  selection. **Ctrl+C**, **Ctrl+V**, and **Ctrl+D** copy, paste, and duplicate.
- Objects added from a generator or library are editable snapshots. Edit/delete them directly;
  no Detach step is required. Undo restores removed objects. Updating a library source is a
  separate explicit overwrite and does not change existing scene copies.
- **Ctrl+Z** undoes; **Ctrl+Y** or **Ctrl+Shift+Z** redoes. The History panel shows the
  action queue, and clicking an older entry restores that Stage state.

#### Library, replay, and Roblox

The Library reads shareable presets from this checkout's `library/` directory and lists
generator sources separately. `BUILDKIT_LIBRARY_DIR` overrides it. Worktrees do not
automatically share their libraries; point them at the intended data directories when sharing.

- **My Library** contains user presets. Select one or more Stage objects, enter a name and
  optional category, then click **Save**. **Import preset** accepts a shared
  `.bkasset.json`; **Export** downloads a preset for another user.
- **AI Library** contains agent-saved presets and generator entries. Clicking **Add** places
  the complete preset at the center of the current renderer view and selects it.
- **Add to My Library** saves a user copy. **Overwrite** deliberately replaces a selected
  user preset with the current selection; models use `rbx_library_save` with its exact
  `overwriteFile`. Delete and export remain separate actions. Drag cards onto a category
  to organize them; a dragged card is highlighted blue.
- Presets may carry named assembly sockets (`name`, local `pos`, and XYZ `rot`). Socket metadata
  round-trips through save/import/export; omitted sockets preserve an existing preset and `[]`
  clears them. `rbx_socket_align` is a read-only transform/residual calculator.
- **Recent** lists generations produced during this server session and resets on restart.
  Scene snapshots can still be saved/restored and exported as `.bkstage` files.
- **Build** replays the construction order without changing Stage. Use the slider to scrub
  through the build, or enable **auto** to replay after Stage changes.
- **Port to Roblox** opens a review of the enabled Stage snapshot, managed root and
  connected Studio target. Commit sends only that reviewed payload to Studio.

#### Panels and options

Open **Panels → Issues** for Stage seam checks. Stage changes automatically
rescan facing box surfaces, cylinder endcaps, and optional authored joints. Select an issue to
highlight both parts and frame its measured endpoints. **Preview repair** shows a proposed
translation; **Apply repair** changes Stage and can be undone. Nothing is moved just by
scanning. **Mark intentional** labels the finding and disables its repair in this browser
until its geometry changes.
Counts distinguish all findings from displayed samples; coverage lists unchecked surfaces.
No findings is not a guarantee that arbitrary meshes, CSG, or openings are correct.

Agents can load `rbx_stage_qa`: `scan` returns bounded findings and coverage, `preview` and
`apply` require the reported `issueId` and `expectedRevision`, and `compare` reads an exact
Studio `target` to check primitive positions, rotation matrices, sizes, and shapes against
Stage. Comparison reports partial coverage for old plugins, truncated reads, and unsupported
surfaces; it does not certify materials or rendered CSG fidelity. Automatic Studio build QA
is report-only; Studio-side repairs require an explicit `rbx_qa` call with `fix:true`.

For geometric connectivity, `rbx_qa` accepts `contacts` with exact native part paths,
declared assemblies (including nested groups), and required part-local attachment
points. Supported unmeshed boxes use native CFrames and sizes independently of query
or collision flags. Query eligibility, unsupported shapes, snapshot scope and budgets
remain explicit. See [native contact QA](skills/buildkit-testing/references/native-contact-qa.md).
For all building evidence, use the shared
[verification contract](skills/buildkit-mirror/references/verification.md): fresh Mirror
and native readback for spatial claims, with native appearance and runtime checks
when those outcomes belong to the task.

`rbx_stage_status` returns the current `instance` epoch and revision. `rbx_stage_inspect` returns
stable operation/part IDs in bounded pages (`offset`/`limit`), or a change-aware delta with
`sinceRevision` and the matching `instanceEpoch`; an optional focused render is marked stale if
the Stage changes while it is awaited. `rbx_stage_patch` accepts only stable IDs plus field
changes, validates the whole batch before mutation, records one undo entry, and returns compact
changed-ID metadata by default. A copied preset whose IDs collide is remapped at the append
boundary, including its authored connection endpoints; ambiguous edit references fail closed.

`rbx_stage_connect` accepts only `intent` (`seat`, `join`, or `align`), stable `source`/`target`
part IDs, and revision/tolerance inputs. Preview is read-only. Apply recomputes from the current
server Stage and revision, rather than trusting a submitted plan or action list, and returns a
numeric residual plus one undoable Stage edit.

`rbx_stage_verify` is the compact read-only bundle for a final check. It combines current
Stage/generator errors with seam findings and coverage, so warnings, unsupported surfaces,
truncated results, or revision drift never produce `clean:true`; `noBlockingErrors` is exposed
separately. Set `details:true` for bounded issue data, `render:{...}` for an optional focused
Stage image, or `target:"Workspace.Model"` for read-only primitive Studio parity. Render and
readback results are bound to the observed Stage revision and are marked stale if it changes.
This tool never commits or edits Studio, and visual pixels, materials, lighting, CSG fidelity,
meshes, and undeclared openings remain explicitly uncertified.

Optional prop `connections` declare `touch`, `supportedBy`, `continuousSurface`, or
`clearance` rules. Each rule has an `id`, `a`/`b` endpoints (`part`: stable ID or unique
local name; `point`: part-local XYZ), and optional `tolerance` or clearance `min`/`max`.
These measure authored endpoint distance, not general support physics or walkability.
Stage stores canonical rules on their owning parts with stable IDs and reference sizes,
preserving them through grouping, library round-trips, rotation, and resizing. Missing or
ambiguous endpoints are errors rather than guessed matches. Use `buildkit.beamBetween`,
`buildkit.railingPath`, and `buildkit.bridgeBetween` in generators for endpoint-driven
geometry; see their signatures in [build-primitives.js](viewer/build-primitives.js).

Drag any panel by its title. Drop it on the highlighted left, right, top, or bottom docking
area; dropping another panel into the same area creates tabs. Drag a highlighted resize
edge to resize the panel, or leave it floating and resize it from its edges. Close panels
with **×**, then restore them from **Panels**. The renderer automatically uses
the space left by docked panels, and the same layout is reused in Stage and Mirror.

**Options** controls editable-versus-solid CSG rendering, grid/terrain rendering, and
Smart select. The separate **Force sync** button reloads the latest accepted Stage state and
library data; it refuses to overwrite a newer transform that is still being applied.

Stage saves each edit promptly without republishing to Studio. Routine transforms
update existing meshes, matching save acknowledgements do not rebuild them, and
material/structural changes retain unaffected props where possible. Auto-build
replay does not restart for ordinary same-operation-count edits. Bursts of heavier
external snapshots wait for a 200 ms quiet interval; saves and explicit refreshes
do not wait for an edit count or for the page to close.

Headless prop workers use separate Stage sessions (maximum six) through
`rbx_stage_build`, `rbx_stage_status`, `rbx_stage_inspect`, `rbx_stage_render`, and `rbx_stage_clear`, then save
winners with `rbx_library_save`. Those sessions do not touch Studio until explicitly
committed.

Open isolated sessions with `rbx_stage_session({session:"worker-a",initialization:"empty"})`.
An optional `generators` list copies those sources once into the empty session.
`initialization:"inherit"` copies initially visible sources once; later generator changes
never change those objects. The default session uses inherited initialization.
Reopening does not reset a session.
`action:"status"` looks up without creating; capacity pressure never evicts dirty drafts.
Save wanted output, close the session's viewer tabs, and use `action:"close",discard:true`
to explicitly discard an owned draft. Manual drafts are still in memory: save them before
a process restart.

For MCP commits, read Stage status, then call `rbx_stage_commit` with `action:"preview"`,
`instanceEpoch` from status `instance`, `expectedRevision`, `mode`, `buildId` and
`expectedExisting` (`false` for append, `true` for update-existing). Review the returned
root, enabled generators, operation count, payload digest and Studio session. Commit
with the same fields, returned `rootName` and `reviewToken`. Changes to the revision,
instance, payload or target invalidate the review; missing update targets never become
new roots. Update replaces the managed root's complete owned payload, and its temporary
rollback backup is not a permanent archive. General nested-root updates remain outside
this contract.

### Mirror

For AI inspection, use `rbx_map` for instance paths/transforms and
`rbx_mirror_render` for fresh, chrome-free images of the current Studio place.
`focusPath` frames an instance/model while keeping its surroundings visible.
Each render pins one Studio snapshot across all angles without changing autosync
or the interactive viewer. Updated plugins include captured lighting/sky and streamed
four-stud terrain voxels; images wait for terrain loading. Check returned part coverage,
terrain bounds, and warnings: automatic discovery uses a cell-count estimate, not proof
of whole-world coverage. Terrain, assets, materials, and lighting remain browser
approximations rather than native renderer parity. Install the
packaged `buildkit-mirror` skill for this workflow. `rbx_scene_dump` refreshes the
interactive viewer but returns confirmation, not an image.

Choose **Builder > Mirror**, or open [Mirror](http://localhost:8642/stage.html?mirror=1).
Mirror's geometry view is read-only and includes Explorer, Issues, and script-system tools.
Camera and selection controls are the same as Stage, but Mirror intentionally has no
Properties, Library, History, transform gizmos, or preview/edit toggle. Use Studio or
`rbx_apply` to edit live geometry. Script tools separately support inspection and explicit
preview/confirmation of source edits; Mirror itself is not a blanket no-write boundary.

Select a part, union, or Model in Explorer and click **Copy to stage** to append the entire
selection at the center of Stage. In **Options → Map ground**, **Use selected** marks the
selection as the ground target for map placement; **Clear** removes it. Plugin-side live
sync starts enabled at a 1500 ms interval; Mirror **Options** exposes the autosync toggle,
the sync interval (100–60000 ms), and the authoritative maximum parts
limit (1–20000); higher limits may reduce responsiveness. Changes are pushed to the connected Studio plugin and
take effect on the next normal Mirror sync. If an options request reports a stale plugin,
restart Studio. When autosync is paused, changing the limit refreshes only the current snapshot.
Use the toolbar's **Force sync** button to request an immediate refresh.

Live sync checks for relevant edits at that interval and skips clean captures. It caches
instance lists, part appearance/assets, hierarchy counts/paths and avatar outfits;
transforms and avatar poses are sampled during captures. Structural edits rebuild the
registry to preserve traversal order and part-cap coverage. Edit notifications coalesce
until the next tick. A full reconciliation is due every 30 seconds (on the next tick)
to catch changes without usable notifications; play mode samples every tick for physics
motion. Explicit scene captures bypass these caches. Scope changes, reconnects and
reenabling sync force a fresh snapshot. Pausing releases cache listeners.

For profiling, `GET /mirror/options` and the plugin's read-only `live_sync` status include
`diagnostics`: scan/skip/send/failure counters, the latest sample, and mean/max/p95
timings across the last 64 captures. Samples report registry, collection, geometry,
hierarchy, avatar, environment, terrain, JSON, payload-encoding and HTTP milliseconds,
part/instance counts, cache hits and payload bytes when those stages run. HTTP and total
times include request waiting; they are not Studio frame-time measurements. Diagnostics
are excluded from scene snapshots so reading timings cannot cause another sync.

**Options → Terrain rendering → Chunk loading** selects nearby loading with distant
mesh release. Turning it off progressively loads the scan region; automatic bounds may
expand toward Studio's cell-count estimate. Explicit min/max bounds constrain the region.
Refresh terrain invalidates its cache without editing Studio or changing part autosync.
Full-region loading needs memory proportional to the region; budget exhaustion is reported
as partial coverage. Saved terrain snapshots remain bounded to their captured region.

### Avatar builder

Choose **Builder > Avatar**, or open [Avatar](http://localhost:8642/avatar.html) while the MCP
server is running. Search the avatar catalog, equip clothing, accessories, and animations,
then tune the rig (R15/R6), body scales, and skin tone in the Appearance panel while the
3D preview updates. **Import** copies what any Roblox user is wearing into the editor;
named outfits can be saved and reloaded later.

Click **Insert into Studio** to build the outfit as a real character rig in the connected
place (via `rbx_avatar_insert`). The Visibility toggles hide the head and face texture in
both the preview and the inserted rig. The editor remembers your last avatar between visits.

### Animator

Choose **Builder > Animator** to edit R6/R15 joint tracks, multiple avatars, and
camera keyframes. Use the timeline **Play/Pause** button, drag the playhead, or use
Left/Right arrows on the timeline to step frames. Select a key to move it with the
arrow keys; zoom in for precise dragging. Clicking empty renderer background clears
selection without treating a camera drag as a click.

**Duration (s)** sets the whole animation's length, not the playhead time. Shortening
past existing keys is rejected so tracks are not silently lost. **Save** stores the
editable project locally. **Export Roblox assets** writes per-avatar sequences and
companion files; **Insert into Studio** inserts sequences into ReplicatedStorage.
Neither action publishes Roblox animation asset IDs; publish those in Studio.

Select the avatar to replace in Explorer, select an outfit in the searchable Avatar
Library, then use Replace. Same-rig replacement keeps its tracks; R6/R15 conversion
is approximate and should be visually reviewed. Avatar timeline rows collapse, selected
avatars highlight in the renderer, and History includes ranked pose advisories. Joint
and camera key comments preserve authoring notes. The Animator Library saves reusable
projects and imports avatar, Stage/Mirror prop, and VFX snapshots. Its project-library
actions are browser controls; `rbx_animation save` saves the current project, not a named library entry.

Saved projects include avatar outfits, scene props, VFX, camera tracks, notes, the
editor camera, and a still preview. **Load All** replaces the current project after
a centered confirmation; Undo restores it. **Load Animation onto Avatar** requires
an explicit destination (and source actor for multi-avatar saves), preserves its
outfit/placement, retargets motion and attached effects, and also copies saved props,
world effects, and camera tracks. **Reset scene** clears the project to one blank
base avatar and is undoable. These library actions do not publish Roblox assets.

### Director and VFX

Choose **Builder > Director** to compose shots with avatars, poses, props, camera,
and lighting. Save shots locally and capture PNG images. Browser captures are preview
renders, not native Studio screenshots.

Choose **Builder > VFX** to author ParticleEmitter, Beam, and Trail presets, adjust
curves, and inspect playback in the renderer. Local preset saving, export, and Studio
insertion are separate actions; verify exported effects in Roblox before shipping.

Director also imports VFX project snapshots at a chosen sample time. Effects, local
lights, and shadow settings can support enclosed shots; a wall does not block global
ambient light. Hide Face can remove recognized default-head facial geometry as well
as face textures; custom head meshes may need asset-specific handling.

Director and Forge share shadows/highlights, temperature, vibrance, vignette,
and bloom strength/radius/threshold controls. These affect browser captures, not
the source Studio objects. Transparent captures retain alpha with bloom enabled.

### Mesh Studio

**Builder → Mesh Studio** opens the shared editable-mesh project in BuildKit's
renderer. Install Blender 5.1+ separately (or set `BUILDKIT_BLENDER` to its
executable) to enable geometry operations. Blender runs in the background with
an allowlisted operation interface; model-provided Python and `.blend` execution
are not accepted.
Model-authoring guidance: [`buildkit-mesh-studio`](skills/buildkit-mesh-studio/SKILL.md).

The workbench includes geometry selections and numeric edits,
modifier stacks, profile sweeps, UV projection/unwrapping, imported material
textures, color paint layers, CPU texture baking, ranked diagnostics, checkpoints, undo/redo and
preview-card project saves. Import GLB/glTF, OBJ, FBX or STL with their companion
files; file paths and external URLs inside imports are restricted. Avatar Library
and user-avatar imports become locked, non-exported static fitting references.

`rbx_mesh_studio` exposes the same revision-checked operations. `inspect` provides
bounded topology; `capture` returns up to four views from the shared renderer.
Optimization creates a separate conservative cleanup candidate that must be
accepted. It is not automatic retopology or exhaustive self-intersection analysis.

Diagnostics include low/medium/high advisory warnings for gaps between shells
inside a mesh and narrow contact spans. Warnings include measurements and selectable
faces; they do not automatically repair geometry or block exports. Per-shell named
group exceptions require a reason and remain visible. The legacy separate-components
checkbox does not bypass contact checks. Active modifiers and bounded analysis limits
produce explicit unverified warnings; cross-object contact and native physics are not
certified by these checks.

**Export GLB** never uploads. **Publish** uploads only with its explicit auto-upload
option enabled, using Universal Settings' Open Cloud key and creator. Interrupted
uploads retain an uncertain status rather than being blindly retried. Projects,
paint textures and history remain in ignored local runtime storage.

Texture baking supports base color, tangent normals and ambient occlusion at
256–2048 pixels after UV unwrapping and applying target modifiers.
This feature is still in development: multi-pose cosmetic fit and cross-workbench
transfer remain unfinished integration gates. Exports embed color, roughness and
metalness factors as textures because Roblox can discard GLB material constants.
An uploaded two-material fixture was verified in Studio with unchanged geometry
and all three PBR maps on each MeshPart. Other assets still need their own native
appearance checks. Older gray uploads must be explicitly republished; they are
not silently replaced or reused as corrected exports.
Run `npx vitest run tests/mesh-studio.test.ts tests/mesh-contact.test.ts` for service/Blender checks and
`npx tsc && node scripts/test-mesh-studio-browser.mjs` for isolated browser checks.

### Forge

Select Models or parts in Studio, click **Plugins > BuildKit > Forge**, review
the selection, and click **Send copies to Forge**. Open the browser Forge
page and click **Load Studio copy**. The bridge transfers geometry snapshots, not
live instances or scripts; originals stay untouched. Nested selections are deduplicated,
with limits of 100 models and 20,000 parts. A stale installed plugin needs updating
and Studio must reload it before the toolbar button appears.

The browser can also import independent Stage/Mirror library presets. It edits one
selected model unless **Bulk editing** is enabled; shared appearance edits preserve
each model's position, rotation, and scale. Focus/isolation frames the selected model,
transparent PNG capture removes the background, and post-processing adjusts the image.
The scene library retains editable models. **Take screenshot → Save to library** adds a thumbnail to
the image library; its cards offer Delete, Download, and Export to Roblox. Bulk
selection applies the chosen card action to selected images. PNG export never uploads
automatically. Roblox export requires the configured Open Cloud key/creator and may
remain pending moderation. Forge currently has browser/bridge routes, not a dedicated MCP tool.

Capture has an inset square border, **Frame**, Auto fit, padding, FOV, angle and crop
controls. **Camera center** keeps model-centered orbiting; switch it off for WASD,
Q/E movement and Shift boost. With **Bulk editing** on, Export PNG requests one
download per model and reports progress; the browser may require multiple-download
permission. Export restores the previous selection/camera and never saves or uploads
images implicitly. Image effects include Stroke, Outer/Inner glow, Drop/Inner shadow,
Color/Gradient overlay and Bevel. Their preview updates during camera movement.

Import accepts model/mesh asset IDs, Roblox users, Avatar Library outfits and local
FBX geometry. Asset permissions still apply; unsupported meshes report a failure
instead of claiming exact fidelity. FBX import does not preserve every material or
texture. Capture presets and a bounded batch queue support dry run, keep/skip,
reframe/recapture and Save approved. This is not a claim of complete PixelForge parity.

### Studio Library

The plugin's **LIBRARY** button opens **Stage**, **Avatar**, **Animator**, **VFX**,
**HUD / React**, and **Images**. Images combines Director, Forge and saved HUD
images, not Director/Forge scenes. PNG capture cards use their actual saved
pixels when Studio's EditableImage API is available; published assets also have
Roblox thumbnails. No image is uploaded just to show a preview.

Applicable cards have **INSERT**, and published items show an asset ID with
**COPY ID** (one-click clipboard on Windows; selected-text fallback elsewhere).
HUD insertion requires approved image assets. React workspace references retain
their existing React export/sync workflow. Animator inserts an independent scene
package: saved outfits, placed props, KeyframeSequences, VFX and camera companions,
and editable source JSON. The Animator webpage inserts the same complete scene.
In Play, approach the first avatar and use **Play animation** (E, gamepad or touch)
to start saved poses, timed VFX and camera tracks together. Use **Stop animation**
to interrupt; completion restores the actors and allows replay. Nothing plays on
spawn by default. No animation upload is required; Motor6D and AnimationConstraint
rigs are supported. Set **AutoPlay** to true to opt in to automatic playback, or
**AutoPlayCamera** to false to keep the player's camera. This is client visual
presentation, not gameplay authority.
**Undo/Redo** use Studio's
global edit history, not a separate saved-library history, and do not erase library files.

History and Undo/Redo cover scene, appearance, camera, and capture settings for the
current browser session. Drafts preserve each model's edits across Studio refresh
and browser reload; the history stack itself starts fresh after a browser reload.
The Options menu controls auto-refresh and whether scene reset keeps settings.

### Insights

Choose **Insights > Analytics** to inspect locally collected test sessions and their
sampled performance data. These samples are not MicroProfiler traces or proof of a
causal bottleneck. Use the red **X** beside a session name to open the matching in-page
confirmation dialog. Cancel leaves it intact; confirming permanently deletes that
local session's stored data. An active collector can recreate its session on the next
sample. This does not delete Roblox production analytics, and the `rbx_telemetry`
MCP tool does not expose session deletion.

Session checkboxes support **Delete selected** with confirmation. The timeline shows
frame time, memory, and available network send/receive metrics, plus memory categories,
instrumented timings, and nearby events. Copy its sample evidence for investigation.
Per-script heap usage is not collected, and a nearby event does not prove causation.

## UI Creator

### React Lua stories (browser preview)

Open **HUD → React stories** or [React stories](http://localhost:8642/react.html).
The renderer stays centered between shared dock stacks. Stories/HUD builder/Library default
to the left; Controls/Diagnostics default to the right. Drag panel titles to lock
them into another edge, resize, close, or reopen them from **Panels**. Layout persists.
**Fit** scales the visible preview without changing its logical rendering resolution.
This mode reads existing `.story.luau` files and renders an approximate 2D preview
in the browser. It makes **no Studio/MCP round-trips for rendering**. Agents edit
the original synced scripts; the browser detects content changes and reloads.
Use Studio for final visual and interaction verification.

Connections, Positioning, and React Stories use one **Library** panel and store.
HUD entries open in Connections or preview as generated React stories. React entries
save a link to the workspace/story plus preview controls; reopening reads the latest
synced source, not a frozen copy. Moving/deleting that workspace breaks the link without
deleting the library entry. Arbitrary React source is not converted to editable HUD JSON.
Both types share buckets and categories; use the UI-type filter to narrow the list.

For new HUD work, choose **Build / customize HUD** to edit the shared Connections document
inside React Stories. **Preview HUD as React story** generates a live preview from that
document; it does not reverse-engineer or overwrite handwritten stories. Edits refresh
the generated story, and its demo interactions do not change the canonical HUD state.
**Export HUD React story** saves the generated component and `.story.luau` wrapper locally;
put both beside one another under a synced service folder and point their React imports
at your project's package. Preview-only missing images are labeled placeholders; source
export still requires approved image assets unless placeholder export is explicitly requested.

Models use `rbx_ui` to build/customize panels, then
`rbx_react_preview({action:"render",source:"hud",device:"mobile",width:736,height:414})`.
`rbx_ui({action:"exportReact",includeStory:true})` includes the same story wrapper.
Pass a workspace `root` (or `source:"workspace"` with a previously connected root) to
return to handwritten stories. No source files are changed by selecting either source.

1. Connect an absolute **Synced directory containing service folders**, such as
   `StarterPlayerScripts` and `ReplicatedStorage`. Files are read, never rewritten.
2. Select a story returning `{ react = React, reactRoblox = ReactRoblox,
   controls = { ... }, story = function(props) ... end }`.
3. Edit scalar controls, resize the preview, and click supported buttons or type
   in inputs. Control values affect only the preview and are shared between the
   browser and agent for this server session. Reloading resets component state.
4. Read **Verification notes** for fidelity gaps. No preview is certified as
   matching Roblox, even when no execution error occurs.

Agents can select and screenshot a story in a single `rbx_react_preview` call:

```json
{
  "action": "render",
  "root": "C:/path/to/game/Synced",
  "story": "StarterPlayerScripts/UIKit/Stories/CodesUI.story",
  "width": 1100,
  "height": 720
}
```

Subsequent `render` calls reuse the selection and read fresh files. `state` lists
stories and the current revision. `select` accepts `controls` (string, boolean,
number) and optional `expectedRevision` for guarded edits. The returned image is
a browser screenshot accompanied by diagnostics. Root/selection are in memory;
reconnect after restarting BuildKit. The selected workspace is shared per viewer
server, so coordinate selection when several agents use it.

The runtime executes Luau in a disposable Web Worker using custom-built WASM variants with vendored
`luau-web@1.4.0` bindings. Its **React compatibility subset is not ReactRoblox**. Supported:
function components, fragments, basic state/reducer/ref/memo/binding APIs,
service-relative module requires, scalar story controls, common 2D host elements,
UDim layout, basic lists/grids, input text and button events. Stroke-ref effects
receive measured browser host sizes and can update thickness bindings; gradient
borders and separate text outlines render in CSS. Sibling ZIndex and ScreenGui
DisplayOrder are supported; Global cross-parent ordering is reported as approximate. Other effects are skipped.
Refs are limited browser mocks, not Roblox instances. Services, arbitrary Instance creation,
advanced story controls, context/class components, timers, 3D viewports, precise
fonts not installed locally, image slicing, rich text and some sizing behavior need Studio or
future implementation. Invalid/missing modules produce explicit errors. Preview
images use `/react/image/`: original image bytes when available, otherwise public
Roblox thumbnails (reported as an approximation). Thumbnail bytes are cached for
24 hours and concurrent requests for an asset are combined. Moderated/private
assets without a public thumbnail still show an explicit diagnostic. Original
asset requests for other BuildKit modes are unchanged.

On Windows the preview reads Fredoka One, Source Sans Pro and the standard image
placeholder from an installed Roblox content directory. No font files are copied
into the repository. `BUILDKIT_ROBLOX_CONTENT_DIR` can specify a content directory
on other setups. Missing fonts fall back explicitly. Image tint, text gradients,
list anchors and axis-relative padding, focus events, editable text and scrollbar
styling are supported. DOM nodes are retained during updates to preserve focus,
scroll position and pointer interaction. General effects and 3D remain Studio-only; supported stroke-ref sizing effects run in the preview.

Only ModuleScript sources are loaded. `.legacy`, `.client`, and `.server` entry
scripts are excluded. No UI Labs source is incorporated. This is a compatible
story workflow with an independent preview implementation. The worker is stopped
after 12 seconds if compilation/rendering stalls. Module and node counts are bounded.

Run `npm run test:react-browser` for browser and isolated HTTP/MCP integration checks. To also
exercise a local project, set `BUILDKIT_REACT_TEST_ROOT` to its Synced directory and
optionally `BUILDKIT_REACT_TEST_STORY` to comma-separated story paths. This test
does not run Studio, install the plugin, or request real asset images.

Open [UI Creator](http://localhost:8642/ui.html) while BuildKit is running, or choose
**HUD** in the browser toolbar. The URL uses the default viewer port; substitute
your `BUILDKIT_VIEWER_PORT` if configured. UI Creator is independent of the 3D Stage:
editing a UI document does not change your staged models or publish to Studio.

### Design, connect, and try

1. Start with **New UI**, load a saved document, or import portable JSON from the
   **Library**. Save the current document before replacing it.
2. Use **Connections** to organize panels and connect their interactions. Select
   nodes in Explorer and use **Edit** and the inspector to adjust layout, text,
   colors, gradients, images, and layers. Supported nodes include panels, labels,
   buttons, bars, lists, grids, icons, inputs, dividers, and spacers.
3. Use **Try** to exercise buttons and inputs. Interactions update preview state
   with set, increment, and toggle actions; bindings drive supported text, value,
   and visibility properties. **Reset preview** restores the starting state.
4. Use **Positioning** to arrange panels by their connection depth, automatically.
   Starting panels occupy layer 1; their connected destinations occupy layer 2, and so on.
   The deepest imported UI determines the total: 2-layer and 4-layer UIs share four layers,
   not six. Shared destinations use their deepest forward path; cyclic return links do not
   add infinite layers. Only the immediately previous layer is translucent; all others are hidden.
   **Explorer mode → UIs and layers** groups each UI and its panels by depth. Its eye buttons
   hide panels only in the current editor view, never in the document, exported UI, or Try mode.
   Use **Open UI library → Add to Positioning** to append another HUD without replacing existing
   UIs. IDs/state/image references are remapped on collision; the saved library source is unchanged.
   The destination workspace theme applies (explicit node styles remain); differing themes warn.
   Review narrow and wide layouts, scroll overflow, and long text before publishing.

Models can inspect `rbx_ui({action:"positioningLayers"})`, list the shared library, and
use revision-guarded `importLibrary` to append a saved HUD. React linked entries use
`rbx_react_preview` actions `libraryList`, `librarySave`, and `libraryLoad`.

The **Show movement guide** control is available only for the selected **Mobile** preset,
not PC or Console. These presets describe the target player device, not the browser host.
Models should call `rbx_ui({action:"hudLayout",device:"mobile"})` before positioning.
The response gives full-screen pixel reservations for basic Roblox HUD and can check
`placements:[{id,x,y,width,height}]` for overlaps. `state`/`document` include default
guidance too. Set `avoidDefaultHud:false` only when the user explicitly requests ignoring
or replacing the default HUD; `ignoreInset` alone does not opt out. Leave a gap around
interactive controls. Preview rectangles and the 42px editor content offset are estimates,
not runtime measurements. Use Roblox's [screen insets](https://create.roblox.com/docs/ui/on-screen-containers)
and client-side `GuiService:GetInsetArea(Enum.ScreenInsets.CoreUISafeInsets)` for real
device bounds, then verify chat, inventory, health, optional menus and touch controls in Play mode.

The **Data** menu exposes the document and preview state for direct editing.
Undo/redo and History support iteration; server revision checks prevent stale
edits from silently overwriting newer work. Preview state is a simulation, not
authoritative Roblox inventory, currency, purchases, or player data.

### Save and export

The Library provides **My Library**, **AI Library**, **Recent**, categories, and
an **Images** collection. Save reusable UIs locally or export selected work:

- **Portable JSON** preserves the supported editable document for reimport.
- **React-Lua** exports source for the supported UI, including a controlled view,
  a demo state wrapper, and an optional mount/unmount example. Review diagnostics
  and integrate React/ReactRoblox through your project's existing package layout.
  Export does not install dependencies or import arbitrary React source back into
  the editor. The selected default export format is saved separately from upload
  credentials and does not change how **Send to Studio** publishes.

### Shapes, textures, depth, and animation

The selected node's inspector includes **Transform & compositing**, **Shape &
background texture**, **Outline, shadow & highlight**, and **Animation timeline**.
Controls appear only for relevant node types. Shape presets include circles,
triangles, diamonds, stars, polygons, and closed absolute `M/L/Q/C/Z` paths in a
0–100 coordinate box. Backgrounds accept imported images or editable checker,
dots, stripes, diamonds, and studs patterns. Color controls reuse the color wheel.

Animation clips share keyframe times across property tracks. Animate position
offset, size, rotation, opacity, colors, border width, corner radius, texture
offset/opacity, or gradient angle. Triggers include mount, show, hide, hover/focus,
press, action clicks, and scalar state changes. Use delays to sequence clips,
easing for interpolation, and repeat/alternate for loops. Hide clips cannot loop
forever: Connections blocks input immediately and hides the panel after its exit
clips finish. Scrub, Play, Stop/reset, and reduced-motion preview do not save
sampled values into the document. Locks prevent moving/resizing a node or its
descendants in the editor; they are not a security boundary for model edits.

These fields survive JSON/library/history and are accepted by `rbx_ui` document
edits. Native publication and React export share `UiEffects`; exported effects
include a companion `.effects.luau` module. React browser stories paint static
effects and preserve state bindings; run motion in HUD Try/timeline or Studio.
Native vectors use 128 scanlines, soft shadows use expanded silhouettes, and
native opacity multiplies individual descendants rather than flattening a group.
An ellipse container mask uses Roblox rounded clipping (circular on square
containers, capsule-shaped otherwise). Native procedural surfaces are capped at
8192 pieces per node; increase tile size or use an uploaded image for dense art.
Browser and native rendering are separate verification targets.

### Send to Studio

With the BuildKit plugin connected to the intended place, **Send to Studio**
publishes native Roblox UI and supported runtime interactions. It is an explicit
live-place change, separate from exporting React-Lua. Image publication needs
usable Roblox assets; configure the Open Cloud key and creator in **Settings**
when uploading local images, and check asset availability/moderation results.
Never assume a local image preview means the image is ready in Roblox.

Test the published UI in Studio Play mode, including input, respawn, and actual
game-state integration. Browser preview does not prove engine rendering parity
or replace server-side validation of gameplay actions.

Agents use `rbx_list_tools({query:"UI"})`, then
`rbx_enable_tools({names:["rbx_ui"]})`. The live `rbx_ui` schema covers document
state, guarded edits, rendering, library/image operations, JSON/React export,
settings, and native publication. Read the current revision before mutations.

## Main tools

The MCP manifest is the source of truth for exact arguments. Most work starts with:

Only the core map/view/edit/reload tools, status, QA/checkpoint, and the discovery helpers are
listed at startup. Search the full catalog with `rbx_list_tools({query:"terrain"})`, then call
`rbx_enable_tools({names:["rbx_terrain"]})`; the server sends `tools/list_changed` so connected
clients can refresh their available tools.

| Tool | Purpose |
|---|---|
| `rbx_map` | Compact, filtered read of the live place. |
| `rbx_view` | Frame and compose one or more views with temporary visibility changes. |
| `rbx_apply` | Atomic bulk edits selected by target or filter. |
| `rbx_place` | Deterministic place/line/grid/ring/scatter placement from Studio prefabs. |
| `rbx_qa` | Geometry checks including gaps, overlaps, z-fights, and anchoring. |
| `rbx_dev_reload` | Rebuild and replace a stale BuildKit server process. |

Related map tools are `rbx_map_status`, `rbx_map_apply`, `rbx_map_auto_apply`, and
`rbx_ground_part`. Stage tools cover isolated builds, history, import/export, library
presets, and commits. Studio tools cover build/edit/batch operations, terrain, constraints,
sounds, GUI, tags, attributes, scripts, checkpoints, navigation, capture, and inspection.
`rbx_conformance` creates or compares measurable scene profiles, and `rbx_scene_dump`
refreshes the browser Mirror.

## Capture behavior

Prefer `rbx_stage_render` while building in Stage. It frames geometry directly in the
browser without moving Studio's camera. Start with one useful angle; frame a changed prop
with `opIndex`, or request a smaller overview with `width:480, height:320`. Defaults are
800×600. Increase resolution when checking fine seams; do not rely on thumbnails for QA.

Agent Stage calls on the same viewer port share the viewer owner's state. Adds, clears,
and repairs update the Stage view automatically; generator-file changes update library previews, preserving the
camera and panel layout. Pending user edits are allowed to finish first; failed,
unacknowledged edits are retained instead of overwritten. Mirror keeps its own autosync.
Different viewer ports intentionally remain independent.

Follow the [verification contract](skills/buildkit-mirror/references/verification.md):
use fresh Mirror and native readback for spatial checks, native captures for requested
appearance checks, and Play tests for changed runtime behavior. For native appearance capture:

1. call `rbx_frame` to calculate camera coordinates;
2. pass those coordinates to the official Roblox Studio MCP `screen_capture` tool.

That path renders the viewport without Studio chrome and works while Studio is in the
background. `rbx_view` and `rbx_watch` use the Windows screen-grab fallback because they
compose temporary scene state or timed frames inside one call. Studio must be visible for
those tools. The fallback uses the plugin's
`CurrentCamera.ViewportSize` to crop to the 3D viewport when possible and returns the full
Studio client area only when the crop cannot be resolved.

`rbx_library_save`, `rbx_library_list`, and `rbx_stage_commit` now return compact metadata
or QA summaries by default. Both MCP and browser commits require a reviewed preview,
explicit `mode` (`append` or `update-existing`), stable `buildId`, expected target existence,
and matching Stage epoch/revision. The preview binds a one-use token to the exact payload
and Studio target; a missing update target fails. Use
`detail:true` for full output, and `file:"Preset.json"` on library list to fetch only one
preset's geometry.

To keep agent context small: use `rbx_stage_status` summaries before requesting images;
use limited `rbx_stage_qa` results for measurements; inspect only changed regions during
iteration; save reusable props in the library instead of repeating full part lists; and
return artifact paths plus compact findings from subagents. Batch independent work, but
remember that multiple images still cost image tokens. Savings depend on the model's
image processing and harness—PNG compression and fewer tool calls do not by themselves
guarantee lower token usage. Finish with the spatial, appearance, and runtime checks
required by the changed surfaces and the task's existing scope.

### Universal renderer video

Video capture is model-only, with no editor button or dialog. Models can choose MP4/WebM/GIF,
landscape, portrait, square or 1080p, FPS, start and duration. It captures the renderer,
not editor chrome. Grid/selection helpers are hidden by default; turntable is optional.
Animation camera tracks take precedence over an explicitly supplied camera.

Agents can call `rbx_render_video` with `source:"vfx"|"animation"|"director"|"avatar"|"stage"`.
Pass `document` for an explicit effect/project/scene/outfit; Stage requires `session`
and reads that shared session. An omitted VFX document uses the starting composition;
an omitted animation document loads the saved project. Studio is never changed.

```sh
npm run render:video -- --source vfx --input effect.json --format mp4 --duration 4.5
node scripts/render-video.mjs --source animation --input idle.json --fps 30
node scripts/render-video.mjs --source stage --session my-stage --turntable --duration 6
node scripts/render-video.mjs --format-input preview.mp4 --format gif --layout square --fit contain
```

For a custom scene or an already-prepared Puppeteer page, reuse the same encoder:

```js
import { captureViewportVideo, formatVideo } from "./dist/video-render.js";
const clip = await captureViewportVideo(page, { duration: 6, fps: 30, width: 960, height: 540 });
const gif = await formatVideo(clip.video, { format: "gif", fps: 15, width: 640, height: 360 });
```

Every `createViewport()` instance exposes `captureFrames(options, async frame => …)`.
Use `view.setCaptureSource({duration:()=>seconds, snapshot, renderAt, ready, restore})`
for custom timelines; `options.renderAt(time)` can also override sampling. The encoder
finds the view on `canvas.buildkitViewport`; pass `selector` when a page has multiple
canvases. `frame` contains `index`, exact `time`, `width`, `height`, and a PNG `dataUrl`.
Mark custom editor adornments with `object.userData.captureExclude = true`.

Frames are sampled at `start + index / fps`, with backpressure and no dropped frames.
Capture waits for VFX textures and fails if they cannot load; it restores the viewport,
camera, playback and playhead even after an error. It writes unique directories under
`.buildkit/exports/videos/` with the video, midpoint poster and capture settings.
Requires **FFmpeg** on PATH (or `BUILDKIT_FFMPEG`); no new npm dependency.
Clips are silent, capped at 120 seconds, 60 FPS and 1080p total pixels. Fractional
durations round up to a whole frame; the returned `encodedDuration` reports that length.
GIF timestamps have centisecond precision; use MP4/WebM for exact playback timing.
`formatVideo` can letterbox (`contain`) or crop (`cover`) existing local files.
This is browser-preview footage, not native Roblox runtime verification.

## Settings and local files

Open **BUILDKIT → Universal Settings** at the top left of any Workbench page.
The centered modal takes priority over the page and replaces the old HUD Settings
panel and Avatar cookie-entry controls. Existing configuration is reused, including
the Open Cloud key, creator, `.ROBLOSECURITY`, generation endpoints and bridge settings.
Credentials are write-only: blank password fields retain them, and clearing the
cookie requires the explicit checkbox. The website stores accepted configuration in
`~/.buildkit/config.json`; override that directory with `BUILDKIT_CONFIG_DIR`. Open Cloud
keys are never written into a place file. Creator ID and local generation endpoints are
user settings and have no machine-specific account defaults. The Studio plugin itself
has no credentials settings UI; its buttons toggle the bridge connection and open the Forge selection and shared Library windows.

Generated data defaults to the checkout's Git-ignored `.buildkit/` directory, separate
from private configuration: avatar/VFX libraries, Director shots, UI documents, saved
animations, Forge scenes/images, telemetry, exports, and captures. Generators and existing asset/library
folders remain inside the checkout. `BUILDKIT_DATA_DIR` explicitly overrides the data
root; `BUILDKIT_UI_DIR` can relocate the UI workspace. On first startup, known legacy
stores are copied from the private config directory without overwriting existing data;
originals are retained. Credentials, environment files, and links are excluded.
Browser exports save here; an explicit download is an additional user-selected copy.
Keys are not included
in UI exports, and settings reads report whether a key is set rather than its value.

Personal generators, library/spec data, drafts, exports, and local tooling artifacts
are ignored by Git. A fresh checkout contains no personal generator scenes. Keep
private UI exports in those local data folders; deliberately share only the selected
export. Git ignore rules do not protect a ZIP of the entire working directory or
remove content from earlier commits.

Set `BRIDGE_TOKEN` or `bridgeToken` in the config file to require the same token at the
plugin boundary. The bridge remains localhost-only, but without a token any local process
can call it.

The optional `rbx_gen_mesh` tool is registered only when
`pipeline/gen_to_roblox.py` exists. That local pipeline requires ComfyUI, Hunyuan3D,
Blender, Roblox Open Cloud credentials, and its own environment configuration. Normal
clones do not include it and otherwise run unchanged.

## Agent skills

Use the setup commands above to install [skills/](skills/) with their declared companion
folders and licenses. For manual installation, copy the selected folders plus their
dependency closure from [skills/manifest.json](skills/manifest.json). A building-only
copy can read missing Mirror guidance via `rbx_guidance`; its entrypoint provides the
exact paths. The skills do not require a personal checkout path.

| Skill | Focus |
|---|---|
| `buildkit` | Portable entrypoint and feature-to-specialist routing. |
| `roblox-building` | Generator/Stage building, scoped Studio edits, geometry and traversal QA. |
| `roblox-gui` | UI Workbench documents and export/publication, plus native Roblox GUI reference. |
| `buildkit-ui-design` | Visual hierarchy, responsive layout, interaction states, and preview review. |
| `buildkit-studio-mcp` | Tool discovery, place targeting, Stage/Studio boundaries, and readback. |
| `buildkit-mirror` | Fresh Studio spatial previews, object locations, scoped coverage, and fidelity limits. |
| `buildkit-tooling` | Portable setup, file/Studio source of truth, script sync, and React-Lua integration. |
| `buildkit-character-animation` | Avatar outfits, joint/camera tracks, project export, and sequence insertion. |
| `buildkit-animation-craft` | Fluid motion, rig-aware bending, pose advisories, props, and attached/world VFX. |
| `buildkit-director` | Cast, poses, props, shot composition, and image capture. |
| `buildkit-forge` | Isolated model icons, camera framing, image effects, batch review and image-library exports. |
| `buildkit-vfx` | Emitter/Beam/Trail presets, curves, export, and integration. |
| `buildkit-react` | Workspace/HUD stories, linked library entries, and preview limits. |
| `buildkit-testing` | Input QA, bounded Studio tests, telemetry, and release evidence. |
| `buildkit-gameplay` | Guarded script edits, lifecycle/authority, and gameplay scaffolds. |
| `roblox-extreme-quality` | Reference-driven, specification-based visual iteration. |
| `roblox-build-subagents` | Isolated Stage workers, library handoff, and coordinator-only integration. |

The building and GUI skills are updated in place; the `buildkit-*` skills
are additional focused workflows, not replacement copies of those skills.

## Development

`rbx_status` reports the running MCP server, actual bridge/viewer owners and endpoints,
build Git commit/timestamp, and each loaded plugin revision/session. Compare
`matchesBridgeBuild` to detect a server/plugin build mismatch, then inspect both identities;
unknown metadata is reported explicitly.
Build provenance is stamped into artifacts and captured at process/plugin load, so a
new checkout HEAD or copied plugin file cannot impersonate a reloaded component.

```powershell
npm ci
npm run build
npm test
```

`plugin/src/*.luau` is the plugin source of truth. `plugin/BuildKitPlugin.rbxmx` is the
generated install artifact. `node scripts/gen-rbxmx.mjs --check` verifies that it
matches source without rewriting its original build provenance; CI runs this check.
The tracked tests cover
the bridge and HTTP/MCP server, stores and schemas, Studio contracts, and real-browser
workbench interactions, including animation, telemetry deletion, and renderer cleanup.
CI builds TypeScript, runs tests on Windows and Linux, exercises React JSPI and Asyncify,
audits dependencies, checks plugin scope/artifacts, and runs Selene. Live Studio behavior
still requires Studio verification; browser previews do not establish native parity.

See [CONTRIBUTING.md](CONTRIBUTING.md) and the installable skills under [skills/](skills/).

### Runtime verification and resource limits

The custom JSPI and Asyncify builds are exercised in Chromium workers, including
protected pcall/xpcall continuation, a generated 1,801-host tree, component cleanup,
on-demand module compilation, and TextBox Enter versus ordinary blur. Force a
variant with `?runtime=jspi` or `?runtime=asyncify`; normal use selects by browser
capability. Chromium is the verified browser; Firefox/Safari are not certified by
these tests. CI runs both variants on the existing OS matrix. See the vendor
BUILD.json and BUILDKIT-NOTICE.md for pins, checksums, flags, licenses, and rebuilds.

WASM starts at 32 MiB and is capped at 128 MiB; serialized reports are capped at
8 MiB. Only required modules compile, so an unused file's syntax error does not
break the selected story. Removed or replaced components release their hooks,
refs, and supported subscriptions. Effects outside the stated subset remain skipped.

Captures/actions have an eight-operation queue. Image loading permits six active
loads and 256 distinct pending entries, streams downloads under an 8 MiB limit,
and validates original-image as well as thumbnail redirects. Browser image caches
are limited to 256 images / 64 MiB, revoke object URLs and abort loads on story
reload, and bound retained gradient variants to 32 entries / 32 MiB. These are
resource guards, not a security-sandbox guarantee.
