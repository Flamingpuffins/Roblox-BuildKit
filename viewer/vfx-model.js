import { Euler, Quaternion, Vector3 } from "three";
import { normalizeCurve, sampleCurve } from "./vfx-curves.js";

export const VFX_LIMITS = Object.freeze({ layers: 16, duration: 60, births: 20000, previewParticles: 2048 });
export const DIRECTIONS = { Top: [0, 1, 0], Bottom: [0, -1, 0], Front: [0, 0, -1], Back: [0, 0, 1], Left: [-1, 0, 0], Right: [1, 0, 0] };
export const TEXTURES = [
  { name: "Sparkle", value: "rbxasset://textures/particles/sparkles_main.dds" },
  { name: "Smoke", value: "rbxasset://textures/particles/smoke_main.dds" },
  { name: "Fire", value: "rbxasset://textures/particles/fire_main.dds" },
  { name: "Roblox texture 1", value: "rbxassetid://5860841663" },
  { name: "Roblox texture 2", value: "rbxassetid://5857851812" },
  { name: "Roblox texture 3", value: "rbxassetid://5833323391" },
];
const clone = value => structuredClone(value);
const clamp = (v, min, max) => Math.max(min, Math.min(max, v));
function check(ok, message) { if (!ok) throw new Error(message); }
function number(v, fallback, min, max, label) { if (v === undefined) return fallback; check(typeof v === "number" && Number.isFinite(v) && v >= min && v <= max, `${label} must be ${min}–${max}`); return v; }
function vector(v, fallback, n = 3, max = 10000) { if (v === undefined) return [...fallback]; check(Array.isArray(v) && v.length === n && v.every(x => typeof x === "number" && Number.isFinite(x) && Math.abs(x) <= max), `Expected ${n} finite coordinates within ±${max}`); return [...v]; }
function range(v, fallback, min, max, label) { const a = vector(v, fallback, 2, Math.max(Math.abs(min), max)); check(a[0] >= min && a[1] <= max && a[0] <= a[1], `${label} range must be ordered within ${min}–${max}`); return a; }
function choice(v, values, fallback, label) { check(v === undefined || values.includes(v), `Invalid ${label}`); return v ?? fallback; }
function boolean(v, fallback, label) { check(v === undefined || typeof v === "boolean", `${label} must be boolean`); return v ?? fallback; }
function name(v, fallback) { check(v === undefined || (typeof v === "string" && v.trim() && v.length <= 80 && !/[\x00-\x1f\x7f]/.test(v)), "Name must be printable text (1–80 characters)"); return v?.trim() ?? fallback; }

