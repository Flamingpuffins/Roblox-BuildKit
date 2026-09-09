# BuildKit UI shapes, textures, masks, and motion

These fields extend supported UiDocument nodes. They are not arbitrary CSS, SVG,
or Roblox property passthrough. Read the live `rbx_ui` schema when adding a field.

## Static styling

- `shape:{kind}` supports rectangle/ellipse/triangle/diamond/star/polygon/path.
  Polygon points and supported absolute path commands use normalized 0–100 space.
  Paths support M/L/Q/C/Z, not arbitrary SVG features or external references.
- `texture:{kind,image?,tint?,opacity?,size?,offset?,fit?}` supports image/checker/
  dots/stripes/diamonds/studs. Image references must resolve through the document.
  Fit is tile/stretch/fit/crop. Tint is RGB; size/offset are numeric pairs.
- `rotation` is degrees; `opacity` is 0–1 and composes with ancestor opacity.
  Keep background gradients separate from text color and textStroke.
- `clip` and `mask` (none/rectangle/rounded/ellipse) control descendant clipping.
  `locked` is an editor affordance, not permission or server-side security.
- `textStroke`, `dropShadow`, and `highlight` are separate treatments. Don't pile
  them on every node; preserve readable labels and a clear dominant action.

Use native shapes for simple controls/patterns. Detailed illustrative icons should
remain separate image assets. Clipping an oversized button is not a layout fix:
measure its rendered border box and reserve space for shadows and motion.

## Animation clips

Nodes carry `animations` arrays with stable clip IDs. Supported triggers are mount,
show, hide, hover, press, state, and action. `sourceId` selects a control source;
state triggers use `stateKey` and optional `stateValue`. References must exist.
Hover also supports the preview's focus treatment; it is not a substitute for
testing gamepad focus in Roblox.

```json
{
  "id":"press-feedback", "trigger":"press", "easing":"easeOut",
  "fill":"restore", "reducedMotion":"skip",
  "keyframes":[
    {"time":0,"values":{"offset":[0,0]}},
    {"time":0.08,"values":{"offset":[0,2]}}
  ]
}
```

This example belongs on an otherwise stationary control; track values are absolute,
not additive deltas. Preserve the control's real base offset when adapting it.
Times are seconds, start at zero, and frames must share the same animated properties.
Tracks support offset/size vectors, rotation/opacity, RGB bg/color/strokeColor,
strokeThickness/cornerRadius, textureOffset/textureOpacity, and gradientRotation.
Optional delay/repeat/direction control timing; easing is linear/easeIn/easeOut/
easeInOut, direction normal/alternate, fill restore/forwards, reducedMotion finish/skip.
Do not copy TweenService enum names or Animation-workspace easing objects here.

Hide clips must terminate. Runtime exit transitions block input while hiding and
finish hiding after the finite clip; test rapid close/reopen and parent/child exits.
The inspector's timeline scrub is non-saving preview, not a new authored keyframe.
Motion must not be the sole indicator of success/error or block required actions.

## Fidelity and verification

HUD Try and native exported/published runtime support motion; React browser preview
does not run the full motion/effects runtime. Exported React may include a companion
effects module: keep it with the component and verify it in Roblox. A static React
screenshot cannot certify interaction animation.

Native shape rendering has bounded approximation budgets (128 scanlines / 8192
pieces per node). Complex shapes and textures can increase instance cost. Mask
behavior and shadows are approximations; ellipse masks on nonsquare native controls
may appear capsule-like. Keep details within the supported budget and inspect the
actual Roblox output rather than promising pixel-identical rendering.

Check initial, hover/focus, press, state change, show/hide, reduced motion, and
interruption. Check containment throughout the track, not just at either endpoint.
Measure representative UI density and repeated open/close cleanup when effects are
substantial. Do not rewrite the renderer merely to author a screen.
