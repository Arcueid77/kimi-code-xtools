import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { mkdir, mkdtemp, readFile, realpath, rm, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { Readable } from 'node:stream';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { installWindowsDesktop, runDesktop } from '../scripts/desktop.mjs';
import { liveSupervisor, stopSupervisor } from '../scripts/maintenance-supervisor.mjs';
import { checkInterval, downloadRelease, checkForRelease, checkForRepair, githubOrigin, latestRelease as discover, releaseStatus,
  createUpdateFetch, previousInstallation, rollbackRelease, releaseChannel, versionAtLeast, setUpdateChannel,
  startReleaseMonitor } from '../scripts/release-updater.mjs';
import { startRemoteBridge } from '../scripts/remote-bridge.mjs';
import { cacheSource, createRepairVerifier, offlineCachePath, probeRepair } from '../scripts/repair-state.mjs';
import { bridgeRequest, liveBridge, readJson, rendererBuild, updateDirectory, writeJson } from '../scripts/update-state.mjs';
import { watchReleaseReload } from '../src/desktop-update.mjs';
import { desktopPolicy } from '../src/compatibility.mjs';

const original = '<title>Kimi Code</title><script type="module" src="/assets/main-example.js"></script>';
const origin = githubOrigin('https://github.com/fixture/kimi-code-xtools.git');
const build = 'ab12345678ab1234';
const release = { id: '42', tag: 'windows/v1.2.0', publishedAt: '2026-12-02T00:00:00Z' };
const bridgeModule = new URL('../scripts/remote-bridge.mjs', import.meta.url).href;
const desktopModule = new URL('../scripts/desktop.mjs', import.meta.url).href;
const updateModule = new URL('../scripts/release-updater.mjs', import.meta.url).href;
const manifestUrl = `https://github.com/${origin.repository}/releases/latest/download/update.json`;
const pages = channel => `https://fixture.github.io/kimi-code-xtools/updates/${channel}/update.json`;
const staticPath = url => url.split('?')[0];
// Tests must never consult the developer's real CLI login.
const latestRelease = (config, options) => discover(config, { gh: null, ...options });
const legacyUrl = `https://api.github.com/repos/${origin.repository}/releases/latest`;
// fixture() installs this checkout. Keep simulated upgrades newer than that build.
const packageVersion = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8')).version;
const [major, minor] = packageVersion.split('.');
const nextStableTag = `v${major}.${Number(minor) + 1}.0`;

function withoutManifest(fetcher) {
  return (url, options) => [pages('stable'), pages('beta'), pages('canary'), manifestUrl].includes(staticPath(url))
    ? new Response(null, { status: 404 }) : fetcher(url, options);
}

function updateManifest(tag, commit, bytes) {
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  return {
    schema: 1, repository: origin.repository, releaseId: release.id, tag, commit,
    assets: ['windows-x64.zip', 'macos-arm64.zip', 'macos-x64.zip', 'linux-arm64.tar.gz', 'linux-x64.tar.gz'].map((platform) => {
      const name = `kimi-code-xtools-${tag}-${platform}`;
      return { name, url: `https://github.com/${origin.repository}/releases/download/${tag}/${name}`, size: bytes.length, sha256 };
    }),
  };
}

function proxyResponse(statusCode, headers, content) {
  return Object.assign(Readable.from([Buffer.from(content)], { objectMode: false }), { statusCode, headers });
}

test('Windows Beta checks use the local system proxy per origin, including asset redirects and exclusions', async context => {
  const config = { ...origin, channel: 'beta' };
  const manifest = updateManifest(nextStableTag + '-beta.1', 'd'.repeat(40), Buffer.from('good'));
  const asset = manifest.assets[0].url;
  const redirected = 'https://release-assets.githubusercontent.com/file?signature=private';
  const proxy = 'http://127.0.0.1:10809/';
  const origins = [];
  const fetcher = createUpdateFetch({
    platform: 'win32', env: { NO_PROXY: 'localhost' },
    resolveProxy: async origin => {
      origins.push(origin);
      return origin === new URL(redirected).origin ? '' : proxy;
    },
    request(url, { agent, signal, headers }, respond) {
      assert.deepEqual(agent.options.proxyEnv, { HTTPS_PROXY: proxy, NO_PROXY: 'localhost' });
      assert.ok(signal instanceof AbortSignal);
      assert.equal(headers.authorization, undefined);
      if (url === asset) respond(proxyResponse(302, { location: redirected }, ''));
      else {
        assert.equal(staticPath(url), pages('beta'));
        assert.equal(headers['cache-control'], 'no-cache');
        respond(proxyResponse(200, {}, JSON.stringify(manifest)));
      }
      return new EventEmitter();
    },
    direct: async (url, options) => {
      assert.equal(url, redirected);
      assert.equal(options.redirect, 'manual');
      return new Response('evil');
    },
  });
  const found = await latestRelease(config, { fetcher, gh: assert.fail });
  assert.equal(found.tag, manifest.tag);
  const root = await realpath(await mkdtemp(join(tmpdir(), 'xtools-proxy-')));
  context.after(() => rm(root, { recursive: true, force: true }));
  await assert.rejects(downloadRelease(root, config, found, { fetcher, run: assert.fail }), /SHA-256/);
  assert.deepEqual(origins, ['https://fixture.github.io', 'https://github.com', 'https://release-assets.githubusercontent.com']);
});

test('update proxy keeps Pages redirects blocked, aborts and never forwards a signed URL to proxy discovery', async () => {
  const abort = new AbortController();
  const routes = [];
  const fetcher = createUpdateFetch({
    platform: 'win32', env: {}, direct: assert.fail,
    resolveProxy: async origin => {
      routes.push(origin);
      if (origin === 'https://github.com') abort.abort();
      return 'http://localhost:1010/';
    },
    request(url, options, respond) {
      assert.equal(url, pages('beta'));
      respond(proxyResponse(302, { location: 'https://example.com/' }, ''));
      return new EventEmitter();
    },
  });
  await assert.rejects(fetcher(pages('beta'), { redirect: 'error' }), /redirect/);
  await assert.rejects(fetcher('https://example.com/asset', { redirect: 'manual' }), /origin/);
  await assert.rejects(fetcher('https://github.com/file?signature=private', { signal: abort.signal }), { name: 'AbortError' });
  assert.deepEqual(routes, ['https://fixture.github.io', 'https://github.com']);
});

test('update fetch leaves explicit proxy settings and other platforms alone and ignores unsafe system routes', async () => {
  const direct = async () => new Response('original');
  for (const settings of [{ platform: 'linux' }, { platform: 'darwin' }, { platform: 'win32', env: { HTTPS_PROXY: 'http://proxy' } }]) {
    assert.equal(createUpdateFetch({ ...settings, direct, resolveProxy: assert.fail }), direct);
  }
  for (const route of ['', 'http://user:pass@localhost:8080/', 'http://external.example:1080/', 'socks5://127.0.0.1:8080/', null]) {
    const fetcher = createUpdateFetch({ platform: 'win32', env: {}, direct, request: assert.fail, resolveProxy: async () => {
      if (route === null) throw new Error('no PowerShell');
      return route;
    } });
    assert.equal(await (await fetcher(pages('stable'), { redirect: 'error' })).text(), 'original');
  }
});

for (const channel of ['stable', 'beta', 'canary']) {
  const tag = nextStableTag + (channel === 'stable' ? '' : '-' + channel + '.2');
  const commit = 'e'.repeat(40);
  const bytes = Buffer.from('pages fixture ' + channel);
  const manifest = updateManifest(tag, commit, bytes);
  const config = { ...origin, channel };

  test(channel + ' reads only Pages with a fresh cache key, even with a cached API limit', async () => {
    const requests = [];
    for (const retryAt of [undefined, Date.now() + checkInterval]) {
      const result = await latestRelease(config, { retryAt, gh: assert.fail, fetcher: async (url, options) => {
        requests.push(url);
        assert.equal(staticPath(url), pages(channel));
        assert.equal(options.redirect, 'error');
        assert.equal(options.cache, 'no-store');
        assert.equal(options.headers['cache-control'], 'no-cache');
        assert.ok(new URL(url).searchParams.has('check'));
        return Response.json(manifest);
      } });
      assert.equal(result.tag, tag);
      assert.equal(result.commit, commit);
      await delay(2);
    }
    assert.equal(requests.length, 2);
    assert.notEqual(requests[0], requests[1]);
  });

  test(channel + ' fails closed on invalid or cross-channel Pages data without a second source', async () => {
    const wrong = updateManifest(channel !== 'stable' ? nextStableTag : nextStableTag + '-beta.1', commit, bytes);
    for (const response of [Response.json(wrong), Response.json({ ...manifest, repository: 'bad/repository' }),
      Response.json({ ...manifest, commit: '' }), new Response(null, { status: 204 }), new Response('{'),
      new Response(' '.repeat(16384) + JSON.stringify(manifest))]) {
      const log = [];
      await assert.rejects(latestRelease(config, { gh: assert.fail, fetcher: async url => {
        log.push(staticPath(url));
        return response;
      } }), /manifest|清单/);
      assert.deepEqual(log, [pages(channel)]);
    }
  });

  test(channel + ' falls back to logged-in gh on anonymous 403 and skips REST during cooldown', async () => {
    const published = { id: Number(manifest.releaseId), tag_name: tag, draft: false, prerelease: channel !== 'stable',
      published_at: release.publishedAt, assets: [{ name: 'update.json' }] };
    for (const cached of [false, true]) {
      const commands = [];
      const requests = [];
      const retryAt = cached ? Date.now() + checkInterval : undefined;
      let limited;
      const result = await latestRelease(config, { retryAt, onLimit: deadline => { limited = deadline; },
        fetcher: async url => {
          requests.push(staticPath(url));
          if (staticPath(url) === pages(channel)) throw new Error('unreachable');
          if (url === manifestUrl) return new Response(null, { status: 404 });
          if (url.startsWith('https://api.github.com/')) {
            return new Response(null, { status: 403, headers: { 'X-RateLimit-Remaining': '0' } });
          }
          assert.equal(url, 'https://github.com/' + origin.repository + '/releases/download/' + tag + '/update.json');
          return Response.json(manifest);
        },
        async gh(file, args, options) {
          commands.push(args);
          assert.equal(file, 'gh');
          assert.ok(options.timeout);
          if (args[0] === 'auth') return {};
          return { stdout: JSON.stringify(channel !== 'stable' ? [published] : published) };
        },
      });
      assert.equal(result.commit, commit);
      assert.equal(result.tag, tag);
      assert.equal(requests[0], pages(channel));
      assert.equal(requests.filter(url => url.startsWith('https://api.github.com/')).length, cached ? 0 : 1);
      assert.equal(Boolean(limited), !cached);
      assert.deepEqual(commands, [['auth', 'status', '--hostname', 'github.com'], ['api', '--hostname', 'github.com',
        '/repos/' + origin.repository + (channel !== 'stable' ? '/releases?per_page=100' : '/releases/latest')]]);
    }
    const retryAt = Date.now() + checkInterval;
    await assert.rejects(latestRelease(config, { retryAt, fetcher: withoutManifest(assert.fail),
      gh: async () => { throw new Error('private auth output'); } }), { retryAt, message: 'GitHub API 请求已限流。' });
  });

  test(channel + ' scheduled and manual checks can install a Pages update during a legacy API cooldown', async context => {
    const { app, base, updates } = await fixture(context);
    const retryAt = Date.now() + checkInterval * 2;
    const path = join(updates, 'config.json');
    const calls = [];
    const fetcher = async url => {
      calls.push(staticPath(url));
      if (staticPath(url) === pages(channel)) return Response.json(manifest);
      if (url === manifest.assets[0].url) return new Response(bytes);
      return new Response(null, { status: 403, headers: { 'X-RateLimit-Remaining': '0' } });
    };
    const options = {
      lookup: (settings, state) => latestRelease(settings, { ...state, fetcher, gh: assert.fail }),
      checkout: (root, settings, release) => downloadRelease(root, settings, release,
        { fetcher, run: installerCommands(bytes, { tag, commit }), gh: assert.fail }),
      install: async (_base, _settings, release, candidate) => {
        assert.equal(candidate.commit, commit);
        return runDesktop('install', app, { releaseId: release.id, bridgeBuild: build });
      },
      verify: async (_base, _settings, target, receipt) => receipt.releaseId === target.id,
    };
    await writeJson(path, { ...config, app, enabled: true, autoInstall: false });
    await writeJson(join(updates, 'status.json'), { channel, phase: 'rate-limited', checkedAt: Date.now(), retryAt });
    const scheduled = await checkForRelease(base, options);
    assert.equal(scheduled.phase, 'available', scheduled.reason);
    assert.equal(scheduled.tag, tag);
    assert.equal(scheduled.retryAt, retryAt);
    const installed = await checkForRelease(base, { ...options, mode: 'install', approvedTag: tag });
    assert.equal(installed.phase, 'installed', installed.reason);
    assert.equal(installed.installed.commit, commit);
    assert.deepEqual(calls, [pages(channel), pages(channel), manifest.assets[0].url]);
  });
}

test('an old CDN response cannot replace a newer offer even after a channel switch', async context => {
  const { app, base, updates } = await fixture(context);
  const path = join(updates, 'config.json');
  async function check(channel, tag) {
    await writeJson(path, { ...origin, app, channel, enabled: true, autoInstall: false });
    const manifest = updateManifest(tag, 'e'.repeat(40), Buffer.from('data'));
    return checkForRelease(base, { mode: 'check', checkout: assert.fail, lookup: config =>
      latestRelease(config, { fetcher: async () => Response.json(manifest) }) });
  }
  assert.equal((await check('beta', nextStableTag + '-beta.10')).phase, 'available');
  assert.equal((await check('stable', nextStableTag)).phase, 'available');
  assert.equal((await check('beta', nextStableTag + '-beta.2')).reason, 'manifest-stale');
  assert.equal((await check('beta', nextStableTag + '-beta.10')).phase, 'available');
});

test('Canary stays separate from Beta and Stable in version checks, settings and fallback discovery', async context => {
  const tags = ['v1.6.0', 'v1.6.1-canary.2', 'v1.6.1-canary.10', 'v1.6.1-beta.1', 'v1.6.1', 'v1.6.2-canary.1'];
  for (const [i, a] of tags.entries()) for (const [j, b] of tags.entries()) {
    assert.equal(versionAtLeast(a, b), i >= j, a + ' vs ' + b);
  }
  assert.equal(releaseChannel('v1.6.1-canary.1'), 'canary');
  for (const tag of ['v1.6.1-canary', 'v1.6.1-canary.1-extra', 'v1.6.1-canary.1/next']) assert.equal(releaseChannel(tag), undefined);
  const { base } = await fixture(context);
  assert.equal(await setUpdateChannel(base, 'canary'), true);
  assert.equal((await releaseStatus(base)).channel, 'canary');
  assert.equal(await setUpdateChannel(base, 'other'), undefined);
  const fetcher = withoutManifest(async url => {
    if (url.startsWith('https://api.github.com/')) return Response.json([
      { id: 12, draft: false, prerelease: true, tag_name: 'v9.0.0-beta.1' },
      { id: 13, draft: true, prerelease: true, tag_name: tags[5] },
      ...tags.slice(1, 3).map(tag_name => ({ id: Number(release.id), draft: false, prerelease: true, tag_name })),
    ]);
    assert.ok(url.endsWith('/' + tags[2] + '/update.json'));
    return Response.json(updateManifest(tags[2], 'd'.repeat(40), Buffer.from('fixture')));
  });
  assert.equal((await latestRelease({ ...origin, channel: 'canary' }, { fetcher })).tag, tags[2]);
  assert.equal(await setUpdateChannel(base, 'beta'), true);
  assert.equal((await releaseStatus(base)).channel, 'beta');
});

test('Beta uses prerelease discovery and verifies the corresponding static manifest', async () => {
  const tag = 'v1.2.0-beta.10';
  const commit = 'a'.repeat(40);
  const manifest = updateManifest(tag, commit, Buffer.from('installer'));
  const log = [];
  const fetcher = async (url) => {
    log.push(url);
    if (url === 'https://api.github.com/repos/' + origin.repository + '/releases?per_page=100') {
      return Response.json([
        { id: 1, tag_name: 'v1.3.0-beta.1', prerelease: true, draft: true },
        { id: 2, tag_name: 'v1.2.0', prerelease: false, draft: false },
        { id: 3, tag_name: 'v1.2.0-beta.2', prerelease: true, draft: false },
        { id: 4, tag_name: 'v9.0.0-canary.1', prerelease: true, draft: false },
        { id: Number(release.id), tag_name: tag, prerelease: true, draft: false },
      ]);
    }
    return Response.json(manifest);
  };
  const result = await latestRelease({ ...origin, channel: 'beta' }, { fetcher: withoutManifest(fetcher) });
  assert.equal(result.tag, tag);
  assert.equal(result.commit, commit);
  assert.equal(log.at(-1), 'https://github.com/' + origin.repository + '/releases/download/' + tag + '/update.json');
  manifest.releaseId = '55';
  await assert.rejects(latestRelease({ ...origin, channel: 'beta' }, { fetcher: withoutManifest(fetcher) }), /beta-manifest-mismatch/);
  await assert.rejects(latestRelease(origin, { fetcher: async () => Response.json(manifest) }), /stable-manifest-mismatch/);
});

test('switching to Stable never downgrades a newer installed Beta', async (context) => {
  const env = await fixture(context);
  const index = join(env.app, 'index.html');
  const html = await readFile(index, 'utf8');
  await writeFile(index, html.replace(/<meta name="kimi-code-xtools-version" content="[^"]+">/,
    '<meta name="kimi-code-xtools-version" content="1.2.0-beta.2">'));
  assert.equal(rendererBuild(await readFile(index, 'utf8')).version, '1.2.0-beta.2');
  await writeJson(join(env.updates, 'config.json'), { ...origin, enabled: true, app: env.app, channel: 'stable' });
  const result = await checkForRelease(env.base, { mode: 'install', lookup: async () => ({ id: '44', tag: 'v1.1.9' }),
    checkout: assert.fail, install: assert.fail });
  assert.equal(result.phase, 'current');
});

