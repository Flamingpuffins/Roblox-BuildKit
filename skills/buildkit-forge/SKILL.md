---
name: buildkit-forge
description: Prepare isolated model icons and editable captures in BuildKit Forge, including Studio copies, framing, image effects, batch review and image-library exports.
---

# Forge model images

Need to reshape a mesh or author UVs/textures first? Use `buildkit-mesh-studio`,
available through `rbx_guidance` at `skills/buildkit-mesh-studio/SKILL.md`.
Forge frames and presents existing geometry; it is not a vertex editor. Use a
supported import/Studio-copy route after authoring, and do not assume Mesh Studio
library entries automatically appear as Forge scenes.

Use Forge under the HUD menu for model-focused images; use Director for staged
character relationships and backgrounds. Read the maintained
[capture workflow](../buildkit-director/references/forge.md) before importing or exporting.
Use the active viewer URL and actual controls: Forge has browser/bridge routes,
not a dedicated MCP authoring tool. Do not invent tool actions.

Frame the actual model with the Frame button and inset capture border before
adding image effects. Leave padding for outlines and shadows; inspect the exported
PNG at its intended icon size on light and dark backgrounds. Camera center enables
orbiting; turn it off for free movement. Renderer and native Studio materials can
differ, so an attractive browser capture is not proof of Roblox parity.

One model is edited by default. Bulk editing applies appearance without changing
individual transforms and changes Export PNG into multiple downloads. Review the
selected scope before acting. Scene saves retain editable state; image saves are
separate PNG entries. Studio refresh and browser reload preserve per-scene edits;
Reset scene follows its Options setting for retaining capture/post-processing settings.
History/undo is a recovery aid, not a substitute for saving important work.

Keep imports isolated from originals. Asset IDs do not bypass asset permissions;
missing mesh data should be reported, not silently replaced with a claimed exact copy.
Bounded terrain capture, beams and sampled trails have the limits in the workflow
reference. Read transfer warnings before presenting the result as complete.

Use BUILDKIT → Universal Settings for existing credentials and creator selection.
Never read credentials into an image, export or handoff. Downloading PNGs does not
authorize Roblox publication. For an authorized upload, retain the operation ID and
poll it; a timeout or pending moderation is not permission to create duplicate assets.
Keep personal scenes, libraries and captures in the ignored runtime directories.
