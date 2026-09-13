import type { AnimationDocument } from './animation.js';
import type { AnimationProject } from '../viewer/animation-project.js';

// MCP text is model input, not a human-edited file. Preserve every JSON value.
export function textResult(value: unknown) {
  return { content: [{ type: 'text' as const, text: typeof value === 'string' ? value : JSON.stringify(value) }] };
}

// MCP-only projection; explicit exports and diagnostic evidence remain complete.
export function compactMeshToolResult(value: Record<string, any>, details = false): Record<string, any> {
  if (details) return value;
  const result = { ...value };
  if (result.document) {
    const { objects, ...metadata } = result.document;
    result.documentSummary = { ...metadata, objects: objects.map((object: Record<string, any>) => ({
      id: object.id, name: object.name, position: object.position, rotation: object.rotation,
      scale: object.scale, visible: object.visible, reference: object.reference, locked: object.locked,
      vertices: object.vertices.length, faces: object.faces.length, materials: object.materials.length,
    })) };
    delete result.document;
    result.detailsOmitted = true;
  }
  for (const key of ['previews', 'preview']) {
    if (key in result) {
      result[`${key}Available`] = Boolean(result[key]?.length);
      delete result[key];
      result.detailsOmitted = true;
    }
  }
  for (const key of ['candidate', 'entry']) if (result[key]) result[key] = compactMeshToolResult(result[key]);
  if (result.entries) result.entries = result.entries.map((entry: Record<string, any>) => compactMeshToolResult(entry));
  return result;
}

export function mapToolResult(value: Record<string, any>, detail?: 'summary' | 'parts', includeTree = false) {
  const { parts, tree, ...summary } = value;
  return { ...summary, ...(includeTree ? { tree } : {}), ...(detail === 'parts' ? { parts } : {
    sample: parts.slice(0, 20).map(({ name, class: className, material, path, pos, size }: Record<string, any>) => ({ name, class: className, material, path, pos, size })),
  }) };
}

export function animationSummary(document: AnimationDocument | AnimationProject) {
  return {
    version: document.version, name: document.name, duration: document.duration, looping: document.looping,
    ...(document.version === 2 ? {
      fps: document.fps,
      actors: document.actors.map(actor => ({ id: actor.id, rig: actor.rig, tracks: Object.keys(actor.tracks).length, keys: Object.values(actor.tracks).reduce((n, keys) => n + keys.length, 0) })),
      cameraKeys: document.camera.keyframes.length, vfxCues: document.vfx?.length ?? 0,
    } : { rig: document.rig, keyframes: document.keyframes.length }),
  };
}

// Only the MCP adapter uses this projection. Browser state and stored documents stay full.
export function compactUiToolResult(action: string, value: Record<string, any>, details = false) {
  if (details) return value;
  const result = { ...value };
  if (result.snapshot) {
    const { document, runtime: _runtime, ...snapshot } = result.snapshot;
    result.snapshot = { ...snapshot, documentSummary: document ? { id: document.id, name: document.name } : null };
    // These actions return another copy of the same snapshot or submitted document.
    if (['interact', 'setState', 'reset', 'undo', 'redo', 'restoreHistory', 'save', 'load'].includes(action)) delete result.result;
    if (result.upload) result.upload = compactUiToolResult('upload', result.upload);
    result.detailsOmitted = true;
  }
  if (action === 'export' && result.saved) {
    result.documentSummary = { id: result.document.id, name: result.document.name };
    delete result.document;
    result.detailsOmitted = true;
  }
  if (action === 'exportReact' && result.saved) {
    result.files = result.files.map(({ source, ...file }: { source: string; name: string }) => ({ ...file, bytes: Buffer.byteLength(source) }));
    result.detailsOmitted = true;
  }
  return result;
}