function installerCommands(bytes, { tag, commit, onExtract = () => {} }) {
  const names = ['release.json', 'payload/scripts/desktop.mjs'];
  return async (_program, args, options) => {
    if (args[0] === '-tf') return { stdout: names.join('\n') };
    if (args[0] === '-tvf') return { stdout: names.map((name) => `-rw-rw-r-- ${name}`).join('\n') };
    assert.equal(args[0], '-xf');
    assert.deepEqual(await readFile(args[1]), bytes);
    onExtract();
    const payload = join(options.cwd, 'payload');
    await mkdir(join(payload, 'node_modules', 'ws'), { recursive: true });
    await writeJson(join(options.cwd, 'release.json'), { repository: origin.repository, commit, release: { id: release.id, tag } });
    await writeJson(join(payload, 'package.json'), { name: 'kimi-code-xtools', version: tag.slice(1), xtoolsReleaseProtocol: 1 });
    await writeJson(join(payload, 'node_modules', 'ws', 'package.json'), { name: 'ws' });
  };
}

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
    const supervisor = await liveSupervisor(base);
    if (supervisor) await stopSupervisor(base, supervisor);
    const bridge = await liveBridge(base);
    if (bridge) {
      await bridgeRequest(bridge.endpoint, '/shutdown', 'POST').catch(() => {});
      await until(async () => !(await liveBridge(base)));
    }
    for (const child of children) if (child.exitCode === null) child.kill();
    const checked = await realpath(directory);
    // Windows can still hold bridge.pid briefly after the helper stops responding.
    if (checked === directory) await rm(checked, { recursive: true, force: true, maxRetries: 5 });
  });
  await mkdir(app);
  await mkdir(updates, { recursive: true });
  await writeFile(join(app, 'index.html'), original);
  runDesktop('install', app);
  await writeJson(join(updates, 'config.json'), { ...origin, enabled: true, app });
  return { directory, app, base, updates, launch };
}

