import { execFile, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { liveBridge, readJson, rendererBuild, updateDirectory, withProcessLock, writeJson } from './update-state.mjs';
import { cacheSource, offlineCachePath, probeRepair, readRepairStatus } from './repair-state.mjs';
import { isSafeMode } from './feature-settings.mjs';

const execute = promisify(execFile);
export const checkInterval = 6 * 60 * 60_000;
const commandsEnv = { GH_PROMPT_DISABLED: '1', GH_NO_UPDATE_NOTIFIER: '1', GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'Never' };

function command(file, args, { cwd, timeout = 60_000 } = {}) {
  const env = { ...process.env, ...commandsEnv };
  for (const key of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR',
    'GIT_OBJECT_DIRECTORY', 'GIT_ALTERNATE_OBJECT_DIRECTORIES', 'GIT_CONFIG_PARAMETERS', 'GIT_CONFIG_COUNT']) delete env[key];
  return execute(file, args, { cwd, env, windowsHide: true, timeout, maxBuffer: 2 * 1024 * 1024 });
}

export function githubOrigin(url) {
  const origin = url.trim().match(/^(https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/i);
  if (!origin || [origin[2], origin[3]].some((part) => part === '.' || part === '..')) return null;
  const repository = `${origin[2]}/${origin[3]}`;
  const remote = origin[1].startsWith('https:') ? `https://github.com/${repository}.git` : `git@github.com:${repository}.git`;
  return { repository, remote };
}

export function repositoryOrigin(cwd) {
  return command('git', ['remote', 'get-url', 'origin'], { cwd }).then(({ stdout }) => githubOrigin(stdout));
}

function formalRelease(value) {
  if (value?.draft || value?.prerelease) return null;
  if (!Number.isSafeInteger(value?.id) || value.id < 1 || typeof value.tag_name !== 'string' ||
      !value.tag_name || !Number.isFinite(Date.parse(value.published_at))) throw new Error('GitHub Release 信息不完整。');
  return { id: String(value.id), tag: value.tag_name, publishedAt: value.published_at };
}

export async function latestRelease(config, run = command) {
  const repo = `repos/${config.repository}`;
  const api = (path) => run('gh', ['api', '--hostname', 'github.com', path]);
  let response;
  try {
    response = await api(repo + '/releases/latest');
  } catch (error) {
    if (String(error.stderr).includes('HTTP 404')) {
      try { await api(repo); return null; } catch {}
    }
    throw new Error('无法查询 GitHub Release。请检查 gh 登录、仓库权限和网络连接。');
  }
  return formalRelease(JSON.parse(response.stdout));
}

export async function checkoutRelease(root, config, release, run = command) {
  await mkdir(root, { recursive: true });
  if (await realpath(root) !== root) throw new Error('Release 目录指向其他位置。');
  const ref = `refs/tags/${release.tag}`;
  await run('git', ['check-ref-format', ref]).catch(() => { throw new Error('GitHub Release tag 无效。'); });
  const directory = await mkdtemp(join(root, `release-${release.id}-`));
  const git = (args) => run('git', [`--git-dir=${join(directory, '.git')}`, `--work-tree=${directory}`,
    '-c', `core.hooksPath=${join(directory, '.git', 'xtools-empty-hooks')}`, ...args],
  { cwd: directory, timeout: 120_000 });
  try {
    await run('git', ['init', '--quiet', '--template=', '--', directory], { cwd: directory });
    try {
      await git(['fetch', '--quiet', '--no-tags', '--depth=1', '--', config.remote, ref]);
    } catch {
      throw new Error(`无法拉取 Release tag ${release.tag}。请检查 Git 登录和 tag 是否存在。`);
    }
    const { stdout } = await git(['rev-parse', '--verify', 'FETCH_HEAD^{commit}']);
    const commit = stdout.trim();
    if (!/^[a-f0-9]{40}$/.test(commit)) throw new Error('无法确认 Release tag 对应的提交。');
    await git(['checkout', '--quiet', '--detach', commit]);
    const project = await readJson(join(directory, 'package.json'));
    if (project?.name !== 'kimi-code-xtools' || project.xtoolsReleaseProtocol !== 1) {
      throw new Error(`Release ${release.tag} 不包含兼容的自动更新安装器。`);
    }
    await run(process.execPath, [config.npm, 'ci', '--ignore-scripts', '--omit=dev', '--no-audit', '--no-fund'],
      { cwd: directory, timeout: 180_000 }).catch(() => { throw new Error('无法安装 Release 的锁定依赖。'); });
    return { directory, commit };
  } catch (error) {
    const checked = await realpath(directory).catch(() => null);
    if (checked === directory && dirname(checked) === root) await rm(checked, { recursive: true, force: true }).catch(() => {});
    throw error;
  }
}

async function installRelease(stateDir, config, release, checkout) {
  const receipt = join(checkout.directory, 'xtools-install-result.json');
  try {
    await command(process.execPath, [join(checkout.directory, 'scripts', 'desktop.mjs'), 'release-install',
      '--app', config.app, '--result', receipt, '--release-id', release.id, '--state-dir', stateDir],
    { cwd: checkout.directory, timeout: 7 * 60_000 });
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
  return entry.releaseId === release.id && entry.revision === receipt.revision &&
    bridge?.health.build === receipt.bridgeBuild;
}

async function installedRelease(stateDir, config, release, commit, receipt) {
  if (!(await verifyInstallation(stateDir, config, release, receipt))) return null;
  return { ...release, commit, revision: receipt.revision, bridgeBuild: receipt.bridgeBuild,
    repository: config.repository, app: config.app };
}

async function recoverRelease(stateDir, config, pending) {
  if (!pending || pending.app !== config.app || pending.repository !== config.repository) return null;
  const entry = await installedRenderer(config.app);
  if (entry.releaseId !== pending.release.id) return null;
  const cache = await readJson(offlineCachePath(stateDir));
  if (cache?.releaseId !== entry.releaseId || cache.revision !== entry.revision || cache.bridgeBuild !== entry.bridgeBuild) return null;
  return installedRelease(stateDir, config, pending.release, pending.commit, { ...entry, directory: config.app });
}

function alreadyInstalled(installed, release) {
  return installed && (installed.id === release.id || installed.tag === release.tag ||
    Date.parse(installed.publishedAt) > Date.parse(release.publishedAt));
}

export async function checkForRelease(stateDir, {
  lookup = latestRelease, checkout = checkoutRelease, install = installRelease, verify = verifyInstallation, force = false,
} = {}) {
  const root = updateDirectory(stateDir);
  const settings = join(root, 'config.json');
  const status = join(root, 'status.json');
  const result = await withProcessLock(join(root, 'check.pid'), async () => {
    if (await isSafeMode(stateDir)) return { phase: 'disabled' };
    const config = await readJson(settings);
    if (!config) return { phase: 'unconfigured' };
    if (!config.enabled && !force) return { phase: 'disabled' };
    const previous = await readJson(status) ?? {};
    if (!force && previous.phase !== 'installing' && Date.now() - (previous.checkedAt ?? 0) < checkInterval) return previous;
    const checkedAt = Date.now();
    const stable = { installed: previous.installed, checkedAt };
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
      if (!entry.revision) throw new Error('找不到当前的 XTools 加载入口。');
      const recovered = await recoverRelease(stateDir, config, previous.pending);
      if (recovered) return await finish({ phase: 'installed', tag: recovered.tag, installed: recovered });
      await finish({ phase: 'checking' });
      release = await lookup(config);
      if (!release) return await finish({ phase: 'no-release' });
      const current = previous.installed;
      if (current?.app === config.app && current.repository === config.repository && alreadyInstalled(current, release)) {
        return await finish({ phase: 'current', tag: release.tag });
      }
      if (!config.enabled) return await finish({ phase: 'available', tag: release.tag });
      const candidate = await checkout(join(root, 'releases'), config, release);
      const latestConfig = await readJson(settings);
      if (await isSafeMode(stateDir) || JSON.stringify(latestConfig) !== JSON.stringify(config)) return await finish({ phase: 'config-changed' });
      installing = { release, commit: candidate.commit, app: config.app, repository: config.repository };
      await finish({ phase: 'installing', tag: release.tag, pending: installing });
      const receipt = await install(stateDir, config, release, candidate);
      if (!(await verify(stateDir, config, release, receipt))) throw new Error('新版客户端入口与新后台未能通过联合验证。');
      return await finish({ phase: 'installed', tag: release.tag,
        installed: { ...release, commit: candidate.commit, revision: receipt.revision, bridgeBuild: receipt.bridgeBuild,
          repository: config.repository, app: config.app } });
    } catch (error) {
      const recovered = await recoverRelease(stateDir, config, installing).catch(() => null);
      if (recovered) return finish({ phase: 'installed', tag: recovered.tag, installed: recovered });
      return finish({ phase: 'failed', tag: release?.tag, reason: reasonOf(error) });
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
    throw new Error(result?.error ?? '离线修复进程未成功完成。');
  }
  return readJson(receipt);
}

export async function checkForRepair(stateDir, expectedStamp, { install = restoreFromCache } = {}) {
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
    if (previous?.phase === 'failed' && previous.stamp === stamp && attemptedAt - previous.attemptedAt < checkInterval) return previous;
    let status;
    try {
      const receipt = await install(stateDir, cache, stamp, id);
      if (receipt?.skipped) return { phase: 'skipped' };
      const entry = await installedRenderer(cache.app);
      const bridge = await liveBridge(stateDir);
      if (receipt?.repairId !== id || entry.repairId !== id || entry.revision !== cache.revision ||
          entry.releaseId !== cache.releaseId || bridge?.health.build !== cache.bridgeBuild ||
          (await probeRepair(stateDir)).phase !== 'healthy') throw new Error('离线修复后入口、资源或后台未能通过回读验证。');
      status = { phase: 'pending-refresh', id, cacheId: cache.id, attemptedAt };
    } catch (error) {
      status = { phase: 'failed', cacheId: cache.id, stamp, attemptedAt, reason: reasonOf(error) };
    }
    await writeJson(record, status);
    return status;
  });
  return result ?? { phase: 'busy' };
}

export async function releaseStatus(stateDir, build, loadedRepair) {
  const root = updateDirectory(stateDir);
  const config = await readJson(join(root, 'config.json'));
  const status = await readJson(join(root, 'status.json')) ?? {};
  const { installed, pending: _pending, ...check } = status;
  let readyRelease;
  if (installed?.repository === config?.repository && installed?.app === config?.app &&
      (!build || build === installed?.bridgeBuild) && config?.app) {
    const entry = await installedRenderer(config.app).catch(() => null);
    if (entry?.releaseId === installed.id && entry.revision === installed.revision) readyRelease = installed.id;
  }
  return { configured: Boolean(config), enabled: Boolean(config?.enabled), ...check, installed, readyRelease,
    ...await readRepairStatus(stateDir, build, loadedRepair) };
}

export async function setAutomaticUpdates(stateDir, enabled) {
  const path = join(updateDirectory(stateDir), 'config.json');
  const config = await readJson(path);
  if (!config) return false;
  if (config.enabled !== enabled) await writeJson(path, { ...config, enabled });
  return true;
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
  async function tick() {
    if (checking || child || closed) return;
    checking = true;
    try {
      if (await isSafeMode(stateDir)) return;
      const repair = await probeRepair(stateDir);
      const suffix = [];
      if (repair.phase === 'needs-repair') {
        if (initialStamp !== repair.stamp) {
          initialStamp = repair.stamp;
          return;
        }
        const prior = await readJson(join(root, 'repair.json'));
        if (prior?.phase === 'failed' && prior.stamp === repair.stamp && Date.now() - prior.attemptedAt < checkInterval) return;
        suffix.push('repair', repair.stamp);
      } else {
        initialStamp = undefined;
        if (repair.phase === 'waiting-for-kimi') return;
        const config = await readJson(join(root, 'config.json'));
        if (!config?.enabled) return;
        const status = await readJson(join(root, 'status.json'));
        if (status?.phase !== 'installing' && Date.now() - (status?.checkedAt ?? 0) < checkInterval) return;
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
  return () => { closed = true; clearInterval(timer); };
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try {
    if (!process.argv[2]) throw new Error('缺少 XTools 后台目录。');
    const base = resolve(process.argv[2]);
    const result = process.argv[3] === 'repair' ? await checkForRepair(base, process.argv[4])
      : await checkForRelease(base, { force: process.argv[3] === 'check' });
    if (result.phase === 'failed') process.exitCode = 1;
  } catch {
    process.exitCode = 1;
  }
}
