import { createHash } from 'node:crypto';
import { execFileSync, spawn } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { readFile, unlink } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { bridgeRequest, isCanaryProfile, liveBridge, readHelperEndpoint, windowsDesktopExecutable, writeAtomic } from './update-state.mjs';
import { isSafeMode } from './feature-settings.mjs';
import { windowsLoader, windowsStartup } from './windows-startup.mjs';
import { liveSupervisor, stopSupervisor } from './maintenance-supervisor.mjs';
import { canaryBuild } from '../src/compatibility.mjs';

const project = dirname(dirname(fileURLToPath(import.meta.url)));
const helperFiles = ['remote-auth.mjs', 'remote-bridge.mjs', 'release-updater.mjs', 'update-state.mjs', 'repair-state.mjs', 'repair-notice.mjs',
  'feature-settings.mjs', 'control-host.mjs', 'maintenance-supervisor.mjs', 'request-history.mjs', 'cli-import.mjs', 'cli-import-formats.mjs', 'cli-adapters.mjs', 'cli-handoff.mjs',
  'parallel.mjs', 'parallel-kap.mjs', 'parallel-files.mjs', 'parallel-runner.mjs', 'parallel-review.mjs', 'parallel-remote.mjs',
  'parallel-source.mjs', 'parallel-validation.mjs',
  'workflow-services.mjs', 'session-timing.mjs', 'kimi-config-repair.mjs', 'desktop-startup.mjs', 'runtime-platform.mjs', 'runtime-shortcuts.mjs'];
const helperSource = ['advisor-kap.mjs', 'feature-config.mjs', 'request-metrics.mjs', 'workspace.mjs', 'remote-identity.mjs', 'secret-redaction.mjs',
  'local-control.mjs', 'compatibility.mjs', 'cli-sources.mjs', 'remote-project.mjs', 'project-files.mjs'];

export function isWindowsDesktop(renderer) {
  return Boolean(windowsDesktopExecutable(renderer));
}

export function profileDirectory(canary = canaryBuild) {
  return join(homedir(), '.kimi-code-xtools', ...(canary ? ['canary'] : []), 'remote');
}

export async function bridgeStatus(base = profileDirectory()) {
  return (await liveBridge(base))?.health ?? null;
}

export async function bridgeReady() {
  return Boolean(await bridgeStatus());
}