test('mixed historical manifests cannot move an installed client to the other family, even with approval', async (t) => {
  const { base } = await fixture(t);
  const regular = { version: '2.0.0', hash: 'a'.repeat(64) };
  const preview = { version: '2.0.0-canary.20261221010203-fedcba1', hash: 'b'.repeat(64) };
  const compatibility = { schema: 1, tested: [regular], canary: [preview], blocked: [] };
  for (const [channel, tag, client] of [
    ['canary', 'v9.0.0-canary.1', regular], ['beta', 'v9.0.0-beta.1', preview], ['stable', 'v9.0.0', preview],
  ]) {
    await setUpdateChannel(base, channel);
    const options = {
      lookup: async () => ({ id: '87', tag, compatibility }), force: true,
      identify: async () => ({ desktopVersion: client.version, bundleHash: client.hash }),
      checkout: assert.fail, install: assert.fail,
    };
    assert.equal((await checkForRelease(base, options)).phase, 'incompatible');
    assert.equal((await checkForRelease(base, { ...options, mode: 'install', approvedTag: tag })).phase, 'incompatible');
  }
});

// Old Stable release manifests remain valid input for the updater. They
// must not add Stable builds to this installer's Canary-only allowlist.
const stableBuilds = JSON.parse(await readFile(new URL('../scripts/desktop-builds.json', import.meta.url)));
const stablePolicy = { schema: 1, blocked: [], tested: stableBuilds.map(({ version, hash }) => ({ version, hash })) };

