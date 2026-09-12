// Tool-only integration check: real MCP stdio, isolated local stores, no Studio writes.
// Run after building: node scripts/check-authoring-tools.mjs
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { createServer } from 'node:net';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { crc32, deflateSync } from 'node:zlib';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = fileURLToPath(new URL('..', import.meta.url));
const temp = await mkdtemp(path.join(os.tmpdir(), 'buildkit-authoring-tools-'));
const freePort = async () => {
  const server = createServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  await new Promise(resolve => server.close(resolve));
  return port;
};
const client = new Client({ name: 'authoring-tool-check', version: '1.0' });
try {
  const viewerPort = await freePort(), bridgePort = await freePort();
  const transport = new StdioClientTransport({
    command: process.execPath, args: ['dist/index.js'], cwd: repo, stderr: 'pipe',
    env: { ...process.env, BUILDKIT_PORT: String(bridgePort), BUILDKIT_VIEWER_PORT: String(viewerPort), BUILDKIT_CONFIG_DIR: path.join(temp, 'config'), BUILDKIT_DATA_DIR: path.join(temp, 'data'), BUILDKIT_LIBRARY_DIR: path.join(temp, 'library') },
  });
  await client.connect(transport);
  const call = (name, args) => client.callTool({ name, arguments: args }, undefined, { timeout: 180000 });
  const text = result => {
    assert.ok(!result.isError, JSON.stringify(result));
    const value = result.content.find(item => item.type === 'text')?.text;
    try { return JSON.parse(value); } catch { return value; }
  };
  const catalog = text(await call('rbx_list_tools', { query: 'director' }));
  assert.ok(catalog.tools.some(tool => tool.name === 'rbx_director'));
  const names = ['rbx_director', 'rbx_stage_build', 'rbx_stage_inspect', 'rbx_stage_patch', 'rbx_stage_render', 'rbx_render_video'];
  text(await call('rbx_enable_tools', { names }));
  assert.ok((await client.listTools()).tools.some(tool => tool.name === 'rbx_director'));

  const scene = text(await call('rbx_director', { action: 'defaults' })).scene;
  scene.cast[0].pose = { poses: { RightShoulder: { position: [0.25, 0, 0], rotation: [0, 0, Math.PI / 6] } } };
  scene.camera.position = [9, 6, 12];
  scene.camera.target = [0, 2.5, 0];
  assert.deepEqual(text(await call('rbx_director', { action: 'validate', scene })).scene.cast[0].pose, scene.cast[0].pose);
  const unsafe = structuredClone(scene);
  unsafe.lighting.backgroundMode = 'skybox';
  unsafe.lighting.backdrop = 'https://example.com/tracker.png';
  assert.equal((await call('rbx_director', { action: 'validate', scene: unsafe })).isError, true);
  assert.equal((await call('rbx_director', { action: 'capture' })).isError, true);
  assert.equal((await call('rbx_director', { action: 'get' })).isError, true);
  const captured = await call('rbx_director', { action: 'capture', name: 'Tool-only pose', scene });
  const shot = text(captured).shot;
  const bytes = Buffer.from(captured.content.find(item => item.type === 'image').data, 'base64');
  assert.equal(bytes.toString('hex', 0, 8), '89504e470d0a1a0a');
  assert.equal(bytes.readUInt32BE(16), 1920);
  assert.equal(bytes.readUInt32BE(20), 1080);
  assert.equal(shot.scene, undefined);
  assert.ok(shot.image.startsWith('/director/shots/'));
  const restored = text(await call('rbx_director', { action: 'get', id: shot.id })).shot;
  assert.deepEqual(restored.scene.cast[0].pose, scene.cast[0].pose);
  assert.equal(text(await call('rbx_director', { action: 'list' })).shots.length, 1);

  // Two opposite colors make camera-relative skybox mapping observable without image dependencies.
  const chunk = (type, data) => {
    const name = Buffer.from(type), length = Buffer.alloc(4), crc = Buffer.alloc(4);
    length.writeUInt32BE(data.length); crc.writeUInt32BE(crc32(Buffer.concat([name, data])));
    return Buffer.concat([length, name, data, crc]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(2, 0); header.writeUInt32BE(1, 4); header[8] = 8; header[9] = 6;
  const panorama = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', header), chunk('IDAT', deflateSync(Buffer.from([0, 255, 0, 0, 255, 0, 0, 255, 255]))), chunk('IEND', Buffer.alloc(0))]);
  const output = path.join(repo, 'output', 'overnight-review');
  await mkdir(output, { recursive: true });
  await writeFile(path.join(output, 'skybox-2x1.png'), panorama);
  const sky = structuredClone(scene);
  sky.cast = [];
  sky.lighting.backgroundMode = 'skybox';
  sky.lighting.backdrop = `data:image/png;base64,${panorama.toString('base64')}`;
  sky.camera.target = [0, 0, 0];
  const skyShots = [];
  for (const direction of [6, -6]) {
    sky.camera.position = [direction, 0, 0];
    const result = await call('rbx_director', { action: 'capture', name: `Skybox ${direction}`, scene: sky });
    skyShots.push({ shot: text(result).shot, image: result.content.find(item => item.type === 'image').data });
  }
  assert.notEqual(skyShots[0].image, skyShots[1].image, 'opposite views of the skybox must differ');
  const savedSky = text(await call('rbx_director', { action: 'get', id: skyShots[0].shot.id })).shot.scene;
  assert.equal(savedSky.lighting.backgroundMode, 'skybox');
  assert.equal(savedSky.lighting.backdrop, sky.lighting.backdrop);
  for (const { shot } of skyShots) text(await call('rbx_director', { action: 'delete', id: shot.id }));

  const session = 'authoring-tool-check';
  const outfit = { assets: [], rigType: 'R15' };
  const avatar = { version: 1, outfit, originalSize: [4, 5.2, 1.2] };
  text(await call('rbx_stage_build', { session, ops: [{ action: 'build', args: { id: 'tool-avatar', kind: 'prop', name: 'Tool avatar', center: [0, 0, 0], avatar, parts: [{ id: 'tool-avatar-proxy', shape: 'box', pos: [0, 2.6, 0], size: avatar.originalSize }] } }] }));
  const before = text(await call('rbx_stage_inspect', { session, details: true }));
  const edited = { ...avatar, pose: { RightShoulder: { position: [0.25, 0, 0], rotation: [0, 0, 30] } } };
  const patch = { session, instanceEpoch: before.instance, expectedRevision: before.revision, patches: [{ id: 'tool-avatar', changes: { avatar: edited } }] };
  text(await call('rbx_stage_patch', patch));
  assert.equal((await call('rbx_stage_patch', patch)).isError, true, 'stale revision must reject');
  const after = text(await call('rbx_stage_inspect', { session, details: true }));
  const priorAvatar = before.detail.find(op => op.args.id === 'tool-avatar').args;
  const nextAvatar = after.detail.find(op => op.args.id === 'tool-avatar').args;
  assert.deepEqual(nextAvatar.avatar.pose, edited.pose);
  assert.deepEqual(nextAvatar.parts, priorAvatar.parts);
  assert.deepEqual(nextAvatar.center, priorAvatar.center);
  assert.ok(after.revision > before.revision);
  for (const request of [{ source: 'director', document: scene }, { source: 'avatar', document: outfit }, { source: 'stage', session }]) {
    console.log(`Checking model video capture: ${request.source}`);
    const video = text(await call('rbx_render_video', { ...request, width: 160, height: 90, fps: 10, duration: .2, turntable: true }));
    assert.equal(video.frames, 2); assert.equal(video.encodedDuration, .2);
    const response = await fetch(`http://127.0.0.1:${viewerPort}${video.url}`);
    assert.equal(response.status, 200); assert.equal(response.headers.get('content-type'), 'video/mp4');
    assert.ok((await response.arrayBuffer()).byteLength > 1000);
  }
  text(await call('rbx_director', { action: 'delete', id: shot.id }));
  assert.equal(text(await call('rbx_director', { action: 'list' })).shots.length, 0);
  console.log('PASS: real MCP discovery/enable, Director pose validation/capture/readback/delete, directional skybox capture/persistence, unsafe input rejection, Stage pose-only stable-ID patch and stale-revision guard. No Studio or user stores changed.');
} finally {
  await client.close();
  assert.equal(path.dirname(temp), os.tmpdir());
  assert.ok(path.basename(temp).startsWith('buildkit-authoring-tools-'));
  await rm(temp, { recursive: true, force: true });
}
