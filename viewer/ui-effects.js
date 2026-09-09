// Shared, data-only HUD effects contract. No SVG markup, URLs, or executable code.
export const SHAPES = Object.freeze(["rectangle", "ellipse", "triangle", "diamond", "star", "polygon", "path"]);
export const PATTERNS = Object.freeze(["image", "checker", "dots", "stripes", "diamonds", "studs"]);
export const MOTION_TRIGGERS = Object.freeze(["mount", "show", "hide", "hover", "press", "state", "action"]);
export const MOTION_EASINGS = Object.freeze(["linear", "easeIn", "easeOut", "easeInOut"]);
export const EFFECT_KEYS = Object.freeze(["shape", "texture", "rotation", "opacity", "clip", "mask", "locked", "textStroke", "dropShadow", "highlight", "animations"]);
export const MOTION_PROPERTIES = Object.freeze({
  offset: [-10000, 10000, 2], size: [1, 10000, 2], rotation: [-3600, 3600], opacity: [0, 1],
  bg: [0, 255, 3], color: [0, 255, 3], strokeColor: [0, 255, 3],
  strokeThickness: [0, 100], cornerRadius: [0, 1000], textureOffset: [-10000, 10000, 2],
  textureOpacity: [0, 1], gradientRotation: [0, 360],
});
const own = (o, key) => Object.prototype.hasOwnProperty.call(o, key);
const bad = message => { throw new Error(message); };
function record(value, keys, field) {
  if (!value || typeof value !== "object" || Array.isArray(value) || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) bad(`${field} must be an object`);
  if (Object.getOwnPropertySymbols(value).length) bad(`${field} must not contain symbol keys`);
  for (const key of Object.keys(value)) if (!keys.includes(key)) bad(`${field} has unknown field: ${key}`);
}
function number(value, min, max, field) {
  if (typeof value !== "number" || !Number.isFinite(value) || value < min || value > max) bad(`${field} must be between ${min} and ${max}`);
}
function tuple(value, count, min, max, field) {
  if (!Array.isArray(value) || value.length !== count) bad(`${field} must have ${count} numbers`);
  value.forEach(v => number(v, min, max, field));
}
function choice(value, values, field) { if (!values.includes(value)) bad(`${field} must be one of ${values.join(", ")}`); }
function identifier(value, field) { if (typeof value !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(value)) bad(`${field} must be a safe identifier`); }
function color(value, field) { tuple(value, 3, 0, 255, field); if (!value.every(Number.isInteger)) bad(`${field} must contain integer RGB channels`); }

// A bounded single contour in a 0..100 view box. Absolute M/L/Q/C/Z only.
export function flattenShapePath(path) {
  if (typeof path !== "string" || path.length > 2048 || !path.trim()) bad("shape.path must be a non-empty path of at most 2048 characters");
  const tokens = path.match(/[MLQCZ]|-?(?:\d+(?:\.\d*)?|\.\d+)/g) || [];
  if (path.replace(/[MLQCZ]|-?(?:\d+(?:\.\d*)?|\.\d+)|[\s,]/g, "")) bad("shape.path supports absolute M, L, Q, C, Z commands only");
  const points = []; let i = 0, cursor = null, closed = false;
  while (i < tokens.length) {
    const command = tokens[i++];
    if (closed || !["M", "L", "Q", "C", "Z"].includes(command)) bad("shape.path requires an explicit command before each point");
    if ((!cursor && command !== "M") || (cursor && command === "M")) bad("shape.path must contain exactly one contour starting with M");
    if (command === "Z") { closed = true; continue; }
    const count = { M: 2, L: 2, Q: 4, C: 6 }[command];
    const values = tokens.slice(i, i + count).map(Number); i += count;
    tuple(values, count, 0, 100, "shape.path coordinates");
    const end = values.slice(-2);
    if (command === "M" || command === "L") points.push(end);
    else {
      const start = cursor;
      for (let step = 1; step <= 16; step++) {
        const t = step / 16, u = 1 - t;
        points.push([0, 1].map(axis => command === "Q"
          ? u * u * start[axis] + 2 * u * t * values[axis] + t * t * end[axis]
          : u ** 3 * start[axis] + 3 * u * u * t * values[axis] + 3 * u * t * t * values[axis + 2] + t ** 3 * end[axis]));
      }
    }
    cursor = end;
    if (points.length > 256) bad("shape.path exceeds 256 sampled points");
  }
  if (points.length < 3 || !closed) bad("shape.path must have at least three points and close with Z");
  return points;
}