test('the manifest stops unknown or blocked automatic updates before checkout, then rechecks after download', async (t) => {
  const { base } = await fixture(t);
  const manifest = { ...updateManifest('v9.0.0', 'a'.repeat(40), Buffer.from('installer')), compatibility: stablePolicy };
  const lookup = () => latestRelease(origin, { fetcher: async () => Response.json(manifest) });
  let build = { desktopVersion: '1.7.1', bundleHash: 'c'.repeat(64) };
  const options = { lookup, force: true, identify: async () => build, checkout: assert.fail, install: assert.fail };
  assert.equal((await checkForRelease(base, options)).phase, 'unverified');
  assert.equal((await checkForRelease(base, { ...options, mode: 'install' })).phase, 'unverified');
  manifest.compatibility = { schema: 1, tested: [], blocked: ['1.7.1'] };
  assert.equal((await checkForRelease(base, { ...options, mode: 'install', approvedTag: manifest.tag })).phase, 'incompatible');
  manifest.compatibility = { ...stablePolicy, schema: 0 };
  await assert.rejects(lookup);
  manifest.compatibility = stablePolicy;
  let downloads = 0;
  const replaceBuild = async () => { downloads++; build = { ...build, bundleHash: 'b'.repeat(64) }; return {}; };
  assert.equal((await checkForRelease(base, {
    ...options, mode: 'install', approvedTag: manifest.tag, checkout: replaceBuild,
  })).reason, 'desktop-changed');
  build = { ...build, bundleHash: stablePolicy.tested.find(item => item.version === '1.7.1').hash };
  assert.equal((await checkForRelease(base, { ...options, checkout: replaceBuild })).reason, 'desktop-changed');
  const reviewed = ['1.7.2', '1.8.0', '1.8.1', '1.9.0'];
  for (const desktopVersion of reviewed) {
    build = { desktopVersion, bundleHash: stablePolicy.tested.find(item => item.version === desktopVersion).hash };
    manifest.compatibility = { ...stablePolicy, tested: stablePolicy.tested.filter(item => item.version !== desktopVersion) };
    assert.equal((await checkForRelease(base, options)).phase, 'unverified');
    manifest.compatibility = stablePolicy;
    assert.equal((await checkForRelease(base, { ...options, checkout: replaceBuild })).reason, 'desktop-changed');
  }
  assert.equal(downloads, 2 + reviewed.length);
});