// Legacy callers retain their documented range normalization; new fields fail closed.
export function normalizeEffect(raw = {}) {
  check(raw && typeof raw === "object" && !Array.isArray(raw), "VFX effect must be an object");
  const legacyRange = (v, fallback, max) => {
    if (!Array.isArray(v) || v.length !== 2) return [...fallback];
    const a = v.map(Number); check(a.every(Number.isFinite), "VFX ranges must be finite");
    return [clamp(Math.min(...a), 0, max), clamp(Math.max(...a), 0, max)];
  };
  const legacyNumber = (v, fallback, min, max) => clamp(Number.isFinite(Number(v)) ? Number(v) : fallback, min, max);
  return {
    kind: choice(raw.kind, ["emitter", "beam", "trail", "shape", "light", "screen"], "emitter", "effect kind"), name: name(raw.name, "VFX Effect"),
    rate: legacyNumber(raw.rate, 28, 0, 10000), lifetime: legacyRange(raw.lifetime, [.5, 1], 60), speed: legacyRange(raw.speed, [0, 1], 500),
    size: normalizeCurve(raw.size ?? [{ time: 0, value: .25 }, { time: 1, value: 0 }], "size"),
    transparency: normalizeCurve(raw.transparency ?? [{ time: 0, value: 0 }, { time: 1, value: 1 }], "transparency"),
    colors: normalizeCurve(raw.colors ?? [{ time: 0, color: [255, 255, 255] }, { time: 1, color: [255, 255, 255] }], "colors", { color: true }),
    texture: typeof raw.texture === "string" ? raw.texture.slice(0, 512) : "", width: legacyNumber(raw.width, .2, .001, 100),
    attachment0: vector(raw.attachment0, [0, 0, 0]), attachment1: vector(raw.attachment1, [0, 2, 0]),
    ...(raw.control0 === undefined ? {} : {control0:vector(raw.control0,[0,0,0])}),
    ...(raw.control1 === undefined ? {} : {control1:vector(raw.control1,[0,0,0])}),
    ...(raw.trailSamples === undefined ? {} : {trailSamples:normalizeTrailSamples(raw.trailSamples)}),
    direction: choice(raw.direction, Object.keys(DIRECTIONS), "Top", "emission direction"), spread: vector(raw.spread, [15, 15], 2, 180).map(v => number(v, 15, 0, 180, "Spread")),
    acceleration: vector(raw.acceleration, [0, 0, 0], 3, 1000), drag: number(raw.drag, 0, 0, 100, "Drag"),
    rotation: range(raw.rotation, [0, 0], -360, 360, "Rotation"), rotSpeed: range(raw.rotSpeed, [0, 0], -1080, 1080, "Rotation speed"),
    lightEmission: number(raw.lightEmission, 0, 0, 1, "Light emission"), lockedToPart: boolean(raw.lockedToPart, false, "Locked to part"),
    width1: number(raw.width1, raw.width === undefined ? .2 : legacyNumber(raw.width, .2, .001, 100), .001, 100, "End width"),
    curve0: number(raw.curve0, 0, -1000, 1000, "Beam curve 0"), curve1: number(raw.curve1, 0, -1000, 1000, "Beam curve 1"),
    textureSpeed: number(raw.textureSpeed, 1, -100, 100, "Texture speed"), textureLength: number(raw.textureLength, 1, .01, 1000, "Texture length"),
    shape: choice(raw.shape, ["ring", "slash", "sphere", "dome", "box", "cylinder"], "ring", "shape"),
    dimensions: vector(raw.dimensions, [3, 3, 3], 3, 500).map(v => number(v, 3, .001, 500, "Dimension")),
    thickness: number(raw.thickness, .06, .005, .49, "Ring thickness"), arc: number(raw.arc, 360, 1, 360, "Arc"),
    brightness: number(raw.brightness, 1, 0, 10, "Brightness"), lightRange: number(raw.lightRange, 16, 0, 60, "Light range"),
    screenMode: choice(raw.screenMode, ["flash", "vignette"], "flash", "screen mode"),
  };
}

