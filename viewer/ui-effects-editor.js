import { EFFECT_KEYS, SHAPES, PATTERNS, MOTION_TRIGGERS, MOTION_EASINGS, MOTION_PROPERTIES, validateNodeEffects } from "./ui-effects.js";
import { hexToRgb, rgbToHex, installColorWheels } from "./color-wheel.js";

const titles = { rectangle: "Rectangle", ellipse: "Ellipse / circle", triangle: "Triangle", diamond: "Diamond", star: "Star", polygon: "Polygon", path: "Custom path", image: "Image", checker: "Checkerboard", dots: "Dots", stripes: "Stripes", diamonds: "Diamonds", studs: "Studs", mount: "On mount", show: "On show / open", hide: "On hide / close", hover: "Hover / focus", press: "Press", state: "State change", action: "Connection / action click", easeIn: "Ease in", easeOut: "Ease out", easeInOut: "Ease in/out", offset: "Position offset (px)", size: "Size (px)", bg: "Background color", color: "Text / fill color", strokeColor: "Outline color", strokeThickness: "Outline thickness", cornerRadius: "Corner radius", textureOffset: "Texture offset", textureOpacity: "Texture opacity", gradientRotation: "Gradient angle", rotation: "Rotation", opacity: "Opacity" };
const options = values => values.map(value => `<option value="${value}">${titles[value] || value}</option>`).join("");
const input = (id, label, type = "number", extra = "") => `<label>${label}<input id="effect-${id}" type="${type === "color" ? "text" : type}" ${type === "color" ? 'data-color-wheel aria-haspopup="dialog" maxlength="7"' : ""} ${extra}></label>`;
const select = (id, label, values, blank = "") => `<label>${label}<select id="effect-${id}">${blank ? `<option value="">${blank}</option>` : ""}${options(values)}</select></label>`;
const check = (id, label) => `<label class="check-row"><input id="effect-${id}" type="checkbox">${label}</label>`;
const section = (id, title, body) => `<details id="effect-section-${id}" class="inspector-section ui-effects-section"><summary>${title}</summary><div class="ui-effects-grid">${body}</div></details>`;
const pair = (text, label) => { const values = text.split(",").map(value => value.trim() === "" ? NaN : Number(value)); if (values.length !== 2 || !values.every(Number.isFinite)) throw new Error(`${label} requires two numbers: x,y`); return values; };

