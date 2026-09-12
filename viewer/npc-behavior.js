const ACTIONS = ["idle", "patrol", "chase", "flee", "chatter"];
const CONDITIONS = ["see", "loseSight", "waypoint", "healthThreshold"];
const clone = (value) => JSON.parse(JSON.stringify(value));
const escapeHtml = (value) => String(value ?? "").replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[char]));
const optionList = (values, selected) => values.map((value) => `<option value="${escapeHtml(value)}"${value === selected ? " selected" : ""}>${escapeHtml(value)}</option>`).join("");
const transitionFields = (transition) => transition.condition === "healthThreshold"
  ? `<select data-transition-field="comparison">${optionList(["below", "above"], transition.comparison || "below")}</select><input data-transition-field="threshold" type="number" min="0" max="1" step=".01" value="${escapeHtml(transition.threshold ?? .25)}" aria-label="Health threshold">`
  : `<input data-transition-field="waypoint" value="${escapeHtml(transition.waypoint || "")}" placeholder="waypoint">`;

export const defaultNpcBehavior = () => ({
  name: "Patrol and chase", initialState: "Patrol",
  waypoints: [{ id: "WaypointA", position: [0, 0, 0] }, { id: "WaypointB", position: [12, 0, 0] }, { id: "Safe", position: [-12, 0, 0] }],
  states: [
    { id: "Patrol", action: "patrol", waypoints: ["WaypointA", "WaypointB"], speed: 8, transitions: [{ condition: "see", to: "Chase" }] },
    { id: "Chase", action: "chase", speed: 14, transitions: [{ condition: "loseSight", to: "Patrol" }, { condition: "healthThreshold", threshold: .25, comparison: "below", to: "Flee" }] },
    { id: "Flee", action: "flee", waypoint: "Safe", speed: 16, transitions: [{ condition: "waypoint", waypoint: "Safe", to: "Chatter" }] },
    { id: "Chatter", action: "chatter", chatter: "I need a moment.", transitions: [{ condition: "loseSight", to: "Patrol" }] },
  ],
});

