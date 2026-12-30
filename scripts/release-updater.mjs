import { execFile, spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdir, mkdtemp, readFile, realpath, rm, stat } from 'node:fs/promises';
import { Agent, get } from 'node:https';
import { dirname, join, resolve } from 'node:path';
import { Readable } from 'node:stream';
import { setTimeout as delay } from 'node:timers/promises';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { isCanaryProfile, liveBridge, readDesktopBuild, readJson, rendererBuild, updateDirectory, withProcessLock, writeJson } from './update-state.mjs';
import { cacheSource, createRepairVerifier, offlineCachePath, probeRepair, readRepairStatus, recoveryTarget } from './repair-state.mjs';
import { diagnosticsPath, isSafeMode } from './feature-settings.mjs';
import { showRepairNotice } from './repair-notice.mjs';
import { desktopSupport, isDesktopCanary, validDesktopPolicy } from '../src/compatibility.mjs';

const execute = promisify(execFile);
export const checkInterval = 6 * 60 * 60_000;
export const recoveryInterval = 30 * 60_000;
const commandsEnv = { GH_PROMPT_DISABLED: '1', GH_NO_UPDATE_NOTIFIER: '1', GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'Never' };

function command(file, args, { cwd, timeout = 60_000 } = {}) {
  const env = { ...process.env, ...commandsEnv };
  for (const key of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR',
    'GIT_OBJECT_DIRECTORY', 'GIT_ALTERNATE_OBJECT_DIRECTORIES', 'GIT_CONFIG_PARAMETERS', 'GIT_CONFIG_COUNT']) delete env[key];
  return execute(file, args, { cwd, env, windowsHide: true, timeout, maxBuffer: 2 * 1024 * 1024 });
}

export function githubOrigin(url) {
  if (typeof url !== 'string') return null;
  const origin = url.trim().match(/^(https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/i);
  if (!origin || [origin[2], origin[3]].some((part) => part === '.' || part === '..')) return null;
  const repository = `${origin[2]}/${origin[3]}`;
  const remote = origin[1].startsWith('https:') ? `https://github.com/${repository}.git` : `git@github.com:${repository}.git`;
  return { repository, remote };
}

export const defaultUpdateOrigin = githubOrigin('https://github.com/Arcueid77/kimi-code-xtools.git');

export function repositoryOrigin(cwd) {
  return command('git', ['remote', 'get-url', 'origin'], { cwd }).then(({ stdout }) => githubOrigin(stdout));
}

const maxArchiveBytes = 180 * 1024 * 1024;
const maxManifestBytes = 16 * 1024;
const versionTag = /^v(\d+)\.(\d+)\.(\d+)(?:-(beta|canary)\.(\d+))?$/;
export const updateChannels = ['stable', 'beta', 'canary'];
const updateChannel = (value) => updateChannels.includes(value) ? value : 'stable';
const commitHash = /^[a-f0-9]{40}$/;
const downloadHosts = new Set(['github.com', 'release-assets.githubusercontent.com', 'objects.githubusercontent.com']);
const platforms = ['windows-x64.zip', 'macos-arm64.zip', 'macos-x64.zip', 'linux-x64.tar.gz', 'linux-arm64.tar.gz'];

export function releaseChannel(tag) {
  const match = typeof tag === 'string' && versionTag.exec(tag);
  if (match) return match[4] ?? 'stable';
}

function packageUrl(repository, tag) {
  return `https://github.com/${repository}/releases/download/${tag}/kimi-code-xtools-${tag}-windows-x64.zip`;
}

function apiRepository({ repository }) {
  if (typeof repository !== 'string' || githubOrigin(`https://github.com/${repository}.git`)?.repository !== repository) {
    throw new Error('自动更新仓库配置无效。');
  }
  return `https://api.github.com/repos/${repository}`;
}

export function pagesManifestUrl(repository, channel) {
  apiRepository({ repository });
  const [owner, project] = repository.split('/');
  if (!/^[a-z\d-]+$/i.test(owner) || !updateChannels.includes(channel)) throw new Error('Invalid Pages channel');
  return `https://${owner.toLowerCase()}.github.io/${project}/updates/${channel}/update.json`;
}

const githubHeaders = { accept: 'application/vnd.github+json', 'user-agent': 'kimi-code-xtools-updater' };

// Node fetch doesn't read the Windows user's proxy settings. Ask for the route
// of each origin separately so exclusions apply even on GitHub asset redirects.
async function windowsProxy(origin) {
  const { stdout } = await execute('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', [
    '$u = [Uri]$env:XTOOLS_UPDATE_ORIGIN',
    '$p = [Net.WebRequest]::GetSystemWebProxy().GetProxy($u)',
    'if ($p -and $p -ne $u -and $p.IsLoopback -and !$p.UserInfo) { $p.AbsoluteUri }',
  ].join('; ')], {
    env: { ...process.env, XTOOLS_UPDATE_ORIGIN: origin }, windowsHide: true, timeout: 3000, maxBuffer: 4096,
  });
  return stdout.trim();
}

// Only the anonymous update GET uses this agent. In particular, don't change
// the dispatcher or pass proxy settings on to the installer or control host.
export function createUpdateFetch({ platform = process.platform, env = process.env,
  resolveProxy = windowsProxy, direct = fetch, request = get } = {}) {
  if (platform !== 'win32' || env.HTTPS_PROXY || env.https_proxy || env.HTTP_PROXY || env.http_proxy) return direct;
  const routes = new Map();
  return async (url, options) => {
    const target = new URL(url);
    if (target.protocol !== 'https:' || target.username || target.password || target.port ||
        !(downloadHosts.has(target.hostname) || target.hostname === 'api.github.com' ||
          /^[a-z0-9-]+\.github\.io$/.test(target.hostname))) throw new Error('Invalid update origin');
    const { origin } = target;
    const { signal, headers, redirect } = options;
    signal?.throwIfAborted();
    if (!routes.has(origin)) routes.set(origin, resolveProxy(origin).catch(() => ''));
    const proxy = await routes.get(origin);
    signal?.throwIfAborted();
    if (!/^https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::\d{1,5})?\/$/i.test(proxy)) return direct(url, options);
    const agent = new Agent({ proxyEnv: { HTTPS_PROXY: proxy, NO_PROXY: env.no_proxy || env.NO_PROXY } });
    const response = await new Promise((resolve, reject) => {
      request(url, { agent, signal, headers: { 'accept-encoding': 'identity', ...headers } }, resolve).on('error', reject);
    });
    // Never auto-follow redirects. releaseAssetResponse checks each hop.
    const status = response.statusCode;
    if (redirect === 'error' && status >= 300 && status < 400) {
      response.destroy();
      throw new Error('Unexpected update redirect');
    }
    const empty = [204, 205, 304].includes(status);
    if (empty) response.resume();
    return new Response(empty ? null : Readable.toWeb(response), { status, headers: response.headers });
  };
}