test('rollback needs an observed healthy release, matching Desktop, exact consent and verified historical manifest', async (t) => {
  const { app, base, updates } = await fixture(t);
  const tag = 'v0.7.7';
  const file = updateManifest(tag, 'f'.repeat(40), Buffer.from('installer'));
  const old = { id: file.releaseId, repository: origin.repository, tag, commit: file.commit, app, bridgeBuild: build,
    revision: runDesktop('install', app, { releaseId: file.releaseId, bridgeBuild: build }).revision };
  const identity = { desktopVersion: '1.7.1', bundleHash: 'a'.repeat(64) };
  const entry = { ...identity, ...old, directory: app, releaseId: file.releaseId };
  await writeJson(join(updates, 'status.json'), { installed: old });
  await mkdir(join(app, 'assets'));
  await writeFile(join(app, 'assets', 'main-example.js'), 'fixture');
  await writeJson(offlineCachePath(base), { ...entry, assets: [] });
  assert.equal(await previousInstallation(base, entry, '1.0.0'), undefined);
  const diagnostics = { ...identity, revision: old.revision, features: { test: { state: 'running' } } };
  await writeJson(join(base, 'features-runtime.json'), diagnostics);
  const saved = await previousInstallation(base, entry, '1.0.0');
  assert.equal(saved.tag, tag);
  const next = runDesktop('install', app, { releaseId: '125', bridgeBuild: build });
  await writeJson(join(updates, 'rollback.json'), { ...saved, fromId: next.releaseId, fromRevision: next.revision });
  await writeJson(join(updates, 'status.json'), { installed: { ...old, tag: 'v1.0.0', id: '125' } });
  assert.equal((await releaseStatus(base)).rollbackTag, tag);
  const previousRelease = (target) => rollbackRelease(target, async url => {
    assert.equal(url, 'https://github.com/' + origin.repository + '/releases/download/' + tag + '/update.json');
    return Response.json(file);
  });
  for (const change of [{ id: '3' }, { commit: '0'.repeat(40) }, { sha256: 'a'.repeat(64) }]) {
    await assert.rejects(previousRelease({ ...saved, ...change }), /rollback-mismatch/);
  }
  const options = { mode: 'rollback', previousRelease, approvedTag: tag, identify: async () => identity,
    lookup: assert.fail, checkout: assert.fail, install: assert.fail };
  assert.equal((await checkForRelease(base, { ...options, approvedTag: 'v0.7.6' })).reason, 'rollback-unavailable');
  assert.equal((await checkForRelease(base, { ...options, identify: async () => ({}) })).reason, 'rollback-unavailable');
  const upgraded = { desktopVersion: '1.7.2', bundleHash: stablePolicy.tested.find(item => item.version === '1.7.2').hash };
  assert.equal((await checkForRelease(base, { ...options, identify: async () => upgraded })).reason, 'rollback-unavailable');
  const result = await checkForRelease(base, { ...options, checkout: async () => ({ commit: old.commit }),
    install: async (_, config, target, candidate, flags) => {
      assert.equal(flags.manual, true);
      assert.equal((await readJson(join(updates, 'config.json'))).autoInstall, false);
      return runDesktop('install', app, { releaseId: target.id, bridgeBuild: build });
    }, verify: async (_base, config, target, receipt) => receipt.releaseId === target.id });
  assert.equal(result.phase, 'installed');
  assert.equal(result.installed.id, old.id);
  assert.equal((await releaseStatus(base, build)).readyRelease, old.id);
  assert.equal((await releaseStatus(base, build)).rollbackTag, undefined);
  assert.equal((await checkForRelease(base, options)).reason, 'rollback-unavailable');
});

test('discovers a legacy Release and Windows package digest when the manifest is missing', async () => {
  const lookups = [];
  const tag = 'v1.2.0';
  const url = `https://github.com/${origin.repository}/releases/download/${tag}/kimi-code-xtools-${tag}-windows-x64.zip`;
  const sha256 = 'c'.repeat(64);
  const result = await latestRelease(origin, { fetcher: async (path) => {
    lookups.push(staticPath(path));
    if (staticPath(path) === pages('stable') || path === manifestUrl) return new Response(null, { status: 404 });
    return Response.json({ id: 42, tag_name: tag, published_at: release.publishedAt, draft: false, prerelease: false,
      assets: [{ browser_download_url: url, state: 'uploaded', size: 30, digest: `sha256:${sha256}` }] });
  } });
  assert.deepEqual(result, { ...release, tag, asset: { url, size: 30, sha256 } });
  assert.deepEqual(lookups, [pages('stable'), manifestUrl, legacyUrl]);
  assert.equal(await latestRelease(origin, { fetcher: withoutManifest(async () => Response.json({ prerelease: true })) }), null);
});

test('installer updates still accept the five schema-1 assets when a separate Windows portable package is published', async () => {
  const tag = 'v1.2.0';
  const commit = 'a'.repeat(40);
  const manifest = updateManifest(tag, commit, Buffer.from('fixture installer'));
  const name = `kimi-code-xtools-${tag}-windows-x64-portable.zip`;
  manifest.windowsPortable = { ...manifest.assets[0], name,
    url: `https://github.com/${origin.repository}/releases/download/${tag}/${name}` };
  const result = await latestRelease(origin, { fetcher: async (url) => {
    assert.equal(staticPath(url), pages('stable'));
    return Response.json(manifest);
  } });
  assert.equal(result.commit, commit);
  assert.equal(result.asset.url, manifest.assets[0].url);
});

test('honors GitHub rate-limit headers and keeps other forbidden responses distinct', async () => {
  const reset = Math.ceil(Date.now() / 1000) + 300;
  const rateLimit = { 'X-RateLimit-Remaining': '0', 'X-RateLimit-Reset': String(reset) };
  const retryAfter = new Date((reset + 60) * 1000);
  for (const [status, headers, retryAt] of [
    [403, rateLimit, reset * 1000],
    [403, { ...rateLimit, 'Retry-After': retryAfter.toUTCString() }, retryAfter.getTime()],
    [429, { ...rateLimit, 'Retry-After': '1' }, reset * 1000],
  ]) {
    const fetcher = withoutManifest(async () => new Response(null, { status, headers }));
    await assert.rejects(latestRelease(origin, { fetcher }), { retryAt });
  }
  const before = Date.now();
  await assert.rejects(latestRelease(origin, { fetcher: withoutManifest(async (url) => url.endsWith('/releases/latest')
    ? new Response(null, { status: 404 })
    : new Response(null, { status: 429, headers: { 'Retry-After': '75' } })),
  }), (error) => error.retryAt >= before + 75_000 && error.retryAt <= Date.now() + 75_000);
  await assert.rejects(latestRelease(origin, {
    fetcher: withoutManifest(async () => new Response(null, { status: 429, headers: { 'Retry-After': 'invalid' } })),
  }), (error) => error.retryAt >= before + 60_000 && error.retryAt <= Date.now() + 60_000);
  await assert.rejects(latestRelease(origin, {
    fetcher: withoutManifest(async () => new Response(null, { status: 403, headers: { 'X-RateLimit-Remaining': '1' } })),
  }), (error) => !error.retryAt && /网络连接/.test(error.message));
});

