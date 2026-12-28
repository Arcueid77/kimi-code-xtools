import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, mkdir, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { selectDesktopInstances } from '../scripts/remote-auth.mjs';
import { isCanaryProfile } from '../scripts/update-state.mjs';
import { featureStorageKey } from '../src/feature-config.mjs';
import { WebSocketServer } from 'ws';
import { buildRuntime } from '../scripts/build-runtime.mjs';
import { launcherVersion } from '../scripts/package-runtime.mjs';
import { connectCdp, createRuntimeAttachment, isRendererTarget, localDebuggerAddress } from '../scripts/runtime-cdp.mjs';
import { desktopEntry, launchRuntime } from '../scripts/runtime-launcher.mjs';
import { discoverKimi, linuxDebugSockets, verifyPortableEntry, windowsListenerIdentity } from '../scripts/runtime-platform.mjs';
import { setWindowsShortcut } from '../scripts/runtime-shortcuts.mjs';
import { startControlHost } from '../scripts/control-host.mjs';
import { setSafeMode, isSafeMode } from '../scripts/feature-settings.mjs';
import { createLocalClient, readSafetyMarker } from '../src/local-control.mjs';
import { installRuntime } from '../src/runtime-bootstrap.mjs';

test('launcher packaging accepts Stable, Beta and Canary project versions and formats macOS bundle metadata', () => {
  assert.deepEqual(launcherVersion('1.3.2'), { short: '1.3.2', build: '1.3.2' });
  assert.deepEqual(launcherVersion('1.4.0-beta.2'), { short: '1.4.0', build: '1.4.0b2' });
  assert.deepEqual(launcherVersion('1.4.0-canary.2'), { short: '1.4.0', build: '1.4.0d2' });
  assert.equal(launcherVersion('1.4.0-beta.255').build, '1.4.0b255');
  assert.equal(launcherVersion('1.4.0-beta.256').build, '1.4.0');
  for (const tag of [undefined, 'v1.4.0', '1.4', '1.4.0-rc.1', '1.4.0-beta', '1.4.0-beta.2x']) {
    assert.throws(() => launcherVersion(tag), /Invalid project version/);
  }
});

async function fixture(t) {
  const parent = await realpath(tmpdir());
  const temp = await mkdtemp(join(parent, 'xtools-runtime-'));
  t.after(async () => { if (dirname(temp) === parent && await realpath(temp) === temp) await rm(temp, { recursive: true }); });
  return temp;
}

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
  const temp = await fixture(t);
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

test('Windows discovery uses current-user and machine installations and allows a custom executable with official resources', async (t) => {
  const temp = await fixture(t);
  const env = { LOCALAPPDATA: join(temp, 'Local'), ProgramW6432: join(temp, '64'), ProgramFiles: join(temp, 'Files') };
  async function create(directory, name = 'Kimi Code.exe') {
    const file = join(directory, name);
    const assets = join(directory, 'resources', 'desktop-dist');
    await mkdir(assets, { recursive: true });
    await writeFile(file, 'fixture', { mode: 0o755 });
    await writeFile(join(assets, 'index.html'), '<title>Kimi Code</title><script type="module" src="/assets/main-Test.js"></script>');
    return file;
  }
  const generic = await create(join(env.ProgramFiles, 'Kimi Code'));
  const machine = await create(join(env.ProgramW6432, 'Kimi Code'));
  const personal = await create(join(env.LOCALAPPDATA, 'Programs', 'Kimi Code'));
  const preview = await create(join(env.ProgramFiles, 'Kimi Code Preview'), 'Kimi Code Preview.exe');
  const custom = await create(join(temp, 'custom place'), 'Desktop.exe');
  for (const [available, file] of [[env, personal], [{ ...env, LOCALAPPDATA: '' }, machine], [{ ProgramFiles: env.ProgramFiles }, generic]]) {
    assert.equal((await discoverKimi({ platform: 'win32', env: available })).file, file);
  }
  assert.equal((await discoverKimi({ platform: 'win32', app: dirname(preview) })).file, preview);
  assert.equal((await discoverKimi({ platform: 'win32', app: custom })).file, custom);
  assert.equal((await discoverKimi({ platform: 'win32', env: { ProgramFiles: dirname(dirname(preview)) },
    app: preview })).format, 'windows');
  const only = { platform: 'win32', env, canaryOnly: true };
  await assert.rejects(discoverKimi(only), /Canary/);
  const canary = await create(join(env.ProgramFiles, 'Kimi Code Canary'), 'Kimi Code Canary.exe');
  assert.equal((await discoverKimi(only)).file, canary);
  const regular = { platform: 'win32', env, target: 'stable' };
  assert.equal((await discoverKimi(regular)).file, personal);
  await assert.rejects(discoverKimi({ ...regular, app: canary }));
  await assert.rejects(discoverKimi({ ...regular, target: 'canary', app: personal }));
  assert.equal((await discoverKimi({ platform: 'win32', env })).file, personal);
  await assert.rejects(discoverKimi({ ...only, app: machine }), /Canary/);
  assert.equal((await discoverKimi({ ...only, app: dirname(canary) })).file, canary);
});