class GitHubRateLimitError extends Error {
  constructor(retryAt) {
    super('GitHub API 请求已限流。');
    this.retryAt = retryAt;
  }
}

async function anonymousRequest(url, fetcher, signal) {
  const response = await fetcher(url, { headers: githubHeaders, redirect: 'error', signal });
  if (response.status !== 403 && response.status !== 429) return response;
  const exhausted = response.headers.get('x-ratelimit-remaining') === '0';
  const retryAfter = response.headers.get('retry-after');
  if (response.status === 403 && !exhausted && retryAfter === null) return response;
  const now = Date.now();
  const reset = exhausted ? Number(response.headers.get('x-ratelimit-reset')) * 1000 : 0;
  const retry = /^\d+$/.test(retryAfter) ? now + Number(retryAfter) * 1000 : Date.parse(retryAfter ?? '');
  const future = [reset, retry].filter((time) => time > now && Number.isFinite(new Date(time).getTime()));
  await response.body?.cancel().catch(() => {});
  throw new GitHubRateLimitError(future.length ? Math.max(...future) : now + 60_000);
}

// Only used after static discovery failed, or for an old installer without
// commit metadata. Never pass tokens as arguments or surface CLI output.
async function githubRequest(url, { fetcher, retryAt, gh, onLimit }, signal) {
  let failure;
  if (retryAt > Date.now()) failure = new GitHubRateLimitError(retryAt);
  else {
    try {
      const response = await anonymousRequest(url, fetcher, signal);
      if (response.ok || response.status === 404) return response;
      await response.body?.cancel().catch(() => {});
    } catch (error) {
      if (error instanceof GitHubRateLimitError) {
        failure = error;
        onLimit?.(error.retryAt);
      }
    }
  }
  if (gh) {
    try {
      const endpoint = new URL(url);
      await gh('gh', ['auth', 'status', '--hostname', 'github.com'], { timeout: 3_000 });
      const { stdout } = await gh('gh', ['api', '--hostname', 'github.com', endpoint.pathname + endpoint.search],
        { timeout: 10_000 });
      return Response.json(JSON.parse(stdout));
    } catch { /* Missing or unavailable login. Keep the original quota deadline. */ }
  }
  if (failure) throw failure;
  return new Response(null, { status: 503 });
}

function formalRelease(value, repository) {
  if (value?.draft || value?.prerelease) return null;
  if (!Number.isSafeInteger(value?.id) || value.id < 1 || typeof value.tag_name !== 'string' ||
      !value.tag_name || !Number.isFinite(Date.parse(value.published_at))) throw new Error('GitHub Release 信息不完整。');
  const release = { id: String(value.id), tag: value.tag_name, publishedAt: value.published_at };
  if (!versionTag.test(release.tag)) return release;
  const url = packageUrl(repository, release.tag);
  const asset = value.assets?.find((item) => item.browser_download_url === url && item.state === 'uploaded');
  if (asset && /^sha256:[a-f0-9]{64}$/i.test(asset.digest) &&
      Number.isSafeInteger(asset.size) && asset.size > 0 && asset.size <= maxArchiveBytes) {
    release.asset = { url, size: asset.size, sha256: asset.digest.slice(7).toLowerCase() };
  }
  return release;
}

async function legacyRelease(repository, repo, options) {
  const signal = AbortSignal.timeout(15_000);
  const response = await githubRequest(`${repo}/releases/latest`, options, signal);
  if (response.ok) {
    const record = await response.json();
    const release = formalRelease(record, repository);
    if (release && versionTag.test(release.tag) && releaseChannel(release.tag) !== 'stable') throw new Error('stable-manifest-mismatch');
    if (release && record.assets?.some(asset => asset.name === 'update.json')) {
      return taggedManifest(repository, release, options.fetcher);
    }
    return release;
  }
  if (response.status === 404 && (await githubRequest(repo, options, signal)).ok) return null;
  throw new Error('无法读取公开的 GitHub Release，请检查仓库和网络连接。');
}

async function releaseAssetResponse(url, fetcher, signal) {
  for (let hops = 0; hops < 4; hops += 1) {
    if (url.protocol !== 'https:' || url.username || url.password || url.port || !downloadHosts.has(url.hostname)) break;
    const response = await fetcher(url.href, { redirect: 'manual', signal });
    if (response.status < 300 || response.status >= 400) return response;
    const location = response.headers.get('location');
    await response.body?.cancel().catch(() => {});
    if (!location) break;
    url = new URL(location, url);
  }
}

export async function readManifestBytes(response) {
  if (!response.body) throw new Error('GitHub Release 更新清单格式无效。');
  let length = 0;
  const chunks = [];
  for await (const chunk of response.body) {
    length += chunk.byteLength;
    if (length > maxManifestBytes) throw new Error('GitHub Release 更新清单过大。');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, length);
}

async function readUpdateManifest(response) {
  const bytes = await readManifestBytes(response);
  try { return JSON.parse(bytes.toString('utf8')); }
  catch { throw new Error('GitHub Release 更新清单格式无效。'); }
}

