# Deliberate detail, any style

Read for visual authoring or a detail-quality revision, not routine diagnostics.
Choose a style, references, intended viewing size and budget. Borrow construction
principles, not a recognizable design.

## Three scales

1. Primary: silhouette, proportions, pose, layout and focal point. Establish these
   at final display size before embellishment.
2. Secondary: purposeful construction. Show how parts fit, support, fasten or
   overlap; distinguish functional regions and materials. In UI, establish panel
   hierarchy, spacing, controls and interaction states before decoration.
3. Tertiary: restrained texture, wear, tooling, stitching, engraving or accents.
   Noise cannot replace construction. Leave quiet areas for contrast; clean or
   stylized objects do not need realistic damage.

For realism, give detail a cause: crevice dirt, grip wear, directional grain,
polished contact edges or localized corrosion. Match scale and material response;
do not tint everything brown. For stylization, simplify deliberately while keeping
assembly readable. Vary construction and material treatment, not just palette.

## Geometry, surfaces and presentation

- Spend geometry on visible contour, depth and joints; use textures/normal maps for
  shallow detail. Avoid hidden subdivisions and tiny repeated solids where surface
  treatment reads equally well.
- Seat fittings with aligned endpoints/tangents, concealed cut ends, suitable
  collars/tapers and controlled seams. Contact is not a finish check. Preserve
  mechanical seams instead of smoothing everything into one blob.
- Use continuous, correctly scaled UVs for directional detail; reuse atlas regions
  only for deliberately repeated surfaces. Reassess UV density when a plain
  material receives fine texture. Check seams and shading under revealing light.
- Lighting should reveal form, not conceal defects. Review neutral illumination
  as well as intended presentation. UI and effects need hierarchy and readable
  contrast without excessive glow or competing accents.

## Review gate

Compare matching reference views: full silhouette, final-size image and focal
construction close-up. Fix the largest primary/secondary omission before adding
tertiary detail. Use the page's renderer; a generated concept is not build evidence.

Run relevant topology/contact/UV, pose, layout or runtime checks after changes.
Separate automatic warnings from visual advisories: high = broken function,
silhouette or attachment; medium = conspicuous construction/material mismatch;
low = close-up polish. Record exceptions and unverified coverage, never suppress
warnings for a clean badge. Keep a checkpoint; stop when the brief passes or more
detail no longer improves the intended view within budget.
