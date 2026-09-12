import { sampleAnimation } from "./ui-effects.js";
import { applyVisualEffects } from "./ui-effects-renderer.js";

// Presentation only. Canonical state and hidden-target rejection stay on the server.
export function createUiMotion({ resolveTheme, resolveImage }) {
  let elements = new Map(), nodes = new Map(), documentValue = null, previousState = {}, enabled = false;
  let frame = 0, sequence = 0, reducedOverride = null;
  const active = new Map(), baseline = new Map(), listeners = [], visibilityVersions = new Map();
  const media = window.matchMedia("(prefers-reduced-motion: reduce)");
  const reduced = () => reducedOverride ?? media.matches;
  const keyFor = (id, clip) => `${id}\0${clip.id}`;
  function restore(id) {
    const element = elements.get(id), base = baseline.get(id), node = nodes.get(id);
    if (!element || base === undefined || !node) return;
    element.style.cssText = base;
    applyVisualEffects(element, node, resolveTheme(documentValue.theme), reference => resolveImage(reference, documentValue));
  }
  function apply(id, values) {
    const element = elements.get(id), node = nodes.get(id);
    if (!element || !node) return;
    if (values.offset) element.style.translate = `${values.offset[0]}px ${values.offset[1]}px`;
    if (values.size) { element.style.width = `${values.size[0]}px`; element.style.height = `${values.size[1]}px`; element.style.flex = "0 0 auto"; }
    if (values.rotation !== undefined) element.style.rotate = `${values.rotation}deg`;
    if (values.opacity !== undefined) element.style.opacity = String(values.opacity);
    for (const [property, css] of [["bg", "backgroundColor"], ["color", "color"], ["strokeColor", "borderColor"]]) if (values[property]) element.style[css] = `rgb(${values[property].map(Math.round).join(",")})`;
    if (values.strokeThickness !== undefined) element.style.borderWidth = `${values.strokeThickness}px`;
    if (values.cornerRadius !== undefined) element.style.borderRadius = `${values.cornerRadius}px`;
    if ((node.shape || node.texture) && Object.keys(values).some(key => !["offset", "size", "rotation", "opacity", "color"].includes(key))) {
      const styled = { ...node, ...Object.fromEntries(Object.entries(values).filter(([key]) => !["offset", "size", "textureOffset", "textureOpacity", "gradientRotation"].includes(key))) };
      if (node.texture) styled.texture = { ...node.texture, ...(values.textureOffset ? { offset: values.textureOffset } : {}), ...(values.textureOpacity === undefined ? {} : { opacity: values.textureOpacity }) };
      if (node.gradient && values.gradientRotation !== undefined) styled.gradient = { ...node.gradient, rotation: values.gradientRotation };
      applyVisualEffects(element, styled, resolveTheme(documentValue.theme), reference => resolveImage(reference, documentValue));
    } else if (node.gradient && values.gradientRotation !== undefined) {
      const base = values.bg || node.bg || [255, 255, 255];
      const colors = node.gradient.colors.map(color => `rgb(${color.map((v, i) => Math.round(v * base[i] / 255)).join(",")})`);
      element.style.backgroundImage = `linear-gradient(${values.gradientRotation + 90}deg, ${colors.join(",")})`;
    }
  }
  function finish(entry, cancelled = false) {
    if (active.get(entry.key) !== entry) return;
    active.delete(entry.key);
    if (cancelled || entry.clip.fill !== "forwards") restore(entry.id);
    entry.resolve?.();
  }
  function tick(now) {
    frame = 0;
    const samples = new Map();
    for (const entry of [...active.values()]) {
      const elapsed = (now - entry.start) / 1000 - (entry.clip.delay || 0);
      if (elapsed < 0) continue;
      const duration = entry.clip.keyframes.at(-1).time, repeats = entry.clip.repeat ?? 0;
      const done = repeats !== -1 && elapsed >= duration * (repeats + 1);
      let cycle = done ? repeats : Math.floor(elapsed / duration), time = done ? duration : elapsed % duration;
      if (entry.clip.direction === "alternate" && cycle % 2 === 1) time = duration - time;
      const values = sampleAnimation(entry.clip, time);
      entry.onFrame?.(time);
      if (done) {
        finish(entry);
        if (entry.clip.fill === "forwards") apply(entry.id, values);
      } else samples.set(entry.id, { ...(samples.get(entry.id) || {}), ...values });
    }
    for (const [id, values] of samples) apply(id, values);
    if (active.size) frame = requestAnimationFrame(tick);
  }
  function stop(id) {
    for (const entry of [...active.values()]) if (!id || entry.id === id) finish(entry, true);
    if (!active.size && frame) { cancelAnimationFrame(frame); frame = 0; }
  }
  function play(id, clip, { onFrame, force = false } = {}) {
    if ((!enabled && !force) || !elements.has(id)) return Promise.resolve();
    const key = keyFor(id, clip);
    const old = active.get(key); if (old) finish(old, true);
    if (reduced()) {
      if (clip.reducedMotion !== "skip" && clip.fill === "forwards") apply(id, sampleAnimation(clip, clip.keyframes.at(-1).time));
      return Promise.resolve();
    }
    return new Promise(resolve => {
      active.set(key, { key, id, clip, start: performance.now(), sequence: ++sequence, onFrame, resolve });
      if (!clip.delay) apply(id, sampleAnimation(clip, 0));
      if (!frame) frame = requestAnimationFrame(tick);
    });
  }
  function isVisible(id) {
    let element = elements.get(id);
    if (!element || !element.isConnected) return false;
    while (element) { if (element.hidden || element.inert) return false; element = element.parentElement; }
    return true;
  }
  function trigger(event, sourceId) {
    if (!enabled) return [];
    const promises = [];
    for (const node of nodes.values()) for (const clip of node.animations || []) {
      if (clip.trigger === event && (clip.sourceId || node.id) === sourceId && (event === "hide" || isVisible(node.id))) promises.push(play(node.id, clip));
    }
    return promises;
  }
  function visible(id, value) {
    const element = elements.get(id);
    if (!element || !enabled) return false;
    const wasVisible = !element.hidden && !element.inert;
    if (value === wasVisible) return true;
    const version = (visibilityVersions.get(id) || 0) + 1; visibilityVersions.set(id, version);
    const affected = [...elements.keys()].filter(candidate => candidate === id || element.contains(elements.get(candidate)));
    if (value) {
      for (const candidate of affected) stop(candidate);
      element.hidden = false; element.inert = false; element.removeAttribute("aria-hidden");
      for (const candidate of affected) trigger("show", candidate);
    } else {
      for (const candidate of affected) stop(candidate);
      const pending = affected.flatMap(candidate => isVisible(candidate) ? trigger("hide", candidate) : []);
      element.inert = true; element.setAttribute("aria-hidden", "true");
      if (!pending.length) element.hidden = true;
      else Promise.all(pending).then(() => { if (visibilityVersions.get(id) === version) { element.hidden = true; element.inert = false; } });
    }
    return true;
  }
  function updateState(state) {
    if (enabled) for (const node of nodes.values()) for (const clip of node.animations || []) {
      if (clip.trigger === "state" && previousState[clip.stateKey] !== state[clip.stateKey] && (!Object.hasOwn(clip, "stateValue") || clip.stateValue === state[clip.stateKey]) && isVisible(node.id)) play(node.id, clip);
    }
    previousState = { ...state };
  }
  function dispose() {
    stop(); for (const remove of listeners.splice(0)) remove();
    elements = new Map(); nodes = new Map(); baseline.clear(); visibilityVersions.clear(); enabled = false;
  }
  function mount(document, nodeElements, state, run) {
    dispose(); documentValue = document; elements = new Map(nodeElements); enabled = run; previousState = { ...state };
    const visit = node => { nodes.set(node.id, node); (node.children || []).forEach(visit); }; visit(document.root);
    for (const [id, element] of elements) baseline.set(id, element.style.cssText);
    const listen = (element, event, handler) => { element.addEventListener(event, handler); listeners.push(() => element.removeEventListener(event, handler)); };
    if (enabled) for (const [id, element] of elements) {
      listen(element, "mouseenter", () => trigger("hover", id));
      listen(element, "focus", () => trigger("hover", id));
      const endHover = () => { for (const node of nodes.values()) for (const clip of node.animations || []) if (clip.trigger === "hover" && (clip.sourceId || node.id) === id) { const entry = active.get(keyFor(node.id, clip)); if (entry) finish(entry, true); else if (clip.fill === "forwards") restore(node.id); } };
      listen(element, "mouseleave", endHover); listen(element, "blur", endHover);
      listen(element, "pointerdown", () => trigger("press", id));
      listen(element, "keydown", event => { if (event.key === "Enter" || event.key === " ") trigger("press", id); });
      trigger("mount", id);
      trigger("show", id);
    }
  }
  const onReducedMotion = () => { if (reduced()) stop(); };
  media.addEventListener("change", onReducedMotion);
  return {
    mount, dispose, visible, updateState, trigger, stop,
    reset(id) { stop(id); restore(id); },
    setReducedMotion(value) { reducedOverride = value; onReducedMotion(); },
    preview(id, clip, time) { stop(id); restore(id); apply(id, sampleAnimation(clip, time)); },
    playPreview(id, clip, onFrame) { stop(id); return play(id, { ...clip, repeat: 0, delay: 0, fill: "restore" }, { force: true, onFrame }); },
  };
}
