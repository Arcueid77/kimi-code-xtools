import assert from 'node:assert/strict';
import { exportSettings, featurePreset as presetForTransfer, importSettings } from '../src/feature-config.mjs';
import { featureDefinitions } from '../src/feature-config.mjs';
import { matchesFeature } from '../src/feature-page.mjs';
import { cliSources } from '../src/cli-sources.mjs';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative, sep } from 'node:path';
import test from 'node:test';

test('portable settings carry only declared feature modes and language', () => {
  const current = presetForTransfer('standard');
  const portable = exportSettings({ ...current, token: 'private', features: { ...current.features, sshAddress: 'private' } }, 'en');
  assert.doesNotMatch(JSON.stringify(portable), /private|token|sshAddress/);
  const imported = importSettings({ ...portable, features: { 'chat.reading-width': 'on', credential: 'private' } }, current);
  assert.equal(imported.settings.features['chat.reading-width'], 'on');
  assert.equal(imported.settings.features['remote.sessions'], current.features['remote.sessions']);
  assert.equal(imported.language, 'en');
  assert.equal(importSettings({ ...portable, features: { 'chat.reading-width': 'unrecognised' } }, current), null);
});

test('feature lookup follows the words used in the sidebar, README and both languages', () => {
  const handoff = featureDefinitions.find((entry) => entry.id === 'chat.cli-import');
  for (const [id, name] of Object.entries(cliSources)) {
    for (const query of [id, name, name.replaceAll(' ', '')]) assert.ok(matchesFeature(handoff, query, ''), query);
  }
  for (const [query, id] of [['TPS', 'metrics.generation'], ['生成速度', 'metrics.generation'],
    ['Git Diff', 'chat.preview-tools'], ['本机正文搜索', 'chat.full-search'], ['导入会话', 'chat.cli-import'],
    ['Codex CLI', 'chat.cli-import'], ['Ｃｌａｕｄｅ', 'chat.cli-import'], ['待处理', 'remote.attention'],
    ['缓存骤降', 'metrics.insights'], ['chat.rewind', 'chat.rewind'], ['关闭 正文', 'chat.full-search']]) {
    const feature = featureDefinitions.find(item => item.id === id);
    assert.ok(matchesFeature(feature, query, '已关闭'), query);
    assert.equal(matchesFeature(feature, query + ' nonexistent', '已关闭'), false);
  }
});

test('the feature management table lists every supported feature once', async () => {
  const { readFile } = await import('node:fs/promises');
  const doc = await readFile(new URL('../docs/feature-management.md', import.meta.url), 'utf8');
  const ids = [...doc.matchAll(/^\| `([a-z.\-]+)` \|/gm)].map((item) => item[1]);
  assert.deepEqual(ids.sort(), featureDefinitions.map((item) => item.id).sort());
});
import { createFeatureManager, createScope } from '../src/feature-manager.mjs';
import { featurePreset, normalizeFeatures, setFeatureMode } from '../src/feature-config.mjs';
import { createPatchManager } from '../src/patch-manager.mjs';
import { createRemoteAdapter, installRemoteAdapter, nativeAccountDevices } from '../src/remote-adapter.mjs';
import { startControlHost } from '../scripts/control-host.mjs';
import { doctor } from '../scripts/desktop-doctor.mjs';
import { runDesktop, setDesktopSafe } from '../scripts/desktop.mjs';
import { readFeatures, saveFeatures, isSafeMode, setSafeMode, settingsPath, sanitizeDiagnostics } from '../scripts/feature-settings.mjs';
import { readBridgeEndpoint } from '../scripts/update-state.mjs';

const settings = (features) => ({ features });
const supported = () => ({ state: 'supported' });

