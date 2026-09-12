# Photobooth: isolated model art

Use the active viewer's `photobooth.html`, not an assumed server port. Photobooth
edits copies for model-focused images; Director composes cast/props into scenes.
Do not invent MCP actions for Photobooth. Its current entry points are the Studio
plugin's selection window and the browser controls.

## Bring in a model

- In Studio, select Models or BaseParts in Workspace. Click the separate BuildKit
  **Photobooth** toolbar button, review the selected names, then **Send copies to
  Photobooth**. In the browser, **Load Studio copy** imports the captured selection.
  Nested selections are deduplicated; Terrain is excluded. The transfer is bounded
  to 100 models and 20,000 parts and leaves live instances untouched.
- Or use the Photobooth Stage/Mirror library section to add a saved preset copy.
  Neither source is a live link. This is geometry capture, not full script/Instance archival.
- If the Studio button is absent, check the installed and loaded plugin versions.
  Updating the plugin file is not proof Studio reloaded it; preserve user work before restarting.

## Edit and capture

Select one model. Appearance changes apply only to it unless **Bulk editing** is
explicitly enabled; bulk edits preserve each model's position, rotation and size.
Inspect the silhouette, material response and framing before post-processing.
Use Focus and isolation to show the intended model, with transparent background
for an item icon. Check edges against light and dark UI surfaces at actual icon size.
Keep readable shading; bloom should not erase detail or leave clipped borders.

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
