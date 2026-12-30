import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, realpath, rm, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { startControlHost } from '../scripts/control-host.mjs';
import { diagnosticsPath, setSafeMode } from '../scripts/feature-settings.mjs';
import { checkForRelease, recoverDesktop, recoveryDue, recoveryInterval, releaseStatus } from '../scripts/release-updater.mjs';
import { cacheSource, offlineCachePath, probeRepair } from '../scripts/repair-state.mjs';
import { showRepairNotice } from '../scripts/repair-notice.mjs';
import { readJson, updateDirectory, writeJson } from '../scripts/update-state.mjs';
import { watchReleaseReload } from '../src/desktop-update.mjs';

async function fixture(t, channel = 'beta') {
  const root = await mkdtemp(join(await realpath(tmpdir()), 'xtools-upgrade-'));
  const canary = channel === 'canary';
  const base = join(root, canary ? 'canary' : 'stable', 'remote');
  const updates = updateDirectory(base);
  const app = join(root, 'Kimi Code', 'resources', 'desktop-dist');
  const index = join(app, 'index.html');
  const html = '<title>Kimi Code</title><script type="module" src="/assets/main-New.js"></script>';
  const cache = { app, id: '1'.repeat(16), revision: '2'.repeat(16), bridgeBuild: '3'.repeat(16), assets: [] };
  const source = cacheSource(base, cache.id);
  const config = { enabled: true, autoInstall: true, app, channel,
    repository: 'fixture/xtools', remote: 'https://github.com/fixture/xtools.git' };
  const settings = join(updates, 'config.json');
  const state = join(updates, 'repair.json');
  const desktop = { desktopVersion: canary ? '1.99.0-canary.20261230120001-123abcd' : '1.99.0', bundleHash: 'a'.repeat(64) };
  const row = { version: desktop.desktopVersion, hash: desktop.bundleHash };
  const release = { id: '444', tag: 'v2.0.0' + (channel === 'stable' ? '' : '-' + channel + '.1'), commit: 'b'.repeat(40),
    compatibility: { schema: 1, tested: canary ? [] : [row], canary: canary ? [row] : [], blocked: [] } };
  const calls = [], notices = [];
  let host;
  t.after(async () => {
    await host?.close();
    if (await realpath(root) === root) await rm(root, { recursive: true, maxRetries: 5 });
  });
  await mkdir(join(app, 'assets'), { recursive: true });
  await mkdir(source, { recursive: true });
  await writeFile(index, html);
  await writeFile(join(app, 'assets', 'main-New.js'), 'new');
  await writeJson(offlineCachePath(base), cache);
  await writeJson(join(source, 'package.json'), { name: 'kimi-code-xtools', version: '1.0.0', xtoolsReleaseProtocol: 1 });
  await writeJson(settings, config);
  const probe = await probeRepair(base);
  assert.equal(probe.phase, 'needs-repair');
  const online = {
    identify: async () => ({ ...desktop }),
    lookup: async cfg => { calls.push(cfg.channel); return release; },
    checkout: async (_root, _cfg, item) => { calls.push('download'); return { commit: item.commit }; },
    install: async (_base, _cfg, item, candidate, { recovery, manual }) => {
      calls.push(manual ? 'confirmed' : 'auto');
      assert.equal(candidate.commit, item.commit);
      assert.equal(recovery.cacheId, cache.id);
      assert.equal(recovery.stamp, probe.stamp);
      assert.equal(recovery.bundleHash, desktop.bundleHash);
      const next = { ...cache, id: '4'.repeat(16), revision: '5'.repeat(16), bridgeBuild: '6'.repeat(16), releaseId: item.id };
      await writeFile(index, html + '<script src="/kimi-code-xtools/' + next.revision + '/xtools.mjs"></script>' +
        '<meta name="kimi-code-xtools-bridge-build" content="' + next.bridgeBuild + '">' +
        '<meta name="kimi-code-xtools-release" content="' + item.id + '">' +
        '<meta name="kimi-code-xtools-repair" content="' + recovery.id + '">');
      await writeJson(offlineCachePath(base), next);
      await writeJson(state, { phase: 'pending-refresh', cacheId: next.id, id: recovery.id });
      host = await startControlHost({ stateDir: base, build: next.bridgeBuild, monitorUpdates: false });
      return { ...next, directory: app, repairId: recovery.id };
    },
  };
  const run = (options = {}) => recoverDesktop(base, probe.stamp, {
    offline: { identify: online.identify, install: assert.fail }, online,
    notify: async (_base, kind) => { notices.push(kind); return false; }, settle: async () => {}, ...options,
  });
  return { base, settings, state, config, cache, calls, notices, release, online, probe, run, index, html, source };
}

