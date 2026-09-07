# roblox-buildkit

BuildKit is an AI-first way to build Roblox scenes: it gives an agent a compact tool surface,
visual feedback, and batch edits instead of forcing it to guess coordinates through long chains
of raw Studio commands.

## Why BuildKit stands out

- **Fewer tokens at startup.** Only core tools and discovery helpers appear initially; specialist
  tools load on demand, keeping irrelevant schemas out of the agent's context.
- **More work per call.** `rbx_apply`, `rbx_batch`, and `rbx_place` combine edits, placement
  patterns, and undoable operations, reducing round trips.
- **Visual truth, not blind generation.** `rbx_map` reads the live place as data, `rbx_view`
  composes inspection views, and `rbx_qa` catches gaps, overlaps, z-fights, and loose geometry.
- **A real editing loop.** Build in isolated Stage sessions, sync to Mirror, inspect from multiple
  angles, then apply verified changes to Studio.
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
- a browser UI Creator with Connections, Positioning, and a personal UI/image library;
- generator files, reusable library presets, and agent skills.

## Requirements

- Windows 10 or 11
- Node.js 22 or newer
- Roblox Studio
- An MCP-compatible AI agent that can register a local stdio server
- the official Roblox Studio MCP separately installed when using its clean
  `screen_capture` and `execute_luau` tools

## Install

```powershell
git clone https://github.com/zouploop/Roblox-BuildKit.git
cd Roblox-BuildKit
npm install
npm run build
npm run setup
```

`npm run build` compiles `src/`, regenerates `plugin/BuildKitPlugin.rbxmx`, validates the
plugin module graph, and copies the plugin into `%LOCALAPPDATA%\Roblox\Plugins` when that
folder exists. If automatic installation is skipped, copy
`plugin/BuildKitPlugin.rbxmx` into the folder opened by Studio's **Plugins → Plugins
Folder** command.

`npm run setup` resolves this checkout's absolute `dist/index.js` path and registers the
`roblox-buildkit` stdio server with the local agent integration at user scope. It replaces a
stale user-scoped BuildKit entry after the checkout moves. If that integration is unavailable,
it prints the exact command to adapt for your agent instead. Use `npm run setup -- --print` to
print without changing configuration. This command does not install or modify the separate
official Roblox Studio MCP.

Restart Studio after the first build. The **BuildKit** toolbar button starts enabled; its
highlighted state means the plugin is polling. The plugin and MCP server may start in
either order and reconnect automatically.

## Architecture

```text
Agent --stdio--> MCP server --HTTP long-poll--> BuildKitPlugin --edits--> Studio
                         |
                         +--SSE/HTTP--> browser Stage, Mirror, and UI Creator
```

The bridge listens on `127.0.0.1:44760`; the browser viewer listens on
`127.0.0.1:8642`. Override them with `BUILDKIT_PORT` and `BUILDKIT_VIEWER_PORT`.
`start.bat` is the self-locating standalone launcher. It force-stops any process listening
on the configured bridge port (44760 by default), verifies the port is free, then starts
BuildKit. Save Stage work first: a terminated server loses its in-memory state. If the
port cannot be released, startup stops with an error. An MCP-compatible agent normally
starts the server process itself.

## Browser workflow

Open <http://localhost:8642/stage.html> while the MCP server is running.

The colored dot at the upper left shows the connection state. Use **Builder** to
switch between **Stage**, **Mirror**, and the **Avatar** builder, or **HUD** for UI
**Connections** and **Positioning**. Options shows the last successful sync time.

### Stage

Stage is the editable construction bench. Every `generators/*.js` file exports a
synchronous `generate(args)` function that returns validated build operations. The server
watches those files, keeps the last good result after a bad edit, and broadcasts updates
to the page. Generator visibility overrides are persisted per Stage session in the
user-local `BUILDKIT_CONFIG_DIR`; new generator files default enabled, and clearing Stage
removes manual ops while keeping enabled generator source outputs live.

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

- Choose **Move**, **Rotate**, or **Scale** in the toolbar, or press **F**, **R**, or **G**.
  Drag the gizmo on the selected object. A multi-selection transforms around its shared
  center; multi-object scaling is uniform.
- Edit supported values in Properties. Double-click a name in Explorer to rename it.
- **Group** combines selected parts from different props. **Ungroup** makes selected parts
  standalone. You can also drag a child part in Explorer onto another prop, or onto Stage,
  to reparent it.
- **Lock** prevents accidental editing of the selection. **Delete** removes the complete
  selection. **Ctrl+C**, **Ctrl+V**, and **Ctrl+D** copy, paste, and duplicate.
