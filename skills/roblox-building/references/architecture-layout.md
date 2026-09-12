# Architecture, layout, and environment design

Use these principles for the requested build type and style. Example dimensions
are starting values, not universal avatar dimensions or runtime guarantees.
Choose evidence through the [verification contract](../../buildkit-mirror/references/verification.md);
with no installed companion, read `skills/buildkit-mirror/references/verification.md`
through `rbx_guidance`. Player-height views are available in Mirror without
moving a Studio camera or starting Play.

## Buildings and interiors

Plan the room program, entrance, shared circulation, stair landings, and exterior
openings before placing partitions. Trace a continuous route from the entrance
to every intended room, balcony, floor, and exit. Private apartments should open
onto shared circulation, and a bathroom normally should not be the only route
to another room. Intentional game/fiction exceptions follow the brief.

Build the envelope first: foundation, floor slabs, walls, openings, roof, and
vertical circulation. Then fit out and inspect one floor or coherent area at a
time. Match the requested interior finish; a separate inner wall skin is useful
when an exterior material should not face the room. Carry door/window openings
through every wall layer with aligned jambs/reveals. Recheck usable room width
after adding an inner skin or moving a partition.

Wall tops should meet the underside of the next slab/ceiling, and corners and
wall-floor joints should close without unintended gaps. Measure those contacts;
a dark-lighting screenshot is not the spatial gap test. Floor slab edges should
end inside the shell thickness instead of sharing its exterior face. Offset a
floor from any overlapping baseplate surface to avoid coplanar flicker.

Give usable balconies a reachable opening, roof decks an access route, and
projecting structures plausible support. An opening or fixture should serve
its intended function. Door leaves require hinge-side and swing clearance when
doors are part of the brief; an open framed doorway may be the appropriate
implementation when no door behavior was requested.

For repeatable architecture, use a small schedule of door/window sizes and a
consistent bay grid. Recess openings, project sills/trim, and distinguish base,
middle, and roof/cap where that suits the style. Make the entrance legible and
give the building a site: grade contact, foundation, sidewalk, landscape, or
neighboring context. Inspect every player-visible face, including roofline and
window views into the interior.

## Routes and stairs

Derive clearance envelopes from the actual avatar, movement mode, and camera.
For an ordinary human-scale blockout, useful initial values might be 5-6 studs
for a clear route, 7-8 studs for opening height, and landings at least as deep
as the stair's clear width. These require adjustment for the project.

Measure continuous width, tread rise/run, overhead clearance, and each flight's
landing contact. Check the narrowest pinch point, not only nominal hallway
width. A guardrail post, furnishing, door swing, slab lip, or misaligned floor
hole can obstruct a route despite correct plan dimensions. Switchback landings
must connect alternating flights and the actual entrance position at each level.

Route clearance is spatial evidence. If the task includes tested player/NPC
traversal, use bounded native tests through the testing workflow and report that
evidence separately. A static path envelope alone does not certify climbing,
pathfinding, or collision behavior.

## Furnishing and scale

Furnish around a room's use and preserve its route. Orient seating toward its
focal point, place storage where its front remains accessible, and keep tall
pieces from blocking intended windows. A bed can meet a headboard wall; a
directional bathroom fixture should expose its usable side into accessible
space. Use actual geometry to identify that side instead of a universal
faucet/mesh-axis assumption. See [asset workflows](asset-workflows.md).

Inspect each furnished room using a plan view, a useful player-height view,
and any occluded wall/corner that needs a separate look. Whole-building images
can hide a blocked door or a detached fixture. Recheck placement after scaling,
and measure floor/support contact so props neither float nor sink.

Optional starter dimensions for a roomy residential style: 13-15 studs between
floors, counters around 3.5 studs high, tables around 3, and rails around 3.
Adapt them to the character and art direction. Use an existing rig/scale guide
when available; creating a live dummy or room-volume Part is not required for
inspection. If metadata volumes help the project, keep them named, nonphysical,
and outside bounds used for geometry placement.

## Props, terrain, and whole maps

For a standalone prop, establish silhouette, scale, functional front, and named
assemblies before small details. A moving assembly needs its own pivot/travel
envelope; a static prop need not receive unsolicited interactive machinery.

For natural settings, vary spacing, yaw, scale, and density with a reproducible
seed when appropriate. Cluster growth around terrain and sightlines instead of
putting everything on an architectural grid. Use supported curved primitives,
meshes, and terrain where they fit the intended style and editing workflow.
Retain enough surrounding terrain to evaluate foundations and slope clearance.
Terrain operations can snap to voxel regions; inspect actual affected bounds
and avoid unscoped clears.

A map needs arrival, destinations, circulation, readable landmarks, useful
interiors where requested, and a sensible footprint for its activities. Establish
route lengths and travel-speed assumptions before scaling a representative area
into a whole level. Check joined module copies and cross-area boundaries after
placement. More props or a larger base do not by themselves complete the map.

## Materials and dressing

Reuse the established palette, detail density, and art direction. PBR/decals,
wear, saturated color, and Neon are style choices, not universal quality gates.
Check visible texture faces and tiling scale. Place lights at plausible sources
and budget their range/count; compare native appearance only when that is part
of the task's intended evidence.

For lived-in rooms, choose a few purposeful details: dishes/towels for kitchens,
books/lamps for bedrooms, papers/tools for workspaces. Ground them on real
surfaces and avoid obstructing use. Concentrate detail where players approach;
reduce hidden/background complexity instead of equating part count with quality.
