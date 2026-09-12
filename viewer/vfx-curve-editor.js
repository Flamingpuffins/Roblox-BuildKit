import { normalizeCurve, sampleCurve } from "./vfx-curves.js";

export function mountVfxCurve(container, { keys, color = false, label, max = 10, onChange }) {
  let points = structuredClone(keys), selected = 0;
  const svgNS = "http://www.w3.org/2000/svg";
  const heading = document.createElement("label"); heading.textContent = label;
  const graph = document.createElementNS(svgNS, "svg"); graph.setAttribute("viewBox", "0 0 280 100"); graph.setAttribute("role", "img"); graph.setAttribute("aria-label", `${label}. Double-click to add a key; use the fields to edit selected keys.`); graph.classList.add("curve-graph");
  const controls = document.createElement("div"); controls.className = "curve-controls";
  const picker = document.createElement("select"); picker.setAttribute("aria-label", `${label} key`);
  const time = document.createElement("input"); Object.assign(time, { type: "number", min: "0", max: "1", step: ".01" }); time.setAttribute("aria-label", `${label} key time`);
  const value = document.createElement("input"); value.type = color ? "color" : "number"; value.min = "0"; value.max = String(max); value.step = ".01"; value.setAttribute("aria-label", `${label} key value`);
  const add = document.createElement("button"), remove = document.createElement("button"); add.textContent = "+ Key"; remove.textContent = "− Key"; add.type = remove.type = "button";
  controls.append(picker, time, value, add, remove); container.replaceChildren(heading, graph, controls);
  const hex = rgb => `#${rgb.map(v => Math.round(v).toString(16).padStart(2, "0")).join("")}`;
  function commit(next) { try { points = normalizeCurve(next, color ? "colors" : label.toLowerCase().includes("transparency") ? "transparency" : "size", { color }); onChange(structuredClone(points)); render(); } catch (error) { container.title = error.message; render(); } }
  function coordinates(event) { const box = graph.getBoundingClientRect(); return { time: Math.max(0, Math.min(1, (event.clientX - box.left) / box.width)), value: Math.max(0, Math.min(max, (1 - (event.clientY - box.top) / box.height) * max)) }; }
  function render() {
    graph.replaceChildren(); picker.replaceChildren(...points.map((p, i) => new Option(`${i + 1}`, String(i)))); selected = Math.min(selected, points.length - 1); picker.value = String(selected);
    time.value = points[selected].time; time.disabled = selected === 0 || selected === points.length - 1; value.value = color ? hex(points[selected].color) : points[selected].value;
    remove.disabled = time.disabled; add.disabled = points.length >= 32;
    if (color) graph.style.background = `linear-gradient(90deg,${points.map(p => `${hex(p.color)} ${p.time * 100}%`).join(",")})`;
    else { const path = document.createElementNS(svgNS, "polyline"); path.setAttribute("points", points.map(p => `${p.time * 280},${100 - p.value / max * 100}`).join(" ")); path.setAttribute("fill", "none"); path.setAttribute("stroke", "#58dcff"); path.setAttribute("stroke-width", "2"); graph.append(path); }
    points.forEach((point, i) => {
      const circle = document.createElementNS(svgNS, "circle"); circle.setAttribute("cx", point.time * 280); circle.setAttribute("cy", color ? 50 : 100 - point.value / max * 100); circle.setAttribute("r", selected === i ? 5 : 3.5); circle.setAttribute("fill", selected === i ? "#fff" : "#8aa5bb"); circle.setAttribute("stroke", "#101624"); graph.append(circle);
      circle.onpointerdown = event => {
        event.preventDefault(); selected = i; graph.setPointerCapture(event.pointerId); const next = structuredClone(points);
        const move = event => { const p = coordinates(event); if (i > 0 && i < next.length - 1) next[i].time = Math.max(next[i - 1].time + .001, Math.min(next[i + 1].time - .001, p.time)); if (!color) next[i].value = p.value; circle.setAttribute("cx", next[i].time * 280); circle.setAttribute("cy", color ? 50 : 100 - next[i].value / max * 100); };
        const end = () => { graph.removeEventListener("pointermove", move); graph.removeEventListener("pointerup", end); graph.removeEventListener("pointercancel", end); commit(next); };
        graph.addEventListener("pointermove", move); graph.addEventListener("pointerup", end); graph.addEventListener("pointercancel", end);
      };
    });
  }
  picker.onchange = () => { selected = Number(picker.value); render(); };
  time.onchange = () => { const next = structuredClone(points); next[selected].time = Number(time.value); commit(next); };
  value.onchange = () => { const next = structuredClone(points); if (color) next[selected].color = [1, 3, 5].map(i => parseInt(value.value.slice(i, i + 2), 16)); else next[selected].value = Number(value.value); commit(next); };
  function insert(t) { if (points.length >= 32 || points.some(p => Math.abs(p.time - t) < .001)) return; const next = [...points, { ...sampleCurve(points, t), time: t }].sort((a, b) => a.time - b.time); selected = next.findIndex(p => p.time === t); commit(next); }
  add.onclick = () => { const gaps = points.slice(1).map((p, i) => ({ size: p.time - points[i].time, t: (p.time + points[i].time) / 2 })); insert(gaps.sort((a, b) => b.size - a.size)[0].t); };
  graph.ondblclick = event => insert(coordinates(event).time);
  remove.onclick = () => { if (selected > 0 && selected < points.length - 1) { const next = points.filter((_, i) => i !== selected); selected--; commit(next); } };
  render();
}
