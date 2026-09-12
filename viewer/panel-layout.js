const SLOTS = ["left", "right", "top", "bottom"];
const EDGES = ["n", "e", "s", "w", "se"];
const MIN = { width: 170, height: 80 };

const finite = (value, fallback) => Number.isFinite(Number(value)) ? Number(value) : fallback;
const captureMode = () => document.documentElement.classList.contains("capture-mode") || document.body.classList.contains("capture-mode");

function readStorage(key) {
  if (!key) return null;
  try { return JSON.parse(localStorage.getItem(key) || "null"); } catch { return null; }
}

export function setupPanelLayout({
  panels = [], toolbar,
  menu,
  storageKey,
  legacyStorageKey,
  defaultDock = {},
  dockSizes = {},
  preserveUnlisted = false,
  onViewportChange,
} = {}) {
  const list = panels.filter((panel) => panel instanceof HTMLElement && panel.id);
  if (menu) menu.classList.add("panel-layout-menu");
  const slotElements = [...document.querySelectorAll(".dock-slot[data-slot]")].filter((slot) => SLOTS.includes(slot.dataset.slot));
  const slotContainer = slotElements[0]?.closest(".dock-slots") || (() => {
    if (captureMode()) return null;
    const container = document.createElement("div");
    container.className = "dock-slots";
    container.setAttribute("aria-hidden", "true");
    for (const name of SLOTS) {
      const slot = document.createElement("div");
      slot.className = "dock-slot";
      slot.dataset.slot = name;
      slot.dataset.label = `Dock ${name}`;
      container.append(slot);
      slotElements.push(slot);
    }
    document.body.append(container);
    return container;
  })();
  const slots = new Map(slotElements.map((slot) => [slot.dataset.slot, slot]));
  const docked = new Map();
  const stacks = new Map();
  const activeTabs = {};
  const sizes = { left: 238, right: 286, top: 180, bottom: 180, ...dockSizes };
  let dragging = false;

  const panelRect = (panel) => {
    const rect = panel.getBoundingClientRect();
    return { left: rect.left, top: rect.top, width: rect.width, height: rect.height };
  };
  const clampRect = (rect = {}) => {
    const topInset = captureMode() ? 0 : Math.ceil((toolbar?.getBoundingClientRect().bottom || 0) + 4);
    const maxWidth = Math.max(1, innerWidth - 16), maxHeight = Math.max(1, innerHeight - topInset - 8);
    const width = Math.max(Math.min(MIN.width, maxWidth), Math.min(finite(rect.width, 238), maxWidth));
    const height = Math.max(Math.min(MIN.height, maxHeight), Math.min(finite(rect.height, 180), maxHeight));
    return {
      left: Math.max(8, Math.min(finite(rect.left, 8), Math.max(8, innerWidth - width - 8))),
      top: Math.max(topInset, Math.min(finite(rect.top, topInset), Math.max(topInset, innerHeight - height - 8))),
      width, height,
    };
  };
  const stylePanel = (panel, rect) => {
    const next = clampRect(rect);
    Object.assign(panel.style, { left: `${next.left}px`, top: `${next.top}px`, width: `${next.width}px`, height: `${next.height}px`, right: "auto", bottom: "auto", maxHeight: "none" });
  };
  const dockIsOpen = (slot) => list.some((panel) => docked.get(panel.id) === slot && panel.dataset.open !== "false");
  const targetRects = () => {
    const toolbarBottom = toolbar?.getBoundingClientRect().bottom || 0;
    const top = Math.ceil(toolbarBottom + 4), bottom = innerHeight - 8;
    const dropping = Boolean(slotContainer?.classList.contains("active")), gap = dropping ? 4 : 0;
    const sideCount = Number(dockIsOpen("left") || dropping) + Number(dockIsOpen("right") || dropping);
    const maxSide = Math.floor((innerWidth - Math.min(240, innerWidth * .4) - gap * 2) / Math.max(1, sideCount));
    const side = (name) => dockIsOpen(name) || dropping ? Math.min(Math.max(MIN.width, finite(sizes[name], 238)), Math.max(1, maxSide)) : 0;
    const left = side("left"), right = side("right");
    const x = left ? left + gap : 0, rightEdge = right ? innerWidth - right - gap : innerWidth;
    const width = Math.max(1, rightEdge - x), height = Math.max(1, bottom - top);
    const topHeight = Math.min(Math.max(96, finite(sizes.top, 180)), Math.floor(Math.max(1, height - 16) / 2));
    const bottomHeight = Math.min(Math.max(96, finite(sizes.bottom, 180)), Math.floor(Math.max(1, height - 16) / 2));
    return {
      left: { left: 0, top, width: left, height },
      right: { left: innerWidth - right, top, width: right, height },
      top: { left: x, top, width, height: topHeight },
      bottom: { left: x, top: bottom - bottomHeight, width, height: bottomHeight },
    };
  };
  const layoutSlots = () => {
    const rects = targetRects();
    for (const [name, slot] of slots) Object.assign(slot.style, { left: `${rects[name].left}px`, top: `${rects[name].top}px`, width: `${rects[name].width}px`, height: `${rects[name].height}px` });
  };
  const updateDropTargets = (x, y) => {
    layoutSlots();
    let hit = null;
    for (const [name, slot] of slots) {
      const rect = targetRects()[name];
      const active = x >= rect.left && x <= rect.left + rect.width && y >= rect.top && y <= rect.top + rect.height;
      slot.classList.toggle("active", active);
      if (active) hit = name;
    }
    return hit;
  };
  const clearDropTargets = () => slots.forEach((slot) => slot.classList.remove("active"));

  const getStack = (slot) => {
    if (stacks.has(slot)) return stacks.get(slot);
    const root = document.createElement("section"), tabs = document.createElement("div");
    root.className = "dock-stack"; root.dataset.slot = slot; tabs.className = "dock-tabs"; root.append(tabs);
    document.body.append(root);
    const value = { root, tabs }; stacks.set(slot, value); return value;
  };
  const renderStack = (slot) => {
    const value = getStack(slot);
    const openPanels = list.filter((panel) => docked.get(panel.id) === slot && panel.dataset.open !== "false");
    value.tabs.replaceChildren(); value.root.hidden = !openPanels.length; value.tabs.hidden = openPanels.length < 2;
    if (!openPanels.length) return;
    const active = openPanels.find((panel) => panel.id === activeTabs[slot]) || openPanels[0];
    activeTabs[slot] = active.id;
    for (const panel of list.filter((item) => docked.get(item.id) === slot)) {
      const isActive = panel === active;
      panel.classList.toggle("active", isActive);
      panel.hidden = !isActive || panel.dataset.open === "false";
    }
    for (const panel of openPanels) {
      const tab = document.createElement("button");
      tab.type = "button"; tab.className = `dock-tab${panel === active ? " active" : ""}`;
      tab.textContent = panel.getAttribute("aria-label") || panel.id;
      tab.setAttribute("aria-selected", String(panel === active));
      tab.onclick = () => { activeTabs[slot] = panel.id; renderStack(slot); save(); };
      value.tabs.append(tab);
    }
  };
  const renderMenu = () => {
    if (!menu) return;
    for (const input of menu.querySelectorAll("input[data-panel]")) {
      const panel = list.find((item) => item.id === input.dataset.panel);
      if (panel) input.checked = panel.dataset.open !== "false";
    }
  };
  const setOpen = (panel, open) => {
    panel.dataset.open = String(open); panel.hidden = !open;
    const slot = docked.get(panel.id); if (slot) { if (open) activeTabs[slot] = panel.id; renderStack(slot); }
    renderMenu(); update(); save();
  };
  const applyDock = (panel, slot) => {
    const old = docked.get(panel.id);
    if (!slot) {
      document.body.append(panel); docked.delete(panel.id); panel.removeAttribute("data-dock-slot"); panel.hidden = panel.dataset.open === "false";
      if (old) renderStack(old);
    } else {
      const value = getStack(slot); value.root.append(panel); docked.set(panel.id, slot); panel.dataset.dockSlot = slot; panel.dataset.open = "true"; panel.hidden = false; activeTabs[slot] = panel.id; renderStack(slot);
    }
    update();
  };
  const startDrag = (event, panel) => {
    if (event.button !== 0 || event.target.closest("button") || captureMode()) return;
    event.preventDefault(); event.stopPropagation(); dragging = true;
    const title = event.currentTarget, start = panelRect(docked.has(panel.id) ? getStack(docked.get(panel.id)).root : panel), sx = event.clientX, sy = event.clientY;
    applyDock(panel, null); stylePanel(panel, start); panel.classList.add("dragging"); slotContainer?.classList.add("active"); slotContainer?.setAttribute("aria-hidden", "false");
    try { title.setPointerCapture?.(event.pointerId); } catch {}
    const move = (next) => { stylePanel(panel, { left: start.left + next.clientX - sx, top: start.top + next.clientY - sy, width: start.width, height: start.height }); updateDropTargets(next.clientX, next.clientY); update(); };
    let ended = false;
    const end = (next, cancelled = false) => {
      if (ended) return; ended = true;
      const target = !cancelled && next ? updateDropTargets(next.clientX, next.clientY) : null;
      if (target) applyDock(panel, target);
      panel.classList.remove("dragging"); clearDropTargets(); slotContainer?.classList.remove("active"); slotContainer?.setAttribute("aria-hidden", "true");
      document.removeEventListener("pointermove", move); document.removeEventListener("pointerup", end); document.removeEventListener("pointercancel", cancel); dragging = false;
      try { title.releasePointerCapture?.(event.pointerId); } catch {}
      save(); update();
    };
    const cancel = () => end(null, true);
    document.addEventListener("pointermove", move); document.addEventListener("pointerup", end); document.addEventListener("pointercancel", cancel);
  };
  const startResize = (event, panel, edge) => {
    if (event.button !== 0 || captureMode()) return;
    event.preventDefault(); event.stopPropagation();
    const handle = event.currentTarget, slot = docked.get(panel.id), target = slot ? getStack(slot).root : panel, start = panelRect(target), sx = event.clientX, sy = event.clientY;
    handle.dataset.resizing = "true"; panel.dataset.resizingEdge = edge;
    try { handle.setPointerCapture?.(event.pointerId); } catch {}
    const move = (next) => {
      let { left, top, width, height } = start; const dx = next.clientX - sx, dy = next.clientY - sy;
      const maxWidth = Math.max(1, innerWidth - 16), maxHeight = Math.max(1, innerHeight - 16), minWidth = Math.min(MIN.width, maxWidth), minHeight = Math.min(MIN.height, maxHeight);
      if (["e", "w", "se"].includes(edge)) width = Math.min(maxWidth, Math.max(minWidth, start.width + (edge === "w" ? -dx : dx)));
      if (["n", "s", "se"].includes(edge)) height = Math.min(maxHeight, Math.max(minHeight, start.height + (edge === "n" ? -dy : dy)));
      if (edge === "w") left = start.left + start.width - width; if (edge === "n") top = start.top + start.height - height;
      if (slot) sizes[slot] = slot === "left" || slot === "right" ? width : height; else stylePanel(panel, { left, top, width, height });
      update();
    };
    const end = () => { handle.removeAttribute("data-resizing"); delete panel.dataset.resizingEdge; document.removeEventListener("pointermove", move); document.removeEventListener("pointerup", end); document.removeEventListener("pointercancel", end); try { handle.releasePointerCapture?.(event.pointerId); } catch {} save(); };
    document.addEventListener("pointermove", move); document.addEventListener("pointerup", end); document.addEventListener("pointercancel", end);
  };
  const setupPanel = (panel) => {
    const title = panel.querySelector(".panel-title") || panel.querySelector(".card-heading, summary, [id$='-title']");
    title?.classList.add("panel-title");
    if (title && !title.querySelector(":scope > .panel-close")) {
      const close = document.createElement("button"); close.type = "button"; close.className = "panel-close"; close.textContent = "×"; close.title = "Close panel"; close.setAttribute("aria-label", `Close ${panel.getAttribute("aria-label") || panel.id}`);
      close.onpointerdown = (event) => event.stopPropagation(); close.onclick = () => setOpen(panel, false); title.append(close);
    }
    for (const edge of EDGES) {
      const handle = document.createElement("span"); handle.className = "panel-resize"; handle.dataset.edge = edge; handle.onpointerdown = (event) => startResize(event, panel, edge); panel.append(handle);
    }
    title?.addEventListener("pointerdown", (event) => startDrag(event, panel));
    panel.dataset.open = panel.dataset.open !== "false" ? "true" : "false";
    if (menu && !menu.querySelector(`input[data-panel="${CSS.escape(panel.id)}"]`)) {
      const label = document.createElement("label"), input = document.createElement("input"); input.type = "checkbox"; input.dataset.panel = panel.id; input.checked = panel.dataset.open !== "false"; label.append(input, ` ${panel.getAttribute("aria-label") || panel.id}`); input.onchange = () => setOpen(panel, input.checked); menu.append(label);
    }
  };
  const load = () => {
    if (captureMode()) { for (const panel of list) panel.hidden = true; update(); return; }
    const saved = readStorage(storageKey) || readStorage(legacyStorageKey);
    const panelState = saved?.panels && typeof saved.panels === "object" ? saved.panels : (saved || {});
    Object.assign(activeTabs, saved?.active || saved?.activeTabs || {}); Object.assign(sizes, saved?.dims || saved?.dockSizes || {});
    for (const panel of list) {
      document.body.append(panel); docked.delete(panel.id); panel.removeAttribute("data-dock-slot");
      const state = panelState[panel.id]; panel.dataset.open = state?.open === false ? "false" : "true";
      if (state?.dock && SLOTS.includes(state.dock)) { docked.set(panel.id, state.dock); panel.dataset.dockSlot = state.dock; }
      const initial = state ? { ...state } : panelRect(panel);
      if (!state) initial.top = Math.max(initial.top, Math.ceil((toolbar?.getBoundingClientRect().bottom || 0) + 4));
      stylePanel(panel, initial); panel.hidden = panel.dataset.open === "false";
    }
    for (const [id, slot] of Object.entries(defaultDock)) if (!panelState[id] && list.some((panel) => panel.id === id) && SLOTS.includes(slot)) {
      docked.set(id, slot); const panel = list.find((item) => item.id === id); panel.dataset.dockSlot = slot;
    }
  };
  function save() {
    try {
      const previous = preserveUnlisted ? (readStorage(storageKey) || {}) : {};
      const previousPanels = previous.panels && typeof previous.panels === "object" ? previous.panels : {};
      const current = Object.fromEntries(list.map((panel) => {
        const slot = docked.get(panel.id), visible = slot ? panelRect(getStack(slot).root) : panelRect(panel);
        let remembered = null; try { remembered = JSON.parse(panel.dataset.lastLayoutRect || "null"); } catch {}
        const rect = visible.width > 0 && visible.height > 0 ? visible : (remembered || { left: 8, top: 48, width: 238, height: 180 });
        if (visible.width > 0 && visible.height > 0) panel.dataset.lastLayoutRect = JSON.stringify(rect);
        return [panel.id, { ...rect, dock: slot || null, open: panel.dataset.open !== "false" }];
      }));
      if (preserveUnlisted) Object.assign(previousPanels, current);
      localStorage.setItem(storageKey, JSON.stringify({ panels: preserveUnlisted ? previousPanels : current, active: preserveUnlisted ? { ...(previous.active || {}), ...activeTabs } : activeTabs, dims: preserveUnlisted ? { ...(previous.dims || {}), left: sizes.left } : sizes }));
    } catch {}
  }
  function update() {
    if (captureMode()) {
      slotContainer?.classList.remove("active");
      for (const stack of stacks.values()) stack.root.hidden = true;
      document.documentElement.style.setProperty("--canvas-left", "0px"); document.documentElement.style.setProperty("--canvas-right", "0px"); document.documentElement.style.setProperty("--canvas-top", "0px"); document.documentElement.style.setProperty("--canvas-bottom", "0px");
      onViewportChange?.({ left: 0, top: 0, right: 0, bottom: 0, width: innerWidth, height: innerHeight });
      return;
    }
    layoutSlots();
    const rects = targetRects();
    for (const [slot, value] of stacks) { const rect = rects[slot]; Object.assign(value.root.style, { left: `${rect.left}px`, top: `${rect.top}px`, width: `${rect.width}px`, height: `${rect.height}px` }); renderStack(slot); }
    const toolbarRect = toolbar?.getBoundingClientRect(); let left = 0, right = 0, top = toolbarRect ? toolbarRect.bottom + 4 : 0, bottom = 0;
    for (const [slot, value] of stacks) if (!value.root.hidden) { const rect = value.root.getBoundingClientRect(); if (slot === "left") left = Math.max(left, rect.right); if (slot === "right") right = Math.max(right, innerWidth - rect.left); if (slot === "top") top = Math.max(top, rect.bottom); if (slot === "bottom") bottom = Math.max(bottom, innerHeight - rect.top); }
    const insets = { left: Math.max(0, left), right: Math.max(0, right), top: Math.max(0, top), bottom: Math.max(0, bottom) };
    insets.width = Math.max(1, innerWidth - insets.left - insets.right); insets.height = Math.max(1, innerHeight - insets.top - insets.bottom);
    for (const [name, value] of Object.entries(insets)) document.documentElement.style.setProperty(`--canvas-${name}`, `${value}px`);
    onViewportChange?.(insets);
  }
  load();
  for (const panel of list) setupPanel(panel);
  if (!captureMode()) {
    for (const panel of list) if (docked.has(panel.id)) getStack(docked.get(panel.id)).root.append(panel);
    for (const slot of stacks.keys()) renderStack(slot);
  }
  renderMenu(); update();
  addEventListener("storage", (event) => {
    if (event.key !== storageKey || !event.newValue || dragging || captureMode()) return;
    load(); for (const panel of list) if (docked.has(panel.id)) getStack(docked.get(panel.id)).root.append(panel); update();
  });
  addEventListener("resize", () => {
    if (captureMode()) { update(); return; }
    for (const panel of list) if (!docked.has(panel.id) && !panel.hidden) stylePanel(panel, panelRect(panel)); update(); save();
  });
  return { update, save };
}