test('Windows portable launch rejects installed or partial entry patches before starting a helper or process', async (t) => {
  const temp = await fixture(t);
  const exe = join(temp, 'Kimi Code.exe');
  const renderer = join(temp, 'resources', 'desktop-dist');
  await mkdir(renderer, { recursive: true });
  await writeFile(exe, 'fixture', { mode: 0o755 });
  const index = join(renderer, 'index.html');
  const native = '<title>Kimi Code</title><script type="module" src="/assets/main-Fixture.js"></script>';
  await writeFile(index, native);
  await verifyPortableEntry({ file: exe });
  for (const marker of ['<!-- kimi-code-xtools:start -->', '<script id="xtools-bootstrap"></script>',
    '<script src="/assets/kimi-code-xtools-terminal-demo.js"></script>']) {
    await writeFile(index, native + marker);
    const app = await discoverKimi({ platform: 'win32', app: exe });
    await assert.rejects(launchRuntime({ app, platform: 'win32', base: join(temp, 'never-created'),
      bundlePath: join(temp, 'missing'), launch: assert.fail }), /Uninstall\.cmd/);
  }
  const nativeRuntime = { revision: 'installer', phase: 'running' };
  const page = { location: new URL('app://renderer/index.html'), document: { querySelector: () => ({}) } };
  page.top = page;
  page[Symbol.for('kimi-code-xtools.runtime')] = nativeRuntime;
  assert.equal(await installRuntime(page, { runtime: true, portable: true }), false);
  assert.equal(page[Symbol.for('kimi-code-xtools.runtime')], nativeRuntime);
});

test('Windows port ownership binds the listener to the selected app, parent, and original process creation time', () => {
  const expected = { pid: 102, launcher: 56, file: 'C:/App/Kimi Code.exe', started: '639326188234567891', port: 51729, address: '127.0.0.1' };
  const valid = { pid: 102, parent: 56, file: 'c:\\app\\KIMI CODE.EXE', started: expected.started, version: '1.6.1',
    listeners: [{ pid: 102, address: '127.0.0.1', port: 51729 }] };
  assert.deepEqual(windowsListenerIdentity(valid, expected), { started: expected.started, version: '1.6.1' });
  for (const row of [
    { ...valid, parent: 88 }, { ...valid, started: '639326188234567892' }, { ...valid, file: 'C:/Other/Kimi Code.exe' },
    { ...valid, listeners: [{ ...valid.listeners[0], pid: 103 }] },
    { ...valid, listeners: [{ ...valid.listeners[0], port: 51730 }] },
    { ...valid, listeners: [{ ...valid.listeners[0], address: '::1' }] },
    { ...valid, listeners: [...valid.listeners, { ...valid.listeners[0], address: '0.0.0.0' }] },
    { ...valid, listeners: [...valid.listeners, { ...valid.listeners[0], address: '::' }] },
  ]) assert.equal(windowsListenerIdentity(row, expected), null);
});