test('quota reservations and orphan import default to available, respect saved modes and leave display math opt-in', () => {
  for (const profile of ['standard', 'compatible', 'full', 'custom']) {
    const preset = featurePreset(profile);
    const expected = profile === 'full' ? 'on' : 'auto';
    assert.equal(preset.features['appearance.math-center'], 'off');
    for (const id of ['chat.quota-continue', 'chat.orphan-sessions']) {
      assert.equal(preset.features[id], expected);
      delete preset.features[id];
      assert.equal(normalizeFeatures(preset).features[id], expected);
      preset.features[id] = 'off';
      assert.equal(normalizeFeatures(preset).features[id], 'off');
    }
  }
});

test('feature lifetimes follow dependencies, tolerate failures and remain idempotent', async () => {
  const trace = [];
  const memory = new EventTarget();
  const features = [
    { id: 'child', dependencies: ['parent'], probe: supported,
      start({ scope }) {
        trace.push('child');
        scope.listen(memory, 'ping', () => trace.push('ping'));
        return () => { trace.push('child-off'); };
      } },
    { id: 'parent', probe: supported, start: () => {
      trace.push('parent');
      return () => { trace.push('parent-off'); throw new Error('example'); };
    } },
    { id: 'shape', probe: () => ({ state: 'unsupported', reason: 'missing-native-store' }), start: assert.fail },
    { id: 'probe-error', probe: () => { throw new Error('example'); }, start: assert.fail },
    { id: 'start-error', probe: supported, start: () => { throw new Error('example'); } },
    { id: 'ordinary', probe: supported, start: () => { trace.push('ordinary'); } },
  ];
  const all = Object.fromEntries(features.map(({ id }) => [id, 'auto']));
  const manager = createFeatureManager(features, settings(all));
  await Promise.all([manager.reconcile(), manager.reconcile()]);
  memory.dispatchEvent(new Event('ping'));
  assert.deepEqual(trace, ['parent', 'child', 'ordinary', 'ping']);
  assert.equal(manager.describe().shape.reason, 'missing-native-store');
  assert.equal(manager.describe()['probe-error'].state, 'unsupported');
  assert.equal(manager.describe()['start-error'].state, 'failed');
  await manager.update(settings({ ...all, parent: 'off' }));
  assert.equal(manager.describe().child.state, 'dependency-disabled');
  assert.equal(manager.describe().parent.disposeError, 'dispose-failed');
  memory.dispatchEvent(new Event('ping'));
  assert.deepEqual(trace.slice(-2), ['child-off', 'parent-off']);
  await manager.update(settings(all));
  memory.dispatchEvent(new Event('ping'));
  assert.equal(trace.filter((value) => value === 'ping').length, 2);
  await manager.close();
  await manager.close();
  memory.dispatchEvent(new Event('ping'));
  assert.equal(trace.filter((value) => value === 'ping').length, 2);
});

test('feature dependency cycles are rejected, startup opt-in waits for restart, and errors fuse a single module', async () => {
  assert.throws(() => createFeatureManager([
    { id: 'a', dependencies: ['b'] }, { id: 'b', dependencies: ['a'] },
  ], settings({})), /cycle/);
  const entries = [
    { id: 'runtime', probe: supported, start() {} },
    { id: 'early', restartPolicy: 'startup', probe: supported, start() {} },
  ];
  const manager = createFeatureManager(entries, settings({ runtime: 'on', early: 'off' }));
  await manager.update(settings({ runtime: 'on', early: 'on' }));
  assert.equal(manager.describe().early.state, 'restart-required');
  manager.runtimeError('runtime');
  manager.runtimeError('runtime');
  manager.runtimeError('runtime');
  await manager.reconcile();
  assert.equal(manager.describe().runtime.reason, 'session-circuit-open');
  assert.equal(manager.describe().runtime.mode, 'on');
  await manager.reprobe();
  assert.equal(manager.describe().runtime.state, 'running');
});