export function mountNpcBehaviorPanel({ document: doc = globalThis.document, behavior = defaultNpcBehavior(), onChange, onPreview, onGenerate } = {}) {
  let model = clone(behavior);
  if (!doc.querySelector('link[href$="npc-behavior.css"]')) { const link = doc.createElement("link"); link.rel = "stylesheet"; link.href = "./npc-behavior.css"; doc.head?.append(link); }
  const panel = doc.createElement("aside"); panel.id = "npc-behavior-panel"; panel.className = "panel"; panel.setAttribute("aria-label", "NPC behavior");
  panel.innerHTML = `<div class="panel-title">NPC behavior</div><div class="npc-behavior-body"><div class="npc-toolbar"><label>Name <input data-name></label><label>Initial <select data-initial></select></label></div><div class="npc-status" data-status>Patrol / chase scaffold ready</div><div class="npc-section"><div class="npc-heading">Waypoints</div><div data-waypoints></div></div><div data-states></div><div class="npc-actions"><button type="button" data-add>Add state</button><button type="button" data-preview>Preview path</button><button type="button" data-generate>Generate Luau</button></div></div>`;
  const statesRoot = panel.querySelector("[data-states]"), waypointsRoot = panel.querySelector("[data-waypoints]"), status = panel.querySelector("[data-status]");
  const emit = () => onChange?.(clone(model));
  const render = () => {
    panel.querySelector("[data-name]").value = model.name; panel.querySelector("[data-initial]").innerHTML = optionList(model.states.map((state) => state.id), model.initialState);
    waypointsRoot.innerHTML = `<table class="npc-table"><thead><tr><th>ID</th><th>X</th><th>Y</th><th>Z</th></tr></thead><tbody>${model.waypoints.map((waypoint, index) => `<tr data-waypoint="${index}"><td><input data-waypoint-field="id" value="${escapeHtml(waypoint.id)}"></td>${waypoint.position.map((value, axis) => `<td><input data-waypoint-field="${axis}" type="number" step=".1" value="${value}"></td>`).join("")}</tr>`).join("")}</tbody></table>`;
    statesRoot.innerHTML = model.states.map((state, stateIndex) => `<section class="npc-state" data-state="${stateIndex}"><table class="npc-table"><thead><tr><th>State</th><th>Action</th><th>Route / waypoint</th><th>Speed</th><th></th></tr></thead><tbody><tr><td><input data-field="id" value="${escapeHtml(state.id)}"></td><td><select data-field="action">${optionList(ACTIONS, state.action)}</select></td><td><input data-field="waypoint" value="${escapeHtml(state.action === "patrol" ? (state.waypoints || []).join(",") : state.waypoint || "")}" placeholder="${state.action === "patrol" ? "A,B" : "waypoint"}"></td><td><input data-field="speed" type="number" min="0" max="100" step=".1" value="${state.speed ?? 8}"></td><td><button type="button" data-remove>Remove</button></td></tr></tbody></table>${state.action === "chatter" ? `<label>Chatter <input data-field="chatter" maxlength="240" value="${escapeHtml(state.chatter || "")}"></label>` : ""}<div>${state.transitions.map((transition, transitionIndex) => `<div class="npc-transition" data-transition="${transitionIndex}"><select data-transition-field="condition">${optionList(CONDITIONS, transition.condition)}</select><input data-transition-field="to" value="${escapeHtml(transition.to)}" placeholder="target state">${transitionFields(transition)}<button type="button" data-transition-remove>Remove</button></div>`).join("")}</div><button type="button" data-transition-add>Add transition</button></section>`).join("");
    waypointsRoot.querySelectorAll("[data-waypoint]").forEach((element) => { const waypoint = model.waypoints[Number(element.dataset.waypoint)]; element.querySelectorAll("[data-waypoint-field]").forEach((input) => input.onchange = () => { const field = input.dataset.waypointField; if (field === "id") waypoint.id = input.value; else waypoint.position[Number(field)] = Number(input.value) || 0; render(); emit(); }); });
    statesRoot.querySelectorAll("[data-state]").forEach((element) => {
      const index = Number(element.dataset.state), state = model.states[index];
      element.querySelectorAll("[data-field]").forEach((input) => input.onchange = () => { const field = input.dataset.field; if (field === "speed") state.speed = Math.max(0, Math.min(100, Number(input.value) || 0)); else if (field === "action") { state.action = input.value; if (state.action !== "patrol") delete state.waypoints; if (state.action !== "flee") delete state.waypoint; if (state.action !== "chatter") delete state.chatter; } else if (field === "waypoint" && state.action === "patrol") state.waypoints = input.value.split(",").map((value) => value.trim()).filter(Boolean); else if (field === "waypoint") state.waypoint = input.value || undefined; else state[field] = input.value; render(); emit(); });
      element.querySelector("[data-remove]").onclick = () => { if (model.states.length > 1) { model.states.splice(index, 1); model.initialState = model.states[0].id; render(); emit(); } };
      element.querySelector("[data-transition-add]").onclick = () => { state.transitions.push({ condition: "see", to: model.states[0].id }); render(); emit(); };
      element.querySelectorAll("[data-transition]").forEach((transitionElement) => { const transition = state.transitions[Number(transitionElement.dataset.transition)]; transitionElement.querySelectorAll("[data-transition-field]").forEach((input) => input.onchange = () => { const field = input.dataset.transitionField; transition[field] = field === "threshold" ? Math.max(0, Math.min(1, Number(input.value) || 0)) : input.value; if (field === "condition") { if (input.value !== "waypoint") delete transition.waypoint; if (input.value !== "healthThreshold") { delete transition.threshold; delete transition.comparison; } } render(); emit(); }); transitionElement.querySelector("[data-transition-remove]").onclick = () => { state.transitions.splice(Number(transitionElement.dataset.transition), 1); render(); emit(); }; });
    });
  };
  panel.querySelector("[data-name]").onchange = (event) => { model.name = event.target.value; emit(); };
  panel.querySelector("[data-initial]").onchange = (event) => { model.initialState = event.target.value; emit(); };
  panel.querySelector("[data-add]").onclick = () => { model.states.push({ id: `State${model.states.length + 1}`, action: "idle", transitions: [] }); render(); emit(); };
  panel.querySelector("[data-preview]").onclick = () => { const labels = model.states.map((state) => ({ text: state.id, action: state.action })); const path = model.waypoints.map((waypoint) => waypoint.position); onPreview?.({ behavior: clone(model), labels, path }); status.textContent = `Previewed ${labels.length} state labels and ${path.length} waypoint(s)`; };
  panel.querySelector("[data-generate]").onclick = () => onGenerate?.(clone(model));
  render(); return panel;
}