export function shapePoints(shape) {
  switch (shape?.kind) {
    case "triangle": return [[50, 0], [100, 100], [0, 100]];
    case "diamond": return [[50, 0], [100, 50], [50, 100], [0, 50]];
    case "star": return Array.from({ length: 10 }, (_, i) => { const angle = i * Math.PI / 5 - Math.PI / 2, radius = i % 2 ? 22 : 50; return [50 + Math.cos(angle) * radius, 50 + Math.sin(angle) * radius]; });
    case "polygon": return shape.points;
    case "path": return flattenShapePath(shape.path);
    default: return [];
  }
}

export function validateNodeEffects(node, field = "node") {
  for (const key of ["rotation", "opacity"]) if (own(node, key)) number(node[key], key === "rotation" ? -3600 : 0, key === "rotation" ? 3600 : 1, `${field}.${key}`);
  for (const key of ["clip", "locked"]) if (own(node, key) && typeof node[key] !== "boolean") bad(`${field}.${key} must be boolean`);
  if (own(node, "mask")) {
    choice(node.mask, ["none", "rectangle", "rounded", "ellipse"], `${field}.mask`);
    if (!["panel", "list", "grid"].includes(node.type)) bad(`${field}.mask requires a container`);
    if (node.scroll && ["rounded", "ellipse"].includes(node.mask)) bad(`${field}.mask: rounded/ellipse masks require a non-scrolling container`);
  }
  if (own(node, "shape")) {
    record(node.shape, ["kind", "points", "path"], `${field}.shape`);
    choice(node.shape.kind, SHAPES, `${field}.shape.kind`);
    if (!["panel", "button", "icon"].includes(node.type)) bad(`${field}.shape requires a panel, button, or icon`);
    if (node.shape.kind === "polygon") {
      if (!Array.isArray(node.shape.points) || node.shape.points.length < 3 || node.shape.points.length > 64) bad(`${field}.shape.points must have 3..64 points`);
      node.shape.points.forEach(point => tuple(point, 2, 0, 100, `${field}.shape.points`));
    } else if (own(node.shape, "points")) bad(`${field}.shape.points is only valid for polygon`);
    if (node.shape.kind === "path") flattenShapePath(node.shape.path);
    else if (own(node.shape, "path")) bad(`${field}.shape.path is only valid for path`);
  }
  if (own(node, "texture")) {
    const texture = node.texture;
    record(texture, ["kind", "image", "tint", "opacity", "size", "offset", "fit"], `${field}.texture`);
    choice(texture.kind, PATTERNS, `${field}.texture.kind`);
    if (!["panel", "list", "grid", "button", "icon"].includes(node.type)) bad(`${field}.texture requires a surface node`);
    if (texture.kind === "image") {
      if (typeof texture.image !== "string" || !/^(?:image:[A-Za-z0-9][A-Za-z0-9._-]{0,63}|(?:rbxassetid:\/\/)?[1-9]\d{0,19})$/.test(texture.image)) bad(`${field}.texture.image requires image:<id> or a Roblox asset id`);
    } else if (own(texture, "image")) bad(`${field}.texture.image is only valid for image textures`);
    if (own(texture, "tint")) color(texture.tint, `${field}.texture.tint`);
    if (own(texture, "opacity")) number(texture.opacity, 0, 1, `${field}.texture.opacity`);
    if (own(texture, "size")) tuple(texture.size, 2, 8, 2048, `${field}.texture.size`);
    if (own(texture, "offset")) tuple(texture.offset, 2, -10000, 10000, `${field}.texture.offset`);
    if (own(texture, "fit")) choice(texture.fit, ["tile", "stretch", "fit", "crop"], `${field}.texture.fit`);
    if (texture.kind !== "image" && texture.fit && texture.fit !== "tile") bad(`${field}.texture.fit must be tile for patterns`);
  }
  for (const key of ["textStroke", "dropShadow", "highlight"]) if (own(node, key)) {
    const value = node[key];
    record(value, key === "dropShadow" ? ["color", "opacity", "offset", "blur"] : ["color", "opacity", "thickness"], `${field}.${key}`);
    if (own(value, "color")) color(value.color, `${field}.${key}.color`);
    if (own(value, "opacity")) number(value.opacity, 0, 1, `${field}.${key}.opacity`);
    if (own(value, "thickness")) number(value.thickness, 0, 100, `${field}.${key}.thickness`);
    if (key === "dropShadow") {
      if (own(value, "offset")) tuple(value.offset, 2, -1000, 1000, `${field}.${key}.offset`);
      if (own(value, "blur")) number(value.blur, 0, 100, `${field}.${key}.blur`);
    }
    if (key === "textStroke" && !["label", "button", "input"].includes(node.type)) bad(`${field}.textStroke requires a text node`);
  }
  if (own(node, "animations")) {
    if (!Array.isArray(node.animations) || node.animations.length > 16) bad(`${field}.animations must have at most 16 clips`);
    const ids = new Set();
    for (const clip of node.animations) {
      validateAnimation(clip, `${field}.animations`);
      if (ids.has(clip.id)) bad(`${field}.animations has duplicate id: ${clip.id}`);
      ids.add(clip.id);
      for (const property of Object.keys(clip.keyframes[0].values)) {
        if (property.startsWith("texture") && !node.texture) bad(`${field}: ${property} animation requires a texture`);
        if (property === "gradientRotation" && !node.gradient) bad(`${field}: gradientRotation animation requires an explicit gradient`);
      }
    }
  }
}

