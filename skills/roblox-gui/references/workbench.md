# BuildKit HUD, Connections, Positioning, and libraries

## Canonical document and revision

Discover `rbx_ui`, read `state`/`document`, and keep the numeric revision. All guarded
mutations use the latest `expectedRevision`; after a conflict read/reconcile again.
The HUD editor, Connections, Positioning, and generated React HUD use the same
document. They are not independent canvases. A saved library item is separate from
the active document. Preserve user work before replacing/loading a whole document.

UiDocument v1 has `version`, `id`, `name`, optional `theme`, `root`, `initialState`,
`interactions`, `bindings`, `images`, optional `connections` and `positioning`.
Every node ID must be unique. Supported types: panel, label, button, bar, list,
grid, icon, input, divider, spacer. Containers own their children. Use one layout
owner: flow/list/grid for repetition, or `manualLayout:true` for explicit placement.

```json
{
  "version": 1, "id": "counter-study", "name": "Counter study",
  "root": {"id":"root","type":"panel","size":"320,180","padding":16,
    "children":[
      {"id":"count","type":"label","text":"0","size":"100%,32"},
      {"id":"add","type":"button","text":"Add","size":"100%,44"}
    ]},
  "initialState":{"count":0},
  "interactions":[{"nodeId":"add","event":"click","actions":[{"type":"increment","key":"count","value":1}]}],
  "bindings":[{"nodeId":"count","property":"text","key":"count"}],
  "images":[]
}
```

Submit under `document` with `action:"setDocument"` and the current revision.
Sizes are comma-separated dimension strings (pixels, supported percentages, auto)
or the whole value `"fill"`, not `"fill,44"`. `position` is an explicit **pixel**
pair such as `"320,180"`, placed from the parent's top-left; it overrides anchor
placement. For centering, omit `position` and use `anchor:"center"` with optional
pixel `offset:"0,24"`. `position:"0.5,0.5"` means half a pixel, not 50 percent.
These are not UDim2 objects or percentage-string positions. HUD colors are RGB arrays.

A panel does not stack its children merely because it has padding and gaps. Set
`fill:"vertical"` or `fill:"horizontal"` for flow, or explicitly place every child
under `manualLayout:true`. Inspect overlaps even when input QA reports no issues:
valid control dimensions alone do not prove controls are visible or clickable.

State contains only string/number/boolean values, not nested inventory tables.
Interactions support click/input with set/increment/toggle actions; `$input`
uses the input value. Bindings target text/visible/value only. Do not invent
arbitrary callbacks, computed expressions, network calls, or enabled bindings.
`interact` exercises the bounded reducer; also test actual pointer/input dispatch.
`setState` replaces the complete preview state, including compiled panel keys;
`reset` is safer for resetting a test than rebuilding state from guessed keys.

## Connections and positioning

Connections are `{id,fromPanelId,toPanelId,triggerNodeId,hideStartingPanel}` and
compile into panel transitions. Use actual panel/button IDs; validate the whole
document so visibility keys and runtime actions stay consistent. Test close/back,
branches, and reopen rather than checking only the first forward transition.

`positioning.panelIds` identifies positioned panels; `positioningLayers` reports
derived connection depth. Imported UIs share depth layers: the deepest chain sets
the total, not the sum of all UIs' depths. Positioning layer visibility is an editor
aid, not a runtime visibility binding. Keep those responsibilities separate.

Before layout call `hudLayout` with device (pc/mobile/console), width, and height.
It returns reserved Roblox HUD rectangles and can check full-screen pixel placement
boxes. These are estimates, not measured CoreGui. Avoid them by default; only set
`avoidDefaultHud:false` for an explicit user opt-out. `ignoreInset` is not an opt-out.
Account for content origin when comparing local document bounds with screen boxes.

`importLibrary` appends a saved HUD with collision-safe IDs at the current revision;
it is not `load`, which replaces the active document. Inspect remapped panels and
connections after import. Legacy `importPositioning` exists but is not needed for
normal shared-library composition. Never manually merge two documents with colliding
node/state/image IDs and assume their interactions will remain independent.

## Library, history, and images

`list` exposes My, AI, and immutable Recent entries (`my`, `ai`, `recent`) and
categories. Read each item's kind: HUD loads via `rbx_ui`, linked React stories via
`rbx_react_preview` `libraryLoad`. `save` accepts my/ai. `createCategory` and
`setCategory` organize entries. React links require their original source workspace.

Model `setDocument` records AI/Recent generation history; browser edits are not
generation-history entries. Undo/redo/restoreHistory operate the current authoring
history and still need current revisions. Don't confuse an undo entry with a saved
portable copy or a Studio checkpoint.

Recent listing is limited to generations from the current server lifetime and resets
on restart; older durable files may remain on disk. `deleteLibrary` needs the exact
bucket and ID and moves the bundle to local trash without changing the open document
or shared images. `deleteImage` is separate. Do not conflate history immutability with
an inability to explicitly delete a saved entry.

Images use `image:<id>` references and retained PNG/JPEG sources. `importImage` accepts
an explicitly selected absolute local file; use `listImages`, `libraryImage`, and
`reuseImage` for actual reusable image IDs. Returned document summaries omit bytes.
Same-document guarded edits can hydrate matching retained IDs/mime types; a new or
mismatched document needs its own sources. Do not turn a redacted summary into a
purported self-contained backup. Use `export` for portable JSON.

Keep icons separate from text and click areas. Upload is a separate external action
using configured ownership/credentials. Check `autoUpload` settings before import
or publish; local previews and placeholders do not imply uploaded/approved assets.

## Export and runtime

`exportReact` writes source and reports fidelity/asset diagnostics. It neither
installs dependencies nor publishes React. `exportSettings`/`updateExportSettings`
only select the default json/react export format; they do not change native publish.
`save`, `export`, `exportReact`, and `publish` use authored initial state by default;
`includePreviewState:true` is an intentional override, not a default testing step.

`publish` compiles native UI/runtime for the selected Studio Edit plugin; Play-mode
publication is refused. Confirm the target and replacement scope, verify resulting
hierarchy/scripts/assets, and test in Play. Never route shop rewards through demo
state. A successful browser capture proves neither server authority nor engine parity.