test('does not use the legacy API for an invalid static manifest', async () => {
  const manifest = updateManifest('v1.2.0', 'b'.repeat(40), Buffer.from('fixture installer'));
  for (const value of [
    { ...manifest, repository: 'other/kimi-code-xtools' },
    { ...manifest, commit: 'bad-commit' },
    { ...manifest, assets: manifest.assets.slice(1) },
    { ...manifest, assets: [{ ...manifest.assets[0], url: 'https://github.com/other/kimi-code-xtools/releases/download/v1.2.0/package.zip' }, ...manifest.assets.slice(1)] },
  ]) {
    await assert.rejects(latestRelease(origin, { fetcher: async (url) => {
      assert.equal(staticPath(url), pages('stable'));
      return Response.json(value);
    } }), /更新清单无效/);
  }
});

test('retains the installed version and resumes scheduled discovery when GitHub quota resets', async (context) => {
  const { directory, app, base, updates } = await fixture(context);
  const statusPath = join(updates, 'status.json');
  await writeJson(join(updates, 'config.json'), { ...origin, app, enabled: true, autoInstall: false });
  runDesktop('install', app, { releaseId: '41' });
  const entry = rendererBuild(await readFile(join(app, 'index.html'), 'utf8'));
  assert.ok(entry.version);
  const installed = { app, repository: origin.repository, id: '41', tag: 'v' + entry.version, revision: entry.revision };
  await writeJson(statusPath, { phase: 'installed', installed });
  const reset = Math.ceil(Date.now() / 1000) + 120;
  const limited = await checkForRelease(base, { mode: 'check', checkout: assert.fail, lookup: (config) => latestRelease(config, {
    fetcher: withoutManifest(async () => new Response(null, { status: 403,
      headers: { 'X-RateLimit-Remaining': '0', 'X-RateLimit-Reset': String(reset) } })),
  }) });
  assert.equal(limited.phase, 'rate-limited');
  assert.equal(limited.retryAt, reset * 1000);
  assert.deepEqual(limited.installed, installed);
  const shown = await releaseStatus(base);
  assert.equal(shown.installedVersion, entry.version);
  assert.equal(shown.readyRelease, installed.id);
  assert.equal(shown.phase, 'rate-limited');
  const duringQuota = (config, options) => latestRelease(config, { ...options, fetcher: withoutManifest(assert.fail) });
  assert.equal((await checkForRelease(base, { mode: 'check', lookup: duringQuota })).retryAt, limited.retryAt);
  assert.equal((await checkForRelease(base, { mode: 'install', lookup: duringQuota })).phase, 'rate-limited');

  const tag = nextStableTag;
  const worker = join(directory, 'quota-reset-worker.mjs');
  const observed = join(directory, 'worker-started');
  await writeFile(worker, `import { writeFile } from 'node:fs/promises';
import { checkForRelease, latestRelease } from ${JSON.stringify(updateModule)};
await writeFile(${JSON.stringify(observed)}, 'started');
await checkForRelease(process.argv[2], { lookup: (config, options) => latestRelease(config, {
  ...options,
  gh: null, fetcher: async (url) => url.startsWith(${JSON.stringify(pages('stable'))}) || url === ${JSON.stringify(manifestUrl)} ? new Response(null, { status: 404 })
    : Response.json({ id: 42, tag_name: ${JSON.stringify(tag)}, published_at: ${JSON.stringify(release.publishedAt)} }),
}) });`);
  const stop = startReleaseMonitor(base, worker, 50);
  try {
    await delay(150);
    await assert.rejects(readFile(observed), { code: 'ENOENT' });
    await writeJson(statusPath, { ...limited, retryAt: Date.now() - 1 });
    const result = await until(async () => {
      const status = await releaseStatus(base);
      return status.phase === 'available' && status;
    });
    assert.equal(result.tag, tag);
    assert.equal(result.retryAt, undefined);
    assert.equal(result.installedVersion, entry.version);
    assert.deepEqual(result.installed, installed);
  } finally { stop(); }
  await until(() => readFile(join(updates, 'check.pid')).then(() => false, (error) => error.code === 'ENOENT'));
});

test('scheduled discovery uses the static manifest during the REST cooldown', async (context) => {
  const { directory, app, base, updates } = await fixture(context);
  const retryAt = Date.now() + checkInterval * 2;
  const tag = nextStableTag;
  const manifest = updateManifest(tag, 'b'.repeat(40), Buffer.from('fixture installer'));
  await writeJson(join(updates, 'config.json'), { ...origin, app, enabled: true, autoInstall: false });
  await writeJson(join(updates, 'status.json'), { phase: 'rate-limited', checkedAt: Date.now() - checkInterval - 1, retryAt });
  const worker = join(directory, 'static-update-worker.mjs');
  await writeFile(worker, [
    'import { checkForRelease, latestRelease } from ' + JSON.stringify(updateModule) + ';',
    'await checkForRelease(process.argv[2], { lookup: (config, options) => latestRelease(config, {',
    '  ...options, gh: null, fetcher: async (url) => url.split("?")[0] === ' + JSON.stringify(pages('stable')) + ' ? Response.json(' + JSON.stringify(manifest) + ')',
    '    : new Response(null, { status: 403, headers: { "X-RateLimit-Remaining": "0" } }),',
    '}) });',
  ].join('\n'));
  const stop = startReleaseMonitor(base, worker, 50);
  try {
    const result = await until(async () => {
      const status = await releaseStatus(base);
      return status.phase === 'available' && status;
    });
    assert.equal(result.tag, tag);
    assert.equal(result.retryAt, retryAt);
  } finally { stop(); }
  await until(() => readFile(join(updates, 'check.pid')).then(() => false, (error) => error.code === 'ENOENT'));
});

