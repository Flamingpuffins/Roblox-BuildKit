// Small CPU-only fixture; no browser, Studio, GPU, or network work.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import * as THREE from 'three';
import { addTerrain } from '../viewer/terrain.js';

global.gc?.();
const before = process.memoryUsage().arrayBuffers, start = performance.now();
const parent = new THREE.Group(), tiles = [];
for (let index = 0; index < 16; index++) {
  const cells = [];
  for (let x = 0; x < 4; x++) for (let z = 0; z < 4; z++) cells.push([x, 0, z, (x + index) % 3 === 0 ? 1 : 0, .6 + (z % 2) * .4]);
  tiles.push(addTerrain(parent, {version:1,resolution:4,origin:[index*32,0,0],dimensions:[4,2,4],
    palette:[{name:'Ground',color:[80,65,40],opacity:1},{name:'Water',color:[10,90,190],opacity:.6}],cells}));
}
const elapsed = performance.now() - start;
global.gc?.();
const resident = process.memoryUsage().arrayBuffers - before;
const hash = createHash('sha256');
let vertices = 0;
for (const tile of tiles) for (const mesh of tile.children) {
  for (const name of ['position','normal','color']) {
    const array = mesh.geometry.attributes[name]?.array;
    if (array) hash.update(Buffer.from(array.buffer,array.byteOffset,array.byteLength));
  }
  vertices += mesh.geometry.attributes.position.count;
}
assert.ok(vertices > 0);
const geometryHash = hash.digest('hex');
assert.equal(geometryHash,'5c90b9ff3b20271a791869a476c0a999a167fa9ad7b4979f63fe874d09760e7d','geometry changed from the pre-optimization baseline');
assert.ok(resident < 4*1024*1024,'terrain scratch buffers must be shared, not retained per tile');
const first = tiles[0].children[0].geometry.attributes.position.array.slice();
tiles[1].userData.terrainController.dispose();
tiles[0].userData.terrainController.ready();
assert.deepEqual(tiles[0].children[0].geometry.attributes.position.array,first);
for (const tile of tiles) tile.userData.terrainController.dispose();
console.log(JSON.stringify({tiles:tiles.length,vertices,geometryHash,residentArrayBufferBytes:resident,buildMs:Math.round(elapsed)},null,2));