test('fetch hooks run in priority order, fail open without replay and preserve external wrappers', async () => {
  const trace = [];
  const errors = [];
  const upstream = async (input) => { trace.push(input); return 'native'; };
  const window = { fetch: upstream };
  const patches = createPatchManager(window, { onError: (id) => errors.push(id) });
  const low = patches.registerFetch({ name: 'low', feature: 'low', async handle(next) {
    trace.push('low');
    return next();
  } });
  const high = patches.registerFetch({ name: 'high', feature: 'high', priority: 10, match: (url) => url === '/owned',
    async handle(next) { trace.push('high'); await next(); throw new Error('example'); } });
  assert.equal(await window.fetch('/owned'), 'native');
  assert.deepEqual(trace, ['high', 'low', '/owned']);
  assert.deepEqual(errors, ['high']);
  high();
  await window.fetch('/direct');
  assert.deepEqual(trace.slice(-2), ['low', '/direct']);
  low();
  assert.equal(window.fetch, upstream);
  const dispose = patches.registerFetch({ name: 'x', feature: 'x', handle: (next) => next() });
  const external = window.fetch = async () => 'external';
  dispose();
  assert.equal(window.fetch, external);
  assert.deepEqual(patches.conflicts(), ['fetch']);
});

test('socket and XHR handlers clean up only their owned connections and restore the upstream objects', () => {
  class Socket extends EventTarget {
    constructor(url) { super(); this.url = url; this.readyState = 1; }
    close() { this.readyState = 3; this.dispatchEvent(new Event('close')); }
    send(value) { this.sent = value; }
  }
  class Upload extends EventTarget {
    open(_method, url) { this.url = url; }
    setRequestHeader() {}
    abort() { this.aborted = true; this.dispatchEvent(new Event('loadend')); }
  }
  const original = () => Promise.resolve('native');
  const window = { fetch: original, WebSocket: Socket, XMLHttpRequest: Upload };
  const patches = createPatchManager(window);
  let messages = 0;
  const end = patches.registerSocket({
    name: 'socket', feature: 'remote.sessions', route: (url) => url.includes('scoped') ? { args: ['ws://broker'] } : null,
    observe(socket, { scope, sent }) {
      sent((data) => data + ':x');
      scope.listen(socket, 'message', () => { messages += 1; });
    },
  });
  const local = new window.WebSocket('ws://local');
  const remote = new window.WebSocket('ws://scoped');
  assert.equal(remote.url, 'ws://broker');
  local.send('ok');
  assert.equal(local.sent, 'ok:x');
  local.dispatchEvent(new Event('message'));
  const stopUploads = patches.registerXhr({ name: 'upload', feature: 'remote.attachments',
    match: (_method, url) => url === '/scoped', route: () => ({ url: '/broker' }) });
  const upload = new window.XMLHttpRequest();
  upload.open('POST', '/scoped');
  assert.equal(upload.url, '/broker');
  stopUploads();
  assert.equal(upload.aborted, true);
  assert.equal(window.XMLHttpRequest, Upload);
  assert.equal(window.fetch, original);
  end();
  local.dispatchEvent(new Event('message'));
  local.send('ok');
  assert.equal(local.sent, 'ok');
  assert.equal(messages, 1);
  assert.equal(local.readyState, 1);
  assert.equal(remote.readyState, 3);
  assert.equal(window.WebSocket, Socket);
});

async function sandbox(testContext) {
  const parent = await realpath(tmpdir());
  const root = await mkdtemp(join(parent, 'xtools-feature-test-'));
  testContext.after(async () => {
    const target = await realpath(root).catch(() => null);
    if (target && relative(parent, target).split(sep).length === 1 && target === root) {
      await rm(root, { recursive: true, force: true });
    }
  });
  return root;
}