- Generator-owned objects regenerate from their source file and cannot be edited directly.
  Select one or more and click **Detach** to turn those generator outputs into manual Stage
  objects in one undoable action; the HTTP route accepts the compatible `{name}` or normalized
  `{names}` form and rejects the whole selection if any owner is unavailable.
- **Ctrl+Z** undoes; **Ctrl+Y** or **Ctrl+Shift+Z** redoes. The History panel shows the
  action queue, and clicking an older entry restores that Stage state.

#### Library, replay, and Roblox

The Library reads shareable presets from `library/`. Generator entries also live in the
Library panel and can be enabled or disabled there.

- **My Library** contains user presets. Select one or more Stage objects, enter a name and
  optional category, then click **Save**. **Import preset** accepts a shared
  `.bkasset.json`; **Export** downloads a preset for another user.
- **AI Library** contains agent-saved presets and generator entries. Clicking **Add** places
  the complete preset at the center of the current renderer view and selects it.
- Presets may carry named assembly sockets (`name`, local `pos`, and XYZ `rot`). Socket metadata
  round-trips through save/import/export; omitted sockets preserve an existing preset and `[]`
  clears them. `rbx_socket_align` is a read-only transform/residual calculator.
- **Recent** saves or restores complete Stage snapshots and can export a `.bkstage` file.
- **Build** replays the construction order without changing Stage. Use the slider to scrub
  through the build, or enable **auto** to replay after Stage changes.
- **Port to Roblox** sends the enabled Stage snapshot to Studio. This is the point where
  Stage work changes the live Roblox place.

#### Panels and options

Open **Options → Panels → Issues** for Stage seam checks. Stage changes automatically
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
geometry; see `generators/README.md` for their arguments.

Drag any panel by its title. Drop it on the highlighted left, right, top, or bottom docking
area; dropping another panel into the same area creates tabs. Drag a highlighted resize
edge to resize the panel, or leave it floating and resize it from its edges. Close panels
with **×**, then restore them from **Options → Panels**. The renderer automatically uses
the space left by docked panels, and the same layout is reused in Stage and Mirror.

**Options** also controls editable-versus-solid CSG rendering, Smart select, panel
visibility, and **Force sync**. Force sync reloads the latest accepted Stage state and
library data; it refuses to overwrite a newer transform that is still being applied.

Headless prop workers use separate Stage sessions (maximum six) through
`rbx_stage_build`, `rbx_stage_status`, `rbx_stage_inspect`, `rbx_stage_render`, and `rbx_stage_clear`, then save
winners with `rbx_library_save`. Those sessions do not touch Studio until explicitly
committed.

### Mirror

Choose **Builder > Mirror**, or open <http://localhost:8642/stage.html?mirror=1>. Mirror is a
read-only reflection of the live Studio place and exposes only its hierarchy Explorer.
Camera and selection controls are the same as Stage, but Mirror intentionally has no
Properties, Library, History, transform gizmos, or preview/edit toggle. Use Studio or
`rbx_apply` to edit live instances.

Select a part, union, or Model in Explorer and click **Copy to stage** to append the entire
selection at the center of Stage. In **Options → Map ground**, **Use selected** marks the
selection as the ground target for map placement; **Clear** removes it. Plugin-side live
sync starts enabled at a 1500 ms interval; Mirror **Options** exposes the autosync toggle,
the sync interval (100–60000 ms), and the authoritative maximum parts
limit (1–20000); higher limits may reduce responsiveness. Changes are pushed to the connected Studio plugin and
take effect on the next normal Mirror sync. If an options request reports a stale plugin,
restart Studio. When autosync is paused, changing the limit refreshes only the current snapshot.
Use **Options → Force sync** to request an immediate refresh.

### Avatar builder

Choose **Builder > Avatar**, or open <http://localhost:8642/avatar.html> while the MCP
server is running. Search the avatar catalog, equip clothing, accessories, and animations,
then tune the rig (R15/R6), body scales, and skin tone in the Appearance panel while the
3D preview updates. **Import** copies what any Roblox user is wearing into the editor;
named outfits can be saved and reloaded later.

Click **Insert into Studio** to build the outfit as a real character rig in the connected
place (via `rbx_avatar_insert`). The Visibility toggles hide the head and face texture in
both the preview and the inserted rig. The editor remembers your last avatar between visits.

## UI Creator

### React Lua stories (browser preview)