export function createVfxLayer(kind = "emitter", id = "layer-1") {
  return { id, enabled: true, mode: kind === "emitter" ? "burst" : "continuous", start: 0, duration: 1, emitCount: 24, orientation: [0, 0, 0], motion: "none", travel: [0, 0, 0], motionSpeed: 3, effect: normalizeEffect({ kind, name: kind === "emitter" ? "Sparks" : kind === "beam" ? "Beam" : "Trail", texture: TEXTURES[0].value }) };
}
export function validateVfxProject(input) {
  check(input && input.version === 2, "Expected VFX project version 2");
  const duration = number(input.duration, 3, .05, VFX_LIMITS.duration, "Duration");
  check(Array.isArray(input.layers) && input.layers.length >= 1 && input.layers.length <= VFX_LIMITS.layers, "A VFX project needs 1–16 layers");
  const ids = new Set();
  const layers = input.layers.map(raw => {
    check(raw && typeof raw.id === "string" && /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(raw.id) && !ids.has(raw.id), "Layer IDs must be unique safe identifiers"); ids.add(raw.id);
    const layer = { id: raw.id, enabled: boolean(raw.enabled, true, "Enabled"), mode: choice(raw.mode, ["burst", "continuous"], "burst", "emission mode"), start: number(raw.start, 0, 0, duration, "Start"), duration: number(raw.duration, 1, .001, duration, "Layer duration"), emitCount: number(raw.emitCount, 24, 0, 1000, "Emit count"), orientation: vector(raw.orientation, [0, 0, 0], 3, 3600), motion: choice(raw.motion, ["none", "line", "orbit"], "none", "motion"), travel: vector(raw.travel, [0, 0, 0]), motionSpeed: number(raw.motionSpeed, 3, 0, 50, "Motion speed"), effect: normalizeEffect(raw.effect) };
    layer.spin = vector(raw.spin, [0, 0, 0], 3, 1080);
    layer.scale = normalizeCurve(raw.scale ?? [{ time: 0, value: 1 }, { time: 1, value: 1 }], "size");
    check(Number.isInteger(layer.emitCount), "Emit count must be an integer");
    check(layer.start + layer.duration <= duration + 1e-6, "Layer ends after project duration");
    return layer;
  });
  const births = layers.reduce((sum, layer) => sum + (layer.enabled && layer.effect.kind === "emitter" ? layer.mode === "burst" ? layer.emitCount : Math.ceil(layer.effect.rate * layer.duration) : 0), 0);
  check(births <= VFX_LIMITS.births, `Project exceeds ${VFX_LIMITS.births} particle births per cycle`);
  const seed = number(input.seed, 7, 0, 4294967295, "Seed"); check(Number.isInteger(seed), "Seed must be an integer");
  return { version: 2, name: name(input.name, "VFX composition"), duration, looping: boolean(input.looping, true, "Looping"), seed, layers, bloom: { strength: number(input.bloom?.strength, .65, 0, 3, "Bloom strength"), radius: number(input.bloom?.radius, .4, 0, 1, "Bloom radius"), threshold: number(input.bloom?.threshold, .75, 0, 4, "Bloom threshold") } };
}
export function toVfxProject(input) {
  if (input?.version === 2 || input?.layers !== undefined) return validateVfxProject(input);
  const layer = createVfxLayer(); layer.effect = normalizeEffect(input); layer.mode = "continuous"; layer.duration = 3;
  return validateVfxProject({ version: 2, name: layer.effect.name, duration: 3, looping: true, seed: 7, layers: [layer] });
}
export function motionOffset(layer, time) {
  const t = clamp(time - layer.start, 0, layer.duration), a = t * layer.motionSpeed;
  return layer.motion === "line" ? layer.travel.map(v => v * t / layer.duration) : layer.motion === "orbit" ? [layer.travel[0] * (Math.cos(a) - 1), layer.travel[1] * Math.sin(a), layer.travel[2] * Math.sin(a)] : [0, 0, 0];
}
export function layerPoints(layer, time) {
  const samples=layer.effect.trailSamples;
  if(samples?.length) {
    const t=clamp(time,0,samples.at(-1).time), right=samples.findIndex(point=>point.time>=t);
    const b=samples[Math.max(0,right)],a=samples[Math.max(0,right-1)],alpha=b.time===a.time?0:(t-a.time)/(b.time-a.time);
    return {a:a.a.map((v,i)=>v+(b.a[i]-v)*alpha),b:a.b.map((v,i)=>v+(b.b[i]-v)*alpha)};
  }
  const euler = new Euler(...layer.orientation.map(v => v * Math.PI / 180), "XYZ"), a = new Vector3(...layer.effect.attachment0).add(new Vector3(...motionOffset(layer, time)));
  const b = new Vector3(...layer.effect.attachment1).sub(new Vector3(...layer.effect.attachment0)).applyEuler(euler).add(a);
  return { a: a.toArray(), b: b.toArray() };
}
function normalizeTrailSamples(samples) {
  check(Array.isArray(samples)&&samples.length>=2&&samples.length<=65,'Trail capture needs 2–65 samples');
  return samples.map((point,i)=>{
    const time=number(point.time,undefined,0,2,'Trail sample time');
    check(Number.isFinite(time)&&(i===0?time===0:time>samples[i-1].time),'Trail sample times must increase from zero');
    return {time,a:vector(point.a,[0,0,0]),b:vector(point.b,[0,0,0])};
  });
}
export function sampleLayerVisual(layer, time) {
  const age = time - layer.start, t = clamp(age / layer.duration, 0, 1), e = layer.effect;
  return { visible: layer.enabled && age >= 0 && age < layer.duration, t,
    position: e.attachment0.map((v, i) => v + motionOffset(layer, time)[i]),
    rotation: layer.orientation.map((v, i) => (v + (layer.spin?.[i] ?? 0) * Math.max(0, age)) * Math.PI / 180),
    scale: sampleCurve(layer.scale ?? [{ time: 0, value: 1 }, { time: 1, value: 1 }], t).value,
    color: sampleCurve(e.colors, t).color, opacity: 1 - sampleCurve(e.transparency, t).value };
}
function randomGenerator(seed) { let state = seed >>> 0; return () => { state = (Math.imul(1664525, state) + 1013904223) >>> 0; return state / 4294967296; }; }
export function sampleLayerParticles(layer, time, seed = 7, maxCount = VFX_LIMITS.previewParticles) {
  if (!layer.enabled || layer.effect.kind !== "emitter" || time < layer.start) return { particles: [], clipped: false };
  const e = layer.effect, rate = e.rate, particles = [];
  let hash = seed; for (const ch of layer.id) hash = Math.imul(hash ^ ch.charCodeAt(0), 16777619);
  const first = layer.mode === "burst" ? 0 : Math.max(0, Math.floor((time - e.lifetime[1] - layer.start) * rate));
  const total = layer.mode === "burst" ? layer.emitCount : Math.min(Math.ceil(layer.duration * rate), Math.floor((time - layer.start) * rate + .5));
  const orientation = new Euler(...layer.orientation.map(v => v * Math.PI / 180), "XYZ");
  let clipped = false;
  for (let i = first; i < total; i++) {
    const birth = layer.start + (layer.mode === "burst" ? 0 : (i + .5) / rate), age = time - birth;
    if (birth >= layer.start + layer.duration) continue;
    const random = randomGenerator(hash ^ Math.imul(i + 1, 2654435761)), between = range => range[0] + random() * (range[1] - range[0]);
    const lifetime = between(e.lifetime); if (age < 0 || age >= lifetime || lifetime <= 0) continue;
    if (particles.length >= maxCount) { clipped = true; break; }
    const speed = between(e.speed), spreadX = (random() - .5) * e.spread[0] * Math.PI / 180, spreadZ = (random() - .5) * e.spread[1] * Math.PI / 180;
    const aim = new Quaternion().setFromUnitVectors(new Vector3(0, 1, 0), new Vector3(...DIRECTIONS[e.direction]));
    const velocity = new Vector3(0, 1, 0).applyEuler(new Euler(spreadX, 0, spreadZ, "XYZ")).applyQuaternion(aim).applyEuler(orientation).multiplyScalar(speed);
    const origin = new Vector3(...e.attachment0).add(new Vector3(...motionOffset(layer, e.lockedToPart ? time : birth)));
    const decay = e.drag > 1e-5 ? (1 - Math.exp(-e.drag * age)) / e.drag : age;
    const accelerationTime = e.drag > 1e-5 ? (age - decay) / e.drag : age * age / 2;
    const position = origin.addScaledVector(velocity, decay).addScaledVector(new Vector3(...e.acceleration), accelerationTime);
    const t = age / lifetime, rotation = (between(e.rotation) + between(e.rotSpeed) * age) * Math.PI / 180;
    particles.push({ id: i, position: position.toArray(), size: sampleCurve(e.size, t).value, opacity: 1 - sampleCurve(e.transparency, t).value, color: sampleCurve(e.colors, t).color, rotation });
  }
  return { particles, clipped };
}
export function scaleVfxProject(input, factor) {
  number(factor, 1, .01, 100, "Scale"); const project = clone(input);
  for (const layer of project.layers) {
    const e = layer.effect;
    for (const key of ["attachment0", "attachment1", "speed", "acceleration", "dimensions"]) e[key] = e[key].map(v => v * factor);
    for (const key of ["width", "width1", "curve0", "curve1", "textureLength"]) e[key] *= factor;
    e.size.forEach(key => key.value *= factor); layer.travel = layer.travel.map(v => v * factor);
    check(e.size.every(key => key.value <= 100) && e.speed.every(v => v <= 500) && e.width <= 100, "Scaled effect exceeds native property limits");
  }
  return validateVfxProject(project);
}
export function retimeVfxProject(input, factor) {
  number(factor, 1, .05, 20, "Retime"); const project = clone(input); project.duration *= factor;
  for (const layer of project.layers) {
    layer.start *= factor; layer.duration *= factor; layer.motionSpeed /= factor; layer.spin = layer.spin.map(v => v / factor);
    const e = layer.effect; e.lifetime = e.lifetime.map(v => v * factor); e.speed = e.speed.map(v => v / factor); e.acceleration = e.acceleration.map(v => v / factor ** 2); e.rate /= factor; e.drag /= factor; e.rotSpeed = e.rotSpeed.map(v => v / factor); e.textureSpeed /= factor;
    check(e.lifetime.every(v => v <= 60) && e.speed.every(v => v <= 500) && e.rate <= 10000, "Retimed effect exceeds native property limits");
  }
  return validateVfxProject(project);
}

