import { shapePoints } from "./ui-effects.js";

const NS = "http://www.w3.org/2000/svg";
let serial = 0;
const rgb = (value, fallback = [255, 255, 255]) => `rgb(${(value || fallback).map(Math.round).join(",")})`;
function svgNode(tag, attributes = {}, children = []) {
  const node = document.createElementNS(NS, tag);
  for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, String(value));
  node.append(...children); return node;
}
function silhouette(shape, normalized = false) {
  if (shape?.kind === "ellipse") return svgNode("ellipse", { cx: normalized ? .5 : 50, cy: normalized ? .5 : 50, rx: normalized ? .5 : 50, ry: normalized ? .5 : 50 });
  const points = shapePoints(shape);
  if (points.length) return svgNode("polygon", { points: points.map(point => point.map(n => normalized ? n / 100 : n).join(",")).join(" ") });
  return svgNode("rect", { width: normalized ? 1 : 100, height: normalized ? 1 : 100 });
}

function pattern(texture, source, id) {
  const [w, h] = texture.size || [32, 32], [x, y] = texture.offset || [0, 0];
  const children = [], tint = rgb(texture.tint), fill = { fill: tint };
  if (texture.kind === "checker") children.push(svgNode("rect", { width: w / 2, height: h / 2, ...fill }), svgNode("rect", { x: w / 2, y: h / 2, width: w / 2, height: h / 2, ...fill }));
  if (texture.kind === "dots") children.push(svgNode("ellipse", { cx: w / 2, cy: h / 2, rx: w / 6, ry: h / 6, ...fill }));
  if (texture.kind === "stripes") children.push(svgNode("path", { d: `M${-w / 2} ${h} L${w / 2} 0 M${w / 2} ${h} L${w * 1.5} 0`, stroke: tint, "stroke-width": w / 4 }));
  if (texture.kind === "diamonds") children.push(svgNode("polygon", { points: `${w / 2},${h / 8} ${w * 7 / 8},${h / 2} ${w / 2},${h * 7 / 8} ${w / 8},${h / 2}`, ...fill }));
  if (texture.kind === "studs") children.push(svgNode("rect", { x: w / 5, y: h / 5, width: w * .6, height: h * .6, rx: Math.min(w, h) / 12, ...fill }), svgNode("path", { d: `M${w / 5} ${h * .8} V${h / 5} H${w * .8}`, fill: "none", stroke: "white", "stroke-opacity": .6, "stroke-width": 2 }), svgNode("path", { d: `M${w / 5} ${h * .8} H${w * .8} V${h / 5}`, fill: "none", stroke: "black", "stroke-opacity": .4, "stroke-width": 2 }));
  if (texture.kind === "image" && source) children.push(svgNode("image", { href: source, width: w, height: h, preserveAspectRatio: "none", filter: `url(#${id}-tint)` }));
  return svgNode("pattern", { id, patternUnits: "userSpaceOnUse", x, y, width: w, height: h }, children);
}