export function manifestRelease(value, repository, channel) {
  const invalid = () => new Error('GitHub Release 更新清单无效。');
  const { schema, releaseId, tag, commit, assets } = value ?? {};
  if (schema !== 1 || value.repository !== repository || typeof releaseId !== 'string' ||
      !/^[1-9]\d*$/.test(releaseId) || typeof tag !== 'string' || !versionTag.test(tag) ||
      typeof commit !== 'string' || !commitHash.test(commit) ||
      !Array.isArray(assets) || assets.length !== platforms.length) throw invalid();
  if (channel && releaseChannel(tag) !== channel) throw new Error(channel + '-manifest-mismatch');
  const byName = new Map(assets.map((asset) => [asset?.name, asset]));
  for (const platform of platforms) {
    const name = `kimi-code-xtools-${tag}-${platform}`;
    const asset = byName.get(name);
    if (asset?.url !== `https://github.com/${repository}/releases/download/${tag}/${name}` ||
        !Number.isSafeInteger(asset.size) || asset.size <= 0 || !/^[a-f0-9]{64}$/.test(asset.sha256)) throw invalid();
  }
  const { url, size, sha256 } = byName.get(`kimi-code-xtools-${tag}-windows-x64.zip`);
  if (size > maxArchiveBytes) throw invalid();
  if (value.compatibility !== undefined && !validDesktopPolicy(value.compatibility)) throw invalid();
  return { id: releaseId, tag, commit, asset: { url, size, sha256 },
    ...(value.compatibility ? { compatibility: value.compatibility } : {}) };
}

async function taggedManifest(repository, expected, fetcher) {
  if (!versionTag.test(expected.tag)) throw new Error('Invalid release tag');
  const channel = releaseChannel(expected.tag);
  const url = new URL('https://github.com/' + repository + '/releases/download/' + expected.tag + '/update.json');
  const manifest = await releaseAssetResponse(url, fetcher, AbortSignal.timeout(15_000));
  if (!manifest?.ok || !manifest.body) {
    await manifest?.body?.cancel().catch(() => {});
    throw new Error(channel === 'stable' ? 'manifest-unavailable' : channel + '-manifest-missing');
  }
  const release = manifestRelease(await readUpdateManifest(manifest), repository);
  if (release.tag !== expected.tag || release.id !== expected.id) {
    throw new Error(channel === 'stable' ? 'manifest-mismatch' : channel + '-manifest-mismatch');
  }
  return release;
}

async function latestPrerelease(config, repo, options, channel) {
  const response = await githubRequest(repo + '/releases?per_page=100', options, AbortSignal.timeout(15_000));
  if (!response.ok) throw new Error(channel + '-discovery-failed');
  const releases = await response.json();
  if (!Array.isArray(releases)) throw new Error(channel + '-list-invalid');
  const candidates = releases.filter(value => value?.draft === false && value.prerelease === true && releaseChannel(value.tag_name) === channel &&
    Number.isSafeInteger(value.id) && value.id > 0);
  const latest = candidates.reduce((left, right) => !left || !versionAtLeast(left.tag_name, right.tag_name) ? right : left, null);
  return latest && taggedManifest(config.repository, { tag: latest.tag_name, id: String(latest.id) }, options.fetcher);
}

export async function latestRelease(config, { fetcher = createUpdateFetch(), retryAt, gh = command, onLimit } = {}) {
  const repo = apiRepository(config);
  const channel = updateChannel(config.channel);
  // A fixed Pages path with a fresh cache key also bypasses cached 404s after
  // the first publication. Never follow a redirect to a different site.
  const pages = pagesManifestUrl(config.repository, channel) + '?check=' + Date.now();
  let response;
  try {
    response = await fetcher(pages, { redirect: 'error', cache: 'no-store',
      headers: { 'cache-control': 'no-cache' }, signal: AbortSignal.timeout(8_000) });
  } catch { /* Pages may not have been deployed yet. */ }
  // Transport outages may use a fallback. A corrupt or cross-channel manifest
  // is a hard failure, never a reason to bypass the static checks.
  if (response?.ok) return manifestRelease(await readUpdateManifest(response), config.repository, channel);
  await response?.body?.cancel().catch(() => {});
  const options = { fetcher, retryAt, gh, onLimit };
  if (channel !== 'stable') return latestPrerelease(config, repo, options, channel);
  const url = new URL(`https://github.com/${config.repository}/releases/latest/download/update.json`);
  response = await releaseAssetResponse(url, fetcher, AbortSignal.timeout(15_000)).catch(() => null);
  if (response?.ok && response.body) {
    return manifestRelease(await readUpdateManifest(response), config.repository, 'stable');
  }
  await response?.body?.cancel().catch(() => {});
  return legacyRelease(config.repository, repo, options);
}

function verifyArchiveEntries(list, detailed) {
  const names = list.trim().split(/\r?\n/);
  if (!names.includes('release.json') || !names.includes('payload/scripts/desktop.mjs')) throw new Error('Windows 安装包缺少必要文件。');
  const seen = new Set();
  for (const name of names) {
    const path = name.replace(/\/$/, '');
    if (!/^(?:payload|runtime)(?:\/|$)|^(?:Install\.cmd|Repair\.cmd|Uninstall\.cmd|INSTALL\.txt|setup\.mjs|release\.json)$/.test(path) ||
        /[\\:\x00-\x1f]/.test(path) || path.split('/').some((part) => !part || part === '.' || part === '..' || /[. ]$/.test(part)) ||
        seen.has(path.toLowerCase())) throw new Error('Windows 安装包含无效路径。');
    seen.add(path.toLowerCase());
  }
  const types = detailed.trim().split(/\r?\n/);
  if (types.length !== names.length || types.some((line) => !/^[d-]/.test(line))) throw new Error('Windows 安装包含非普通文件。');
}