export function npmCli() {
  const candidate = process.env.npm_execpath;
  if (candidate && existsSync(candidate)) return realpathSync(candidate);
  const bundled = join(dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js');
  return existsSync(bundled) ? realpathSync(bundled) : null;
}

export function dependencyRoots() {
  const require = createRequire(import.meta.url);
  return { ws: dirname(require.resolve('ws/package.json')), diff: dirname(require.resolve('diff/package.json')),
    'smol-toml': dirname(dirname(require.resolve('smol-toml'))) };
}

function getDependencies() {
  try {
    return dependencyRoots();
  } catch {
    const npm = npmCli();
    if (!npm) throw new Error('请从源码目录运行 npm ci，再安装 XTools。');
    execFileSync(process.execPath, [npm, 'ci', '--ignore-scripts', '--omit=dev', '--no-audit', '--no-fund'], {
      cwd: project, stdio: 'inherit', windowsHide: true,
    });
    return dependencyRoots();
  }
}

function background(file, args) {
  const child = spawn(file, args, { detached: true, stdio: 'ignore', windowsHide: true });
  child.on('error', () => {});
  child.unref();
  return child;
}

async function stopBridge(base, endpoint) {
  await bridgeRequest(endpoint, '/shutdown', 'POST').catch(() => {});
  for (let tries = 0; tries < 35; tries += 1) {
    if ((await readHelperEndpoint(base))?.secret !== endpoint.secret) return;
    await delay(100);
  }
  throw new Error('现有 XTools 后台未能退出。');
}

async function waitForBridge(base, matches = () => true) {
  for (let tries = 0; tries < 110; tries += 1) {
    const live = await liveBridge(base);
    if (live && await matches(live)) return live;
    await delay(100);
  }
  throw new Error('XTools 后台未在规定时间内就绪。');
}

export async function installBridge({ base = profileDirectory(), startup = windowsStartup } = {}) {
  if (await isSafeMode(base)) throw new Error('XTools 安全模式已开启。');
  mkdirSync(base, { recursive: true, mode: 0o700 });
  if (realpathSync(base) !== base) throw new Error('XTools 后台目录指向其他位置。');
  const roots = getDependencies();
  const modules = helperFiles.map((file) => readFileSync(join(project, 'scripts', file)));
  const sources = helperSource.map((file) => readFileSync(join(project, 'src', file)));
  const revision = createHash('sha256').update(Buffer.concat([...modules, ...sources, ...Object.values(roots).map(dir => readFileSync(join(dir, 'package.json')))])).digest('hex').slice(0, 16);
  const deployment = join(base, 'versions', revision);
  mkdirSync(deployment, { recursive: true, mode: 0o700 });
  if (realpathSync(deployment) !== deployment) throw new Error('XTools 后台版本路径无效。');
  const helpers = join(deployment, 'scripts');
  const config = join(deployment, 'src');
  for (const directory of [helpers, config]) {
    mkdirSync(directory, { recursive: true });
    if (realpathSync(directory) !== directory) throw new Error('XTools 后台版本路径无效。');
  }
  for (const [index, file] of helperSource.entries()) {
    const target = join(config, file);
    if (!existsSync(target)) writeFileSync(target, sources[index], { flag: 'wx', mode: 0o600 });
    else if (!readFileSync(target).equals(sources[index])) throw new Error(`XTools 后台文件内容不匹配：${file}`);
  }
  for (const [index, file] of helperFiles.entries()) {
    const target = join(helpers, file);
    if (!existsSync(target)) writeFileSync(target, modules[index], { flag: 'wx', mode: 0o600 });
    else if (!readFileSync(target).equals(modules[index])) throw new Error(`XTools 后台文件内容不匹配：${file}`);
  }
  const dependencies = {};
  for (const [name, source] of Object.entries(roots)) {
    const dependency = join(deployment, 'node_modules', name);
    mkdirSync(dependency, { recursive: true, mode: 0o700 });
    if (realpathSync(dependency) !== dependency) throw new Error('XTools 后台依赖目录指向其他位置。');
    cpSync(source, dependency, { recursive: true, force: false });
    dependencies[name] = dependency;
  }

  const entry = join(helpers, 'maintenance-supervisor.mjs');
  const { loader, contents } = windowsLoader(base, entry, revision);
  const oldLoader = await readFile(loader).catch((error) => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
  const prior = await liveBridge(base);
  const priorSupervisor = await liveSupervisor(base);
  let child;
  let retired = false;
  let registered = false;
  let changed = false;

  async function rollback() {
    if (changed) {
      if (oldLoader) await writeAtomic(loader, oldLoader);
      else await unlink(loader);
    }
    if (registered && !oldLoader) startup.unregister(isCanaryProfile(base));
    if (child) {
      const current = await liveSupervisor(base);
      if (current?.pid === child.pid) await stopSupervisor(base, current);
      else if (child.exitCode === null) child.kill();
    }
    if ((retired || child) && oldLoader) {
      startup.restart(loader);
      await waitForBridge(base, ({ health }) => !prior?.health.build || health.build === prior.health.build);
    }
  }

  try {
    if (priorSupervisor?.build !== revision) {
      if (priorSupervisor || prior) {
        if (priorSupervisor) await stopSupervisor(base, priorSupervisor);
        else await stopBridge(base, prior.endpoint);
        retired = true;
      }
      child = background(process.execPath, [entry, base, revision]);
    }
    await waitForBridge(base, async ({ health }) => health.build === revision &&
      (await liveSupervisor(base))?.pid === (child?.pid ?? priorSupervisor?.pid));
    startup.register(loader, isCanaryProfile(base));
    registered = true;
    await writeAtomic(loader, contents);
    changed = true;
    return { revision, rollback, dependencies };
  } catch (error) {
    try { await rollback(); } catch (failure) {
      throw new Error(`${error.message} 恢复原后台失败：${failure.message}`);
    }
    throw error;
  }
}

export async function uninstallBridge({ base = profileDirectory(), startup = windowsStartup } = {}) {
  startup.unregister(isCanaryProfile(base));
  const supervisor = await liveSupervisor(base);
  if (supervisor) await stopSupervisor(base, supervisor);
  const current = await liveBridge(base);
  if (current) await stopBridge(base, current.endpoint);
}
