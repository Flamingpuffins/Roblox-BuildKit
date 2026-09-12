import type { UiDocument } from "../src/ui-workbench.js";
export type PositioningLayers = { layers: { index: number; panelIds: string[] }[]; nodeLayers: Record<string, number>; diagnostics: string[] };
export function positioningLayers(document: UiDocument | null): PositioningLayers;
export function positioningLayerDocument(document: UiDocument | null, layer: number, info?: PositioningLayers): UiDocument | null;