export async function downloadRelease(root, config, release, { fetcher = createUpdateFetch(), run = command, gh = command, retryAt } = {}) {
  const repo = apiRepository(config);
  const asset = release.asset;
  if (!asset || !versionTag.test(release.tag) || !/^\d+$/.test(release.id) ||
      asset.url !== packageUrl(config.repository, release.tag) || !/^[a-f0-9]{64}$/.test(asset.sha256) ||
      !Number.isSafeInteger(asset.size) || asset.size <= 0 || asset.size > maxArchiveBytes) {
    throw new Error('这个 Release 缺少带 SHA-256 校验的 Windows x64 安装包。');
  }
  await mkdir(root, { recursive: true });
  if (await realpath(root) !== root) throw new Error('Release 目录指向其他位置。');
  const directory = await mkdtemp(join(root, `release-${release.id}-`));
  try {
    const archive = join(directory, 'installer.zip');
    const signal = AbortSignal.timeout(180_000);
    const response = await releaseAssetResponse(new URL(asset.url), fetcher, signal);
    if (!response?.ok || !response.body) {
      await response?.body?.cancel().catch(() => {});
      throw new Error('无法从 GitHub 下载 Windows 安装包。');
    }
    let size = 0;
    const hash = createHash('sha256');
    await pipeline(response.body, async function* (chunks) {
      for await (const piece of chunks) {
        size += piece.length;
        if (size > asset.size) throw new Error('Windows 安装包大小与 Release 记录不一致。');
        hash.update(piece);
        yield piece;
      }
    }, createWriteStream(archive, { flags: 'wx' }), { signal });
    if (size !== asset.size || hash.digest('hex') !== asset.sha256) throw new Error('Windows 安装包的 SHA-256 校验失败。');

    const tar = process.platform === 'win32' ? 'tar.exe' : 'tar';
    const [{ stdout: names }, { stdout: details }] = await Promise.all([
      run(tar, ['-tf', archive]), run(tar, ['-tvf', archive]),
    ]);
    verifyArchiveEntries(names, details);
    await run(tar, ['-xf', archive, '-C', directory, 'release.json', 'payload'], { cwd: directory });
    const payload = join(directory, 'payload');
    const manifest = await readJson(join(directory, 'release.json'));
    const project = await readJson(join(payload, 'package.json'));
    let { commit } = release;
    if (commit === undefined) {
      const target = await githubRequest(`${repo}/commits/${release.tag}`, { fetcher, gh, retryAt }, signal);
      commit = target.ok ? (await target.json()).sha : null;
    }
    if (!commitHash.test(commit) || manifest?.repository !== config.repository || manifest.commit !== commit ||
        manifest.release?.id !== release.id || manifest.release.tag !== release.tag || project?.name !== 'kimi-code-xtools' ||
        `v${project.version}` !== release.tag || project.xtoolsReleaseProtocol !== 1 || await realpath(payload) !== payload ||
        !(await stat(join(payload, 'node_modules', 'ws', 'package.json'))).isFile()) {
      throw new Error('安装包内容与 GitHub Release 标签不匹配。');
    }
    return { directory: payload, commit };
  } catch (error) {
    const checked = await realpath(directory).catch(() => null);
    if (checked === directory && dirname(checked) === root) await rm(checked, { recursive: true, force: true }).catch(() => {});
    throw error;
  }
}

async function installRelease(stateDir, config, release, checkout, { manual, recovery }) {
  const receipt = join(checkout.directory, 'xtools-install-result.json');
  const args = [join(checkout.directory, 'scripts', 'desktop.mjs'), 'release-install',
    '--app', config.app, '--result', receipt, '--release-id', release.id, '--state-dir', stateDir];
  if (manual) args.push('--update-mode', 'manual');
  if (recovery) args.push('--cache-id', recovery.cacheId, '--stamp', recovery.stamp, '--repair-id', recovery.id,
    '--desktop-version', recovery.desktopVersion, '--bundle-hash', recovery.bundleHash);
  try {
    await command(process.execPath, args, { cwd: checkout.directory, timeout: 7 * 60_000 });
  } catch {
    const result = await readJson(receipt);
    throw new Error(result?.error ?? 'Release 安装进程未成功完成。');
  }
  return readJson(receipt);
}

async function installedRenderer(app) {
  return rendererBuild(await readFile(join(app, 'index.html'), 'utf8'));
}

async function verifyInstallation(stateDir, config, release, receipt) {
  if (receipt?.releaseId !== release.id || receipt.directory !== config.app ||
      !/^[0-9a-f]{16}$/.test(receipt.revision) || !/^[0-9a-f]{16}$/.test(receipt.bridgeBuild)) return false;
  const entry = await installedRenderer(config.app);
  const bridge = await liveBridge(stateDir);
  if (entry.releaseId !== release.id || entry.revision !== receipt.revision ||
      bridge?.health.build !== receipt.bridgeBuild) return false;
  if (!receipt.repairId) return true;
  const cache = await readJson(offlineCachePath(stateDir));
  return entry.repairId === receipt.repairId && entry.bridgeBuild === receipt.bridgeBuild &&
    cache?.app === config.app && cache.releaseId === release.id &&
    (await readRepairStatus(stateDir, receipt.bridgeBuild)).readyRepair === receipt.repairId &&
    (await probeRepair(stateDir)).phase === 'healthy';
}

async function installedRelease(stateDir, config, release, commit, receipt) {
  if (!(await verifyInstallation(stateDir, config, release, receipt))) return null;
  return { ...release, commit, revision: receipt.revision, bridgeBuild: receipt.bridgeBuild,
    repository: config.repository, app: config.app };
}

async function recoverRelease(stateDir, config, pending) {
  if (!pending || pending.app !== config.app || pending.repository !== config.repository) return null;
  const entry = await installedRenderer(config.app);
  if (entry.releaseId !== pending.release.id || (pending.repairId && pending.repairId !== entry.repairId)) return null;
  const cache = await readJson(offlineCachePath(stateDir));
  if (cache?.releaseId !== entry.releaseId || cache.revision !== entry.revision || cache.bridgeBuild !== entry.bridgeBuild) return null;
  return installedRelease(stateDir, config, pending.release, pending.commit, { ...entry, directory: config.app });
}

export function versionAtLeast(current, candidate) {
  const currentParts = versionTag.exec(current), candidateParts = versionTag.exec(candidate);
  if (!currentParts || !candidateParts) return false;
  const left = currentParts.slice(1, 4).map(BigInt);
  const right = candidateParts.slice(1, 4).map(BigInt);
  const difference = left.findIndex((value, index) => value !== right[index]);
  if (difference !== -1) return left[difference] > right[difference];
  // At the same base version Canary precedes Beta, then Stable. Only
  // compare prerelease sequence numbers within the same channel.
  const rank = parts => updateChannels.indexOf(parts[4] ?? 'stable');
  if (rank(currentParts) !== rank(candidateParts)) return rank(currentParts) < rank(candidateParts);
  return currentParts[5] === undefined || BigInt(currentParts[5]) >= BigInt(candidateParts[5]);
}