test('settings migrate legacy terminal and use the compatible profile on corruption', async (context) => {
  const base = await sandbox(context);
  assert.equal((await readFeatures(base)).settings.features['remote.terminal'], 'off');
  const legacy = await readFeatures(base, { terminalInstalled: true });
  assert.equal(legacy.settings.features['remote.terminal'], 'auto');
  const next = setFeatureMode(legacy.settings, 'remote.sessions', 'off');
  await saveFeatures(base, setFeatureMode(next, 'remote.attention', 'off'));
  delete next.features['remote.attention'];
  assert.equal((await saveFeatures(base, next)).features['remote.attention'], 'off');
  assert.equal((await readFeatures(base)).settings.features['remote.sessions'], 'off');
  await writeFile(settingsPath(base), '{');
  const corrupted = await readFeatures(base);
  assert.equal(corrupted.origin, 'invalid');
  assert.equal(corrupted.settings.features['remote.core'], 'off');
  assert.equal(corrupted.settings.features['metrics.generation'], 'auto');
  assert.equal(nativeAccountDevices({ hosts: [{ id: 'ssh', type: 'ssh' }] }), false);
  assert.equal(nativeAccountDevices({ hosts: [{ id: 'native', kind: 'account_device' }] }), true);
});

test('the control service stays usable without starting RC, and hard safe mode stops it', async (context) => {
  const base = await sandbox(context);
  let starts = 0;
  let closes = 0;
  const startBridge = async () => { starts += 1; return { close: async () => { closes += 1; }, closeStreams() {} }; };
  const host = await startControlHost({ stateDir: base, startBridge, monitorUpdates: false, applySafety: async () => {} });
  context.after(() => host.close());
  const origin = `http://127.0.0.1:${host.endpoint.port}`;
  const headers = { origin: 'app://renderer', authorization: `Bearer ${host.endpoint.secret}`, 'content-type': 'application/json' };
  const post = (path, body = {}) => fetch(origin + path, { method: 'POST', headers, body: JSON.stringify(body) });
  assert.equal(starts, 0);
  assert.equal(await readBridgeEndpoint(base), null);
  assert.equal((await (await post('/features/remote')).json()).remoteActive, true);
  const compatible = featurePreset('compatible');
  assert.equal((await (await post('/features', compatible)).json()).remoteActive, false);
  assert.equal((await (await post('/features/remote')).json()).remoteActive, false);
  assert.equal(starts, 1);
  assert.equal(closes, 1);
  assert.equal((await (await post('/features', featurePreset())).json()).remoteActive, false);
  const reopens = await Promise.all([post('/features/remote'), post('/features/remote')]);
  for (const response of reopens) assert.equal((await response.json()).remoteActive, true);
  assert.equal(starts, 2);
  assert.equal((await post('/features/safe')).status, 200);
  await host.close();
  assert.equal(closes, 2);
  assert.equal(await isSafeMode(base), true);
  assert.equal(await startControlHost({ stateDir: base, startBridge }), null);
});

test('remote activation keeps retrying until the maintenance host accepts it', async () => {
  let allowStart = false;
  let attempts = 0;
  let stateReads = 0;
  const window = {
    location: { href: 'app://renderer/?kimi_origin=http://127.0.0.1:3000' },
    localStorage: { getItem: () => null, setItem() {} },
    async fetch(input) {
      const path = new URL(input.url ?? input).pathname;
      if (path === '/api/v1/hosts') return Response.json({ code: 0, data: { hosts: [] } });
      if (path === '/api/v1/fs:home') return Response.json({ data: { home: 'C:/Profile' } });
      if (path === '/api/v1/fs:content') return Response.json({ version: 1, port: 4000, secret: 'x'.repeat(43) });
      if (path === '/features/remote') { attempts += 1; return Response.json({ remoteActive: allowStart }); }
      if (path === '/state') { stateReads += 1; return Response.json({ account: 'account', devices: [] }); }
      throw new Error('Unexpected request');
    },
  };
  const adapter = createRemoteAdapter(window);
  const scope = createScope();
  adapter.startCore(scope, false);
  await adapter.refresh(true);
  assert.equal(adapter.describe().status, 'bridge-unavailable');
  assert.equal(stateReads, 0);

  allowStart = true;
  await adapter.refresh(true);
  await adapter.refresh(true);
  assert.equal(adapter.describe().status, 'ready');
  assert.equal(attempts, 2);
  assert.equal(stateReads, 2);
  await scope.dispose();
});

