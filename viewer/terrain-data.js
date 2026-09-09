// Shared wire contract for Studio capture, saved Director shots and the viewport.
export function validateTerrain(data) {
  const vec = value => Array.isArray(value) && value.length === 3 && value.every(Number.isFinite);
  if (!data || data.version !== 1 || data.resolution !== 4 || !vec(data.origin) || data.origin.some(n => Math.abs(n) > 100000 || n % 4) || !vec(data.dimensions) || data.dimensions.some(n => !Number.isInteger(n) || n < 1 || n > 256) || data.dimensions.reduce((a, b) => a * b, 1) > 1048576) throw Error('Invalid terrain bounds');
  if (!Array.isArray(data.palette) || data.palette.length > 64 || !Array.isArray(data.cells) || data.cells.length > 262144) throw Error('Terrain exceeds capture limits');
  for (const material of data.palette) {
    if (!material || typeof material.name !== 'string' || material.name.length > 80 || !vec(material.color) || material.color.some(n => n < 0 || n > 255) || !Number.isFinite(material.opacity) || material.opacity < 0 || material.opacity > 1) throw Error('Invalid terrain material');
    if(material.materialVersion!==undefined&&![0,2014,2022].includes(material.materialVersion))throw Error('Invalid terrain material version');
  }
  const seen = new Set();
  for (const cell of data.cells) {
    if (!Array.isArray(cell) || cell.length !== 5 || !Number.isInteger(cell[3]) || !data.palette[cell[3]] || !Number.isFinite(cell[4]) || cell[4] <= 0 || cell[4] > 1) throw Error('Invalid terrain voxel');
    for (let axis=0; axis<3; axis++) if (!Number.isInteger(cell[axis]) || cell[axis]<0 || cell[axis]>=data.dimensions[axis]) throw Error('Invalid terrain voxel');
    const key = cell[0] + data.dimensions[0] * (cell[1] + data.dimensions[1] * cell[2]);
    if (seen.has(key)) throw Error('Duplicate terrain voxel');
    seen.add(key);
  }
  return data;
}
