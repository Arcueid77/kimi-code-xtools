import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, mkdir, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { WebSocketServer } from 'ws';
import { buildRuntime } from '../scripts/build-runtime.mjs';
import { connectCdp, createRuntimeAttachment, isRendererTarget, localDebuggerAddress } from '../scripts/runtime-cdp.mjs';
import { desktopEntry } from '../scripts/runtime-launcher.mjs';
import { discoverKimi, linuxDebugSockets } from '../scripts/runtime-platform.mjs';

test('runtime attachment selects the official page and replaces and disposes registered scripts', async (t) => {
  assert.equal(localDebuggerAddress('ws://192.0.2.4:9222/devtools/browser/01234567-dead-beef-0123-456789abcdff'), null);
  assert.equal(localDebuggerAddress('ws://127.0.0.1:9222/devtools/page/01234567-dead-beef-0123-456789abcdff'), null);
  assert.equal(isRendererTarget({ type: 'webview', targetId: 'preview', url: 'app://renderer/index.html' }), false);
  const calls = [];
  const http = createServer();
  const sockets = new WebSocketServer({ server: http });
  let revision;
  sockets.on('connection', (socket) => socket.on('message', (packet) => {
    const request = JSON.parse(packet.toString());
    const { id, method, params } = request;
    calls.push(request);
    let result = {};
    if (method === 'Target.getTargets') result = { targetInfos: [
      { type: 'page', targetId: 'startup', url: 'app://startup/index.html' },
      { type: 'page', targetId: 'browser', url: 'https://example.test' },
      { type: 'page', targetId: 'main', url: 'app://renderer/index.html' },
    ] };
    if (method === 'Target.attachToTarget') result = { sessionId: 'official' };
    if (method === 'Page.addScriptToEvaluateOnNewDocument') result = { identifier: 'script-' + id };
    if (method === 'Runtime.evaluate') {
      if (params.expression.includes('.install(')) revision = JSON.parse(params.expression.split('.install(').at(-1).slice(0, -1)).revision;
      result = { result: { value: params.expression.endsWith('?.state()') ? { revision, phase: 'running' } : undefined } };
    }
    socket.send(JSON.stringify({ id, result }));
  }));
  await new Promise((resolve) => http.listen(0, '127.0.0.1', resolve));
  const url = 'ws://127.0.0.1:' + http.address().port + '/devtools/browser/01234567-dead-beef-0123-456789abcdff';
  const cdp = await connectCdp(url);
  t.after(async () => {
    cdp.close();
    for (const client of sockets.clients) client.terminate();
    await new Promise((resolve) => http.close(resolve));
    sockets.close();
  });
  const attachment = createRuntimeAttachment(cdp);
  const bundle = 'var KimiXToolsRuntime = {};';
  assert.deepEqual(await attachment.update(bundle, { revision: 'first' }), [{ revision: 'first', phase: 'running' }]);
  await attachment.update(bundle, { revision: 'first' });
  assert.deepEqual(await attachment.update(bundle, { revision: 'second' }), [{ revision: 'second', phase: 'running' }]);
  await attachment.dispose();
  assert.deepEqual(calls.filter(({ method }) => method === 'Target.attachToTarget').map(({ params }) => params.targetId), ['main']);
  assert.equal(calls.filter(({ method }) => method === 'Page.addScriptToEvaluateOnNewDocument').length, 2);
  assert.equal(calls.filter(({ method }) => method === 'Page.removeScriptToEvaluateOnNewDocument').length, 2);
});

test('runtime builds an IIFE with the current renderer and platform discovery accepts an explicit AppImage', async (t) => {
  const bundled = await buildRuntime();
  assert.match(bundled, /var KimiXToolsRuntime/);
  assert.match(bundled, /xtools-file-reference/);
  assert.match(bundled, /xtools-preview-find/);
  assert.match(bundled, /xtools-project-activity/);
  const parent = await realpath(tmpdir());
  const temp = await mkdtemp(join(parent, 'xtools-runtime-'));
  t.after(async () => { if (dirname(temp) === parent && await realpath(temp) === temp) await rm(temp, { recursive: true }); });
  const apps = join(temp, 'Applications');
  await mkdir(apps);
  const image = join(apps, 'Kimi Code-x64.AppImage');
  await writeFile(image, 'fixture', { mode: 0o755 });
  assert.equal((await discoverKimi({ platform: 'linux', home: temp, locations: [] })).file, image);
  assert.equal((await discoverKimi({ platform: 'linux', home: temp, app: image })).format, 'appimage');
  assert.match(desktopEntry('/home/a/Kimi XTools/kimi-xtools'), /^Exec="\/home\/a\/Kimi XTools\/kimi-xtools"$/m);
  assert.throws(() => desktopEntry('/a\nExec=another'), /无效/);
});

test('Linux ownership lookup refuses wildcard and non-loopback listeners', () => {
  const table = (address) => 'header\n 0: ' + address + ':2382 00000000:0000 0A 0 0 0 1000 0 4536';
  assert.deepEqual(linuxDebugSockets([table('0100007F')], 9090), ['socket:[4536]']);
  assert.deepEqual(linuxDebugSockets([table('00000000')], 9090), []);
  assert.deepEqual(linuxDebugSockets([table('0100007F'), table('00000000')], 9090), []);
});