Open **HUD → React stories** or [React stories](http://localhost:8642/react.html).
This mode reads existing `.story.luau` files and renders an approximate 2D preview
in the browser. It makes **no Studio/MCP round-trips for rendering**. Agents edit
the original synced scripts; the browser detects content changes and reloads.
Use Studio for final visual and interaction verification.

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

Run `npm run test:react-browser` for the browser-only integration check. To also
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
4. Use **Positioning** and **Import from Connections** to arrange starting panels
   at their in-game positions without duplicating or deleting the underlying UI.
   Review narrow and wide layouts, scroll overflow, and long text before publishing.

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
repairs, and generator-file updates rebuild the Stage view automatically, preserving the
camera and panel layout. Pending user edits are allowed to finish first; failed,
unacknowledged edits are retained instead of overwritten. Mirror keeps its own autosync.
Different viewer ports intentionally remain independent.

For final Roblox materials, lighting, CSG, and runtime verification, the clean Studio path is:

1. call `rbx_frame` to calculate camera coordinates;
2. pass those coordinates to the official Roblox Studio MCP `screen_capture` tool.

That path renders the viewport without Studio chrome and works while Studio is in the
background. `rbx_view` and `rbx_watch` use the Windows screen-grab fallback because they
compose temporary scene state or timed frames inside one call. Studio must be visible for
those tools. The fallback uses the plugin's
`CurrentCamera.ViewportSize` to crop to the 3D viewport when possible and returns the full
Studio client area only when the crop cannot be resolved.

`rbx_library_save`, `rbx_library_list`, and `rbx_stage_commit` now return compact metadata
or QA summaries by default. Stage MCP commits require explicit `mode` (`append` or
`update-existing`) and stable `buildId`; the legacy HTTP viewer commit defaults to an
idempotent `update-existing` root per Stage session when those fields are omitted. Use
`detail:true` for full output, and `file:"Preset.json"` on library list to fetch only one
preset's geometry.

To keep agent context small: use `rbx_stage_status` summaries before requesting images;
use limited `rbx_stage_qa` results for measurements; inspect only changed regions during
iteration; save reusable props in the library instead of repeating full part lists; and
return artifact paths plus compact findings from subagents. Batch independent work, but
remember that multiple images still cost image tokens. Savings depend on the model's
image processing and harness—PNG compression and fewer tool calls do not by themselves
guarantee lower token usage. Keep a final whole-map and Studio verification pass.

## Settings and local files

The website settings UI stores accepted server configuration in
`~/.buildkit/config.json`; override that directory with `BUILDKIT_CONFIG_DIR`. Open Cloud
keys are never written into a place file. Creator ID and local generation endpoints are
user settings and have no machine-specific account defaults. The Studio plugin itself
has no settings UI — its toolbar button only toggles the bridge connection.

UI documents and the UI library default to user-local storage under that config
directory. `BUILDKIT_UI_DIR` can relocate the UI workspace. Keys are not included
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

Copy an individual folder from [skills/](skills/), including its license when
present, into your agent's configured skill directory. The skills use live BuildKit
tool discovery and do not require a personal checkout path.

| Skill | Focus |
|---|---|
| `roblox-building` | Generator/Stage building, scoped Studio edits, geometry and traversal QA. |
| `roblox-gui` | UI Workbench documents and export/publication, plus native Roblox GUI reference. |
| `buildkit-ui-design` | Visual hierarchy, responsive layout, interaction states, and preview review. |
| `buildkit-studio-mcp` | Tool discovery, place targeting, Stage/Studio boundaries, and readback. |
| `buildkit-tooling` | Portable setup, file/Studio source of truth, script sync, and React-Lua integration. |
| `roblox-extreme-quality` | Reference-driven, specification-based visual iteration. |
| `roblox-build-subagents` | Isolated Stage workers, library handoff, and coordinator-only integration. |

The building and GUI skills are updated in place; the three `buildkit-*` skills
are additional focused workflows, not replacement copies of those skills.

## Development

```powershell
npm install
npm run build
npm test
```

`plugin/src/*.luau` is the plugin source of truth. `plugin/BuildKitPlugin.rbxmx` is the
generated install artifact and CI verifies that it matches. The tracked core tests cover
the TypeScript bridge, configuration, capture invocation, GUI schemas, sync mapping, and
tool registration. CI also type-checks TypeScript, audits dependencies, checks plugin
scope/contracts, and runs Selene; live Studio behavior still requires Studio verification.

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

The external Assets catalogue's earlier fixed-WASM-heap failure is resolved: it
loads 1,737 hosts with the custom runtime. Automatic sizing, fallback fonts, and
text truncation still affect its appearance. The original 102-test count included
six pre-existing local Vitest files; the two distributable React Vitest files now
contain ten tests. Browser/server regressions run separately.