export function automaticInstallation(config) {
  return typeof config?.autoInstall === 'boolean' ? config.autoInstall : config?.enabled === true;
}

function sameBuild(a, b) {
  return Boolean(a?.desktopVersion && a?.bundleHash && a.desktopVersion === b?.desktopVersion && a.bundleHash === b.bundleHash);
}

// A previous tag alone is not sufficient. Require a healthy installed cache and
// a runtime report from that exact renderer before offering it as a fallback.
export async function previousInstallation(stateDir, entry, nextVersion) {
  const { installed } = await readJson(join(updateDirectory(stateDir), 'status.json')) ?? {};
  if (!installed || installed.app !== entry.directory || installed.id !== entry.releaseId ||
      installed.revision !== entry.revision || installed.bridgeBuild !== entry.bridgeBuild ||
      !commitHash.test(installed.commit) || releaseChannel(installed.tag) !== 'stable' ||
      versionAtLeast(installed.tag, 'v' + nextVersion)) return;
  const runtime = await readJson(diagnosticsPath(stateDir));
  if (!sameBuild(entry, runtime) || runtime.revision !== entry.revision || runtime.hookConflicts?.length ||
      !Object.values(runtime.features ?? {}).some(item => item.state === 'running') ||
      Object.values(runtime.features).some(item => item.state === 'failed')) return;
  const cache = await readJson(offlineCachePath(stateDir));
  if (cache?.app !== entry.directory || cache.revision !== entry.revision || cache.releaseId !== entry.releaseId ||
      cache.bridgeBuild !== installed.bridgeBuild || (await probeRepair(stateDir)).phase !== 'healthy') return;
  const { id, tag, commit, app, repository } = installed;
  return { id, tag, commit, app, repository, desktopVersion: entry.desktopVersion, bundleHash: entry.bundleHash,
    sha256: installed.asset?.sha256 };
}

async function rollbackTarget(root, config, entry) {
  if (!config || !entry?.releaseId) return;
  const saved = await readJson(join(root, 'rollback.json')).catch(() => null);
  if (!saved || saved.app !== config.app || saved.repository !== config.repository ||
      saved.fromId !== entry.releaseId || saved.fromRevision !== entry.revision ||
      releaseChannel(saved.tag) !== 'stable' || !commitHash.test(saved.commit) ||
      !/^[1-9]\d*$/.test(saved.id) || versionAtLeast(saved.tag, 'v' + entry.version)) return;
  return saved;
}

export async function rollbackRelease(target, fetcher = createUpdateFetch()) {
  apiRepository(target);
  if (releaseChannel(target.tag) !== 'stable') throw new Error('rollback-unavailable');
  const url = new URL(`https://github.com/${target.repository}/releases/download/${target.tag}/update.json`);
  const response = await releaseAssetResponse(url, fetcher, AbortSignal.timeout(15_000));
  if (!response?.ok || !response.body) throw new Error('rollback-unavailable');
  const release = manifestRelease(await readUpdateManifest(response), target.repository);
  if (release.id !== target.id || release.commit !== target.commit || release.tag !== target.tag ||
      (target.sha256 && target.sha256 !== release.asset.sha256)) throw new Error('rollback-mismatch');
  return release;
}

function installDiscoveredRelease(config, status) {
  return updateChannel(config?.channel) === updateChannel(status?.channel) && automaticInstallation(config) && (['available', 'installing'].includes(status?.phase) ||
    (status?.phase === 'rate-limited' && Boolean(status.tag)));
}

function quotaRetryAt(status) {
  return Number.isSafeInteger(status?.retryAt) && status.retryAt > Date.now() ? status.retryAt : undefined;
}

function isDue(config, status) {
  if (updateChannel(config?.channel) !== updateChannel(status?.channel)) return Boolean(config?.enabled);
  const intervalDue = Date.now() - (status?.checkedAt ?? 0) >= checkInterval;
  const autoInstall = installDiscoveredRelease(config, status);
  if (status?.phase === 'rate-limited') {
    // An older helper may have recorded only an API attempt. Check Pages
    // once on upgrade, then respect the normal poll interval and API reset.
    return (autoInstall || config?.enabled) && (!status.pagesChecked || intervalDue || !quotaRetryAt(status));
  }
  return autoInstall || (config?.enabled && intervalDue);
}