export function validateAnimation(clip, field = "animation") {
  record(clip, ["id", "name", "trigger", "sourceId", "stateKey", "stateValue", "delay", "repeat", "direction", "easing", "fill", "reducedMotion", "keyframes"], field);
  identifier(clip.id, `${field}.id`);
  if (own(clip, "name") && (typeof clip.name !== "string" || clip.name.length > 160)) bad(`${field}.name must be text up to 160 characters`);
  choice(clip.trigger, MOTION_TRIGGERS, `${field}.trigger`);
  if (own(clip, "sourceId")) {
    identifier(clip.sourceId, `${field}.sourceId`);
    if (!["hover", "press", "action"].includes(clip.trigger)) bad(`${field}.sourceId requires hover, press, or action trigger`);
  }
  if (clip.trigger === "state") {
    if (typeof clip.stateKey !== "string" || !clip.stateKey || clip.stateKey.length > 128 || ["__proto__", "constructor", "prototype"].includes(clip.stateKey)) bad(`${field}.stateKey is invalid`);
    if (own(clip, "stateValue") && !["string", "number", "boolean"].includes(typeof clip.stateValue)) bad(`${field}.stateValue must be scalar`);
    if (typeof clip.stateValue === "number" && !Number.isFinite(clip.stateValue)) bad(`${field}.stateValue must be finite`);
    if (typeof clip.stateValue === "string" && clip.stateValue.length > 4096) bad(`${field}.stateValue exceeds 4096 characters`);
  } else if (own(clip, "stateKey") || own(clip, "stateValue")) bad(`${field}.stateKey/stateValue require a state trigger`);
  if (own(clip, "delay")) number(clip.delay, 0, 60, `${field}.delay`);
  if (own(clip, "repeat")) { number(clip.repeat, -1, 100, `${field}.repeat`); if (!Number.isInteger(clip.repeat)) bad(`${field}.repeat must be an integer`); }
  if (clip.trigger === "hide" && clip.repeat === -1) bad(`${field}: exit animations cannot repeat forever`);
  if (own(clip, "direction")) choice(clip.direction, ["normal", "alternate"], `${field}.direction`);
  if (own(clip, "easing")) choice(clip.easing, MOTION_EASINGS, `${field}.easing`);
  if (own(clip, "fill")) choice(clip.fill, ["restore", "forwards"], `${field}.fill`);
  if (own(clip, "reducedMotion")) choice(clip.reducedMotion, ["finish", "skip"], `${field}.reducedMotion`);
  if (!Array.isArray(clip.keyframes) || clip.keyframes.length < 2 || clip.keyframes.length > 64) bad(`${field}.keyframes must have 2..64 entries`);
  let previous = -1, properties;
  for (const frame of clip.keyframes) {
    record(frame, ["time", "values"], `${field}.keyframe`);
    number(frame.time, 0, 60, `${field}.keyframe.time`);
    if (frame.time <= previous || (previous === -1 && frame.time !== 0)) bad(`${field}: keyframes must start at zero and have increasing times`);
    previous = frame.time;
    record(frame.values, Object.keys(MOTION_PROPERTIES), `${field}.keyframe.values`);
    const keys = Object.keys(frame.values).sort();
    if (!keys.length || (properties && keys.join() !== properties.join())) bad(`${field}: every keyframe must animate the same non-empty property set`);
    properties = keys;
    for (const key of keys) {
      const [min, max, count] = MOTION_PROPERTIES[key];
      if (count) tuple(frame.values[key], count, min, max, `${field}.${key}`);
      else number(frame.values[key], min, max, `${field}.${key}`);
    }
  }
}