export function compositionPreset(kind = "impact") {
  const layer = (id, effect, options = {}) => ({ ...createVfxLayer(effect.kind, id), effect: normalizeEffect(effect), ...options });
  const gold = [{ time: 0, color: [255, 242, 190] }, { time: .3, color: [255, 130, 30] }, { time: 1, color: [170, 30, 12] }];
  const violet = [{ time: 0, color: [225, 205, 255] }, { time: .4, color: [140, 65, 255] }, { time: 1, color: [30, 180, 255] }];
  const fade = [{ time: 0, value: 0 }, { time: .5, value: .15 }, { time: 1, value: 1 }];
  let layers;
  if (kind === "impact" || kind === "magic") {
    const colors = kind === "magic" ? violet : gold;
    layers = [
      layer("flash", { name: "Impact flash", texture: TEXTURES[0].value, speed: [0, 0], lifetime: [.12, .18], size: [{ time: 0, value: .2 }, { time: .12, value: 4 }, { time: 1, value: 0 }], transparency: fade, colors, lightEmission: 1, attachment0: [0, 1, 0] }, { emitCount: 2, duration: .1 }),
      layer("sparks", { name: "Radial sparks", texture: TEXTURES[0].value, speed: [6, 16], lifetime: [.25, .65], spread: [180, 180], acceleration: [0, -18, 0], drag: 1.5, size: [{ time: 0, value: .22 }, { time: 1, value: 0 }], transparency: fade, colors, lightEmission: 1, rotation: [-180, 180], rotSpeed: [-120, 120], attachment0: [0, 1, 0] }, { emitCount: 64, duration: .1 }),
      layer("smoke", { name: "Afterglow smoke", texture: TEXTURES[1].value, speed: [.4, 1.2], lifetime: [.6, 1.25], spread: [120, 120], size: [{ time: 0, value: .3 }, { time: .4, value: 1.6 }, { time: 1, value: 2.4 }], transparency: [{ time: 0, value: .3 }, { time: 1, value: 1 }], colors: [{ time: 0, color: [100, 75, 80] }, { time: 1, color: [35, 35, 45] }], rotSpeed: [-40, 40], attachment0: [0, .8, 0] }, { start: .08, duration: .1, emitCount: 12 }),
    ];
  } else if (kind === "beam") {
    layers = [layer("beam", { kind: "beam", name: "Energy arc", colors: violet, width: .3, width1: .08, curve0: 2, curve1: -2, lightEmission: 1, attachment0: [-2, 1, 0], attachment1: [2, 1, 0], transparency: fade }, { duration: 1.4 }), layer("endpoint", { name: "Contact sparks", colors: violet, lightEmission: 1, rate: 25, speed: [1, 4], lifetime: [.2, .4], spread: [150, 150], texture: TEXTURES[0].value, attachment0: [2, 1, 0] }, { mode: "continuous", duration: 1.4 })];
  } else if (kind === "trail") {
    layers = [layer("trail", { kind: "trail", name: "Orbital slash", colors: violet, lightEmission: 1, width: 1, lifetime: [.35, .35], attachment0: [2, 1, 0], attachment1: [2, 1.5, 0], transparency: fade }, { motion: "orbit", travel: [2, .4, 2], motionSpeed: 7, duration: 1.2 })];
  } else {
    layers = [layer("fire", { name: "Flame core", texture: TEXTURES[2].value, rate: 40, lifetime: [.35, .7], speed: [1, 3], size: [{ time: 0, value: .6 }, { time: 1, value: 0 }], colors: gold, transparency: fade, lightEmission: .7 }, { mode: "continuous", duration: 2 }), layer("smoke", { name: "Smoke plume", texture: TEXTURES[1].value, rate: 14, lifetime: [.7, 1], speed: [.5, 1.2], size: [{ time: 0, value: .4 }, { time: 1, value: 1.5 }], transparency: [{ time: 0, value: .55 }, { time: 1, value: 1 }], colors: [{ time: 0, color: [90, 90, 100] }, { time: 1, color: [25, 25, 30] }], acceleration: [.3, .2, 0] }, { mode: "continuous", start: .1, duration: 2 })];
  }
  return validateVfxProject({ version: 2, name: ({ impact: "Ember impact", magic: "Arcane impact", beam: "Energy arc", trail: "Orbital slash", fire: "Layered flame" })[kind] || "Layered flame", duration: 3, looping: true, seed: 42, layers });
}