export async function checkForRelease(stateDir, {
  lookup = latestRelease, checkout = downloadRelease, install = installRelease, verify = verifyInstallation,
  mode = 'auto', force = mode !== 'auto', approvedTag, identify = readDesktopBuild, previousRelease = rollbackRelease,
  repair,
} = {}) {
  const root = updateDirectory(stateDir);
  const settings = join(root, 'config.json');
  const status = join(root, 'status.json');
  const result = await withProcessLock(join(root, 'check.pid'), async () => {
    if (await isSafeMode(stateDir)) return { phase: 'disabled' };
    const config = await readJson(settings);
    if (!config) return { phase: 'unconfigured' };
    const previous = await readJson(status) ?? {};
    if (!force && !config.enabled && !installDiscoveredRelease(config, previous)) return { phase: 'disabled' };
    if (!force && !isDue(config, previous)) return previous;
    const checkedAt = Date.now();
    const retryAt = quotaRetryAt(previous);
    const channel = updateChannel(config.channel);
    const seen = previous.seen?.repository === config.repository ? previous.seen : { repository: config.repository };
    const stable = { installed: previous.installed, checkedAt, retryAt, seen, ...(channel !== 'stable' ? { channel } : {}) };
    let release;
    let installing;
    async function finish(fields) {
      const result = { ...stable, ...fields };
      await writeJson(status, result);
      return result;
    }
    try {
      const origin = githubOrigin(config.remote);
      if (origin?.repository !== config.repository) throw new Error('自动更新仓库配置无效。');
      const entry = await installedRenderer(config.app);
      const recovery = (repair || !entry.revision) ? await recoveryTarget(stateDir, config.app, repair) : null;
      if (recovery && (mode === 'rollback' || isCanaryProfile(stateDir) !== (channel === 'canary'))) {
        return finish({ phase: 'incompatible' });
      }
      if (recovery && mode === 'auto' && !config.enabled) return { phase: 'disabled' };
      const recovered = await recoverRelease(stateDir, config, previous.pending);
      if (recovered) return await finish({ phase: 'installed', tag: recovered.tag, installed: recovered });
      await finish({ phase: 'checking' });
      const rollingBack = mode === 'rollback';
      const target = rollingBack && await rollbackTarget(root, config, entry);
      if (rollingBack && (!target || target.tag !== approvedTag || !sameBuild(target, await identify(config.app)))) {
        throw new Error('rollback-unavailable');
      }
      release = rollingBack ? await previousRelease(target) : await lookup(config, {
        retryAt, onLimit: deadline => { stable.retryAt = deadline; },
      });
      // A stale CDN response must not replace a newer offer, including when
      // the user has switched channels since the last check. Rollback is explicit.
      if (!rollingBack && seen[channel] && (!release || !versionAtLeast(release.tag, seen[channel]))) {
        throw new Error('manifest-stale');
      }
      if (!release) return await finish({ phase: 'no-release' });
      if (recovery && (releaseChannel(release.tag) !== channel || !release.compatibility || !commitHash.test(release.commit))) {
        return finish({ phase: 'unverified', tag: release.tag });
      }
      if (!rollingBack && releaseChannel(release.tag) === channel) seen[channel] = release.tag;
      const current = previous.installed;
      if (!rollingBack && (entry.releaseId === release.id || versionAtLeast(`v${entry.version}`, release.tag) ||
          (recovery && (recovery.releaseId === release.id || versionAtLeast('v' + recovery.version, release.tag))) ||
          (current?.app === config.app && current.repository === config.repository &&
          current.id === entry.releaseId && current.revision === entry.revision && versionAtLeast(current.tag, release.tag)))) {
        return await finish({ phase: 'current', tag: release.tag });
      }
      const manual = mode === 'install' || rollingBack;
      const desktop = release.compatibility && await identify(config.app);
      if (recovery && (!desktop?.desktopVersion || !desktop.bundleHash)) return finish({ phase: 'unverified', tag: release.tag });
      if (desktop) {
        // The first Canary manifest also listed Stable builds. A channel change
        // must never install that package over the other client, even manually.
        if (desktop.desktopVersion && isDesktopCanary(desktop.desktopVersion) !== (releaseChannel(release.tag) === 'canary')) {
          return await finish({ phase: 'incompatible', tag: release.tag, desktopVersion: desktop.desktopVersion });
        }
        const support = desktopSupport(desktop, release.compatibility);
        if (support === 'incompatible' || (support === 'unverified' && !rollingBack && (recovery || !manual || approvedTag !== release.tag))) {
          return await finish({ phase: support, tag: release.tag, desktopVersion: desktop.desktopVersion });
        }
      }
      if (approvedTag && approvedTag !== release.tag) return await finish({ phase: 'config-changed' });
      if (!manual && (!automaticInstallation(config) || (repair && mode === 'check'))) {
        const offer = await finish({ phase: 'available', tag: release.tag });
        // A foreground repair must approve the exact offer, even if a tag is
        // replaced or the channel changes while the confirmation is open.
        if (repair && mode === 'check') offer.approval = repairOffer(release, config);
        return offer;
      }
      if (repair?.approval && repair.approval !== repairOffer(release, config)) return finish({ phase: 'config-changed' });
      await finish({ phase: 'installing', tag: release.tag });
      const candidate = await checkout(join(root, 'releases'), config, release, { retryAt: stable.retryAt });
      const latestConfig = await readJson(settings);
      if (recovery) await recoveryTarget(stateDir, config.app, recovery);
      if (rollingBack || desktop) {
        const now = await installedRenderer(config.app);
        if (!sameBuild(target || desktop, await identify(config.app)) || now.revision !== entry.revision ||
            now.releaseId !== entry.releaseId || now.bridgeBuild !== entry.bridgeBuild) throw new Error('desktop-changed');
      }
      if (await isSafeMode(stateDir) || latestConfig?.app !== config.app || latestConfig?.repository !== config.repository ||
          latestConfig?.remote !== config.remote || updateChannel(latestConfig?.channel) !== channel ||
          (recovery && mode === 'auto' && !latestConfig.enabled) || (!manual && !automaticInstallation(latestConfig))) {
        return await finish({ phase: 'config-changed' });
      }
      installing = { release, commit: candidate.commit, app: config.app, repository: config.repository };
      if (recovery) {
        installing.repairId = randomUUID();
        Object.assign(recovery, { id: installing.repairId, desktopVersion: desktop.desktopVersion, bundleHash: desktop.bundleHash });
      }
      // Stop automatic reinstallation before the older helper takes over.
      if (rollingBack && !(await setAutomaticUpdates(stateDir, false, 'autoInstall'))) throw new Error('rollback-unavailable');
      await finish({ phase: 'installing', tag: release.tag, pending: installing });
      const receipt = await install(stateDir, config, release, candidate, { manual, recovery });
      if ((recovery && receipt?.repairId !== recovery.id) || !(await verify(stateDir, config, release, receipt))) {
        throw new Error('新版客户端入口与新后台未能通过联合验证。');
      }
      return await finish({ phase: 'installed', tag: release.tag,
        installed: { ...release, commit: candidate.commit, revision: receipt.revision, bridgeBuild: receipt.bridgeBuild,
          repository: config.repository, app: config.app } });
    } catch (error) {
      const recovered = await recoverRelease(stateDir, config, installing).catch(() => null);
      if (recovered) return finish({ phase: 'installed', tag: recovered.tag, installed: recovered });
      if (error instanceof GitHubRateLimitError) {
        const tag = release?.tag ?? (installDiscoveredRelease(config, previous) ? previous.tag : undefined);
        return finish({ phase: 'rate-limited', tag, retryAt: error.retryAt, pagesChecked: true });
      }
      return finish({ phase: 'failed', tag: mode === 'rollback' ? undefined : release?.tag, reason: reasonOf(error) });
    }
  });
  return result ?? { phase: 'busy' };
}

