import assert from 'node:assert/strict';
import test from 'node:test';
import { desktopPolicy, desktopSupport, validDesktopPolicy } from '../src/compatibility.mjs';
import { workspaceActionProbe, workspaceLoader } from '../src/workspace.mjs';
import { checkDesktopSupport } from '../scripts/desktop.mjs';
import { inspectInstaller, parseFeed, verifyContract, verifyRoutes } from '../scripts/compatibility-check.mjs';
import { nativeStoreAccessor } from '../scripts/compatibility-browser.mjs';
import { kapController } from '../scripts/desktop-contract.mjs';
import { sanitizeDiagnostics } from '../scripts/feature-settings.mjs';
import { promptRoute } from '../scripts/remote-bridge.mjs';
import { patchTerminalEntry } from '../scripts/terminal-entry.mjs';
import { readFile } from 'node:fs/promises';

test('the bundled installer and runtime require the exact approved Desktop version and renderer digest', () => {
  for (const { version, hash } of [...desktopPolicy.tested, ...desktopPolicy.canary]) {
    const build = { desktopVersion: version, bundleHash: hash };
    assert.equal(desktopSupport(build), 'matched');
    checkDesktopSupport(build, true);
    assert.equal(desktopSupport({ ...build, desktopVersion: '9.0.0' }), 'unverified');
    assert.throws(() => checkDesktopSupport({ ...build, bundleHash: 'f'.repeat(64) }, true), /Unverified/);
    assert.equal(desktopSupport(build, { schema: 1, tested: [], blocked: [version] }), 'incompatible');
    assert.equal(validDesktopPolicy({ ...desktopPolicy, blocked: [version] }), false);
  }
  assert.throws(() => checkDesktopSupport({}, true));
  checkDesktopSupport({}, false);
  assert.equal(validDesktopPolicy({ ...desktopPolicy, schema: 2 }), false);
});

test('1.8 stable patches share capabilities but require separate renderer approval', () => {
  const current = { desktopVersion: '1.8.1', bundleHash: 'efd3f011a8c7f952741e1c5b81b527a5dd7b1032e2d69ec70f817e321429e2c2' };
  const previous = desktopPolicy.tested.find(row => row.version === '1.8.0');
  assert.equal(desktopSupport(current), 'matched');
  for (const other of [
    { ...current, desktopVersion: previous.version },
    { ...current, bundleHash: previous.hash },
    { ...current, desktopVersion: '1.8.2' },
  ]) {
    assert.equal(desktopSupport(other), 'unverified');
    assert.throws(() => checkDesktopSupport(other, true), /Unverified/);
  }
});

test('Canary approval pins the timestamp, build and digest without accepting a similarly named Stable', () => {
  const { version, hash } = desktopPolicy.canary.find(r => r.version === '1.9.0-canary.20261228085019-2019fa3');
  const build = { desktopVersion: version, bundleHash: hash };
  assert.equal(desktopSupport(build), 'matched');
  assert.equal(sanitizeDiagnostics(build).desktopVersion, version);
  assert.equal(sanitizeDiagnostics({ desktopVersion: version + '/private' }).desktopVersion, undefined);
  assert.equal(desktopSupport(build, { ...desktopPolicy, canary: undefined }), 'unverified');
  assert.equal(validDesktopPolicy({ ...desktopPolicy, canary: [{ version: '1.9.0', hash }] }), false);
  assert.equal(validDesktopPolicy({ ...desktopPolicy, canary: [{ version, hash: 'bad' }] }), false);
  for (const desktopVersion of ['1.9.0', '1.9.0.0', version.replace('2019fa3', '2019fa4'), version.replace('2026', '2027')]) {
    assert.throws(() => checkDesktopSupport({ ...build, desktopVersion }, true), /Unverified/);
  }
});

test('KAP probes follow the actual engine imports and fail closed on missing or ambiguous routes', () => {
  const route = 'method:\x60PUT\x60,path:\x60/sessions/{session_id}/prompts/{prompt_id}\x60';
  const files = { 'src-unrelated.cjs': route, 'src-kap.cjs': route };
  const read = name => files[name];
  assert.equal(kapController(read, 'legacy'), 'legacy');
  files['engine.cjs'] = 'require("./engine-host-new.cjs")';
  files['engine-host-new.cjs'] = 'require("./src-other.cjs")';
  assert.throws(() => kapController(read, route), /engine routes/);
  files['engine-host-new.cjs'] += ';require("./src-kap.cjs")';
  assert.equal(kapController(read, 'legacy'), route);
  files['engine-host-new.cjs'] += ';require("./src-unrelated.cjs")';
  assert.throws(() => kapController(read, 'legacy'), /engine routes/);
});

test('the browser probe matches literal dollar signs in minified Pinia symbols without accepting a different store', () => {
  const declaration = 'const $se=_n("kimi.models",()=>{});function other(){return se(In)}';
  const source = declaration + 'function an(){return $se(In)}';
  assert.deepEqual(nativeStoreAccessor(source, 'models').slice(1), ['an', 'In']);
  assert.throws(() => nativeStoreAccessor(declaration, 'models'), /kimi\.models/);
  assert.throws(() => nativeStoreAccessor(source, 'prompt'), /kimi\.prompt/);
});

test('native terminal accepts legacy, computed and extended factories, rejects ambiguous matches', () => {
  for (const [resolver, tail] of [['const t=ws.visibleWorkspace?.hostId;', ''],
    ['const{visibleWorkspace:e}=zs(),t=e.value?.hostId;', ''],
    ['const{visibleWorkspace:e}=zs(),t=e.value?.hostId;', ',after']]) {
    const input = resolver + 'return factory(typeof window>"u"?void 0:window.kimiDesktop,resolveSsh' + tail + ');const ui={__name:"ViewToggles"}';
    const output = patchTerminalEntry(input);
    assert.match(output, /kimi-code-xtools.native-terminal/);
    assert.ok(output.includes('resolveSsh])' + tail + ');'));
    assert.equal(patchTerminalEntry(input + input), null);
    assert.equal(patchTerminalEntry(input.replace('ViewToggles', 'Unrelated')), null);
    assert.equal(patchTerminalEntry(output), null);
  }
});

