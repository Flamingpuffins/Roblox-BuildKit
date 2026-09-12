import { open, readFile, readdir, stat } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import { zstdDecompressSync } from 'node:zlib';
import os from 'node:os';
import path from 'node:path';

const MAX_BYTES = 32 * 1024 * 1024;
const KTX = Buffer.from('ab4b5458203230bb0d0a1a0a', 'hex');
const HASH = /^[a-f0-9]{32}$/;

// RBXH is Studio's HTTP envelope, not an image. Never treat a partial cache entry as one.
export function cacheEnvelope(bytes: Buffer, partial = false) {
  if (bytes.length < 37 || bytes.toString('ascii', 0, 4) !== 'RBXH' || bytes.readUInt32LE(4) !== 2) throw Error('Unsupported Studio cache entry');
  const linkSize = bytes.readUInt32LE(8);
  if (linkSize > 4096 || bytes.length < 37 + linkSize || bytes.readUInt32LE(13 + linkSize) !== 200) throw Error('Invalid Studio cache envelope');
  const offset = 37 + linkSize + bytes.readUInt32LE(17 + linkSize), size = bytes.readUInt32LE(25 + linkSize);
  if (offset > bytes.length || size > MAX_BYTES || (!partial && offset + size > bytes.length)) throw Error('Incomplete Studio cache entry');
  return { url: bytes.toString('utf8', 12, 12 + linkSize), body: bytes.subarray(offset, offset + size) };
}

export function ktxInfo(bytes: Buffer) {
  if (bytes.length < 104 || !bytes.subarray(0, 12).equals(KTX)) throw Error('Not KTX2');
  const format = bytes.readUInt32LE(12), width = bytes.readUInt32LE(20), height = bytes.readUInt32LE(24), levels = bytes.readUInt32LE(40);
  if (![131, 133, 137].includes(format) || !width || !height || width > 4096 || height > 4096 ||
      bytes.readUInt32LE(28) > 1 || bytes.readUInt32LE(32) > 1 || bytes.readUInt32LE(36) !== 1 ||
      !levels || levels > 13 || bytes.length < 80 + levels * 24 || ![0, 2].includes(bytes.readUInt32LE(44))) throw Error('Unsupported cached texture layout');
  const start = bytes.readUInt32LE(56), end = start + bytes.readUInt32LE(60), metadata: Record<string, string> = {};
  if (end > bytes.length) throw Error('Incomplete KTX metadata');
  for (let at = start; at < end;) {
    if (at + 4 > end) throw Error('Invalid KTX metadata');
    const size = bytes.readUInt32LE(at); at += 4;
    const nul = bytes.indexOf(0, at);
    if (!size || at + size > end || nul < at || nul >= at + size) throw Error('Invalid KTX metadata');
    metadata[bytes.toString('utf8', at, nul)] = bytes.toString('utf8', nul + 1, at + size).replace(/\0+$/, '');
    at += Math.ceil(size / 4) * 4;
  }
  return { format, width, height, levels, metadata };
}