function reasonOf(error) {
  return String(error?.message ?? error).replace(/[\r\n]+/g, ' ').slice(0, 500);
}

async function restoreFromCache(stateDir, cache, stamp, id) {
  if (!/^[a-f0-9]{16}$/.test(cache.id)) throw new Error('离线缓存版本无效。');
  const source = cacheSource(stateDir, cache.id);
  if (await realpath(source) !== source) throw new Error('离线缓存目录无效。');
  const receipt = join(updateDirectory(stateDir), `repair-result-${id}.json`);
  const args = [join(source, 'scripts', 'desktop.mjs'), 'repair-install', '--state-dir', stateDir,
    '--app', cache.app, '--repair-id', id, '--cache-id', cache.id, '--stamp', stamp, '--result', receipt];
  if (cache.releaseId) args.push('--release-id', cache.releaseId);
  try {
    await command(process.execPath, args, { cwd: source, timeout: 7 * 60_000 });
  } catch {
    const result = await readJson(receipt);
    throw Object.assign(new Error(result?.error ?? '离线修复进程未成功完成。'), { support: result?.support });
  }
  return readJson(receipt);
}

export async function checkForRepair(stateDir, expectedStamp, { install = restoreFromCache, identify = readDesktopBuild, force = false } = {}) {
  const root = updateDirectory(stateDir);
  const record = join(root, 'repair.json');
  const result = await withProcessLock(join(root, 'repair.pid'), async () => {
    if (await isSafeMode(stateDir)) return { phase: 'disabled' };
    const probe = await probeRepair(stateDir);
    if (probe.phase !== 'needs-repair' || probe.stamp !== expectedStamp) return { phase: probe.phase };
    const { cache, stamp } = probe;
    const id = randomUUID();
    const attemptedAt = Date.now();
    const previous = await readJson(record);
    if (!force && previous?.phase === 'failed' && previous.cacheId === cache.id &&
        previous.stamp === stamp && attemptedAt - previous.attemptedAt < checkInterval) return previous;
    let status;
    try {
      const identity = await identify(cache.app);
      const support = desktopSupport(identity);
      if (support !== 'matched') {
        status = { phase: support, cacheId: cache.id, stamp, attemptedAt, desktopVersion: identity.desktopVersion };
        await writeJson(record, status);
        return status;
      }
      const receipt = await install(stateDir, cache, stamp, id);
      if (receipt?.skipped) return { phase: 'skipped' };
      const entry = await installedRenderer(cache.app);
      const bridge = await liveBridge(stateDir);
      if (receipt?.repairId !== id || entry.repairId !== id || entry.revision !== cache.revision ||
          entry.releaseId !== cache.releaseId || bridge?.health.build !== cache.bridgeBuild ||
          (await probeRepair(stateDir)).phase !== 'healthy') throw new Error('离线修复后入口、资源或后台未能通过回读验证。');
      status = { phase: 'pending-refresh', id, cacheId: cache.id, attemptedAt };
    } catch (error) {
      status = { phase: ['unverified', 'incompatible'].includes(error.support) ? error.support : 'failed',
        cacheId: cache.id, stamp, attemptedAt, reason: reasonOf(error) };
    }
    await writeJson(record, status);
    return status;
  });
  return result ?? { phase: 'busy' };
}

export function recoveryDue(probe, prior, now = Date.now()) {
  if (probe.phase !== 'needs-repair') return false;
  if (prior?.cacheId !== probe.cache.id || prior.stamp !== probe.stamp) return true;
  const interval = ['unverified', 'incompatible'].includes(prior.phase) ? recoveryInterval : checkInterval;
  return !['failed', 'unverified', 'incompatible'].includes(prior.phase) ||
    !Number.isFinite(prior.attemptedAt) || prior.attemptedAt > now || now - prior.attemptedAt >= interval;
}

function repairOffer(release, config) {
  return JSON.stringify([config.repository, release.id, release.tag, release.commit, release.asset?.sha256]);
}

// Run in the detached worker. A compatible release may replace the control
// host which scheduled us. It must not depend on a window being attached.
export async function recoverDesktop(stateDir, expectedStamp, {
  manual = false, notify = showRepairNotice, offline, online, settle = delay,
} = {}) {
  const root = updateDirectory(stateDir);
  const tell = (kind, key, tag) => notify(stateDir, kind, { manual, key, tag });
  async function run() {
    if (await isSafeMode(stateDir)) return { phase: 'disabled' };
    const probe = await probeRepair(stateDir);
    if (probe.phase !== 'needs-repair') return { phase: probe.phase };
    const { cache, stamp } = probe;
    if (manual) {
      await settle(1500);
    } else if (expectedStamp !== stamp || !recoveryDue(probe, await readJson(join(root, 'repair.json')))) {
      return { phase: 'skipped' };
    }
    const local = await checkForRepair(stateDir, stamp, { ...offline, force: manual });
    if (!['incompatible', 'unverified'].includes(local.phase)) return local;
    const config = await readJson(join(root, 'config.json'));
    if (!config || config.app !== cache.app) return { phase: 'unconfigured' };
    if (!manual && !config.enabled) return { phase: 'manual' };
    const repair = { cacheId: cache.id, stamp };
    const check = (mode, approvedTag) => checkForRelease(stateDir, { ...online, repair, force: true, mode, approvedTag });
    let next = await check(manual ? 'check' : 'auto');
    if (manual && next.phase === 'available') {
      if (!next.approval || !await tell('confirm', undefined, next.tag)) return { phase: 'declined' };
      repair.approval = next.approval;
      next = await check('install', next.tag);
    }
    if (!config.enabled && ['unverified', 'incompatible', 'current', 'no-release'].includes(next.phase)) {
      return { phase: 'manual' };
    }
    return next;
  }
  // Only one process may display a prompt or start an upgrade per installation.
  const result = await withProcessLock(join(root, 'recovery.pid'), run).catch(error =>
    ({ phase: 'failed', reason: reasonOf(error) })) ?? { phase: 'busy' };
  if (['skipped', 'declined'].includes(result.phase)) return result;
  const status = await readJson(join(root, 'repair.json')).catch(() => null);
  let kind = ({
    'pending-refresh': 'pending', installed: 'pending', unverified: 'waiting', incompatible: 'waiting',
    'no-release': 'waiting', current: 'waiting', manual: 'manual', available: 'available', healthy: 'healthy',
    'waiting-for-kimi': 'updating', 'needs-repair': 'updating', 'untracked-installation': 'missing',
    'no-cache': 'missing', unconfigured: 'missing', disabled: 'disabled', busy: 'busy',
  })[result.phase] ?? 'failed';
  if (!manual && ['healthy', 'updating', 'disabled', 'busy', 'missing'].includes(kind)) return result;
  if (manual && kind === 'healthy' && (await readRepairStatus(stateDir)).repair?.phase === 'pending-refresh') kind = 'pending';
  if (kind === 'pending') {
    // Give an idle window one poll to acknowledge. Never force reload or drive the UI.
    if (!manual && process.platform === 'win32') await settle(11_000);
    const { repair } = await readRepairStatus(stateDir);
    if (!repair || repair.id !== status?.id) return result;
    if (repair.phase === 'refreshed') kind = 'loaded';
  }
  await tell(kind, [status?.cacheId, status?.stamp ?? status?.id, kind, result.tag].join(':'), result.tag);
  return result;
}

