---
name: buildkit-ui-design
description: Create or refine Roblox screen interfaces in BuildKit, including reference-driven shops, inventories, HUDs, menus, editable assets, layout containment, and interaction previews.
---

# BuildKit UI design

## Establish the screen and visual direction

Inspect the current document and project references before changing its style.
Identify the primary action, information needed to perform it, and persistent vs
temporary content. A HUD, inventory, shop, and settings screen need not share a
modal-card composition. Preserve an established design language unless redesign
is requested; don't impose a universal palette, font, or simulator look.

If the user has not supplied a visual direction and matching their taste matters,
ask for a screenshot or a brief style preference. Do not ask again for references
already attached. If they request an original design or a quick test, choose a
coherent direction, state it briefly, and proceed rather than blocking on references.

Read [references/common-screens.md](references/common-screens.md) when designing
a shop, inventory, persistent HUD, menu/settings screen, or quest/reward flow.
Use its relevant pattern as a starting point, not a mandatory template.

## Read references as design evidence

- Separate **layout** (rows vs grid, hierarchy, density, scrolling, fixed header)
  from **visual treatment** (type, outlines, palette, texture, icon rendering).
  When asked for one reference's layout and another's style, name that mapping
  before building; do not average them into an unrelated composition.
- Identify what depicted objects actually represent before recreating them.
  Inspect an ambiguous icon closely or ask if its meaning affects the design.
  A clover is a luck symbol and a basket is a shop symbol, not arbitrary circles
  or red geometry. Decorative texture is not an interactive control.
- Copy the requested design properties, not unrelated content, video captions,
  platform overlays, currencies, or commerce behavior from a screenshot.
- Compare the result with the reference at comparable displayed size. Large,
  bold white text with a dark outline, vivid panels, and restrained patterning
  can create a playful simulator look when requested; they are not defaults
  for every Roblox UI. Preserve legibility of small captions and price labels.

For video references, style comparisons, or Stage-built icon art, read
[references/style-and-capture.md](references/style-and-capture.md). Match the
requested visual language without turning one study's palette or menu into a
universal template.

## Keep assets meaningful and independently editable

- Reuse suitable existing assets. When generating inventory, character, currency,
  or navigation icons, generate each distinct icon separately with transparent
  background and consistent framing/rendering. Do not bake multiple selectable
  items into a strip or bake labels, prices, or buttons into an image. Use an
  atlas only when the task explicitly calls for it and independent regions are
  supported. Reusing the same icon in multiple locations is fine.
- Choose the asset workflow from the request: existing art, image generation, or
  a real Stage model captured through Photobooth. When Stage/Photobooth is requested,
  use that pipeline rather than substituting an AI-generated image. Whichever
  route is chosen, unfinished primitive placeholders are not finished icon art.
- Inspect each asset on the intended background and at its actual UI size.
  Check transparent edges, cropping, silhouette, and unintended whitespace.
  Keep image references separate from editable labels and interactive hit areas.
- Never invent a Roblox asset ID. Local preview art is not automatically uploaded
  or available in Studio; report unresolved publication dependencies separately.

## Build the layout from real bounds

- Make one primary action visually dominant. Group secondary actions near the
  content they affect; separate destructive actions and explain their effect.
- Reuse a small set of spacing, typography, surface, and state treatments. Color
  can support selection, errors, and availability but cannot be the only signal.
- Compute available width after padding and gaps before choosing column counts.
  Size controls for their real labels and input targets, not a single screenshot.
- Use rendered dimensions, including platform/CSS minimum sizes, borders, text
  line height, and padding. An authored 34px button may render taller; do not
  place its bottom edge using the authored number alone. Inspect the current
  renderer instead of making one observed minimum a universal Roblox rule.
- Keep each control inside its owning card or panel with a visible inset on all
  sides. Reserve room for hover/press travel and any visible shadow. Check the
  rendered button rectangle against its parent rectangle, not just the screen.
  Fix size/spacing at the layout owner; clipping an overflowing button is not a
  containment fix. Intentional row clipping belongs at a scroll viewport only.
- Give each container one layout owner. Use flow for repeated content, explicit
  positioning for deliberate overlays. Check clipping, scroll reachability, long
  labels, empty/loading/error states, and safe areas on the target viewports.
- Make hover, pressed, selected, focus, and unavailable states distinguishable.
  Keep touch and gamepad usable without hover. Motion should clarify state changes;
  don't make understanding depend on animation or flashing effects.
- Use licensed, accessible image assets; placeholders must be recognizable as
  placeholders rather than being presented as finished art.

## BuildKit review loop

Discover `rbx_ui` through the live tool catalog. Read its document and revision,
then change the smallest relevant subtree using the supported schema and revision
guard. Preserve user work before whole-document replacement. Use the running
viewer's `/ui.html` surface, not an assumed localhost port.

Choose the normal HUD document or React story based on existing project ownership
and supported behavior, not an assumption that React makes an interface better.
Keep the result editable in the chosen workflow. Do not restart the server or
rewrite production renderer code merely to author a screen.

Test the primary flow and one narrow layout after each meaningful change. Include
close/reopen, a scrolled or otherwise initially hidden control, and visible state
feedback when applicable. Verify actual pointer interaction, not only a direct
state mutation. After an API reset/edit, wait for the preview to acknowledge the
new revision before clicking; a stale-revision conflict is not proof of a broken
button. Preserve authored data while testing preview state.

Inspect normal, hover, and pressed containment; text/image clipping; background
treatment; and contrast. Gradients on buttons must not turn their text into the
same gradient. Test the declared target dimensions and relevant safe areas; one
landscape check does not prove portrait or universal mobile support. Leave a small
runnable check for non-trivial interactions or layout regressions, and inspect
the screenshot too: green assertions alone do not establish visual quality.

Treat browser preview, exported source, and
published Roblox UI as separate verification targets. Report which was checked.
Publishing requires the intended Studio target and authorization; a design task
alone does not authorize replacing live UI or implementing commerce.

For complex field tests, make selection change the relevant artwork, statistics,
requirements, and description together; changing only a heading is a smoke test.
Use multiple genuinely different compositions when testing layout coverage. For
a style-only comparison, keep content and layout consistent so visual treatment
is the variable; don't claim those variants establish layout coverage.
Placeholder slot symbols are useful for wiring but cannot pass an illustrated
inventory quality gate. Record visual failures even when input QA and canonical
state assertions pass. Use reserved-region warnings to revise placement, then
rerender; explicitly test portrait reflow instead of shrinking a desktop panel.

Check viewport containment independently of the warning tools: in the field test,
a 770px desktop panel at x=352 was mostly off-screen on a 390px viewport, yet input
QA returned `ok:true` and HUD reserved-region QA returned zero overlaps. Measure
rendered bounds against the viewport and owning parent, then test reachability of
every action. Neither result covers those checks. When shortening slot labels to
fit native unwrapped buttons, retain the complete selected-item name in details.
