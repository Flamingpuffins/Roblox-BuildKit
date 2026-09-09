// Real HTTP routes with an isolated fake Studio bridge; never touches a user's place or credentials.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { once } from 'node:events';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defaultAnimation } from '../dist/animation.js';
import { toAnimationProject } from '../viewer/animation-project.js';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const temp = await mkdtemp(path.join(os.tmpdir(), 'buildkit4-http-'));
async function freePort() { const server = createServer(); await new Promise(resolve => server.listen(0, '127.0.0.1', resolve)); const port = server.address().port; await new Promise(resolve => server.close(resolve)); return port; }
let child;
try {
  const viewerPort = await freePort(), bridgePort = await freePort();
  child = spawn(process.execPath, ['dist/index.js'], { cwd: repo, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env, BUILDKIT_PORT: String(bridgePort), BUILDKIT_VIEWER_PORT: String(viewerPort), BUILDKIT_CONFIG_DIR: path.join(temp, 'config'), BUILDKIT_DATA_DIR: path.join(temp, 'data'), BUILDKIT_LIBRARY_DIR: path.join(temp, 'library') } });
  let logs = ''; child.stderr.on('data', data => { logs += data; }); child.stdout.resume();
  for (let i = 0; i < 100 && !logs.includes('MCP server ready'); i++) await new Promise(resolve => setTimeout(resolve, 100));
  assert.match(logs, /MCP server ready/);
  const base = `http://127.0.0.1:${viewerPort}`, bridge = `http://127.0.0.1:${bridgePort}`;
  const post = (route, body, headers = {}, host = base) => fetch(host + route, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body), signal: AbortSignal.timeout(15000) });
  const serve = async run => { const response = await fetch(bridge + '/poll?place=BuildKit4Fixture&ctx=edit', { signal: AbortSignal.timeout(15000) }); const command = await response.json(); const result = run(command); const posted = await post('/result', { id: command.id, ok: true, result }, {}, bridge); assert.equal(posted.status, 200); return command; };
  assert.equal((await post('/ui/tool', { name: 'rbx_mirror_render', args: {}, place: 'DifferentPlace' })).status, 409);
  assert.equal((await post('/ui/tool', { name: 'rbx_mirror_render', args: { maxParts: 20001 } })).status, 400);
  assert.equal((await post('/ui/tool', { name: 'rbx_mirror_render', args: { cameras:[{position:[0,0,0],lookAt:[0,0,0]}] } })).status, 400);
  const mirrorReply = serve(command => {
    assert.equal(command.action, 'scene_dump');
    assert.deepEqual(command.args, { target: 'Workspace.Probe', lod: 'parts', maxParts: 800 });
    return { parts: [{ name: 'Probe', class: 'Part', path: 'Workspace.Probe', shape: 'Block', pos: [0, 2, 0], rot: [0, 0, 0], size: [4, 4, 4], color: [80, 160, 220] }], dumped: 1, totalParts: 1, coverage: 'complete', omittedTerrain: 0 };
  });
  const mirrorResponse = await post('/ui/tool', { name: 'rbx_mirror_render', args: { target: 'Workspace.Probe', cameras:[{position:[0,3,12],lookAt:[0,2,0],fov:65}], width: 320, height: 256 } });
  assert.equal(mirrorResponse.status, 200);
  const mirrorResult = await mirrorResponse.json();
  assert.ok(!mirrorResult.isError, JSON.stringify(mirrorResult));
  assert.equal(JSON.parse(mirrorResult.content[0].text).coverage, 'complete');
  assert.equal(Buffer.from(mirrorResult.content[1].data, 'base64').subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
  await mirrorReply;
  for (const page of ['stage', 'avatar', 'ui', 'react', 'director', 'vfx', 'animation', 'analytics']) {
    const response = await fetch(`${base}/${page}.html`); assert.equal(response.status, 200); assert.match(await response.text(), /id="toolbar"/);
  }
  const animation = defaultAnimation();
  const qaDocument = { version: 1, id: 'qa-fixture', name: 'Input QA fixture', root: { type: 'button', id: 'tiny', text: 'Tiny', size: '20,20' }, initialState: {}, interactions: [], bindings: [], images: [] };
  const qa = await post('/ui/input-qa', { document: qaDocument, target: { width: 736, height: 414 } });
  assert.equal(qa.status, 200);
  assert.ok((await qa.json()).report.issues.some(issue => issue.code === 'small-touch-target'));
  assert.equal((await post('/ui/input-qa', { document: qaDocument, target: { width: -1, height: 414 } })).status, 400);
  assert.equal((await post('/ui/input-qa', { document: qaDocument }, { origin: 'https://evil.example' })).status, 403);
  const exported = await post('/animation/action', { action: 'export', document: animation }); assert.equal(exported.status, 200);
  const animationExport = await exported.json(); assert.equal(animationExport.sequence.className, 'KeyframeSequence');
  assert.ok(animationExport.saved.directory.startsWith(path.join(temp, 'data', 'exports')));
  assert.deepEqual(JSON.parse(await readFile(animationExport.saved.paths[0], 'utf8')), toAnimationProject(animation));
  assert.equal((await (await fetch(base + '/animation/saved')).json()).document, null, 'Export must not replace the saved editor project');
  const revisedAnimation = { ...animation, name: 'Saved HTTP animation' };
  assert.equal((await post('/animation/saved', { document: revisedAnimation })).status, 200);
  assert.deepEqual((await (await fetch(base + '/animation/saved')).json()).document, revisedAnimation);
  assert.equal((await post('/animation/saved', { document: {} })).status, 400);
  assert.equal((await post('/animation/saved', { document: animation }, { origin: 'https://evil.example' })).status, 403);
  assert.equal((await post('/animation/action', { action: 'export', document: {} })).status, 400);
  assert.equal((await post('/animation/action', { action: 'export', document: animation }, { origin: 'https://evil.example' })).status, 403);
  const animationReply = serve(command => { assert.equal(command.action, 'animation_apply'); assert.equal(command.args.sequence.children.length, animation.keyframes.length); return { inserted: true }; });
  const inserted = await post('/animation/insert', { document: animation }); assert.equal(inserted.status, 200); assert.equal((await inserted.json()).result.inserted, true); await animationReply;
  assert.equal((await post('/npc/action', { action: 'generate' })).status, 404, 'NPC authoring route is removed');
  const settingsReply = serve(command => { assert.equal(command.action, 'telemetry'); assert.deepEqual(command.args, { enabled: true, intervalSeconds: 2, maxSamples: 10, action: 'configure' }); return command.args; });
  const settings = await post('/analytics/settings', { enabled: true, intervalSeconds: 2, maxSamples: 10 }); assert.equal(settings.status, 200); await settingsReply;
  const record = { kind: 'perf', sessionId: 'http-fixture', testSession: true, ts: '2026-09-07T12:00:00Z', stats: { FrameTime: .016, totalMemoryMb: 120 } };
  assert.equal((await post('/telemetry/ingest', record, { origin: 'https://evil.example' }, bridge)).status, 403);
  const ingestion = await post('/telemetry/ingest', record, {}, bridge); assert.equal(ingestion.status, 200, await ingestion.text());
  const summary = await (await fetch(base + '/analytics/session/http-fixture')).json(); assert.equal(summary.samples, 1); assert.equal(summary.stats.FrameTime.avg, .016);
  assert.equal((await fetch(base + '/analytics/sessions')).status, 200);
  assert.equal((await fetch(base + '/analytics/session/http-fixture', {method:'DELETE', headers:{origin:'https://evil.example'}})).status, 403);
  assert.equal((await fetch(base + '/analytics/session/http-fixture')).status, 200);
  assert.equal((await fetch(base + '/analytics/session/http-fixture', {method:'DELETE'})).status, 200);
  assert.equal((await fetch(base + '/analytics/session/http-fixture')).status, 404);
  assert.equal((await fetch(base + '/analytics/session/http-fixture', {method:'DELETE'})).status, 404);
  assert.deepEqual((await (await fetch(base + '/analytics/sessions')).json()).sessions, []);
  const scripts = [{ path: 'ServerScriptService.Fixture', dmPath: ['ServerScriptService', 'Fixture'], class: 'Script', source: 'local Players = game:GetService("Players")\nprint("before")' }];
  const scriptReply = serve(command => { assert.equal(command.action, 'script'); assert.equal(command.args.mode, 'snapshot'); return { scripts }; });
  const search = await post('/scripts/search', { query: 'Players' }); assert.equal(search.status, 200); assert.equal((await search.json()).results[0].tier, 'exact'); await scriptReply;
  const docsReply = serve(() => ({ scripts }));
  const docsFile = path.join(temp, 'SCRIPT_ARCHITECTURE.md');
  const docs = await post('/scripts/docs', { path: docsFile }); assert.equal(docs.status, 200, await docs.text()); await docsReply;
  assert.match(await readFile(docsFile, 'utf8'), /buildkit-generated: script-onboarding/);
  console.log('PASS: fresh Mirror PNG and place guard, 8 page routes, animation export/insert, NPC authoring removal, telemetry ingestion/deletion, script search/docs, and origin guards. Studio replies are mocked.');
} finally {
  if (child && child.exitCode === null) { const exited = once(child, 'exit'); child.stdin.end(); await Promise.race([exited, new Promise(resolve => setTimeout(resolve, 5000))]); if (child.exitCode === null) { child.kill(); await exited; } }
  assert.ok(path.basename(temp).startsWith('buildkit4-http-') && path.dirname(temp) === os.tmpdir());
  await rm(temp, { recursive: true, force: true });
}
