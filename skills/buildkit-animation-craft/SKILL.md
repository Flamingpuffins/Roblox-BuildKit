---
name: buildkit-animation-craft
description: Author and review fluid BuildKit character animation with rig-aware posing, ranked pose advisories, staged props and attached or world-space VFX.
---

# BuildKit animation craft

Use the active checkout's BuildKit character-animation and VFX guidance for the current schema. This skill guides motion quality, not gameplay authority or publication.

## Protect the work
Read the saved project and available library first; an open Animator may contain newer unsaved edits. The browser can save named project-library entries; the current MCP animation save action replaces the saved project, so preserve a source/export checkpoint before a demonstration. Keep an editable source and checkpoint each quality pass. Studio insertion and publishing are separate, explicitly scoped actions.

## Pose before embellishment
Block anticipation, action, settle and recovery with named keyframe notes. Keep the main action readable from front and side; use a three-quarter presentation camera. Establish feet and support before torso and arms. Lead with torso/shoulder, let elbow and wrist follow slightly later. Avoid every joint arriving and stopping simultaneously. Use restrained Sine easing and inspect intermediate poses; smooth interpolation cannot fix an implausible key pose.

Use joint rotation for articulation, not translation that pulls a limb apart. Share large turns between hips, torso and head. Keep elbows and knees hinge-like; place most twist at shoulder/hip rather than bending an elbow sideways. For the standard BuildKit R15 Studio-space pose, elbow flexion is +local X and knee flexion is -local X. Verify both sides on the actual outfit before trusting those signs on a custom rig. R6 has no independent elbows/knees; do not invent those joints. R6/R15 conversion is approximate, not reversible retargeting; retain the original version.

## Read advisories as evidence, not orders
Animator History > Pose advisories and rbx_animation validate return ranked evidence. R1 is informational, R2 merits inspection, R3 is high-priority review, not an automatic invalidity verdict. Each entry names actor, joint, sampled time, measurement and rule. Inspect the indicated pose plus neighboring frames, identify deliberate stylization in a keyframe note, and decide whether to revise.
Thresholds are artistic heuristics, not clinical range-of-motion limits. Custom bind axes, foot contact, balance and collisions are not solved by the detector. A clean report is not a quality certificate. Review planted feet, self-intersections, hand arcs, acceleration, and start/end continuity visually.

## VFX and props
Import a VFX preset as an editable cue snapshot. For a flaming fist choose actor, RightHand/LeftHand (R6: Right Arm/Left Arm) and Follow joint. The cue follows the transform; it is not a physics weld. Follow off freezes the joint-relative origin at trigger time. World has no actor/joint and uses a world-space position. For release, match the world effect origin to the hand effect's last position; do not hide a teleport with bloom.
A Stage/Mirror library preset is a copied static prop, not a live Stage link. Animation Insert installs sequences, not the whole staged scene. Exported VfxTimelinePlayer needs explicit client-side binding to actual tracks/actors. Native textures, permissions and runtime cleanup still need Studio verification.

## Bounded quality pass
Write checkable criteria before authoring: duration, phase times, support contacts, hand/flame distance, maximum overlapping cues, tail/cleanup time, readable silhouette and a fixed camera. Use a maximum agreed pass count; revise only failed criteria, keep best checkpoint, and report remaining failures. Check each named time from front and side and play the whole clip. Save the approved/best result through the supported document action or browser library, with notes explaining attachments and approximations.

References studied for pose blocking and timing:
- https://create.roblox.com/docs/tutorials/use-case-tutorials/animation/create-an-animation
- https://create.roblox.com/docs/animation/curve-editor