// Rewrap the existing BC blocks for Three's DDSLoader; no image download or lossy re-encode.
export function cachedKtxToDds(bytes: Buffer) {
  const info = ktxInfo(bytes), blocks: Buffer[] = [];
  for (let level = 0; level < info.levels; level++) {
    const at = 80 + level * 24, offset = Number(bytes.readBigUInt64LE(at)), size = Number(bytes.readBigUInt64LE(at + 8));
    const expected = Math.ceil(Math.max(1, info.width >> level) / 4) * Math.ceil(Math.max(1, info.height >> level) / 4) * (info.format === 137 ? 16 : 8);
    if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(size) || offset < 80 + info.levels * 24 || size < 1 || offset + size > bytes.length || Number(bytes.readBigUInt64LE(at + 16)) !== expected) throw Error('Invalid KTX mip range');
    const source = bytes.subarray(offset, offset + size);
    const block = bytes.readUInt32LE(44) === 2 ? zstdDecompressSync(source, { maxOutputLength: expected }) : source;
    if (block.length !== expected) throw Error('Invalid BC mip size');
    blocks.push(block);
  }
  const header = Buffer.alloc(128); header.write('DDS '); header.writeUInt32LE(124, 4);
  header.writeUInt32LE(0xa1007, 8); header.writeUInt32LE(info.height, 12); header.writeUInt32LE(info.width, 16);
  header.writeUInt32LE(blocks[0].length, 20); header.writeUInt32LE(info.levels, 28);
  header.writeUInt32LE(32, 76); header.writeUInt32LE(4, 80); header.write(info.format === 137 ? 'DXT5' : 'DXT1', 84);
  header.writeUInt32LE(info.levels > 1 ? 0x401008 : 0x1000, 108);
  return { bytes: Buffer.concat([header, ...blocks]), ...info };
}

type Entry = { file?: string; row?: string; hash: string; width: number; levels: number };
type Index = { cdn: Map<string, Entry>; content: Map<string, Entry> };
const root = path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'Roblox');
let indexed: Index | undefined, indexing: Promise<Index> | undefined;
let indexedAt = 0;
function refreshIndex() {
  indexing ??= buildIndex().then(value=>{indexed=value;indexedAt=Date.now();return value;}).finally(()=>{indexing=undefined;});
  return indexing;
}
async function buildIndex(): Promise<Index> {
  const index: Index = { cdn: new Map(), content: new Map() };
  function add(bytes: Buffer, locator: { file?: string; row?: string }) {
    try {
      const { body, url } = cacheEnvelope(bytes, true), info = ktxInfo(body), hash = info.metadata.contentHash;
      if (!HASH.test(hash || '')) return;
      const entry = { ...locator, hash, width: info.width, levels: info.levels };
      const cdnHash = /\/([a-f0-9]{32})(?:\?|$)/.exec(url)?.[1];
      if (cdnHash) index.cdn.set(cdnHash, entry);
      const previous = index.content.get(hash);
      if (!previous || entry.width > previous.width || (entry.width === previous.width && entry.levels > previous.levels)) index.content.set(hash, entry);
    } catch { /* Unrelated entries and cache writes in progress are not usable textures. */ }
  }
  const storage = path.join(root, 'rbx-storage');
  const shards = (await readdir(storage).catch(() => [] as string[])).filter(name => /^[a-f0-9]{2}$/.test(name));
  await Promise.all(Array.from({ length: 4 }, async () => {
    while (shards.length) {
      const shard = shards.pop()!;
      for (const name of await readdir(path.join(storage, shard)).catch(() => [] as string[])) {
        if (!HASH.test(name)) continue;
        const file = path.join(storage, shard, name);
        try {
          const handle = await open(file, 'r');
          try { const head = Buffer.alloc(8192); const { bytesRead } = await handle.read(head, 0, head.length, 0); add(head.subarray(0, bytesRead), { file }); }
          finally { await handle.close(); }
        } catch { /* Studio may evict a file during enumeration. */ }
      }
    }
  }));
  let db: DatabaseSync | undefined;
  try {
    db = new DatabaseSync(path.join(root, 'rbx-storage.db'), { readOnly: true });
    for (const row of db.prepare('SELECT hex(id) AS id, substr(content,1,8192) AS head FROM files WHERE content IS NOT NULL').iterate()) {
      add(Buffer.from(row.head as Uint8Array), { row: row.id as string });
    }
  } catch { /* No cache database on this installation. */ }
  finally { db?.close(); }
  return index;
}

