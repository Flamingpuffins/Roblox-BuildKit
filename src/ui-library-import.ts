import { parseUiDocument, type UiDocument, type UiNode } from "./ui-workbench.js";

function nodeIds(root: UiNode): string[] { return [root.id, ...(root.children ?? []).flatMap(nodeIds)]; }
function unique(id: string, used: Set<string>, limit = 128): string {
  let result = id.slice(0, limit), suffix = 2;
  while (used.has(result)) { const tail = `-${suffix++}`;result = id.slice(0, limit - tail.length) + tail; }
  used.add(result);return result;
}

// Library imports append a copy; existing nodes/state and the saved source are untouched.
export function importLibraryHud(current: UiDocument | null, value: UiDocument): { document: UiDocument; warnings: string[]; importedRootId: string } {
  const incoming = parseUiDocument(value);
  const groups = (doc: UiDocument) => doc.positioning?.imports?.length ? doc.positioning.imports : [{ id: doc.id, name: doc.name, rootId: doc.root.id }];
  if (!current) return { document: parseUiDocument({ ...incoming, positioning: { panelIds: [], imports: groups(incoming) } }), warnings: [], importedRootId: incoming.root.id };
  const document = parseUiDocument(current);
  const nodes = new Set(nodeIds(document.root)), states = new Set(Object.keys(document.initialState)), images = new Set(document.images.map(image => image.id)), links = new Set((document.connections ?? []).map(link => link.id));
  const nodeMap = new Map(nodeIds(incoming.root).map(id => [id, unique(id, nodes)]));
  const stateMap = new Map(Object.keys(incoming.initialState).map(key => [key, unique(key, states)]));
  const imageMap = new Map(incoming.images.map(image => [image.id, unique(image.id, images, 64)]));
  const remapNode = (node: UiNode): UiNode => ({ ...node, id: nodeMap.get(node.id)!, ...(node.image?.startsWith("image:") ? { image: `image:${imageMap.get(node.image.slice(6))}` } : {}), ...(node.texture?.image?.startsWith("image:") ? { texture: { ...node.texture, image: `image:${imageMap.get(node.texture.image.slice(6))}` } } : {}), ...(node.animations ? { animations: node.animations.map(clip => ({ ...clip, ...(clip.sourceId ? { sourceId: nodeMap.get(clip.sourceId)! } : {}), ...(clip.stateKey ? { stateKey: stateMap.get(clip.stateKey)! } : {}) })) } : {}), ...(node.children ? { children: node.children.map(remapNode) } : {}) });
  const imported = remapNode(incoming.root);
  // Overlay independent UI roots without shifting any authored child coordinates.
  const wrap = (root: UiNode): UiNode => ({ id: unique("ui-import-frame", nodes), type: "panel", size: "fill", position: "0,0", padding: 0, gap: 0, cornerRadius: 0, strokeThickness: 0, transparency: 1, shadow: false, children: [root] });
  const existingGroups = groups(document), usedGroups = new Set(existingGroups.map(group => group.id));
  const existingRoots = document.positioning?.imports?.length && document.positioning.imports.every(group => group.rootId !== document.root.id)
    && document.root.size === "fill" && document.root.transparency === 1 && document.root.padding === 0 && !document.root.position && !document.root.offset && !document.root.fill
    ? document.root.children ?? [] : [wrap(document.root)];
  document.root = { id: unique("hud-screen-root", nodes), type: "panel", size: "fill", padding: 0, gap: 0, cornerRadius: 0, strokeThickness: 0, transparency: 1, shadow: false, ...(document.root.ignoreInset === undefined ? {} : { ignoreInset: document.root.ignoreInset }), children: [...existingRoots, wrap(imported)] };
  for (const [key, state] of Object.entries(incoming.initialState)) document.initialState[stateMap.get(key)!] = state;
  document.images.push(...incoming.images.map(image => ({ ...image, id: imageMap.get(image.id)! })));
  document.bindings.push(...incoming.bindings.map(binding => ({ ...binding, nodeId: nodeMap.get(binding.nodeId)!, key: stateMap.get(binding.key)! })));
  document.interactions.push(...incoming.interactions.map(interaction => ({ ...interaction, nodeId: nodeMap.get(interaction.nodeId)!, actions: interaction.actions.map(action => ({ ...action, key: stateMap.get(action.key)! })) })));
  document.connections = [...(document.connections ?? []), ...(incoming.connections ?? []).map(link => ({ ...link, id: unique(link.id, links), fromPanelId: nodeMap.get(link.fromPanelId)!, toPanelId: nodeMap.get(link.toPanelId)!, triggerNodeId: nodeMap.get(link.triggerNodeId)! }))];
  document.positioning = { panelIds: [], imports: [...existingGroups, ...groups(incoming).map(group => ({ ...group, id: unique(group.id, usedGroups), rootId: nodeMap.get(group.rootId)! }))] };
  return { document: parseUiDocument(document), importedRootId: imported.id, warnings: JSON.stringify(current.theme) === JSON.stringify(incoming.theme) ? [] : ["Imported HUD uses the destination workspace theme; explicit node styles are preserved."] };
}