test('Windows portable shortcuts use current-user folders and pass the executable and arguments without shell interpolation', async (t) => {
  const temp = await fixture(t);
  const wrapper = join(temp, 'Launch.cmd');
  const target = join(temp, 'runtime', 'bin', 'node.exe');
  await mkdir(dirname(target), { recursive: true });
  await Promise.all([writeFile(wrapper, ''), writeFile(target, '')]);
  const app = join(temp, 'custom & portable', 'Kimi Code.exe');
  const calls = [];
  const shell = async (script, options) => { calls.push({ script, env: options.env }); return { stdout: 'shortcut location' }; };
  await setWindowsShortcut({ wrapper, app, install: true, shell });
  await setWindowsShortcut({ install: false, startMenu: true, shell });
  assert.equal(calls[0].env.XTOOLS_SHORTCUT_FOLDER, 'DesktopDirectory');
  assert.equal(calls[0].env.XTOOLS_SHORTCUT_TARGET, target);
  assert.ok(calls[0].env.XTOOLS_SHORTCUT_ARGS.endsWith('"--app" "' + app + '"'));
  assert.ok(!calls[0].script.includes(app));
  assert.equal(calls[1].env.XTOOLS_SHORTCUT_FOLDER, 'Programs');
  assert.equal(calls[1].env.XTOOLS_SHORTCUT_INSTALL, '0');
});

test('Canary selects only its own KAP process and never falls back to another open window', async () => {
  const records = [1, 2, 3].map(pid => ({ pid, host_version: '2.11.1' }));
  const image = async ({ pid }) => {
    if (pid === 3) throw new Error('exited');
    return pid === 1 ? 'Kimi Code' : 'Kimi Code Canary';
  };
  assert.deepEqual(await selectDesktopInstances(records, true, image), [records[1]]);
  assert.deepEqual(await selectDesktopInstances(records.slice().reverse(), false, image), [records[0]]);
  assert.deepEqual(await selectDesktopInstances([records[0]], true, image), []);
});

test('installed and portable Stable and Canary windows resolve distinct helpers and safety markers', async t => {
  const root = await fixture(t);
  const window = { location: { href: 'app://renderer/?kimi_origin=http://127.0.0.1:8123' }, localStorage: { getItem: () => null } };
  const profiles = new Set();
  for (const canary of [false, true]) for (const portable of [false, true]) {
    const requests = [];
    const fetcher = async raw => {
      const url = new URL(raw);
      if (url.pathname.endsWith('/fs:home')) return Response.json({ data: { home: root } });
      requests.push(url.searchParams.get('path'));
      return new Response(null, { status: 404 });
    };
    const path = root + '/.kimi-code-xtools' + (canary ? '/canary' : '') + (portable ? '/portable' : '');
    profiles.add(featureStorageKey(portable, canary));
    assert.equal(isCanaryProfile(join(path, 'remote')), canary);
    await assert.rejects(createLocalClient(window, fetcher, 'control.json', portable, canary).request('/features'));
    assert.equal(await readSafetyMarker(window, fetcher, portable, canary), false);
    assert.deepEqual(requests, [path + '/remote/control.json', path + '/disabled']);
  }
  assert.equal(profiles.size, 4);
});

test('portable control and safe mode use a separate user directory and do not offer installer updates', async (t) => {
  const temp = await fixture(t);
  const installed = join(temp, '.kimi-code-xtools', 'remote');
  const portable = join(temp, '.kimi-code-xtools', 'portable', 'remote');
  const host = await startControlHost({ stateDir: portable, monitorUpdates: false, installerUpdates: false, updateWorker: assert.fail });
  t.after(() => host.close());
  const requests = [];
  const fetcher = async (raw, input) => {
    const url = new URL(raw);
    if (url.port === '8123') {
      if (url.pathname.endsWith('/fs:home')) return Response.json({ data: { home: temp } });
      requests.push(url.searchParams.get('path'));
      if (url.searchParams.get('path').endsWith('/control.json')) return Response.json(host.endpoint);
      return new Response('', { status: (await isSafeMode(portable)) ? 200 : 404 });
    }
    return fetch(raw, { ...input, headers: { ...input.headers, origin: 'app://renderer' } });
  };
  const window = { location: { href: 'app://renderer/?kimi_origin=http://127.0.0.1:8123' }, localStorage: { getItem: () => null } };
  const client = createLocalClient(window, fetcher, 'control.json', true);
  assert.equal((await client.request('/features')).status, 200);
  assert.equal((await client.request('/updates/install', { method: 'POST' })).status, 409);
  assert.equal(await readSafetyMarker(window, fetcher, true), false);
  await setSafeMode(portable, true);
  assert.equal(await readSafetyMarker(window, fetcher, true), true);
  assert.equal(await isSafeMode(installed), false);
  assert.equal(requests[0], temp + '/.kimi-code-xtools/portable/remote/control.json');
  assert.equal(requests[1], temp + '/.kimi-code-xtools/portable/disabled');
});