// The only network operation here reads metadata. Returned CDN URLs are lookup keys,
// never fetched, followed, logged, persisted, or returned to the browser.
export async function textureMetadataHash(id: number, slot: number, fetcher: typeof fetch = fetch) {
  if (!Number.isSafeInteger(id) || id <= 0 || ![0, 1, 2].includes(slot)) throw Error('Invalid texture request');
  const representation = Buffer.from(JSON.stringify([{ format: 'ktx2', majorVersion: '7rdo', fidelity: Buffer.from([slot << 5, 0x40]).toString('base64'), skipGenerationIfNotExist: true }])).toString('base64');
  const response = await fetcher(`https://assetdelivery.roblox.com/v2/assetId/${id}?contentRepresentationPriorityList=${encodeURIComponent(representation)}`, { signal: AbortSignal.timeout(6000), redirect: 'error', headers: { Accept: 'application/json' } });
  if (!response.ok || !response.headers.get('content-type')?.includes('json')) { await response.body?.cancel(); throw Error('Texture metadata unavailable'); }
  const reader = response.body!.getReader(); let length = 0; const chunks: Uint8Array[] = [];
  try { for (;;) { const { value, done } = await reader.read(); if (done) break; length += value.length; if (length > 65536) throw Error('Oversized texture metadata'); chunks.push(value); } }
  finally { await reader.cancel().catch(() => {}); }
  const data = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  const url = new URL(data.locations?.[0]?.location);
  if (url.protocol !== 'https:' || !url.hostname.endsWith('.rbxcdn.com') || url.username || url.password || url.port) throw Error('Invalid texture metadata location');
  const hash = /\/([a-f0-9]{32})$/.exec(url.pathname)?.[1];
  if (!hash) throw Error('Unsupported texture metadata location');
  return hash;
}

const requests = new Map<string, Promise<ReturnType<typeof cachedKtxToDds>>>();
let active = 0; const queue: Array<() => void> = [];
export function readStudioTexture(id: number, slot: number) {
  if (!Number.isSafeInteger(id) || id <= 0 || ![0, 1, 2].includes(slot)) return Promise.reject(Error('Invalid texture request'));
  const key = `${id}/${slot}`, existing = requests.get(key); if (existing) return existing;
  if (requests.size >= 128) return Promise.reject(Error('Studio texture request limit'));
  const request = (async () => {
    if (active >= 6) await new Promise<void>(resolve => queue.push(resolve)); else active++;
    try {
      const [index, hash] = await Promise.all([indexed ?? refreshIndex(), textureMetadataHash(id, slot)]);
      const small = index.cdn.get(hash); let entry = small && index.content.get(small.hash);
      if (Date.now() - indexedAt > 60000) {
        const refresh=refreshIndex();
        // Validated hits do not wait for a 23k-file cache rescan. Misses still do.
        if (!entry) { const next=await refresh, candidate=next.cdn.get(hash); entry=candidate&&next.content.get(candidate.hash); }
        else void refresh.catch(()=>{});
      }
      if (!entry) throw Error('Texture is not present in Studio local cache');
      let bytes: Buffer;
      if (entry.file) {
        if ((await stat(entry.file)).size > MAX_BYTES + 8192) throw Error('Oversized cache file');
        bytes = await readFile(entry.file);
      } else {
        const db = new DatabaseSync(path.join(root, 'rbx-storage.db'), { readOnly: true });
        try { const row = db.prepare('SELECT content FROM files WHERE id=? AND size<=?').get(Buffer.from(entry.row!, 'hex'), MAX_BYTES + 8192); if (!row?.content) throw Error('Cache entry evicted'); bytes = Buffer.from(row.content as Uint8Array); }
        finally { db.close(); }
      }
      const result = cachedKtxToDds(cacheEnvelope(bytes).body);
      if (result.metadata.contentHash !== entry.hash) throw Error('Cache entry changed');
      return result;
    } finally { const next = queue.shift(); if (next) next(); else active--; }
  })();
  requests.set(key, request);
  // Browser textures/HTTP cache retain results; only coalesce in-flight work here.
  void request.finally(() => requests.delete(key)).catch(() => {});
  return request;
}