test('verified native folder drops and turn undo require the actual Desktop capabilities', async () => {
  const context = { origin: 'http://localhost', desktop: { getPathForFile() {} },
    workspaces: { takeAddWorkspaceCancelled() {} }, sessions: { sessions: [], setActiveSessionId() {} },
    api: { addWorkspace() {}, getSession() {}, undoSession() {} } };
  const rows = JSON.parse(await readFile(new URL('../scripts/desktop-builds.json', import.meta.url)));
  const actions = ['chat.folder-drop', 'chat.rewind'];
  for (const row of rows) {
    const build = { desktopVersion: row.version, bundleHash: row.hash };
    for (const action of actions) {
      const state = workspaceActionProbe(action, build, context).state;
      assert.equal(state, desktopSupport(build) === 'matched' ? 'superseded' : 'unsupported');
      for (const unknown of [{ ...build, bundleHash: '1'.repeat(64) }, { ...build, desktopVersion: '1.7.9' }]) {
        assert.equal(workspaceActionProbe(action, unknown, context).state, 'unsupported');
      }
    }
    for (const capability of ['folderDrop', 'undo', 'cancel', 'sessionUi', 'transport', 'metrics', 'preview', 'terminal', 'tray']) {
      assert.throws(() => verifyContract({ ...row, [capability]: false }), /missing/);
    }
  }
  const build = { desktopVersion: '1.8.0', bundleHash: 'ca70dda63a214ad4b32a86f64fb22d60908c26429307547d8169d31930b47591' };
  assert.equal(desktopSupport(build), 'matched');
  for (const canary of rows.filter(row => row.version.startsWith('1.8.0-canary.'))) {
    assert.equal(desktopSupport({ ...build, bundleHash: canary.hash }), 'unverified');
    assert.equal(desktopSupport({ ...build, desktopVersion: canary.version }), 'unverified');
  }
  for (const missing of [{ desktop: {} }, { workspaces: {} }, { api: {} }]) {
    assert.equal(workspaceActionProbe(actions[0], build, { ...context, ...missing }).state, 'unsupported');
  }
  for (const missing of [{ origin: null }, { sessions: {} }, { api: {} }, { api: { undoSession() {} } }]) {
    assert.equal(workspaceActionProbe(actions[1], build, { ...context, ...missing }).state, 'unsupported');
  }
  const legacy = { desktopVersion: '1.6.0', bundleHash: 'ec10c7dc9e9383a92b270c6de7621cd07a0cf8728c8f52419d6dcf8a79980e7a' };
  assert.equal(workspaceActionProbe(actions[1], legacy, context).state, 'supported');
  assert.equal(desktopSupport(legacy), 'unverified');
});

test('project refresh uses the native checkpoint, ignores stale results and preserves the older store', async () => {
  const writes = [];
  const store = { removalCheckpoint: () => 23, applyWorkspaceList: (...args) => writes.push(args) };
  const items = [{ id: 'a', hostId: 'device' }];
  const load = workspaceLoader(store, { deviceApi: { listWorkspaces: async () => items } });
  await load(() => false);
  assert.deepEqual(writes, []);
  await load(() => true);
  assert.deepEqual(writes, [[items, 23]]);
  assert.equal(workspaceLoader(store, {}), undefined);
  await assert.rejects(workspaceLoader(store, { deviceApi: { listWorkspaces: async () => ({}) } })(() => true));
  const legacy = { loadWorkspaces() { assert.equal(this, legacy); return 'loaded'; } };
  assert.equal(workspaceLoader(legacy)(), 'loaded');
});

test('source and destination combinations keep IDs and delivery semantics, without speculative conversion', async () => {
  const rows = JSON.parse(await readFile(new URL('../scripts/desktop-builds.json', import.meta.url), 'utf8'));
  rows.forEach(verifyContract);
  verifyRoutes(rows);
  const path = '/sessions/session-1/prompts/prompt-abc';
  const body = { content: [], delivery: 'future' };
  for (const invalid of [body, { ...body, delivery: 'queue', prompt_id: 'other' }, null]) {
    assert.throws(() => promptRoute('1.7.0', 'PUT', path, JSON.stringify(invalid)), /prompt-delivery-unsupported/);
  }
  for (const version of ['unknown', undefined, '1.7.0-dev', 'other/1.7.0']) {
    assert.deepEqual(promptRoute(version, 'PUT', path, body), { method: 'PUT', pathname: path, body });
  }
});

test('official feeds reject traversal, untrusted locations, malformed digests and wrong release channels', async () => {
  const feed = 'version: 1.7.1\nfiles:\n  - url: binaries/1.7.1/KimiCode-1.7.1-win-x64.exe\n    sha512: ' +
    'A'.repeat(86) + '==\n    size: 10\n';
  const { files } = parseFeed('latest', feed);
  assert.equal(files[0].arch, 'x64');
  for (const path of ['../', 'https://unrelated.test/', 'binaries/1.7.1/../']) {
    assert.throws(() => parseFeed('latest', feed.replace('binaries/1.7.1/', path)));
  }
  assert.throws(() => parseFeed('canary', feed));
  assert.throws(() => parseFeed('latest', feed.replace('==', '')));
  await assert.rejects(inspectInstaller(Buffer.alloc(10), files[0]), /integrity mismatch/);
});
