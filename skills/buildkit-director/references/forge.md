# Forge: isolated model art

Use the active viewer's `forge.html`, not an assumed server port. Forge
edits copies for model-focused images; Director composes cast/props into scenes.
Do not invent MCP actions for Forge. Its current entry points are the Studio
plugin's selection window and the browser controls.

## Bring in a model

- In Studio, select Models or BaseParts in Workspace. Click the separate BuildKit
  **Forge** toolbar button, review the selected names, then **Send copies to
  Forge**. In the browser, **Load Studio copy** imports the captured selection.
  Nested selections are deduplicated; Terrain is excluded. The transfer is bounded
  to 100 models and 20,000 parts and leaves live instances untouched.
- Or use the Forge Stage/Mirror library section to add a saved preset copy.
  Neither source is a live link. This is geometry capture, not full script/Instance archival.
- **Copy entire Studio scene** captures Workspace geometry as one grouped scene,
  under the same 20,000-part and mesh budgets. Include Terrain optionally captures
  the specified bounded voxel region; scripts are excluded;
  it does not promise a complete Roblox place archive or native-renderer parity.
- If the Studio button is absent, check the installed and loaded plugin versions.
  Updating the plugin file is not proof Studio reloaded it; preserve user work before restarting.

## Edit and capture

Select one model. Appearance changes apply only to it unless **Bulk editing** is
explicitly enabled; bulk edits preserve each model's position, rotation and size.
Inspect the silhouette, material response and framing before post-processing.
Use Focus and isolation to show the intended model, with transparent background
for an item icon. Check edges against light and dark UI surfaces at actual icon size.
Keep readable shading; bloom should not erase detail or leave clipped borders.
Camera roll changes the rendered capture (not just a CSS preview), and UI scale
changes panel text/control sizing without changing PNG resolution. Both persist
with capture settings. Particle controls offer Hidden, Frozen sample, and Animated
preview; PNG export always uses the chosen sample time. Studio ParticleEmitters
transfer basic curves, texture, direction, speed and lifetime into bounded browser
previews (eight active layers overall, rate capped at 200). Beams retain attachment
positions and independent curve tangents. Trails sample up to one second of new
attachment movement, not pre-existing native trail history; stationary attachments
do not invent a visible trail. Legacy Fire/Smoke/Sparkles report unsupported-transfer
warnings. Advanced emitter
features and particle placement remain approximations, not native simulation.

Batch Capture presets / batch supports name filtering and multiple variants, with
at most 30 review images. Dry run saves nothing. Keep/skip, reframe and recapture
precede Save approved; recaptures can be saved again without overwriting previous
images. Cancel finishes the in-flight capture/save, then stops the remaining jobs.

The scene library stores editable copies. **Take screenshot → Save to library**
stores a PNG thumbnail separately. Image cards provide Delete, Download and Export
to Roblox. With Bulk select and selected cards, a card action applies to those
selected images; otherwise it applies to that card. Deletion needs user intent.

PNG export does not upload. Roblox export is explicit and uses the configured
Open Cloud key/creator; inspect pending/error/ready status and actual returned asset
IDs. A saved local PNG is not an approved Roblox asset. Keep credentials out of images
and handoffs. For HUDs, preserve separate editable labels and buttons around the icon.

Captures are browser approximations. Unsupported mesh/material/texture behavior and
asset permissions still need native verification when Roblox parity is required.
