---
name: buildkit-vfx
description: Author reusable ParticleEmitter, Beam, and Trail effects in BuildKit VFX, inspect curves and previews, export presets, and integrate scoped Studio effects.
---

# BuildKit VFX

Discover and enable `rbx_vfx`. Its actions are `list`, `save`, `export`, and `insert`;
the VFX page and model share the saved preset library, not every unsaved page edit.

## Layered compositions (current editor)

Start from a workbench composition preset when appropriate, then customize its
layers. Save/export the **whole project**, not just its selected effect. A v2
project contains `version:2`, `name`, `duration`, `looping`, `seed`, `layers`, and
optional bloom settings. Layers have unique safe IDs, `enabled`, `mode` (burst or
continuous), `start`, `duration`, `emitCount`, `orientation` in degrees, motion
(`none`, `line`, `orbit`), travel/speed, and an `effect`. Current effect kinds also
include shape, light, and screen; discover their fields before using them.

The project permits 1–16 layers, at most 60 seconds and 20,000 emitter births per
cycle. A layer ending beyond project duration is rejected. Preview can clip above
2,048 particles; inspect its statistics and warning text instead of treating an
accepted save as a complete render. Legacy rate/range normalization is not the
same as v2 timing validation.

Scrub the opening, peak, and tail; moving trails need multiple times, not a single
still. Check the library-loaded copy and exported runtime as well as the draft.
The runtime export is separate from Studio insertion and actual playback.

## Author and inspect

Start from a suitable listed preset or the page's fire/smoke/magic presets. Define
the effect's trigger, duration, owner, and cleanup before adding gameplay wiring.
Use a restrained silhouette and compare against both bright and dark backgrounds.

A single emitter/beam/trail `effect` uses `kind`, `name`, `rate`, `lifetime:[min,max]`,
`speed:[min,max]`, `size:[{time,value}]`, `transparency:[{time,value}]`,
`colors:[{time,color:[r,g,b]}]`, `texture`, `width`, and two attachment position
triples `attachment0`/`attachment1`. Curve time is normalized lifetime, 0–1;
colors are 0–255 and transparency is 0–1. Do not confuse this with animation
timeline seconds or Director hex colors.

```json
{
  "kind": "emitter", "name": "Soft spark", "rate": 12,
  "lifetime": [0.3,0.6], "speed": [0.5,1.5],
  "size": [{"time":0,"value":0.2},{"time":1,"value":0}],
  "transparency": [{"time":0,"value":0},{"time":1,"value":1}],
  "colors": [{"time":0,"color":[255,220,120]},{"time":1,"color":[255,100,40]}],
  "texture": "", "width": 0.2, "attachment0": [0,0,0], "attachment1": [0,1,0]
}
```

Blank texture is useful for a schema example, not proof of a finished Studio effect.
Use a verified permitted texture for final output. Read normalized saved/exported
values: the validator can clamp/default fields, so acceptance does not prove intent.

## Save, export, integrate

- `save` takes `effect`, optional name, and the existing `id` for replacement.
  Duplicate names require the existing ID; list first. Exporting is not saving a
  preset into the shared library.
- `export` takes the explicit effect and optional parent and saves effect JSON
  plus Roblox insertion data. Review returned paths; do not hand-edit library files.
- `insert` is a live Studio mutation. Resolve the intended place and parent first,
  then read back the emitter/beam/trail and attachment properties. It does not wire
  damage, animation markers, activation remotes, or cleanup scripts.
- Emitters use size/lifetime/speed/rate. Beams use width at both endpoints. Trails
  use width scale and the upper lifetime bound. Not every editor field affects
  every effect kind; inspect the exported properties.

For burst integration use manual emission with continuous rate disabled; for beams
and trails verify attachment placement under motion. Stop emission before removing
an effect and allow existing particles their intended lifetime when appropriate.
Give temporary instances, delayed tasks, and event connections one cleanup owner.
Reuse templates; cap simultaneous effects and measure representative repetition.
Do not introduce pooling until allocation is a measured problem.

Browser particles are a preview approximation, not a performance measurement.
Verify live textures, moving trails, repeated triggers, cancellation, and memory
after cleanup in Studio. Keep visual prediction separate from authoritative hits.

## Complex composition quality and native verification

- Separate anticipation, release, and aftermath. Review each phase at named times;
  a large layer count is not evidence of a readable effect. Check side views,
  bright-core/colored-halo separation, and whether bloom merges the silhouette.
- Reuse the existing composition constructors for supported shapes and timing,
  then revise only failed criteria. Check texture readiness before capturing;
  a fallback image is not proof that the exported Roblox asset will render.
- Inspect actual insert warnings and the stored project, layer IDs, delay,
  duration, count, attachments, and native effect properties. Insertion creates
  a static authoring preview plus `VfxPlayer`; it does not start gameplay playback.
- Test the inserted module from the client, retain its handle, and verify both
  `isPlaying()` and removal of owned instances after completion/cancellation.
  A custom clock can hold shape/timing samples, but native ParticleEmitter
  simulation still advances in real time: it does not prove matching particle
  ages or deterministic browser/native particle positions.
- Run a separate real-time playback check for particle/trail behavior and tail
  cleanup. Report native shape faceting, bloom, and texture differences honestly;
  successful metadata round-trip is not visual parity or performance evidence.
