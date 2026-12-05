import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { mkdir, mkdtemp, readFile, realpath, rm, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { installWindowsDesktop, runDesktop } from '../scripts/desktop.mjs';
import { downloadRelease, checkForRelease, checkForRepair, githubOrigin, latestRelease, releaseStatus,
  startReleaseMonitor } from '../scripts/release-updater.mjs';
import { startRemoteBridge } from '../scripts/remote-bridge.mjs';
import { cacheSource, offlineCachePath, probeRepair } from '../scripts/repair-state.mjs';
import { bridgeRequest, liveBridge, readJson, updateDirectory, writeJson } from '../scripts/update-state.mjs';

const original = '<title>Kimi Code</title><script type="module" src="/assets/main-example.js"></script>';
const origin = githubOrigin('https://github.com/fixture/kimi-code-xtools.git');
const build = 'ab12345678ab1234';
const release = { id: '42', tag: 'windows/v1.2.0', publishedAt: '2026-12-02T00:00:00Z' };
const bridgeModule = new URL('../scripts/remote-bridge.mjs', import.meta.url).href;
const desktopModule = new URL('../scripts/desktop.mjs', import.meta.url).href;
const updateModule = new URL('../scripts/release-updater.mjs', import.meta.url).href;

async function until(check) {
  for (let i = 0; i < 110; i += 1) {
    const result = await check();
    if (result) return result;
    await delay(60);
  }
  throw new Error('Fixture operation did not finish');
}

async function fixture(context) {
  const parent = await realpath(tmpdir());
  const directory = await mkdtemp(join(parent, 'xtools-update-test-'));
  assert.equal(await realpath(directory), directory);
  const app = join(directory, 'desktop-dist');
  const base = join(directory, 'bridge');
  const updates = updateDirectory(base);
  const children = [];
  const launch = (entry) => {
    const child = spawn(process.execPath, [entry, base], { stdio: 'ignore', windowsHide: true });
    children.push(child);
    return child;
  };
  context.after(async () => {
    const bridge = await liveBridge(base);
    if (bridge) {
      await bridgeRequest(bridge.endpoint, '/shutdown', 'POST').catch(() => {});
      await until(async () => !(await liveBridge(base)));
    }
    for (const child of children) if (child.exitCode === null) child.kill();
    const checked = await realpath(directory);
    if (checked === directory) await rm(checked, { recursive: true, force: true });
  });
  await mkdir(app);
  await mkdir(updates, { recursive: true });
  await writeFile(join(app, 'index.html'), original);
  runDesktop('install', app);
  await writeJson(join(updates, 'config.json'), { ...origin, enabled: true, app });
  return { directory, app, base, updates, launch };
}

test('discovers the public Release and Windows package digest over HTTPS', async () => {
  const lookups = [];
  const tag = 'v1.2.0';
  const url = `https://github.com/${origin.repository}/releases/download/${tag}/kimi-code-xtools-${tag}-windows-x64.zip`;
  const sha256 = 'c'.repeat(64);
  const result = await latestRelease(origin, { fetcher: async (path) => {
    lookups.push(path);
    return Response.json({ id: 42, tag_name: tag, published_at: release.publishedAt, draft: false, prerelease: false,
      assets: [{ browser_download_url: url, state: 'uploaded', size: 30, digest: `sha256:${sha256}` }] });
  } });
  assert.deepEqual(result, { ...release, tag, asset: { url, size: 30, sha256 } });
  assert.deepEqual(lookups, ['https://api.github.com/repos/fixture/kimi-code-xtools/releases/latest']);
  assert.equal(await latestRelease(origin, { fetcher: async () => Response.json({ prerelease: true }) }), null);
});

test('keeps a newer renderer when an older tag becomes the latest Release', async (context) => {
  const { app, base, updates } = await fixture(context);
  const index = join(app, 'index.html');
  const current = await readFile(index, 'utf8');
  const version = current.match(/<meta name="kimi-code-xtools-version" content="([\d.]+)">/)?.[1];
  assert.ok(version);
  const result = await checkForRelease(base, { force: true,
    lookup: async () => ({ id: '14', tag: 'v0.1.1', publishedAt: '2026-12-03T00:00:00Z' }),
    checkout() { assert.fail('An older version was downloaded'); },
  });
  assert.equal(result.phase, 'current');
  assert.equal(await readFile(index, 'utf8'), current);
  await writeJson(join(updates, 'status.json'), { phase: 'available', tag: 'v' + version });
  assert.equal((await releaseStatus(base, build)).phase, 'current');
  const same = await checkForRelease(base, { mode: 'install', lookup: async () => ({ ...release, tag: 'v' + version }), checkout: assert.fail });
  assert.equal(same.phase, 'current');
});

test('the authenticated window can check Releases and change the automatic update setting', async (context) => {
  const { base, updates } = await fixture(context);
  const config = join(updates, 'config.json');
  assert.ok((await readJson(config)).enabled);
  const requested = [];
  const bridge = await startRemoteBridge({ stateDir: base, updateWorker: (directory, args) => {
    requested.push([directory, args]);
    const child = new EventEmitter();
    queueMicrotask(() => child.emit('spawn'));
    return child;
  } });
  const address = 'http://127.0.0.1:' + bridge.endpoint.port;
  assert.equal((await fetch(address + '/updates/check', { method: 'POST', headers: { origin: 'app://renderer' } })).status, 401);
  assert.equal((await fetch(address + '/updates/install', { method: 'POST', headers: { origin: 'app://renderer' } })).status, 401);
  const set = (path, enabled) => fetch(address + path, {
    method: 'POST',
    headers: { origin: 'app://renderer', authorization: 'Bearer ' + bridge.endpoint.secret, 'content-type': 'application/json' },
    body: JSON.stringify({ enabled, repository: 'ignored' }),
  });
  const response = await set('/updates/automatic', false);
  assert.equal(response.status, 200);
  const automatic = await response.json();
  assert.equal(automatic.enabled, false);
  assert.equal(automatic.autoInstall, true, 'Legacy automatic installation is preserved during migration');
  const installation = await set('/updates/automatic-install', false);
  assert.equal(installation.status, 200);
  assert.equal((await installation.json()).autoInstall, false);
  assert.equal((await readJson(config)).enabled, false);
  assert.equal((await readJson(config)).repository, origin.repository);
  assert.equal((await bridgeRequest(bridge.endpoint, '/updates/check', 'POST')).status, 202);
  assert.equal((await bridgeRequest(bridge.endpoint, '/updates/install', 'POST')).status, 202);
  assert.deepEqual(requested, [[base, ['check']], [base, ['install']]]);

  const disabled = await checkForRelease(base, { lookup: () => assert.fail('Automatic updates are disabled') });
  assert.equal(disabled.phase, 'disabled');
  const checked = await checkForRelease(base, {
    force: true, lookup: async () => release,
    checkout: () => assert.fail('A check while automatic installation is disabled only reports availability'),
  });
  assert.equal(checked.phase, 'available');
  assert.equal(checked.tag, release.tag);
});

test('installs once while both automatic preferences are off and requests reload only after verifying', async (context) => {
  const { app, base, updates } = await fixture(context);
  const config = { ...origin, enabled: false, autoInstall: false, app };
  await writeJson(join(updates, 'config.json'), config);
  assert.equal((await checkForRelease(base, { mode: 'check', lookup: async () => release, checkout: assert.fail })).phase, 'available');
  assert.equal((await releaseStatus(base)).readyRelease, undefined);
  const result = await checkForRelease(base, { mode: 'install', lookup: async () => release,
    checkout: async () => ({ commit: 'e'.repeat(40) }),
    install: (_base, _config, _release, _candidate, { manual }) => {
      assert.equal(manual, true);
      return installWindowsDesktop(app, { base, release: 'manual', startup: { register() {} },
        applyRenderer: (directory, info) => runDesktop('install', directory, { ...info, releaseId: release.id }),
      });
    },
  });
  assert.equal(result.phase, 'installed', result.reason);
  const status = await releaseStatus(base);
  assert.equal(status.readyRelease, release.id);
  assert.equal(status.enabled, false);
  assert.equal(status.autoInstall, false);
  assert.deepEqual(await readJson(join(updates, 'config.json')), config);
  assert.equal((await checkForRelease(base, { mode: 'install', lookup: async () => release, checkout: assert.fail })).phase, 'current');
});

test('keeps periodic discovery and installing a discovered release independent', async (context) => {
  const { app, base, updates } = await fixture(context);
  const config = join(updates, 'config.json');
  const source = { ...origin, app };
  await writeJson(config, { ...source, enabled: true, autoInstall: false });
  const found = await checkForRelease(base, { lookup: async () => release, checkout: assert.fail });
  assert.equal(found.phase, 'available');
  assert.equal((await checkForRelease(base, { lookup: assert.fail })).checkedAt, found.checkedAt);
  await writeJson(config, { ...source, enabled: false, autoInstall: true });
  const aborted = await checkForRelease(base, { lookup: async () => release, async checkout() {
    await writeJson(config, { ...source, enabled: false, autoInstall: false });
    return { commit: 'e'.repeat(40) };
  }, install: assert.fail });
  assert.equal(aborted.phase, 'config-changed');
  await writeJson(config, { ...source, enabled: false, autoInstall: true });
  const manualCheck = await checkForRelease(base, { mode: 'check', lookup: async () => release,
    checkout: async () => ({ commit: 'e'.repeat(40) }), install() { throw new Error('fixture install attempt'); },
  });
  assert.equal(manualCheck.phase, 'failed');
  assert.equal(manualCheck.reason, 'fixture install attempt');
});

test('uses a checked package in an isolated directory and rejects a damaged download', async (context) => {
  const { directory } = await fixture(context);
  const tag = 'v1.2.0';
  const bytes = Buffer.from('fixture installer bytes');
  const commit = 'b'.repeat(40);
  const url = `https://github.com/${origin.repository}/releases/download/${tag}/kimi-code-xtools-${tag}-windows-x64.zip`;
  const published = { ...release, tag, asset: { url, size: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') } };
  const fetcher = async (address) => address === url ? new Response(bytes) : Response.json({ sha: commit });
  const names = ['release.json', 'payload/scripts/desktop.mjs'];
  let extracted = false;
  const checked = await downloadRelease(join(directory, 'candidates'), origin, published, { fetcher, run: async (_program, args, options) => {
    if (args[0] === '-tf') return { stdout: names.join('\n') };
    if (args[0] === '-tvf') return { stdout: names.map((name) => `-rw-rw-r-- ${name}`).join('\n') };
    assert.equal(args[0], '-xf');
    assert.deepEqual(await readFile(args[1]), bytes);
    extracted = true;
    await mkdir(join(options.cwd, 'payload', 'node_modules', 'ws'), { recursive: true });
    await writeJson(join(options.cwd, 'release.json'), { repository: origin.repository, commit, release: { id: release.id, tag } });
    await writeJson(join(options.cwd, 'payload', 'package.json'), { name: 'kimi-code-xtools', version: '1.2.0', xtoolsReleaseProtocol: 1 });
    await writeJson(join(options.cwd, 'payload', 'node_modules', 'ws', 'package.json'), { name: 'ws' });
  } });
  assert.equal(checked.commit, commit);
  assert.ok(extracted);
  await assert.rejects(downloadRelease(join(directory, 'candidates'), origin, published, {
    fetcher: async () => new Response(Buffer.alloc(bytes.length)), run: assert.fail,
  }), /SHA-256/);
});

test('keeps the original entry and restarts the old helper when the installation fails', async (context) => {
  const { directory, app, base, updates, launch } = await fixture(context);
  const oldEntry = join(directory, 'old-bridge.mjs');
  await writeFile(oldEntry, `import { startRemoteBridge } from ${JSON.stringify(bridgeModule)};
await startRemoteBridge({ stateDir: process.argv[2], build: 'ab12345678ab1234' });`);
  const oldLauncher = 'fixture original launcher';
  await writeFile(join(base, 'run-remote.vbs'), oldLauncher);
  launch(oldEntry);
  const before = await until(() => liveBridge(base));
  const originalHtml = await readFile(join(app, 'index.html'), 'utf8');
  const result = await checkForRelease(base, {
    force: true, lookup: async () => release, checkout: async () => ({ commit: 'b'.repeat(40) }),
    install: () => installWindowsDesktop(app, {
      base, startup: { register() {}, restart: () => launch(oldEntry) },
      applyRenderer() { throw new Error('模拟目录写入失败'); },
    }),
  });
  assert.equal(result.phase, 'failed');
  assert.equal(result.reason, '模拟目录写入失败');
  assert.equal(await readFile(join(app, 'index.html'), 'utf8'), originalHtml);
  assert.equal(await readFile(join(base, 'run-remote.vbs'), 'utf8'), oldLauncher);
  const restored = await until(() => liveBridge(base));
  assert.equal(restored.health.build, build);
  assert.notEqual(restored.endpoint.pid, before.endpoint.pid);
  assert.equal((await readJson(join(updates, 'status.json'))).installed, undefined);
  assert.equal((await releaseStatus(base, build)).readyRelease, undefined);

  await mkdir(offlineCachePath(base));
  await assert.rejects(installWindowsDesktop(app, {
    base, startup: { register() {}, restart: () => launch(oldEntry) },
  }), (error) => ['EISDIR', 'ENOTDIR', 'EPERM', 'EACCES', 'EEXIST'].includes(error.code) &&
    error.message.includes('installed-cache.json'));
  assert.equal(await readFile(join(app, 'index.html'), 'utf8'), originalHtml);
  assert.equal((await liveBridge(base)).health.build, build);
});

test('finishes installation after the monitoring process exits and skips the same Release', async (context) => {
  const { directory, app, base, updates, launch } = await fixture(context);
  const oldEntry = join(directory, 'monitor.mjs');
  const worker = join(directory, 'worker.mjs');
  await writeFile(oldEntry, `import { startRemoteBridge } from ${JSON.stringify(bridgeModule)};
import { startReleaseMonitor } from ${JSON.stringify(updateModule)};
await startRemoteBridge({ stateDir: process.argv[2], build: ${JSON.stringify(build)} });
startReleaseMonitor(process.argv[2], ${JSON.stringify(worker)});`);
  await writeFile(worker, `import { installWindowsDesktop, runDesktop } from ${JSON.stringify(desktopModule)};
import { checkForRelease } from ${JSON.stringify(updateModule)};
const stateDir = process.argv[2], app = ${JSON.stringify(app)}, release = ${JSON.stringify(release)};
await checkForRelease(stateDir, {
  lookup: async () => release, checkout: async () => ({ commit: 'a'.repeat(40) }),
  install: () => installWindowsDesktop(app, {
    base: stateDir, startup: { register() {} },
    applyRenderer: (path, info) => runDesktop('install', path, { ...info, releaseId: release.id }),
  }),
});`);
  const parent = launch(oldEntry);
  const result = await until(async () => {
    const value = await readJson(join(updates, 'status.json'));
    if (value?.phase === 'failed') throw new Error(value.reason);
    return value?.phase === 'installed' && value;
  });
  await until(() => parent.exitCode !== null);
  assert.equal(result.installed.id, release.id);
  const bridge = await liveBridge(base);
  assert.equal(bridge.health.build, result.installed.bridgeBuild);
  assert.notEqual(bridge.endpoint.pid, parent.pid);
  const ready = await bridgeRequest(bridge.endpoint, '/updates');
  assert.equal((await ready.json()).readyRelease, release.id);
  await until(() => readFile(join(updates, 'check.pid')).then(() => false, (error) => error.code === 'ENOENT'));
  await writeJson(join(updates, 'status.json'), { phase: 'installing', pending: {
    release, commit: result.installed.commit, app, repository: origin.repository,
  } });
  const recovered = await checkForRelease(base, {
    lookup: () => assert.fail('The durable Release entry and cache can recover the result'),
  });
  assert.equal(recovered.phase, 'installed', recovered.reason);
  assert.equal(recovered.installed.commit, result.installed.commit);
  const skips = await checkForRelease(base, {
    force: true, lookup: async () => release,
    checkout: () => assert.fail('The installed Release must not be checked out again'),
  });
  assert.equal(skips.phase, 'current');
});

test('restores a replaced Kimi renderer from the offline cache and records a pending refresh', async (context) => {
  const { directory, app, base, updates } = await fixture(context);
  const startup = { register() {} };
  await writeJson(join(updates, 'config.json'), { enabled: false });
  await mkdir(join(app, 'assets'));
  await writeFile(join(app, 'assets', 'main-example.js'), 'export {};');
  await installWindowsDesktop(app, { base, startup });
  const cache = await readJson(offlineCachePath(base));
  const source = cacheSource(base, cache.id);
  assert.ok(relative(app, source).startsWith('..'));
  assert.ok((await readFile(join(source, 'node_modules', 'ws', 'package.json'))).length > 0);
  assert.equal((await probeRepair(base)).phase, 'healthy');
  const prior = await liveBridge(base);

  await unlink(join(app, 'kimi-code-xtools', cache.revision, 'xtools.mjs'));
  assert.equal((await probeRepair(base)).phase, 'needs-repair');
  const changed = original.replace('main-example.js', 'main-upgraded.js');
  await writeFile(join(app, 'index.html'), changed);
  assert.equal((await probeRepair(base)).phase, 'waiting-for-kimi');
  await writeFile(join(app, 'assets', 'main-upgraded.js'), 'export const upgraded = true;');
  const { stamp } = await probeRepair(base);
  assert.equal((await probeRepair(base)).stamp, stamp);
  const worker = join(directory, 'repair-worker.mjs');
  const runs = join(directory, 'repairs.log');
  await writeFile(worker, `import { appendFile } from 'node:fs/promises';
import { checkForRepair } from ${JSON.stringify(updateModule)};
import { installWindowsDesktop, runDesktop } from ${JSON.stringify(pathToFileURL(join(source, 'scripts', 'desktop.mjs')).href)};
const [, , base, mode, stamp] = process.argv;
await appendFile(${JSON.stringify(runs)}, mode + '\\n');
await checkForRepair(base, stamp, {
  install: (_base, cache, stamp, repairId) => installWindowsDesktop(cache.app, {
    base, startup: { register() {} }, repair: { cacheId: cache.id, stamp },
    applyRenderer: (path, info) => runDesktop('install', path, {...info, repairId, releaseId: cache.releaseId}),
  }),
});`);
  const stop = startReleaseMonitor(base, worker, 50);
  let result;
  try {
    result = await until(() => readJson(join(updates, 'repair.json')));
    await delay(200);
    assert.equal((await readFile(runs, 'utf8')).trim(), 'repair');
  } finally { stop(); }
  assert.equal(result.phase, 'pending-refresh', result.reason);
  assert.equal((await liveBridge(base)).endpoint.pid, prior.endpoint.pid);
  const status = await releaseStatus(base, cache.bridgeBuild);
  assert.equal(status.repair.message, '已修复，待刷新');
  assert.equal(status.readyRepair, result.id);
  assert.equal((await releaseStatus(base, cache.bridgeBuild, result.id)).repair.phase, 'refreshed');
  assert.equal((await checkForRepair(base, stamp, {
    install: () => assert.fail('A healthy renderer must not be installed again'),
  })).phase, 'healthy');
  assert.equal(runDesktop('status', app).revision, cache.revision);
  assert.ok((await readFile(join(app, 'index.html'), 'utf8')).includes('/assets/main-upgraded.js'));
});
