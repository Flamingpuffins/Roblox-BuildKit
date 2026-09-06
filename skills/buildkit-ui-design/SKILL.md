---
name: buildkit-ui-design
description: Design or review Roblox screen interfaces in BuildKit, including visual hierarchy, responsive layout, interaction states, and UI Workbench previews.
---

# BuildKit UI design

## Design from the screen's job

Inspect the current document and project references before changing its style.
Identify the primary action, information needed to perform it, and persistent vs
temporary content. A HUD, inventory, shop, and settings screen need not share a
modal-card composition. Preserve an established design language unless redesign
is requested; don't impose a universal palette, font, or simulator look.

- Make one primary action visually dominant. Group secondary actions near the
  content they affect; separate destructive actions and explain their effect.
- Reuse a small set of spacing, typography, surface, and state treatments. Color
  can support selection, errors, and availability but cannot be the only signal.
- Compute available width after padding and gaps before choosing column counts.
  Size controls for their real labels and input targets, not a single screenshot.
- Give each container one layout owner. Use flow for repeated content, explicit
  positioning for deliberate overlays. Check clipping, scroll reachability, long
  labels, empty/loading/error states, and safe areas on the target viewports.
- Make hover, pressed, selected, focus, and unavailable states distinguishable.
  Keep touch and gamepad usable without hover. Motion should clarify state changes;
  don't make understanding depend on animation or flashing effects.
- Use licensed, accessible image assets; placeholders must be recognizable as
  placeholders. Never invent an asset ID to make the document look complete.

## BuildKit review loop

Discover `rbx_ui` through the live tool catalog. Read its document and revision,
then change the smallest relevant subtree using the supported schema and revision
guard. Preserve user work before whole-document replacement. Use the running
viewer's `/ui.html` surface, not an assumed localhost port.

Test the primary flow and one narrow layout after each meaningful change. Inspect
both background treatment and text contrast; gradients on buttons must not turn
their text into the same gradient. Treat browser preview, exported source, and
published Roblox UI as separate verification targets. Report which was checked.
Publishing requires the intended Studio target and authorization; a design task
alone does not authorize replacing live UI or implementing commerce.
