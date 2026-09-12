---
name: buildkit-react
description: Preview and code React-Lua stories in BuildKit, connect a synced workspace, preview generated HUD stories, and save linked React library entries or export HUD components.
---

# BuildKit React Stories

Use `rbx_list_tools` and `rbx_enable_tools` to discover `rbx_react_preview` and,
for generated HUDs, `rbx_ui`. Read current state before changing the shared selection.

## Choose the source

- **Existing handwritten UI:** select `source:"workspace"` with an absolute synced
  workspace `root`. Read `state` for discovered stories; select an exact returned
  service-relative path ending in `.story` (no `.luau` extension in the module ID).
  Files need recognized service ancestors. Only ModuleScript sources load;
  `.client`, `.server`, and `.legacy` entry scripts are excluded.
- **Declarative HUD:** build/edit through `rbx_ui`, then use
  `{"action":"render","source":"hud","width":1100,"height":720}`.
  Do not pass a workspace root for this mode. This generates a story from the shared
  HUD document without rewriting handwritten source. Connections/Positioning and
  the embedded HUD builder still edit the same canonical HUD document.

`select` changes preview selection or scalar `controls` (string/number/boolean).
Use the current string `expectedRevision` to guard changes. `render` can select and
capture in one call; later renders reuse selection and read fresh files. Selection
is shared per viewer server and held in memory, not an isolated agent workspace.
Coordinate concurrent work and reconnect after a restart.

## Code within the actual preview contract

The worker runs Luau with a browser React compatibility subset, **not ReactRoblox**.
Function components, fragments, basic state/reducer/ref/memo/binding APIs, scalar
story controls, service-relative requires, common 2D hosts, and basic layout/input
are supported. Reuse a working project story's return shape and require paths.
Never translate it to React JavaScript or silently replace package versions.

Refs are limited host mocks. General effects/timers, Roblox services, arbitrary
Instance creation, context/class components, advanced controls, and 3D ViewportFrames
are not covered. Some stroke-sizing effects are supported; that does not imply
general effect support. Fonts, images, rich text, slicing, and layout may differ.
Inspect verification notes even when execution succeeds. Public thumbnails or
labeled placeholders are approximations, not verified original assets.

Use story controls and actual pointer/input interactions for visual states. Avoid
moving game authority into story/demo reducers. Unsupported behavior should retain
its real Roblox implementation with a clear preview limitation, not be deleted
solely to make the browser pass. Final integration needs a Studio runtime check.

## Shared library and export

`libraryList`, `librarySave`, and `libraryLoad` use the shared UI library. A saved
React entry links its workspace root, story path, and controls; it is **not a copy
of source** or a portable standalone HUD. Moving/deleting source can break it.
Only selected workspace stories use React `librarySave`; save HUDs via `rbx_ui`.
Use the returned kind/ID to load React entries through the React tool.

`rbx_ui` `exportReact` emits source artifacts, not installed dependencies or Studio
publication. `includeStory:true` adds a story; `includeMountExample` controls the
mount/unmount example. Review diagnostics and any effects companion module, keep
generated files together, resolve real React/ReactRoblox dependencies, and preserve
unmount cleanup. `placeholderImages:true` permits labeled missing-image placeholders;
it does not upload images. Preview state is excluded unless explicitly requested.

For HUD placement, call `rbx_ui` `hudLayout` for the target device and dimensions.
Reserved rectangles are estimates. Verify controls, focus, scrolling, long text,
safe areas, close/reopen, and respawn in the intended runtime before claiming parity.

In generated-HUD reviews, compare actual button wrapping, alignment, and borders
against the HUD capture, not just node positions. The complex equipment field
case passed pointer/state checks yet clipped names and showed extra borders in
React. Inspect exported host properties and preview diagnostics before attributing
differences to the browser; retain separate native verification. A successful
render or an `AutomaticSize` approximation warning is not visual parity.