export function applyVisualEffects(element, node, theme, resolveImage) {
  element.style.rotate = `${node.rotation || 0}deg`;
  if (node.opacity !== undefined) element.style.opacity = String(node.opacity);
  if (node.clip !== undefined) element.style.overflow = node.clip ? "hidden" : "visible";
  if (node.mask && node.mask !== "none") {
    element.style.overflow = "hidden";
    element.style.clipPath = node.mask === "ellipse" ? "ellipse(50% 50% at 50% 50%)" : node.mask === "rounded" ? `inset(0 round ${node.cornerRadius ?? theme.shape.corner}px)` : "inset(0)";
  }
  if (node.textStroke) {
    element.style.webkitTextStroke = `${node.textStroke.thickness ?? 1}px ${rgb(node.textStroke.color, [0, 0, 0]).replace("rgb(", "rgba(").replace(")", `,${node.textStroke.opacity ?? 1})`)}`;
    element.style.paintOrder = "stroke fill";
  }
  if (node.dropShadow) {
    const shadow = node.dropShadow, offset = shadow.offset || [0, 4];
    element.style.filter = `drop-shadow(${offset[0]}px ${offset[1]}px ${shadow.blur ?? 4}px rgba(${(shadow.color || [0, 0, 0]).join(",")},${shadow.opacity ?? .4}))`;
    element.style.boxShadow = "none";
  }
  if (node.highlight) {
    const light = node.highlight;
    element.style.boxShadow = `inset 0 0 0 ${light.thickness ?? 1}px rgba(${(light.color || [255, 255, 255]).join(",")},${light.opacity ?? .5})`;
  }
  if (!node.shape && !node.texture) return;
  element.querySelector(":scope > .ui-visual-background")?.remove();
  const id = `ui-visual-${++serial}`, defs = svgNode("defs"), svg = svgNode("svg", { "aria-hidden": "true", focusable: "false", width: "100%", height: "100%" });
  svg.classList.add("ui-visual-background");
  Object.assign(svg.style, { position: "absolute", inset: "0", overflow: "visible", pointerEvents: "none", zIndex: "-1", borderRadius: `${node.cornerRadius ?? theme.shape.corner ?? 0}px` });
  element.style.isolation = "isolate";
  const variant = node.variant || "primary", palette = theme.palette;
  const base = node.bg || (node.type === "button" ? palette[variant === "secondary" ? "surfaceAlt" : variant === "danger" ? "danger" : "accent"] : palette.surface);
  let fill = rgb(base), gradient = node.gradient;
  if (gradient === undefined && ["panel", "grid", "button"].includes(node.type)) {
    gradient = { colors: [[255, 255, 255], Array(3).fill(Math.round(255 * (1 - Number(theme.effects.gradient || 0))))], rotation: theme.effects.gradientRotation || 90 };
  }
  if (gradient) {
    const radians = gradient.rotation * Math.PI / 180, dx = Math.cos(radians) / 2, dy = Math.sin(radians) / 2;
    defs.append(svgNode("linearGradient", { id: `${id}-gradient`, x1: .5 - dx, y1: .5 - dy, x2: .5 + dx, y2: .5 + dy }, gradient.colors.map((color, index) => svgNode("stop", { offset: index, "stop-color": rgb(color.map((v, i) => v * base[i] / 255)) }))));
    fill = `url(#${id}-gradient)`;
  }
  const clip = svgNode("clipPath", { id: `${id}-clip`, clipPathUnits: "objectBoundingBox" }, [silhouette(node.shape, true)]);
  defs.append(clip); svg.append(defs);
  const surface = svgNode("g", { "clip-path": `url(#${id}-clip)` });
  surface.append(svgNode("rect", { width: "100%", height: "100%", fill, opacity: 1 - (node.transparency ?? (variant === "ghost" && node.type === "button" ? 1 : 0)), rx: node.shape?.kind === "rectangle" || !node.shape ? node.cornerRadius ?? theme.shape.corner ?? 0 : 0 }));
  if (node.texture) {
    const texture = node.texture, source = texture.kind === "image" ? resolveImage(texture.image) : null;
    const tint = (texture.tint || [255, 255, 255]).map(n => n / 255);
    defs.append(svgNode("filter", { id: `${id}-pattern-tint`, "color-interpolation-filters": "sRGB" }, [svgNode("feColorMatrix", { type: "matrix", values: `${tint[0]} 0 0 0 0 0 ${tint[1]} 0 0 0 0 0 ${tint[2]} 0 0 0 0 0 1 0` })]));
    if (texture.kind === "image" && texture.fit && texture.fit !== "tile") {
      if (source) surface.append(svgNode("image", { href: source, width: "100%", height: "100%", x: texture.offset?.[0] || 0, y: texture.offset?.[1] || 0, preserveAspectRatio: texture.fit === "stretch" ? "none" : texture.fit === "crop" ? "xMidYMid slice" : "xMidYMid meet", filter: `url(#${id}-pattern-tint)`, opacity: texture.opacity ?? .2 }));
    } else {
      defs.append(pattern(texture, source, `${id}-pattern`));
      surface.append(svgNode("rect", { width: "100%", height: "100%", fill: `url(#${id}-pattern)`, opacity: texture.opacity ?? .2 }));
    }
  }
  svg.append(surface);
  const thickness = node.strokeThickness ?? theme.shape.stroke ?? 0;
  if (thickness > 0) {
    if (!node.shape || node.shape.kind === "rectangle") svg.append(svgNode("rect", { x: thickness / 2, y: thickness / 2, width: `calc(100% - ${thickness}px)`, height: `calc(100% - ${thickness}px)`, rx: node.cornerRadius ?? theme.shape.corner ?? 0, fill: "none", stroke: rgb(node.strokeColor || palette.stroke), "stroke-width": thickness }));
    else {
      const outline = silhouette(node.shape);
      for (const [key, value] of Object.entries({ fill: "none", stroke: rgb(node.strokeColor || palette.stroke), "stroke-width": thickness, "vector-effect": "non-scaling-stroke", "stroke-linejoin": "round" })) outline.setAttribute(key, String(value));
      svg.append(svgNode("svg", { width: "100%", height: "100%", viewBox: "0 0 100 100", preserveAspectRatio: "none", overflow: "visible" }, [outline]));
    }
  }
  element.style.background = "transparent"; element.style.borderColor = "transparent";
  // Keep border widths as layout padding; visual stroke is drawn independently.
  element.prepend(svg);
}