test('keeps a newer renderer when an older tag becomes the latest Release', async (context) => {
  const { app, base, updates } = await fixture(context);
  const index = join(app, 'index.html');
  const current = await readFile(index, 'utf8');
  const version = rendererBuild(current).version;
  assert.equal(version, packageVersion);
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

test('manual discovery installs a checked package with scheduled checks off and rejects a damaged download', async (context) => {
  const { directory, app, base, updates } = await fixture(context);
  const config = { ...origin, app, enabled: false, autoInstall: true };
  await writeJson(join(updates, 'config.json'), config);
  const tag = nextStableTag;
  const bytes = Buffer.from('fixture installer bytes');
  const commit = 'b'.repeat(40);
  const url = `https://github.com/${origin.repository}/releases/download/${tag}/kimi-code-xtools-${tag}-windows-x64.zip`;
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  const published = { ...release, tag, asset: { url, size: bytes.length, sha256 } };
  const target = `https://api.github.com/repos/${origin.repository}/commits/${tag}`;
  const fetcher = async (address) => {
    if (staticPath(address) === pages('stable') || address === manifestUrl) return new Response(null, { status: 404 });
    if (address === url) return new Response(bytes);
    if (address === target) return Response.json({ sha: commit });
    assert.equal(address, `https://api.github.com/repos/${origin.repository}/releases/latest`);
    return Response.json({ id: Number(release.id), tag_name: tag, published_at: release.publishedAt,
      assets: [{ browser_download_url: url, state: 'uploaded', size: bytes.length, digest: `sha256:${sha256}` }] });
  };
  const names = ['release.json', 'payload/scripts/desktop.mjs'];
  let extracted = false;
  const run = async (_program, args, options) => {
    if (args[0] === '-tf') return { stdout: names.join('\n') };
    if (args[0] === '-tvf') return { stdout: names.map((name) => `-rw-rw-r-- ${name}`).join('\n') };
    assert.equal(args[0], '-xf');
    assert.deepEqual(await readFile(args[1]), bytes);
    extracted = true;
    await mkdir(join(options.cwd, 'payload', 'node_modules', 'ws'), { recursive: true });
    await writeJson(join(options.cwd, 'release.json'), { repository: origin.repository, commit, release: { id: release.id, tag } });
    await writeJson(join(options.cwd, 'payload', 'package.json'), { name: 'kimi-code-xtools', version: tag.slice(1), xtoolsReleaseProtocol: 1 });
    await writeJson(join(options.cwd, 'payload', 'node_modules', 'ws', 'package.json'), { name: 'ws' });
  };
  assert.equal((await checkForRelease(base, { lookup: assert.fail })).phase, 'disabled');
  assert.equal((await releaseStatus(base)).readyRelease, undefined);
  const checked = await checkForRelease(base, {
    mode: 'check', lookup: (config) => latestRelease(config, { fetcher }),
    checkout: (root, config, release) => downloadRelease(root, config, release, { fetcher, run }),
    install: (_base, _config, release, candidate, { manual }) => {
      assert.equal(manual, false);
      assert.equal(candidate.commit, commit);
      return installWindowsDesktop(app, { base, release: 'auto', startup: { register() {} },
        applyRenderer: (path, info) => runDesktop('install', path, { ...info, releaseId: release.id }),
      });
    },
  });
  assert.equal(checked.phase, 'installed', checked.reason);
  assert.equal(checked.installed.commit, commit);
  assert.equal((await releaseStatus(base)).readyRelease, release.id);
  assert.deepEqual(await readJson(join(updates, 'config.json')), config);
  assert.ok(extracted);
  await assert.rejects(downloadRelease(join(directory, 'candidates'), origin, published, {
    fetcher: async () => new Response(Buffer.alloc(bytes.length)), run: assert.fail,
  }), /SHA-256/);
  const reset = Math.ceil(Date.now() / 1000) + 300;
  await assert.rejects(downloadRelease(join(directory, 'candidates'), origin, published, {
    run, gh: null, fetcher: async (address) => address === target
      ? new Response(null, { status: 403, headers: { 'X-RateLimit-Remaining': '0', 'X-RateLimit-Reset': String(reset) } })
      : fetcher(address),
  }), { retryAt: reset * 1000 });
});

test('a static update is discovered, verified, installed, and reloaded with REST returning 403', async (context) => {
  const { app, base, updates } = await fixture(context);
  const tag = nextStableTag;
  const commit = 'b'.repeat(40);
  const bytes = Buffer.from('fixture installer bytes');
  const manifest = updateManifest(tag, commit, bytes);
  const cdn = 'https://release-assets.githubusercontent.com/fixture/update.json';
  const requests = [];
  const fetcher = async (url, options) => {
    requests.push(staticPath(url));
    if (staticPath(url) === pages('stable')) return new Response(null, { status: 503 });
    if (url.startsWith('https://api.github.com/')) {
      return new Response(null, { status: 403, headers: { 'X-RateLimit-Remaining': '0' } });
    }
    assert.equal(options.redirect, 'manual');
    if (url === manifestUrl) return new Response(null, { status: 302, headers: { Location: cdn } });
    if (url === cdn) return Response.json(manifest);
    assert.equal(url, manifest.assets[0].url);
    return new Response(bytes);
  };
  const lookup = (config, options) => latestRelease(config, { ...options, fetcher });
  const configPath = join(updates, 'config.json');
  const config = { ...origin, app, enabled: false, autoInstall: false };
  const retryAt = Date.now() + checkInterval;
  runDesktop('install', app, { releaseId: '41' });
  await writeJson(configPath, config);
  await writeJson(join(updates, 'status.json'), { phase: 'rate-limited', checkedAt: Date.now(), retryAt });

  const checked = await checkForRelease(base, { mode: 'check', lookup, checkout: assert.fail });
  assert.equal(checked.phase, 'available', checked.reason);
  assert.equal(checked.tag, tag);
  assert.equal(checked.retryAt, retryAt);
  await writeJson(configPath, { ...config, autoInstall: true });
  const installed = await checkForRelease(base, {
    lookup,
    checkout: (root, settings, release) => downloadRelease(root, settings, release, {
      fetcher, run: installerCommands(bytes, { tag, commit }),
    }),
    install: (_base, _settings, release, candidate, { manual }) => {
      assert.equal(manual, false);
      assert.equal(candidate.commit, commit);
      return installWindowsDesktop(app, { base, release: 'auto', startup: { register() {} },
        applyRenderer: (path, options) => runDesktop('install', path, { ...options, releaseId: release.id }),
      });
    },
  });
  assert.equal(installed.phase, 'installed', installed.reason);
  assert.equal(installed.installed.commit, commit);
  assert.deepEqual(requests, [pages('stable'), manifestUrl, cdn, pages('stable'), manifestUrl, cdn, manifest.assets[0].url]);

  const bridge = await liveBridge(base);
  const window = new EventTarget();
  let reloads = 0;
  let poll;
  window.location = { href: 'app://renderer/', reload: () => reloads++ };
  window.document = { querySelector: (selector) => selector.includes('repair') ? null : { content: '41' } };
  const sessionStorage = new Map();
  window.sessionStorage = { getItem: (key) => sessionStorage.get(key), setItem: (key, value) => sessionStorage.set(key, value) };
  window.setInterval = (callback) => { poll = callback; return 1; };
  window.clearInterval = () => {};
  const stop = watchReleaseReload(window, async () => (await bridgeRequest(bridge.endpoint, '/updates')).json());
  try {
    await until(() => reloads === 1);
    await poll();
    assert.equal(reloads, 1);
  } finally { stop(); }
});

test('a static update with a wrong digest or package commit is rejected before installation', async (context) => {
  const { app, base } = await fixture(context);
  const tag = nextStableTag;
  const commit = 'b'.repeat(40);
  const bytes = Buffer.from('fixture installer bytes');
  const manifest = updateManifest(tag, commit, bytes);
  const before = await readFile(join(app, 'index.html'));
  for (const [archive, run, reason] of [
    [Buffer.alloc(bytes.length), assert.fail, /SHA-256/],
    [bytes, installerCommands(bytes, { tag, commit: 'c'.repeat(40) }), /标签不匹配/],
  ]) {
    const requests = [];
    const fetcher = async (url) => {
      requests.push(staticPath(url));
      if (staticPath(url) === pages('stable')) return Response.json(manifest);
      if (url === manifest.assets[0].url) return new Response(archive);
      return new Response(null, { status: 403, headers: { 'X-RateLimit-Remaining': '0' } });
    };
    const result = await checkForRelease(base, {
      mode: 'install', lookup: (config, options) => latestRelease(config, { ...options, fetcher }),
      checkout: (root, config, release) => downloadRelease(root, config, release, { fetcher, run }),
      install: assert.fail,
    });
    assert.equal(result.phase, 'failed');
    assert.match(result.reason, reason);
    assert.deepEqual(requests, [pages('stable'), manifest.assets[0].url]);
    assert.deepEqual(await readFile(join(app, 'index.html')), before);
    assert.equal((await releaseStatus(base)).readyRelease, undefined);
  }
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

test('verified local install can request an idle refresh without a Release ID', async context => {
  const { app, base, updates } = await fixture(context);
  await writeJson(join(updates, 'config.json'), { enabled: false });
  await mkdir(join(app, 'assets'));
  await writeFile(join(app, 'assets', 'main-example.js'), 'export {};');
  const installed = await installWindowsDesktop(app, { base, startup: { register() {} }, refresh: true });
  assert.ok(installed.repairId);
  const status = await releaseStatus(base, installed.bridgeBuild);
  assert.equal(status.readyRelease, undefined);
  assert.equal(status.readyRepair, installed.repairId);
  assert.equal(status.repair.phase, 'pending-refresh');
  assert.equal((await releaseStatus(base, installed.bridgeBuild, installed.repairId)).repair.phase, 'refreshed');
  const cached = await readJson(offlineCachePath(base));
  for (const name of ['advisor', 'advisor-engine', 'advisor-kap', 'advisor-panel', 'advisor-settings', 'advisor-ui',
    'advisor-sidebar', 'advisor-records', 'render-scheduler']) {
    assert.ok(cached.assets.some(asset => asset.name === name + '.mjs'));
  }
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
  for (const name of ['ws', 'smol-toml', 'diff']) assert.ok((await readFile(join(source, 'node_modules', name, 'package.json'))).length > 0);
  let reads = 0, time = 1, notify;
  const verifier = createRepairVerifier({ now: () => time, read: file => { reads++; return readFile(file); },
    observe: (_path, _opts, fn) => { notify = fn; return { on() {}, close() {} }; } });
  context.after(() => verifier.close());
  for (let i = 0; i < 5; i++) assert.equal((await probeRepair(base, verifier)).phase, 'healthy');
  assert.equal(reads, cache.assets.length);
  notify();
  await probeRepair(base, verifier);
  time += 900_001;
  await probeRepair(base, verifier);
  assert.equal(reads, 3 * cache.assets.length);
  let fallbackReads = 0;
  const fallback = createRepairVerifier({ observe() { throw new Error('unsupported'); },
    read(path) { fallbackReads++; return readFile(path); } });
  for (let i = 0; i < 2; i++) assert.equal((await probeRepair(base, fallback)).phase, 'healthy');
  assert.equal(fallbackReads, 2 * cache.assets.length);
  fallback.close();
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
  const { version, hash } = desktopPolicy.tested[0] ?? desktopPolicy.canary[0];
  const unknown = await checkForRepair(base, stamp, { install: () => assert.fail('unknown native build') });
  assert.equal(unknown.phase, 'unverified');
  for (const build of [{ desktopVersion: version, bundleHash: '0'.repeat(64) }, { desktopVersion: '99.0.0', bundleHash: hash }]) {
    const paused = await checkForRepair(base, stamp, {
      identify: async () => build, install: () => assert.fail('unverified recovery must not run'),
    });
    assert.equal(paused.phase, 'unverified');
    assert.equal(await readFile(join(app, 'index.html'), 'utf8'), changed);
    assert.equal((await liveBridge(base)).endpoint.pid, prior.endpoint.pid);
  }
  await unlink(join(updates, 'repair.json'));
  const worker = join(directory, 'repair-worker.mjs');
  const runs = join(directory, 'repairs.log');
  await writeFile(worker, `import { appendFile } from 'node:fs/promises';
import { checkForRepair } from ${JSON.stringify(updateModule)};
import { installWindowsDesktop, runDesktop } from ${JSON.stringify(pathToFileURL(join(source, 'scripts', 'desktop.mjs')).href)};
const [, , base, mode, stamp] = process.argv;
await appendFile(${JSON.stringify(runs)}, mode + '\\n');
await checkForRepair(base, stamp, {
  identify: async () => (${JSON.stringify({ desktopVersion: version, bundleHash: hash })}),
  install: (_base, cache, stamp, repairId) => installWindowsDesktop(cache.app, {
    base, startup: { register() {} }, repair: { cacheId: cache.id, stamp },
    applyRenderer: (path, info) => {
      if (!info.automatic) throw new Error('Cached repairs must use automatic renderer verification');
      return runDesktop('install', path, {...info, repairId, releaseId: cache.releaseId});
    },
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