for (const channel of ['stable', 'beta', 'canary']) {
  test('missing renderer entry recovers on ' + channel + ' with a verified host and an idle reload acknowledgment', async t => {
    const { run, base, calls, notices, release } = await fixture(t, channel);
    const result = await run();
    assert.equal(result.phase, 'installed', result.reason);
    assert.equal((await probeRepair(base)).phase, 'healthy');
    const status = await releaseStatus(base, result.installed.bridgeBuild);
    assert.equal(status.readyRelease, release.id);
    assert.equal(status.repair.phase, 'pending-refresh');
    assert.ok(status.readyRepair);
    assert.equal((await releaseStatus(base, '9'.repeat(16), status.readyRepair)).readyRepair, undefined);
    let tick, idle = false, reloads = 0;
    const window = {
      document: { querySelector: () => null }, location: { href: 'app://renderer/', reload() { reloads++; } },
      setInterval(fn) { tick = fn; }, clearInterval() {}, addEventListener() {}, removeEventListener() {},
    };
    const dispose = watchReleaseReload(window, async () => status, { canReload: () => idle });
    await tick();
    assert.equal(reloads, 0);
    idle = true;
    await tick();
    await tick();
    dispose();
    assert.equal(reloads, 1);
    assert.equal((await releaseStatus(base, result.installed.bridgeBuild, status.readyRepair)).repair.phase, 'refreshed');
    assert.equal((await run()).phase, 'healthy');
    assert.deepEqual(calls, [channel, 'download', 'auto']);
    assert.deepEqual(notices, ['pending']);
  });
}

test('a new desktop checks immediately, then waits 30 minutes for exact approval without installing on manual consent', async t => {
  const { run, base, state, calls, notices, release, probe, online } = await fixture(t);
  release.compatibility.tested[0].hash = 'f'.repeat(64);
  assert.equal((await run()).phase, 'unverified');
  assert.equal((await run()).phase, 'skipped');
  const prior = await readJson(state);
  assert.equal(recoveryDue(probe, prior, prior.attemptedAt + 30 * 60_000 - 1), false);
  assert.equal(recoveryDue(probe, prior, prior.attemptedAt + recoveryInterval), true);
  assert.equal(recoveryDue({ ...probe, stamp: 'different' }, prior), true);
  assert.equal((await checkForRelease(base, { ...online, mode: 'install', approvedTag: release.tag })).phase, 'unverified');
  assert.deepEqual(calls, ['beta', 'beta']);
  assert.deepEqual(notices, ['waiting']);
  release.compatibility.blocked = ['1.99.0'];
  release.compatibility.tested = [];
  assert.equal((await run({ manual: true })).phase, 'incompatible');
});

test('preserves scheduled check and install choices, a manual repair requires a positive confirmation', async t => {
  const { run, settings, config, calls, notices } = await fixture(t);
  await writeJson(settings, { ...config, enabled: false });
  assert.equal((await run()).phase, 'manual');
  assert.deepEqual(calls, []);
  assert.equal((await run({ manual: true })).phase, 'declined');
  assert.deepEqual(calls, ['beta']);
  assert.deepEqual(notices, ['manual', 'confirm']);
  const result = await run({ manual: true, notify: async (_base, kind) => kind === 'confirm' });
  assert.equal(result.phase, 'installed', result.reason);
  assert.deepEqual(calls, ['beta', 'beta', 'beta', 'download', 'confirmed']);
  assert.equal((await readJson(settings)).enabled, false);
});

test('a previously unapproved desktop recovers when a matching release arrives at the next interval', async t => {
  const { run, state, calls, notices, release } = await fixture(t);
  const approved = release.compatibility;
  release.compatibility = { schema: 1, tested: [], blocked: [] };
  assert.equal((await run()).phase, 'unverified');
  release.compatibility = approved;
  release.tag = 'v2.0.0-beta.2';
  release.id = '445';
  assert.equal((await run()).phase, 'skipped');
  await writeJson(state, { ...await readJson(state), attemptedAt: Date.now() - recoveryInterval });
  assert.equal((await run()).phase, 'installed');
  assert.deepEqual(calls, ['beta', 'beta', 'download', 'auto']);
  assert.deepEqual(notices, ['waiting', 'pending']);
});

test('repair confirmation is bound to the package, even for an unchanged tag', async t => {
  const { run, calls, release } = await fixture(t);
  release.asset = { sha256: '1'.repeat(64) };
  const result = await run({ manual: true, notify: async (_base, kind, options) => {
    if (kind === 'confirm') {
      assert.equal(options.tag, release.tag);
      release.asset.sha256 = '2'.repeat(64);
    }
    return true;
  } });
  assert.equal(result.phase, 'config-changed');
  assert.deepEqual(calls, ['beta', 'beta']);
});

