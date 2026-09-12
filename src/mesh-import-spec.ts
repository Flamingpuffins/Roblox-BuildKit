type RecordValue = Record<string, unknown>;

function isRecord(value: unknown): value is RecordValue {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function finite(value: unknown, label: string): number {
  const number = Number(value);
  if (!Number.isFinite(number)) throw new Error(`${label} must be finite`);
  return number;
}

/** Pure build-spec validation shared by MCP schemas and mesh import service code. */
export function validateMeshImportSpec(value: unknown): void {
  if (!isRecord(value) || value.kind !== "prop" || !isRecord(value.meshImport) || !Array.isArray(value.parts) || value.parts.length < 1 || !isRecord(value.parts[0])) {
    throw new Error("mesh import spec requires a prop mesh-bounds proxy");
  }
  const marker = value.meshImport;
  const bounds = marker.originalBounds;
  const proxy = value.parts[0];
  if (!isRecord(bounds) || !Array.isArray(bounds.size) || !Array.isArray(proxy.size) || bounds.size.length !== 3 || proxy.size.length !== 3) {
    throw new Error("mesh import spec bounds and proxy size are required");
  }
  const original = bounds.size.map((entry) => finite(entry, "mesh import originalBounds.size"));
  const target = proxy.size.map((entry) => finite(entry, "mesh import proxy size"));
  if (target.some((entry) => entry <= 0)) throw new Error("mesh import proxy size must be positive");
  const ratios = target.map((entry, axis) => entry / Math.max(original[axis], 0.001));
  const spread = Math.max(...ratios) - Math.min(...ratios);
  if (spread > 0.001 * Math.max(1, Math.max(...ratios))) throw new Error("mesh import only supports uniform scaling");
}
