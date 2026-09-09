const installedRoots = new WeakSet();
let activePicker = null;

export function rgbToHex(value) {
  if (!Array.isArray(value) || value.length !== 3) return "#000000";
  return `#${value.map((channel) => Math.max(0, Math.min(255, Math.round(Number(channel) || 0))).toString(16).padStart(2, "0")).join("").toUpperCase()}`;
}

export function hexToRgb(value) {
  const text = String(value ?? "").trim();
  if (!text) return null;
  const match = text.match(/^#?([0-9a-f]{6})$/i);
  if (!match) throw new Error("color must be a six-digit hex value such as #AABBCC");
  return [0, 1, 2].map((index) => Number.parseInt(match[1].slice(index * 2, index * 2 + 2), 16));
}

export function rgbToHsl(value, previousHue = 0) {
  if (!Array.isArray(value) || value.length !== 3 || value.some((channel) => !Number.isFinite(Number(channel)))) {
    throw new Error("color must be an RGB triplet");
  }
  const red = (Number(value?.[0]) || 0) / 255;
  const green = (Number(value?.[1]) || 0) / 255;
  const blue = (Number(value?.[2]) || 0) / 255;
  const maximum = Math.max(red, green, blue);
  const minimum = Math.min(red, green, blue);
  const delta = maximum - minimum;
  const lightness = (maximum + minimum) / 2;
  let hue = Number(previousHue) || 0;
  let saturation = 0;
  if (delta) {
    if (maximum === red) hue = 60 * (((green - blue) / delta) % 6);
    else if (maximum === green) hue = 60 * ((blue - red) / delta + 2);
    else hue = 60 * ((red - green) / delta + 4);
    saturation = delta / (1 - Math.abs(2 * lightness - 1));
  }
  if (hue < 0) hue += 360;
  return { h: hue, s: saturation, l: lightness };
}

export function hslToRgb({ h = 0, s = 0, l = 0 } = {}) {
  const hue = ((Number(h) || 0) % 360 + 360) % 360;
  const saturation = Math.max(0, Math.min(1, Number(s) || 0));
  const lightness = Math.max(0, Math.min(1, Number(l) || 0));
  const chroma = (1 - Math.abs(2 * lightness - 1)) * saturation;
  const sector = hue / 60;
  const second = chroma * (1 - Math.abs((sector % 2) - 1));
  const match = lightness - chroma / 2;
  const colors = sector < 1 ? [chroma, second, 0]
    : sector < 2 ? [second, chroma, 0]
      : sector < 3 ? [0, chroma, second]
        : sector < 4 ? [0, second, chroma]
          : sector < 5 ? [second, 0, chroma]
            : [chroma, 0, second];
  return colors.map((channel) => Math.round((channel + match) * 255));
}

function isColorInput(target) {
  return typeof HTMLInputElement !== "undefined" && target instanceof HTMLInputElement && (target.type === "color" || target.hasAttribute("data-color-wheel"));
}

function wheelBackground(hsl) {
  const lightness = `${Math.round(hsl.l * 100)}%`;
  const neutral = `hsl(0 0% ${lightness})`;
  const hues = [0, 60, 120, 180, 240, 300, 360].map((hue) => `hsl(${hue} 100% ${lightness})`).join(", ");
  return `radial-gradient(circle at center, ${neutral} 0%, hsl(0 0% ${lightness} / 0) 69%), conic-gradient(${hues})`;
}

function installStyles(documentValue) {
  if (documentValue.querySelector("link[data-buildkit-color-wheel]")) return;
  const link = documentValue.createElement("link");
  link.rel = "stylesheet";
  try { link.href = new URL("./color-wheel.css", documentValue.baseURI).href; }
  catch { link.href = "./color-wheel.css"; }
  link.dataset.buildkitColorWheel = "true";
  documentValue.head?.append(link);
}

function closePicker(commit = true) {
  if (!activePicker) return;
  const picker = activePicker;
  activePicker = null;
  if (!commit) {
    if (picker.input.value.toLowerCase() !== picker.original.toLowerCase()) {
      picker.input.value = picker.original;
      picker.input.dispatchEvent(new Event("input", { bubbles: true }));
    }
  }
  else if (picker.input.value.toLowerCase() !== picker.original.toLowerCase()) picker.input.dispatchEvent(new Event("change", { bubbles: true }));
  picker.popup.remove();
  picker.input.removeAttribute("aria-expanded");
  picker.input.focus({ preventScroll: true });
}

function positionPicker(picker) {
  const inputRect = picker.input.getBoundingClientRect();
  const popupRect = picker.popup.getBoundingClientRect();
  const margin = 8;
  const left = Math.max(margin, Math.min(inputRect.left, innerWidth - popupRect.width - margin));
  const below = inputRect.bottom + margin;
  const top = below + popupRect.height <= innerHeight - margin
    ? below
    : Math.max(margin, inputRect.top - popupRect.height - margin);
  Object.assign(picker.popup.style, { left: `${left}px`, top: `${top}px` });
}

function openPicker(input) {
  if (input.disabled) return;
  if (activePicker?.input === input) return;
  if (activePicker) closePicker(true);
  const documentValue = input.ownerDocument;
  const original = /^#[0-9a-f]{6}$/i.test(input.value) ? input.value.toLowerCase() : "#000000";
  input.value = original;
  const hsl = rgbToHsl(hexToRgb(original));
  const popup = documentValue.createElement("section");
  popup.className = "buildkit-color-wheel-popover";
  popup.setAttribute("role", "dialog");
  popup.setAttribute("aria-label", "Choose color");
  popup.innerHTML = `<div class="buildkit-color-wheel-heading"><strong>Color</strong><button type="button" data-color-close aria-label="Done">Done</button></div><div class="buildkit-color-wheel-disc" role="slider" tabindex="0" aria-label="Hue and saturation"></div><div class="buildkit-color-wheel-fields"><label>Hue <input data-color-hue type="range" min="0" max="360" step="1"></label><label>Saturation <input data-color-saturation type="range" min="0" max="100" step="1"></label><label>Lightness <input data-color-lightness type="range" min="0" max="100" step="1"></label><label>Hex <input data-color-hex type="text" inputmode="text" spellcheck="false" maxlength="7"></label></div>`;
  documentValue.body.append(popup);
  const picker = { input, popup, original, hsl: { ...hsl } };
  activePicker = picker;
  input.setAttribute("aria-expanded", "true");
  const disc = popup.querySelector("[data-color-disc], .buildkit-color-wheel-disc");
  const hue = popup.querySelector("[data-color-hue]");
  const saturation = popup.querySelector("[data-color-saturation]");
  const lightness = popup.querySelector("[data-color-lightness]");
  const hex = popup.querySelector("[data-color-hex]");
  const sync = (emitInput = true) => {
    const color = hslToRgb(picker.hsl);
    input.value = rgbToHex(color);
    hue.value = String(Math.round(picker.hsl.h));
    saturation.value = String(Math.round(picker.hsl.s * 100));
    lightness.value = String(Math.round(picker.hsl.l * 100));
    hex.value = input.value;
    disc.style.background = wheelBackground(picker.hsl);
    const angle = (picker.hsl.h - 90) * Math.PI / 180;
    disc.style.setProperty("--color-wheel-x", `${50 + Math.cos(angle) * picker.hsl.s * 43}%`);
    disc.style.setProperty("--color-wheel-y", `${50 + Math.sin(angle) * picker.hsl.s * 43}%`);
    disc.setAttribute("aria-valuemin", "0");
    disc.setAttribute("aria-valuemax", "360");
    disc.setAttribute("aria-valuenow", String(Math.round(picker.hsl.h)));
    disc.setAttribute("aria-valuetext", `Hue ${Math.round(picker.hsl.h)} degrees, saturation ${Math.round(picker.hsl.s * 100)} percent`);
    if (emitInput) input.dispatchEvent(new Event("input", { bubbles: true }));
  };
  const updateFromWheel = (event) => {
    const rect = disc.getBoundingClientRect();
    const dx = event.clientX - (rect.left + rect.width / 2);
    const dy = event.clientY - (rect.top + rect.height / 2);
    const radius = Math.max(1, Math.min(rect.width, rect.height) / 2 - 7);
    picker.hsl = { ...picker.hsl, h: (Math.atan2(dy, dx) * 180 / Math.PI + 90 + 360) % 360, s: Math.min(1, Math.hypot(dx, dy) / radius) };
    sync();
  };
  disc.addEventListener("pointerdown", (event) => { if (event.button !== 0) return; event.preventDefault(); disc.setPointerCapture?.(event.pointerId); updateFromWheel(event); });
  disc.addEventListener("pointermove", (event) => { if (disc.hasPointerCapture?.(event.pointerId)) { event.preventDefault(); updateFromWheel(event); } });
  disc.addEventListener("keydown", (event) => {
    const step = event.shiftKey ? 10 : 1;
    if (event.key === "ArrowLeft" || event.key === "ArrowRight") picker.hsl = { ...picker.hsl, h: picker.hsl.h + (event.key === "ArrowRight" ? step : -step) };
    else if (event.key === "ArrowUp" || event.key === "ArrowDown") picker.hsl = { ...picker.hsl, s: Math.max(0, Math.min(1, picker.hsl.s + (event.key === "ArrowUp" ? step : -step) / 100)) };
    else return;
    event.preventDefault(); sync();
  });
  hue.addEventListener("input", () => { picker.hsl = { ...picker.hsl, h: Number(hue.value) }; sync(); });
  saturation.addEventListener("input", () => { picker.hsl = { ...picker.hsl, s: Number(saturation.value) / 100 }; sync(); });
  lightness.addEventListener("input", () => { picker.hsl = { ...picker.hsl, l: Number(lightness.value) / 100 }; sync(); });
  const commitHex = () => { try { picker.hsl = rgbToHsl(hexToRgb(hex.value), picker.hsl.h); sync(); } catch {} };
  hex.addEventListener("input", commitHex);
  hex.addEventListener("keydown", (event) => { if (event.key === "Enter") { event.preventDefault(); closePicker(true); } });
  popup.querySelector("[data-color-close]").addEventListener("click", () => closePicker(true));
  sync(false);
  positionPicker(picker);
  hex.focus({ preventScroll: true });
}

export function installColorWheels(root = typeof document !== "undefined" ? document : null) {
  const documentValue = root?.nodeType === 9 ? root : root?.ownerDocument || null;
  if (!documentValue || typeof documentValue.addEventListener !== "function" || typeof documentValue.createElement !== "function") return null;
  if (installedRoots.has(documentValue)) return;
  installedRoots.add(documentValue);
  installStyles(documentValue);
  documentValue.addEventListener("pointerdown", (event) => {
    const target = event.target;
    if (isColorInput(target)) { event.preventDefault(); event.stopPropagation(); openPicker(target); return; }
    if (activePicker && !activePicker.popup.contains(target)) closePicker(true);
  }, true);
  documentValue.addEventListener("click", (event) => {
    if (isColorInput(event.target)) { event.preventDefault(); event.stopPropagation(); openPicker(event.target); }
  }, true);
  documentValue.addEventListener("keydown", (event) => {
    if (isColorInput(event.target) && (event.key === "Enter" || event.key === " ")) { event.preventDefault(); event.stopPropagation(); openPicker(event.target); }
    else if (event.key === "Escape" && activePicker) { event.preventDefault(); closePicker(false); }
  }, true);
  documentValue.defaultView?.addEventListener("resize", () => { if (activePicker) positionPicker(activePicker); });
  return { close: () => closePicker(true) };
}