test('a failed helper handoff cannot report success with a stale repair record', async t => {
  const { run, online, state, notices } = await fixture(t);
  const original = online.install;
  online.install = async (...args) => {
    const receipt = await original(...args);
    await unlink(state);
    return receipt;
  };
  assert.equal((await run()).phase, 'failed');
  assert.deepEqual(notices, ['failed']);
});

test('discovery alone gives a repair notification, a changed tag invalidates confirmation', async t => {
  const { run, settings, config, calls, notices, release } = await fixture(t);
  await writeJson(settings, { ...config, autoInstall: false });
  assert.equal((await run()).phase, 'available');
  assert.deepEqual(notices, ['available']);
  const result = await run({ manual: true, notify: async (_base, kind) => {
    if (kind === 'confirm') release.tag = 'v2.0.0-beta.2';
    return true;
  } });
  assert.equal(result.phase, 'config-changed');
  assert.deepEqual(calls, ['beta', 'beta', 'beta']);
});

test('an uninstalled, disabled or partially updated desktop cannot be reactivated', async t => {
  const { run, base, calls, notices, index } = await fixture(t);
  await setSafeMode(base, true);
  assert.equal((await run()).phase, 'disabled');
  await setSafeMode(base, false);
  await writeFile(index, '');
  assert.equal((await run()).phase, 'waiting-for-kimi');
  await unlink(offlineCachePath(base));
  assert.equal((await run()).phase, 'no-cache');
  assert.deepEqual(calls, []);
  assert.deepEqual(notices, []);
});

test('missing entry never bypasses cache, channel, release or downgrade guards', async t => {
  for (const mutate of [
    f => { delete f.release.commit; }, f => { delete f.release.compatibility; },
    f => { f.release.tag = 'v2.0.0-canary.1'; }, f => { f.release.tag = 'v1.0.0-beta.1'; },
    f => writeJson(f.settings, { ...f.config, channel: 'canary' }),
    f => writeJson(join(f.source, 'package.json'), { name: 'other' }),
    f => writeJson(f.settings, { ...f.config, app: f.source }),
  ]) {
    const f = await fixture(t);
    await mutate(f);
    const result = await f.run();
    assert.ok(['unconfigured', 'unverified', 'incompatible', 'current', 'failed'].includes(result.phase));
    assert.ok(!f.calls.includes('download'));
  }
});

test('revalidates settings, installed cache, native resources and safe mode after download', async t => {
  for (const change of [
    f => unlink(offlineCachePath(f.base)), f => writeFile(f.index, f.html + ' '),
    f => setSafeMode(f.base, true), f => writeJson(f.settings, { ...f.config, enabled: false }),
    f => writeJson(f.settings, { ...f.config, autoInstall: false }),
  ]) {
    const f = await fixture(t);
    f.online.checkout = async () => { await change(f); return { commit: f.release.commit }; };
    assert.ok(['config-changed', 'failed'].includes((await f.run()).phase));
    assert.deepEqual(f.calls, ['beta']);
  }
});

test('concurrent repairs have a single owner and a missing receipt cannot report success', async t => {
  const { run, calls, online, notices } = await fixture(t);
  online.install = async () => {
    assert.equal((await run({ manual: true })).phase, 'busy');
    calls.push('one attempt');
    return {};
  };
  assert.equal((await run()).phase, 'failed');
  assert.deepEqual(calls, ['beta', 'download', 'one attempt']);
  assert.deepEqual(notices, ['busy', 'failed']);
});

test('bilingual repair notices are deduplicated, explicit consent defaults to no', async t => {
  const { base } = await fixture(t);
  await writeJson(diagnosticsPath(base), { language: 'en', private: 'not-for-notification' });
  const sent = [];
  const options = { platform: 'win32', key: 'same-event', shell: async (script, { env }) => {
    sent.push([env.XTOOLS_NOTICE_LANG, env.XTOOLS_NOTICE_MODE]);
    assert.ok(!env.XTOOLS_NOTICE_EN.includes('not-for-notification'));
    assert.match(env.XTOOLS_NOTICE_ZH, /[\u4e00-\u9fff]/);
    assert.match(script, /292/);
    return { stdout: '7' };
  } };
  await showRepairNotice(base, 'waiting', options);
  await showRepairNotice(base, 'waiting', options);
  assert.equal(await showRepairNotice(base, 'confirm', { ...options, manual: true }), false);
  assert.equal(await showRepairNotice(base, 'confirm', { ...options, manual: true, shell: async () => ({ stdout: '6' }) }), true);
  assert.equal(await showRepairNotice(base, 'confirm', { ...options, manual: true, shell: async () => { throw Error(); } }), false);
  assert.deepEqual(sent, [['en', 'background'], ['en', 'confirm']]);
  assert.equal(await readFile(join(updateDirectory(base), 'repair-notice.json'), 'utf8').then(s => s.includes('not-for-notification')), false);
});