// Original procedural composition: no assets extracted from the reference video.
export function energySequencePreset() {
  const cyan = [60, 235, 255], pink = [225, 65, 255];
  const colors = color => [{ time: 0, color }, { time: 1, color }];
  const fade = [{ time: 0, value: 1 }, { time: .08, value: 0 }, { time: .8, value: .05 }, { time: 1, value: 1 }];
  const grow = [{ time: 0, value: .1 }, { time: .2, value: 1 }, { time: 1, value: 1.15 }];
  const layer = (id, effect, options = {}) => ({ ...createVfxLayer(effect.kind, id), start: .2, duration: 2.6, ...options, effect: normalizeEffect({ transparency: fade, colors: colors(cyan), brightness: 2, lightEmission: 1, attachment0: [0, 4, 0], ...effect }) });
  const layers = [
    layer("core", { kind: "shape", name: "Dark core", shape: "sphere", dimensions: [2.6, 2.6, .4], colors: colors([2, 4, 12]), brightness: 1, lightEmission: 0 }, { scale: grow }),
    layer("outer-ring", { kind: "shape", name: "Cyan charge ring", dimensions: [4.2, 4.2, .08], thickness: .025 }, { scale: grow, spin: [0, 0, 95] }),
    layer("inner-ring", { kind: "shape", name: "Magenta inner ring", dimensions: [3.5, 3.5, .07], thickness: .03, colors: colors(pink) }, { scale: grow, spin: [0, 0, -130] }),
    ...[0, 120, 240].map((angle, i) => layer(`slash-${i}`, { kind: "shape", name: `Orbit slash ${i + 1}`, shape: "slash", arc: 95, thickness: .12, dimensions: [5.6, 3.8, .08], colors: colors(i === 1 ? pink : cyan) }, { orientation: [0, 0, angle], spin: [0, 0, 145], scale: grow })),
    layer("charge", { kind: "emitter", name: "Charge glints", texture: TEXTURES[0].value, rate: 45, speed: [1, 3], lifetime: [.15, .45], spread: [180, 180], size: [{ time: 0, value: .2 }, { time: 1, value: 0 }] }, { mode: "continuous", start: .3, duration: 2.2 }),
    layer("beam", { kind: "beam", name: "Beam halo", attachment1: [0, 0, 13], width: .9, width1: .35, colors: colors(cyan), transparency: [{ time: 0, value: .1 }, { time: 1, value: .4 }] }, { start: 2.25, duration: .8 }),
    layer("beam-core", { kind: "beam", name: "White beam core", attachment1: [0, 0, 13], width: .3, width1: .1, colors: colors([255, 255, 255]), transparency: [{ time: 0, value: 0 }, { time: 1, value: 0 }] }, { start: 2.25, duration: .8 }),
    layer("impact-dome", { kind: "shape", name: "Impact dome", shape: "dome", dimensions: [10, 8, 10], attachment0: [0, 0, 13], transparency: [{ time: 0, value: .1 }, { time: 1, value: 1 }] }, { start: 2.7, duration: 1.3, scale: [{ time: 0, value: .05 }, { time: .3, value: .65 }, { time: 1, value: 1.2 }] }),
    layer("shockwave", { kind: "shape", name: "Ground shockwave", dimensions: [14, 14, .1], thickness: .035, colors: colors(pink), attachment0: [0, .08, 13] }, { start: 2.7, duration: 1.3, orientation: [-90, 0, 0], scale: [{ time: 0, value: .05 }, { time: 1, value: 1.5 }] }),
    layer("debris", { kind: "emitter", name: "Impact fragments", texture: TEXTURES[0].value, speed: [5, 13], lifetime: [.5, 1.2], spread: [150, 150], acceleration: [0, -20, 0], colors: colors(pink), size: [{ time: 0, value: .3 }, { time: 1, value: 0 }], attachment0: [0, .4, 13] }, { start: 2.7, duration: .1, emitCount: 100 }),
    layer("impact-light", { kind: "light", name: "Impact light", lightRange: 35, brightness: 5, attachment0: [0, 2, 13] }, { start: 2.7, duration: 1 }),
    layer("flash", { kind: "screen", name: "Release flash", colors: colors([220, 250, 255]), transparency: [{ time: 0, value: .65 }, { time: 1, value: 1 }] }, { start: 2.25, duration: .12 }),
  ];
  return validateVfxProject({ version: 2, name: "Astral discharge", duration: 4.5, seed: 42, looping: true, layers });
}