export function validateEffectReferences(root, initialState, imageIds) {
  const nodes = new Map();
  const visit = node => { nodes.set(node.id, node); (node.children || []).forEach(visit); }; visit(root);
  let clips = 0, frames = 0;
  for (const node of nodes.values()) {
    if (node.texture?.image?.startsWith("image:") && !imageIds.has(node.texture.image.slice(6))) bad(`node ${node.id} references unknown texture image`);
    for (const clip of node.animations || []) {
      clips++; frames += clip.keyframes.length;
      if (clips > 128 || frames > 2048) bad("document exceeds animation budget (128 clips / 2048 keyframes)");
      if (clip.sourceId && !nodes.has(clip.sourceId)) bad(`animation ${clip.id} references unknown source node`);
      if (clip.trigger === "action") {
        const source = nodes.get(clip.sourceId || node.id);
        if (source.type !== "button" && !(source.type === "icon" && source.button)) bad(`animation ${clip.id} action source must be a button`);
      }
      if (clip.trigger === "state") {
        if (!own(initialState, clip.stateKey)) bad(`animation ${clip.id} references unknown state key`);
        if (own(clip, "stateValue") && typeof clip.stateValue !== typeof initialState[clip.stateKey]) bad(`animation ${clip.id} stateValue must match its state type`);
      }
    }
  }
}

export function easeMotion(value, easing = "linear") {
  const t = Math.max(0, Math.min(1, value));
  return easing === "easeIn" ? t * t : easing === "easeOut" ? 1 - (1 - t) ** 2 : easing === "easeInOut" ? (t < .5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2) : t;
}
export function sampleAnimation(clip, time) {
  const frames = clip.keyframes, last = frames.at(-1);
  if (time <= 0) return structuredClone(frames[0].values);
  if (time >= last.time) return structuredClone(last.values);
  const index = frames.findIndex(frame => frame.time > time), left = frames[index - 1], right = frames[index];
  const t = easeMotion((time - left.time) / (right.time - left.time), clip.easing);
  return Object.fromEntries(Object.entries(left.values).map(([key, value]) => [key, Array.isArray(value)
    ? value.map((v, i) => v + (right.values[key][i] - v) * t)
    : value + (right.values[key] - value) * t]));
}