export function createEffectsEditor({ host, onChange, onError, motion, openImages }) {
  installColorWheels();
  const style = document.createElement("link"); style.rel = "stylesheet"; style.href = "./ui-effects-editor.css"; document.head.append(style);
  const wrapper = document.createElement("div"); wrapper.id = "hud-effects-editor";
  wrapper.innerHTML = section("transform", "Transform & compositing",
    input("rotation", "Rotation (degrees)", "number", 'min="-3600" max="3600" step="1" placeholder="0"') + input("opacity", "Element opacity", "number", 'min="0" max="1" step="0.01" placeholder="1"') + select("mask", "Container mask", ["none", "rectangle", "rounded", "ellipse"], "No mask override") + check("clip-children", "Clip overflowing children") + check("locked", "Lock moving / resizing")) +
    section("surface", "Shape & background texture",
      select("shape", "Shape", SHAPES, "Default rectangle") + `<label class="effects-wide" id="effect-geometry-label">Points / path<textarea id="effect-geometry" rows="3" spellcheck="false" placeholder="0,0 100,0 100,100 0,100"></textarea></label><p class="field-help effects-wide">Polygon: x,y pairs. Path: absolute M/L/Q/C/Z, closed, in a 0–100 box. Fill and outline use Appearance above.</p>` +
      select("texture", "Background texture", PATTERNS, "None") + input("texture-image", "Image reference", "text", 'list="effect-images" placeholder="image:id or Roblox asset id"') + `<datalist id="effect-images"></datalist><button id="effect-images-open" type="button">Open Images</button>` + input("texture-tint", "Texture tint", "color") + input("texture-opacity", "Texture opacity", "number", 'min="0" max="1" step="0.01"') + input("texture-size", "Tile size (px)", "text", 'placeholder="32,32"') + input("texture-offset", "Texture offset (px)", "text", 'placeholder="0,0"') + select("texture-fit", "Image fit", ["tile", "stretch", "fit", "crop"])) +
    section("depth", "Outline, shadow & highlight",
      check("text-stroke", "Text outline") + input("text-stroke-color", "Text outline color", "color") + input("text-stroke-width", "Text outline width", "number", 'min="0" max="100" step="0.5"') + input("text-stroke-opacity", "Text outline opacity", "number", 'min="0" max="1" step="0.01"') +
      check("shadow", "Drop shadow") + input("shadow-color", "Shadow color", "color") + input("shadow-opacity", "Shadow opacity", "number", 'min="0" max="1" step="0.01"') + input("shadow-offset", "Shadow offset (px)", "text") + input("shadow-blur", "Shadow blur", "number", 'min="0" max="100" step="1"') +
      check("highlight", "Inner highlight") + input("highlight-color", "Highlight color", "color") + input("highlight-opacity", "Highlight opacity", "number", 'min="0" max="1" step="0.01"') + input("highlight-width", "Highlight width", "number", 'min="0" max="100" step="0.5"')) +
    section("animation", "Animation timeline",
      `<label class="effects-wide">Clip<select id="effect-clip"></select></label><div class="button-row effects-wide"><button id="effect-clip-add" type="button">New clip</button><button id="effect-clip-copy" type="button">Duplicate</button><button id="effect-clip-delete" type="button">Delete clip</button></div>` +
      input("clip-name", "Clip name", "text", 'maxlength="160"') + select("clip-trigger", "Trigger", MOTION_TRIGGERS) + `<label>Source node<select id="effect-clip-source"></select></label><label>State key<select id="effect-clip-state"></select></label>` + check("clip-match", "Match a state value") + input("clip-value", "State value", "text") +
      input("clip-delay", "Delay (seconds)", "number", 'min="0" max="60" step="0.05"') + input("clip-repeat", "Repeats (-1 = forever)", "number", 'min="-1" max="100" step="1"') + select("clip-easing", "Easing", MOTION_EASINGS) + select("clip-direction", "Direction", ["normal", "alternate"]) + select("clip-fill", "After playback", ["restore", "forwards"]) + select("clip-reduced", "Reduced motion", ["finish", "skip"]) +
      `<label>Track<select id="effect-track"></select></label><label>Add property<select id="effect-track-new">${options(Object.keys(MOTION_PROPERTIES))}</select></label><div class="button-row effects-wide"><button id="effect-track-add" type="button">Add track</button><button id="effect-track-delete" type="button">Remove track</button></div><div id="effect-keyframes" class="effects-wide"></div><button id="effect-keyframe-add" type="button">Add keyframe</button><label class="effects-wide">Preview time <output id="effect-time">0.00s</output><input id="effect-scrub" type="range" min="0" max="1" step="0.01" value="0"></label><div class="button-row effects-wide"><button id="effect-play" type="button">Play</button><button id="effect-stop" type="button">Stop / reset</button></div>${check("preview-reduced", "Preview reduced motion")}<p class="field-help effects-wide">Scrubbing never changes saved values. Tracks share keyframe times; delays sequence clips. Closing waits for finite exit clips. System reduced-motion preferences are respected.</p>`);
  host.insertAdjacentElement("afterend", wrapper);
  const el = id => wrapper.querySelector(`#effect-${id}`);
  let node = null, doc = null, draft = {}, selectedClip = "", selectedTrack = "opacity";
  const currentClip = () => draft.animations?.find(clip => clip.id === selectedClip);
  const fieldValue = (id, value) => { el(id).value = value === undefined ? "" : value; };
  const setColor = (id, value, fallback) => fieldValue(id, rgbToHex(value || fallback));
  const show = (id, visible) => { const field = el(id); field.closest("label")?.toggleAttribute("hidden", !visible); field.disabled = !visible || !node; };
  function save(change) {
    if (!node) return;
    const previous = structuredClone(draft);
    try { change(); const checked = { ...node }; for (const key of EFFECT_KEYS) delete checked[key]; validateNodeEffects({ ...checked, ...draft }); onError(""); onChange(); }
    catch (error) { draft = previous; onError(error instanceof Error ? error.message : String(error)); }
  }
  function syncSurface() {
    const surface = node && ["panel", "button", "icon", "list", "grid"].includes(node.type);
    el("section-surface").hidden = !surface;
    show("shape", Boolean(node && ["panel", "button", "icon"].includes(node.type)));
    el("geometry-label").hidden = !["polygon", "path"].includes(draft.shape?.kind);
    show("mask", Boolean(node && ["panel", "list", "grid"].includes(node.type)));
    show("text-stroke", Boolean(node && ["label", "button", "input"].includes(node.type)));
    for (const field of ["text-stroke-color", "text-stroke-width", "text-stroke-opacity"]) show(field, Boolean(draft.textStroke));
    for (const field of ["texture-tint", "texture-opacity", "texture-size", "texture-offset"]) show(field, Boolean(draft.texture));
    show("texture-image", Boolean(surface));
    show("texture-fit", draft.texture?.kind === "image");
    el("images-open").hidden = draft.texture?.kind !== "image";
    for (const field of ["shadow-color", "shadow-opacity", "shadow-offset", "shadow-blur"]) show(field, Boolean(draft.dropShadow));
    for (const field of ["highlight-color", "highlight-opacity", "highlight-width"]) show(field, Boolean(draft.highlight));
  }
  function renderFields() {
    fieldValue("rotation", draft.rotation); fieldValue("opacity", draft.opacity); fieldValue("mask", draft.mask);
    el("clip-children").checked = draft.clip === true; el("locked").checked = draft.locked === true;
    fieldValue("shape", draft.shape?.kind); fieldValue("geometry", draft.shape?.path || draft.shape?.points?.map(point => point.join(",")).join(" ") || "");
    fieldValue("texture", draft.texture?.kind); fieldValue("texture-image", draft.texture?.image);
    setColor("texture-tint", draft.texture?.tint, [255, 255, 255]); fieldValue("texture-opacity", draft.texture?.opacity ?? .2); fieldValue("texture-size", (draft.texture?.size || [32, 32]).join(",")); fieldValue("texture-offset", (draft.texture?.offset || [0, 0]).join(",")); fieldValue("texture-fit", draft.texture?.fit || "tile");
    el("text-stroke").checked = Boolean(draft.textStroke); setColor("text-stroke-color", draft.textStroke?.color, [0, 0, 0]); fieldValue("text-stroke-width", draft.textStroke?.thickness ?? 1); fieldValue("text-stroke-opacity", draft.textStroke?.opacity ?? 1);
    el("shadow").checked = Boolean(draft.dropShadow); setColor("shadow-color", draft.dropShadow?.color, [0, 0, 0]); fieldValue("shadow-opacity", draft.dropShadow?.opacity ?? .4); fieldValue("shadow-offset", (draft.dropShadow?.offset || [0, 4]).join(",")); fieldValue("shadow-blur", draft.dropShadow?.blur ?? 4);
    el("highlight").checked = Boolean(draft.highlight); setColor("highlight-color", draft.highlight?.color, [255, 255, 255]); fieldValue("highlight-opacity", draft.highlight?.opacity ?? .5); fieldValue("highlight-width", draft.highlight?.thickness ?? 1);
    el("images").replaceChildren(...(doc?.images || []).map(image => new Option(image.name, `image:${image.id}`)));
    syncSurface(); renderClip();
  }
  function renderClip() {
    if (!draft.animations?.some(clip => clip.id === selectedClip)) selectedClip = draft.animations?.[0]?.id || "";
    el("clip").replaceChildren(...(draft.animations || []).map(clip => new Option(clip.name || clip.id, clip.id)));
    el("clip").value = selectedClip;
    const clip = currentClip();
    for (const control of el("section-animation").querySelectorAll("input,select,button")) control.disabled = !node || (!clip && control !== el("clip-add") && control !== el("preview-reduced"));
    fieldValue("clip-name", clip?.name || clip?.id); fieldValue("clip-trigger", clip?.trigger || "show");
    const all = []; const visit = value => { all.push(value); (value.children || []).forEach(visit); }; if (doc) visit(doc.root);
    el("clip-source").replaceChildren(new Option("This node", ""), ...all.filter(item => clip?.trigger !== "action" || item.type === "button" || (item.type === "icon" && item.button)).map(item => new Option(item.name || item.id, item.id)));
    fieldValue("clip-source", clip?.sourceId || "");
    el("clip-state").replaceChildren(new Option("Select state…", ""), ...Object.keys(doc?.initialState || {}).map(key => new Option(key, key))); fieldValue("clip-state", clip?.stateKey || "");
    el("clip-match").checked = Boolean(clip && Object.hasOwn(clip, "stateValue")); fieldValue("clip-value", clip?.stateValue);
    fieldValue("clip-delay", clip?.delay ?? 0); fieldValue("clip-repeat", clip?.repeat ?? 0); fieldValue("clip-easing", clip?.easing || "linear"); fieldValue("clip-direction", clip?.direction || "normal"); fieldValue("clip-fill", clip?.fill || "restore"); fieldValue("clip-reduced", clip?.reducedMotion || "finish");
    show("clip-source", Boolean(clip && ["hover", "press", "action"].includes(clip.trigger)));
    for (const field of ["clip-state", "clip-match", "clip-value"]) show(field, clip?.trigger === "state");
    el("clip-value").disabled = !clip || !Object.hasOwn(clip, "stateValue");
    const properties = Object.keys(clip?.keyframes[0].values || {});
    if (!properties.includes(selectedTrack)) selectedTrack = properties[0] || "opacity";
    el("track").replaceChildren(...properties.map(property => new Option(titles[property] || property, property))); el("track").value = selectedTrack;
    el("keyframes").replaceChildren();
    for (const [index, keyframe] of (clip?.keyframes || []).entries()) {
      const row = document.createElement("div"); row.className = "effect-keyframe";
      const time = document.createElement("input"); time.type = "number"; time.min = "0"; time.max = "60"; time.step = ".05"; time.value = keyframe.time; time.disabled = index === 0; time.setAttribute("aria-label", `Keyframe ${index + 1} time`);
      const value = document.createElement("input"), dimensions = MOTION_PROPERTIES[selectedTrack][2];
      value.type = dimensions ? "text" : "number";
      if (dimensions === 3) { value.setAttribute("data-color-wheel", ""); value.setAttribute("aria-haspopup", "dialog"); }
      value.value = dimensions === 3 ? rgbToHex(keyframe.values[selectedTrack].map(Math.round)) : dimensions ? keyframe.values[selectedTrack].join(",") : keyframe.values[selectedTrack]; value.step = "any";
      value.setAttribute("aria-label", `Keyframe ${index + 1} ${titles[selectedTrack] || selectedTrack}`);
      const remove = document.createElement("button"); remove.type = "button"; remove.textContent = "×"; remove.setAttribute("aria-label", `Remove keyframe ${index + 1}`); remove.disabled = clip.keyframes.length <= 2 || index === 0;
      time.addEventListener("change", () => { save(() => { keyframe.time = Number(time.value); clip.keyframes.sort((a, b) => a.time - b.time); }); renderClip(); });
      value.addEventListener("change", () => { save(() => { keyframe.values[selectedTrack] = dimensions === 3 ? hexToRgb(value.value) : dimensions ? pair(value.value, "Keyframe value") : value.value.trim() ? Number(value.value) : NaN; }); renderClip(); });
      remove.addEventListener("click", () => { save(() => clip.keyframes.splice(index, 1)); renderClip(); });
      row.append(time, value, remove); el("keyframes").append(row);
    }
    el("scrub").max = String(clip?.keyframes.at(-1).time || 1); el("scrub").value = "0"; el("time").textContent = "0.00s";
  }
  const on = (id, handler, redraw = false) => el(id).addEventListener("change", () => { save(handler); if (redraw) renderFields(); });
  for (const key of ["rotation", "opacity"]) on(key, () => { if (el(key).value.trim()) draft[key] = Number(el(key).value); else delete draft[key]; });
  on("clip-children", () => { draft.clip = el("clip-children").checked; });
  on("locked", () => { draft.locked = el("locked").checked; });
  on("mask", () => { if (el("mask").value) draft.mask = el("mask").value; else delete draft.mask; });
  on("shape", () => { const kind = el("shape").value; if (!kind) delete draft.shape; else draft.shape = { kind, ...(kind === "polygon" ? { points: [[0, 0], [100, 0], [100, 100], [0, 100]] } : kind === "path" ? { path: "M 0 0 L 100 0 L 100 100 L 0 100 Z" } : {}) }; }, true);
  on("geometry", () => { if (draft.shape?.kind === "path") draft.shape.path = el("geometry").value.trim(); else if (draft.shape?.kind === "polygon") draft.shape.points = el("geometry").value.trim().split(/\s+/).map(value => pair(value, "Polygon point")); });
  on("texture", () => { const kind = el("texture").value; const image = el("texture-image").value.trim() || (doc.images[0] ? `image:${doc.images[0].id}` : ""); if (kind === "image" && !image) throw new Error("Import an image in Images, or enter its Roblox asset id in Image reference first"); if (!kind) delete draft.texture; else draft.texture = { kind, ...(kind === "image" ? { image } : {}), opacity: .2, size: [32, 32], tint: [255, 255, 255] }; }, true);
  on("texture-image", () => { const image = el("texture-image").value.trim(); if (image) draft.texture = { ...draft.texture, kind: "image", image }; }, true);
  on("texture-tint", () => { draft.texture.tint = hexToRgb(el("texture-tint").value); });
  on("texture-opacity", () => { draft.texture.opacity = Number(el("texture-opacity").value); });
  for (const key of ["size", "offset"]) on(`texture-${key}`, () => { draft.texture[key] = pair(el(`texture-${key}`).value, `Texture ${key}`); });
  on("texture-fit", () => { draft.texture.fit = el("texture-fit").value; });
  el("images-open").addEventListener("click", openImages);
  for (const [prefix, key] of [["text-stroke", "textStroke"], ["shadow", "dropShadow"], ["highlight", "highlight"]]) {
    on(prefix, () => { if (el(prefix).checked) draft[key] = {}; else delete draft[key]; }, true);
    on(`${prefix}-color`, () => { draft[key].color = hexToRgb(el(`${prefix}-color`).value); });
    on(`${prefix}-opacity`, () => { draft[key].opacity = Number(el(`${prefix}-opacity`).value); });
    if (key !== "dropShadow") on(`${prefix}-width`, () => { draft[key].thickness = Number(el(`${prefix}-width`).value); });
  }
  on("shadow-offset", () => { draft.dropShadow.offset = pair(el("shadow-offset").value, "Shadow offset"); });
  on("shadow-blur", () => { draft.dropShadow.blur = Number(el("shadow-blur").value); });
  const uniqueClipId = () => { let id = "animation", i = 2; while (draft.animations?.some(clip => clip.id === id)) id = `animation-${i++}`; return id; };
  el("clip-add").addEventListener("click", () => { save(() => { selectedClip = uniqueClipId(); (draft.animations ||= []).push({ id: selectedClip, name: "Animation", trigger: "show", easing: "easeOut", keyframes: [{ time: 0, values: { opacity: 0 } }, { time: .25, values: { opacity: 1 } }] }); }); renderClip(); });
  el("clip-copy").addEventListener("click", () => { save(() => { const clip = structuredClone(currentClip()); clip.id = uniqueClipId(); clip.name = `${clip.name || "Animation"} copy`.slice(0, 160); draft.animations.push(clip); selectedClip = clip.id; }); renderClip(); });
  el("clip-delete").addEventListener("click", () => { motion.reset(node.id); save(() => { draft.animations = draft.animations.filter(clip => clip.id !== selectedClip); if (!draft.animations.length) delete draft.animations; }); renderClip(); });
  el("clip").addEventListener("change", () => { selectedClip = el("clip").value; motion.reset(node.id); renderClip(); });
  on("clip-name", () => { currentClip().name = el("clip-name").value; });
  on("clip-trigger", () => { const clip = currentClip(); clip.trigger = el("clip-trigger").value; delete clip.sourceId; delete clip.stateKey; delete clip.stateValue; if (clip.trigger === "state") { const key = Object.keys(doc.initialState)[0]; if (!key) throw new Error("Add a state key in the State panel before using a state trigger"); clip.stateKey = key; } if (clip.trigger === "action" && node.type !== "button" && !(node.type === "icon" && node.button)) { const all = []; const visit = n => { all.push(n); (n.children || []).forEach(visit); }; visit(doc.root); const source = all.find(n => n.type === "button" || (n.type === "icon" && n.button)); if (!source) throw new Error("Add a button before choosing an action trigger"); clip.sourceId = source.id; } }, true);
  on("clip-source", () => { const clip = currentClip(); if (el("clip-source").value) clip.sourceId = el("clip-source").value; else delete clip.sourceId; });
  on("clip-state", () => { const clip = currentClip(); clip.stateKey = el("clip-state").value; delete clip.stateValue; }, true);
  on("clip-match", () => { const clip = currentClip(); if (el("clip-match").checked) clip.stateValue = doc.initialState[clip.stateKey]; else delete clip.stateValue; }, true);
  on("clip-value", () => { const clip = currentClip(), type = typeof doc.initialState[clip.stateKey], raw = el("clip-value").value; if (type === "boolean" && !["true", "false"].includes(raw)) throw new Error("State value must be true or false"); clip.stateValue = type === "boolean" ? raw === "true" : type === "number" ? raw.trim() ? Number(raw) : NaN : raw; });
  for (const key of ["delay", "repeat", "easing", "direction", "fill"]) on(`clip-${key}`, () => { currentClip()[key] = ["delay", "repeat"].includes(key) ? Number(el(`clip-${key}`).value) : el(`clip-${key}`).value; });
  on("clip-reduced", () => { currentClip().reducedMotion = el("clip-reduced").value; });
  el("track").addEventListener("change", () => { selectedTrack = el("track").value; renderClip(); });
  el("track-add").addEventListener("click", () => { save(() => { const property = el("track-new").value, clip = currentClip(); if (Object.hasOwn(clip.keyframes[0].values, property)) return; const count = MOTION_PROPERTIES[property][2]; const value = property === "size" ? [100, 100] : property === "opacity" ? 1 : property === "textureOpacity" ? draft.texture?.opacity ?? .2 : property === "gradientRotation" ? node.gradient?.rotation ?? 0 : node[property] ?? (count === 3 ? [255, 255, 255] : count === 2 ? [0, 0] : 0); clip.keyframes.forEach(frame => { frame.values[property] = structuredClone(value); }); selectedTrack = property; }); renderClip(); });
  el("track-delete").addEventListener("click", () => { save(() => { const clip = currentClip(); if (Object.keys(clip.keyframes[0].values).length <= 1) throw new Error("A clip needs at least one track"); clip.keyframes.forEach(frame => delete frame.values[selectedTrack]); }); renderClip(); });
  el("keyframe-add").addEventListener("click", () => { save(() => { const clip = currentClip(), last = clip.keyframes.at(-1); clip.keyframes.push({ time: Math.round((last.time + .25) * 1000) / 1000, values: structuredClone(last.values) }); }); renderClip(); });
  el("scrub").addEventListener("input", () => { const time = Number(el("scrub").value); el("time").textContent = `${time.toFixed(2)}s`; if (currentClip()) motion.preview(node.id, currentClip(), time); });
  el("play").addEventListener("click", () => { if (currentClip()) motion.playPreview(node.id, currentClip(), time => { el("scrub").value = time; el("time").textContent = `${time.toFixed(2)}s`; }); });
  el("stop").addEventListener("click", () => { motion.reset(node.id); el("scrub").value = "0"; el("time").textContent = "0.00s"; });
  el("preview-reduced").addEventListener("change", () => motion.setReducedMotion(el("preview-reduced").checked ? true : null));
  return {
    render(nextNode, document, preserve) {
      doc = document; wrapper.hidden = !nextNode;
      if (preserve && node?.id === nextNode?.id) { node = nextNode; return; }
      if (node?.id !== nextNode?.id && node) motion.reset(node.id);
      node = nextNode; draft = Object.fromEntries(EFFECT_KEYS.filter(key => node && Object.hasOwn(node, key)).map(key => [key, structuredClone(node[key])]));
      if (node) renderFields();
    },
    apply(target) { if (node?.id !== target.id) return; for (const key of EFFECT_KEYS) { if (Object.hasOwn(draft, key)) target[key] = structuredClone(draft[key]); else delete target[key]; } },
  };
}
