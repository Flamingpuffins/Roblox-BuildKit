// Depth is shared across imported UIs: two chains of 2 and 4 screens produce 4 layers.
export function positioningLayers(document) {
  if (!document?.root) return { layers: [], nodeLayers: {}, diagnostics: [] };
  const nodes = [], parents = new Map();
  const walk = (node, parent) => { nodes.push(node); if (parent) parents.set(node.id, parent); for (const child of node.children || []) walk(child, node); };
  walk(document.root);
  const connections = document.connections || [];
  const endpoints = new Set(connections.flatMap(c => [c.fromPanelId, c.toPanelId]));
  const structural = node => !endpoints.has(node.id) && node.type === 'panel' && node.children?.length && node.children.every(child => child.type === 'panel')
    && node.transparency === 1 && ['fill', '100%,100%'].includes(node.size?.replace(/\s/g, '')) && !node.name && !node.title && !node.text;
  const panels = nodes.filter(node => {
    if (node.type !== 'panel' || structural(node)) return false;
    if (endpoints.has(node.id)) return true;
    for (let parent = parents.get(node.id); parent; parent = parents.get(parent.id)) if (parent.type === 'panel' && !structural(parent)) return false;
    return true;
  });
  const ids = new Set(panels.map(node => node.id));
  const outgoing = new Map(panels.map(node => [node.id, []]));
  const incoming = new Set();
  for (const link of connections) if (ids.has(link.fromPanelId) && ids.has(link.toPanelId)) {
    outgoing.get(link.fromPanelId).push(link.toPanelId); incoming.add(link.toPanelId);
  }
  const bindings = new Map((document.bindings || []).filter(b => b.property === 'visible').map(b => [b.nodeId, b.key]));
  const visible = node => {
    for (let current = node; current; current = parents.get(current.id)) {
      if (bindings.has(current.id) ? document.initialState?.[bindings.get(current.id)] !== true : current.visible === false) return false;
    }
    return true;
  };
  const visited = new Set(), visiting = new Set(), ordered = [], forward = new Map(), diagnostics = [];
  const visit = id => {
    if (visited.has(id)) return;
    visiting.add(id); const edges = [];
    for (const next of outgoing.get(id)) {
      if (visiting.has(next)) { diagnostics.push(`Return link ${id} → ${next} does not add a layer.`); continue; }
      visit(next); edges.push(next);
    }
    visiting.delete(id); visited.add(id); forward.set(id, edges); ordered.push(id);
  };
  // Rootless cycles start at the authored visible panel; source order breaks ties.
  for (const node of [...panels.filter(n => !incoming.has(n.id)), ...panels.filter(visible), ...panels]) visit(node.id);
  const depth = new Map(panels.map(node => [node.id, 1]));
  for (const id of ordered.reverse()) for (const next of forward.get(id)) depth.set(next, Math.max(depth.get(next), depth.get(id) + 1));
  const layers = Array.from({ length: Math.max(0, ...depth.values()) }, (_, index) => ({ index: index + 1, panelIds: panels.filter(node => depth.get(node.id) === index + 1).map(node => node.id) }));
  const nodeLayers = Object.create(null);
  for (const node of nodes) nodeLayers[node.id] = depth.get(node.id) ?? nodeLayers[parents.get(node.id)?.id] ?? 0;
  return { layers, nodeLayers, diagnostics };
}

// Keep ancestor layout boxes, but not their paint/content, when a linked screen is nested.
export function positioningLayerDocument(document, layer, info = positioningLayers(document)) {
  if (!document || !info.layers.some(item => item.index === layer)) return null;
  const panelIds = new Set(info.layers.flatMap(item => item.panelIds));
  const copy = node => {
    const children = (node.children || []).map(copy).filter(Boolean);
    const active = info.nodeLayers[node.id] === layer;
    if (!active && !children.length) return null;
    const next = { ...node, ...(node.children ? { children } : {}) };
    if (panelIds.has(node.id)) next.visible = true;
    if (!active) { next.transparency = 1; next.strokeThickness = 0; next.shadow = false; next.gradient = false; delete next.title; delete next.text; for (const key of ["shape", "texture", "opacity", "mask", "dropShadow", "highlight", "textStroke", "animations"]) delete next[key]; next.clip = false; }
    return next;
  };
  const root = copy(document.root);
  if (!root) return null;
  return { ...document, root };
}