test('hard safe CLI lifecycle restores the native entry independently of the UI and doctor detects missing assets', async (context) => {
  const root = await sandbox(context);
  const app = join(root, 'dist');
  const base = join(root, 'remote');
  await mkdir(app);
  const input = '<title>Kimi Code</title><script type="module" src="/assets/main-fixture.js"></script>';
  const index = join(app, 'index.html');
  await writeFile(index, input);
  const installed = runDesktop('install', app);
  await writeFile(join(app, 'kimi-code-xtools', installed.revision, 'xtools.mjs'), 'modified');
  assert.ok((await doctor(app, { base })).assets.mismatched.includes('xtools.mjs'));
  // Restore the content-addressed asset before the recovery install.
  await writeFile(join(app, 'kimi-code-xtools', installed.revision, 'xtools.mjs'), await readFile(new URL('../src/xtools.mjs', import.meta.url)));
  const startup = undefined;
  await setSafeMode(base, true);
  await setDesktopSafe(app, true, { base, startup: { unregister() {} } });
  await setDesktopSafe(app, true, { base, startup: { unregister() {} } });
  assert.equal(await readFile(index, 'utf8'), input);
  assert.equal((await doctor(app, { base })).safe, true);
  await setDesktopSafe(app, false, { base, startup });
  assert.equal(runDesktop('status', app).installed, true);
  assert.equal((await doctor(app, { base })).safe, false);
  const clean = sanitizeDiagnostics({ revision: 'token-value', features: { 'remote.core': { state: 'failed', reason: 'Bearer leaked' } } });
  assert.equal(clean.revision, undefined);
  assert.equal(clean.features['remote.core'].reason, undefined);
});

test('disposing remote sessions restores native fetch and retains selected device preferences', async () => {
  const values = new Map([['kimi-code-xtools.remote-selection.account', '["device"]']]);
  const native = async (url) => {
    const path = new URL(url.url ?? url).pathname;
    if (path === '/api/v1/fs:home') return Response.json({ data: { home: 'C:/Profile' } });
    if (path === '/api/v1/fs:content') return Response.json({ version: 1, port: 4000, secret: 'A'.repeat(43) });
    if (path === '/state') return Response.json({ account: 'account', devices: [{ id: 'device', online: true }] });
    return Response.json({ code: 0, data: { items: [] } });
  };
  const window = {
    fetch: native, location: { href: 'app://renderer/?kimi_origin=http://127.0.0.1:3000' },
    localStorage: { getItem: (key) => values.get(key), setItem: (key, value) => values.set(key, value) },
  };
  const remote = installRemoteAdapter(window);
  await remote.refresh();
  assert.deepEqual(remote.describe().selection, ['device']);
  await remote.dispose();
  assert.equal(window.fetch, native);
  assert.equal(values.get('kimi-code-xtools.remote-selection.account'), '["device"]');
});

test('a native account host prevents RC aggregation and retains the official hosts response', async () => {
  const available = [{ id: 'official-account-device', kind: 'account_device' }];
  const requests = [];
  const caps = [];
  const window = {
    location: { href: 'app://renderer/?kimi_origin=http://127.0.0.1:3000' },
    localStorage: { getItem: () => null, setItem() {} },
    async fetch(input) {
      const url = new URL(input.url ?? input);
      requests.push(url.pathname);
      return Response.json({ code: 0, data: url.pathname === '/api/v1/hosts' ? { hosts: available } : { items: [] } });
    },
  };
  const adapter = installRemoteAdapter(window, { onCapability: (state) => caps.push(state) });
  assert.deepEqual((await (await window.fetch('http://127.0.0.1:3000/api/v1/hosts')).json()).data.hosts, available);
  await window.fetch('http://127.0.0.1:3000/api/v1/devices');
  await window.fetch('http://127.0.0.1:3000/api/v1/sessions?hosts=include');
  await adapter.refresh(true);
  assert.deepEqual(caps, ['superseded']);
  assert.deepEqual(requests, ['/api/v1/hosts', '/api/v1/devices', '/api/v1/sessions']);
  await adapter.dispose();
});
