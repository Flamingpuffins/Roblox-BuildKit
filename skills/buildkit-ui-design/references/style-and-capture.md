# Reference style and Stage-captured HUD art

## Study the visual language, not just the menu

For video references, inspect timestamped samples across the clip plus close views
of important open panels and state changes. Ignore audio when requested. Distinguish
unique footage from duplicate files; do not count identical visuals as independent
evidence. Describe motion timing or easing only when actually inspected, not inferred
from a contact sheet. Exclude editor handles, platform prompts and showcase overlays.

Record the properties that make the style recognizable: font weight and outlines,
border/inset/shadow layering, corner shape, palette roles, texture scale and contrast,
icon silhouette/framing, spacing, density, and selected/unavailable treatments.
Separate these from layout and content. If the user wants style variants, keeping
the same content and composition makes the comparison useful; do not mistake that
exercise for testing different menu structures or responsive layouts.

For a requested playful simulator treatment, saturated headers, dark panel bodies,
heavy outlined lettering, small studs and shallow bevels can work together. Keep
texture subordinate to captions and reserve the loudest accent for the primary
action. These are reference-dependent choices, not the default for every Roblox HUD.
Verify the rendered font weight; a requested font name may fall back to thin text.

## Stage → Photobooth → editable image node

Use the current BuildKit building guidance and live schemas for Stage authoring,
and discover the current Photobooth workflow rather than guessing actions or ports.
Preserve existing scenes and drafts; use a separate scene/session for a study.

1. Build each reusable object as real Stage geometry. Favor recognizable silhouettes,
   intentional proportions and coherent materials. Inspect joins, end caps and
   intersections before capture; tiny decorative parts cannot rescue a weak outline.
2. Save the accepted model snapshot and import a copy into Photobooth through its
   supported model/library flow. Keep the Stage source and Photobooth scene editable.
3. Frame the complete object with a suitable camera angle and consistent visual scale.
   Adjust key/fill/rim lighting, exposure, material and supported post-processing for
   readable volume; avoid blown highlights and dark silhouettes. Capture a transparent
   PNG without labels or UI chrome. Exporting does not authorize Roblox upload.
4. Inspect the capture on both light and dark backgrounds and at its intended UI size,
   including the smallest navigation use. Check alpha edges, cropping, whitespace,
   visible joints and shape recognition. Revise the model or capture when needed.
5. Import the image using the supported HUD image workflow and retain a separate image
   reference, editable label and interaction target for each item. Reuse one capture
   across cards, details and navigation; do not flatten the entire HUD into an image.

Check the actual nested image rectangle as well as its wrapper: intrinsic PNG size
must not escape a correctly sized icon node. Verify both passive and clickable icons;
clipping overflow is not a substitute for correct sizing. Keep meaningful accessible
names on image buttons. A viewport-containment pass does not establish that text fits
inside its button or that an icon reads well at thumbnail size.

Deliver the actual UI screenshots plus portable documents/model or capture sources
when requested. Identify isolated preview libraries so users do not assume assets
were saved to their normal server. State browser, mobile and native Roblox checks
separately; a desktop screenshot is not proof of touch usability or publication.
