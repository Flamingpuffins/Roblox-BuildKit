import { expect, it } from "vitest";
import { positioningLayers, positioningLayerDocument } from "../viewer/ui-positioning.js";
import { importLibraryHud } from "../src/ui-library-import.js";
import { parseUiDocument, type UiDocument } from "../src/ui-workbench.js";

function chain(id: string, count: number): UiDocument {
  return parseUiDocument({ version: 1, id, name: id, root: { id: "screen-root", type: "panel", size: "fill", transparency: 1, padding: 0, children: Array.from({ length: count }, (_, i) => ({ id: `panel-${i}`, type: "panel", visible: i === 0, position: "10,20", children: [{ id: `button-${i}`, type: "button", text: "Next" }] })) }, initialState: { value: "original" }, bindings: [{ nodeId: "button-0", property: "text", key: "value" }], interactions: [{ nodeId: "button-0", event: "click", actions: [{ type: "set", key: "value", value: "changed" }] }], images: [], connections: Array.from({ length: count - 1 }, (_, i) => ({ id: `link-${i}`, fromPanelId: `panel-${i}`, toPanelId: `panel-${i + 1}`, triggerNodeId: `button-${i}`, hideStartingPanel: false })) });
}

it("uses the deepest imported UI, not the sum, while preserving colliding node/state/link identities", () => {
  const a=chain("short-ui",2), b=chain("long-ui",4), before=structuredClone(a);
  const imported=importLibraryHud(a,b), info=positioningLayers(imported.document);
  expect(info.layers).toHaveLength(4);
  expect(info.layers.map(layer=>layer.panelIds.length)).toEqual([2,2,1,1]);
  expect(a).toEqual(before);
  expect(imported.document.positioning?.imports?.map(item=>item.name)).toEqual(["short-ui","long-ui"]);
  expect(imported.document.bindings.map(item=>item.key)).toEqual(["value","value-2"]);
  expect(imported.document.interactions.map(item=>item.actions[0].key)).toEqual(["value","value-2"]);
  expect(new Set(imported.document.connections?.map(item=>item.id)).size).toBe(4);
  const repeated=importLibraryHud(imported.document,a);
  expect(positioningLayers(repeated.document).layers.map(layer=>layer.panelIds.length)).toEqual([3,3,1,1]);
});

it("counts the longest forward stack, ignores return links and keeps nested active screens visible", () => {
  const document=chain("branch",3);
  document.connections!.push({id:"shortcut",fromPanelId:"panel-0",toPanelId:"panel-2",triggerNodeId:"button-0",hideStartingPanel:false});
  expect(positioningLayers(document).layers).toHaveLength(3);
  document.connections!.push({id:"back",fromPanelId:"panel-2",toPanelId:"panel-0",triggerNodeId:"button-2",hideStartingPanel:false});
  expect(positioningLayers(document)).toMatchObject({ layers: [{index:1},{index:2},{index:3}], diagnostics:[expect.stringContaining("Return link")] });
  const nested=chain("nested",2), next=nested.root.children!.pop()!;
  nested.root.children![0].children!.push(next);
  const info=positioningLayers(nested), rendered=positioningLayerDocument(nested,2,info)!;
  expect(info.nodeLayers["button-1"]).toBe(2);
  expect(rendered.root.children![0].transparency).toBe(1);
  expect(rendered.root.children![0].children!.map(node=>node.id)).toEqual(["panel-1"]);
  expect(rendered.root.children![0].children![0].visible).toBe(true);
  expect(nested.root.children![0].children!.find(node=>node.id==="panel-1")!.visible).toBe(false);
  expect(positioningLayers(null).layers).toEqual([]);
});

it("validates imported UI metadata instead of accepting dangling or duplicate roots",()=>{
 const document=chain("metadata",2);
 expect(()=>parseUiDocument({...document,positioning:{panelIds:[],imports:[{id:"x",name:"X",rootId:"missing"}]}})).toThrow("existing panel");
 expect(()=>parseUiDocument({...document,positioning:{panelIds:[],imports:[{id:"x",name:"X",rootId:"panel-0"},{id:"x",name:"Y",rootId:"panel-1"}]}})).toThrow("duplicate");
});