export async function releaseStatus(stateDir, build, loadedRepair) {
  const root = updateDirectory(stateDir);
  const config = await readJson(join(root, 'config.json'));
  const status = await readJson(join(root, 'status.json')) ?? {};
  const { installed, pending: _pending, seen: _seen, pagesChecked: _checked, ...stored } = status;
  const channel = updateChannel(config?.channel);
  const check = updateChannel(stored.channel) === channel ? stored : { phase: 'idle', retryAt: stored.retryAt };
  let readyRelease;
  const entry = config?.app && await installedRenderer(config.app).catch(() => null);
  const target = await rollbackTarget(root, config, entry);
  const rollbackTag = target && sameBuild(target, await readJson(diagnosticsPath(stateDir)).catch(() => null)) ? target.tag : undefined;
  if (installed && installed.repository === config?.repository && installed.app === config?.app &&
      (!build || build === installed.bridgeBuild) && config?.app) {
    if (entry?.releaseId === installed.id && entry.revision === installed.revision) readyRelease = installed.id;
  }
  if (['available', 'failed'].includes(check.phase) && versionAtLeast(`v${entry?.version}`, check.tag)) {
    check.phase = 'current';
    delete check.reason;
  }
  return { configured: Boolean(config), enabled: Boolean(config?.enabled), autoInstall: automaticInstallation(config),
    manualInstall: true, ...check, channel, installed, installedVersion: entry?.revision && entry.version, readyRelease, rollbackTag,
    ...await readRepairStatus(stateDir, build, loadedRepair) };
}

export async function setAutomaticUpdates(stateDir, enabled, preference = 'enabled') {
  const root = updateDirectory(stateDir);
  return withProcessLock(join(root, 'preferences.pid'), async () => {
    const path = join(root, 'config.json');
    const config = await readJson(path);
    if (!config) return false;
    await writeJson(path, { ...config, autoInstall: automaticInstallation(config), [preference]: enabled });
    return true;
  });
}

export function setUpdateChannel(stateDir, channel) {
  if (!updateChannels.includes(channel)) return undefined;
  return withProcessLock(join(updateDirectory(stateDir), 'check.pid'),
    () => setAutomaticUpdates(stateDir, channel, 'channel'));
}

export function launchUpdateWorker(stateDir, args = [], worker = fileURLToPath(import.meta.url)) {
  const child = spawn(process.execPath, [worker, stateDir, ...args], { detached: true, stdio: 'ignore', windowsHide: true });
  child.on('error', () => {});
  child.unref();
  return child;
}

export function startReleaseMonitor(stateDir, worker = fileURLToPath(import.meta.url), pollInterval = 15_000) {
  const root = updateDirectory(stateDir);
  let child;
  let closed = false;
  let checking = false;
  let initialStamp;
  const verifier = createRepairVerifier();
  async function tick() {
    if (checking || child || closed) return;
    checking = true;
    try {
      if (await isSafeMode(stateDir)) return;
      const repair = await probeRepair(stateDir, verifier);
      const suffix = [];
      if (repair.phase === 'needs-repair') {
        if (initialStamp !== repair.stamp) {
          initialStamp = repair.stamp;
          return;
        }
        const prior = await readJson(join(root, 'repair.json'));
        if (!recoveryDue(repair, prior)) return;
        suffix.push('repair', repair.stamp);
      } else {
        initialStamp = undefined;
        if (repair.phase === 'waiting-for-kimi') return;
        const config = await readJson(join(root, 'config.json'));
        const status = await readJson(join(root, 'status.json'));
        if (!isDue(config, status)) return;
      }
      if (closed) return;
      child = launchUpdateWorker(stateDir, suffix, worker);
      child.once('close', () => { child = undefined; });
      child.on('error', () => { child = undefined; });
    } catch {
      // A later tick can retry reading the local configuration.
    } finally { checking = false; }
  }
  const timer = setInterval(tick, pollInterval).unref();
  void tick();
  return () => { closed = true; clearInterval(timer); verifier.close(); };
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try {
    if (!process.argv[2]) throw new Error('缺少 XTools 后台目录。');
    const base = resolve(process.argv[2]);
    const mode = process.argv[3];
    const result = mode === 'repair' || mode === 'repair-manual' ?
      await recoverDesktop(base, process.argv[4], { manual: mode === 'repair-manual' }) :
      await checkForRelease(base, { mode, approvedTag: process.argv[4] });
    if (['failed', 'rate-limited'].includes(result.phase)) process.exitCode = 1;
  } catch {
    process.exitCode = 1;
  }
}
