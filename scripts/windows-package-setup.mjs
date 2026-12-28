import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cp, mkdir, mkdtemp, readFile, realpath, rename, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { configureTerminal, inspectDesktop, installDesktopWithElevation, setDesktopSafe, uninstallWindowsDesktop } from './payload/scripts/desktop.mjs';
import { doctor } from './payload/scripts/desktop-doctor.mjs';
import { isWindowsDesktop, profileDirectory } from './payload/scripts/desktop-bridge-install.mjs';
import { offlineCachePath } from './payload/scripts/repair-state.mjs';
import { discoverKimi } from './payload/scripts/runtime-platform.mjs';
import { releaseChannel } from './payload/scripts/release-updater.mjs';
import { readJson, updateDirectory, withProcessLock, writeJson } from './payload/scripts/update-state.mjs';

const script = fileURLToPath(import.meta.url);
const bundle = dirname(script);
const bundledRuntime = join(bundle, 'runtime');
const info = await readJson(join(bundle, 'release.json'));
const canary = releaseChannel(info.release.tag) === 'canary';
const defaultBase = profileDirectory(canary);

async function packageTarget(input) {
  if (!canary) return input;
  const target = await discoverKimi({ app: input, platform: 'win32', canaryOnly: true });
  return dirname(target.file);
}

export async function prepareRuntime() {
  const parent = join(dirname(defaultBase), 'runtime');
  await mkdir(parent, { recursive: true });
  if (await realpath(parent) !== parent) throw new Error('运行环境目录指向其他位置。');
  const directory = join(parent, `node-${info.node.version}-win-x64`);
  const binary = join(directory, 'node.exe');
  const ready = await withProcessLock(join(parent, 'install-runtime.pid'), async () => {
    const existing = await realpath(directory).catch((error) => {
      if (error.code !== 'ENOENT') throw error;
      return null;
    });
    if (existing && existing !== directory) throw new Error('运行环境版本目录指向其他位置。');
    if (!existing) {
      const staged = await mkdtemp(join(parent, 'staging-'));
      const distribution = join(staged, 'node');
      try {
        await cp(bundledRuntime, distribution, { recursive: true, force: false, errorOnExist: true });
        const digest = createHash('sha256').update(await readFile(join(distribution, 'node.exe'))).digest('hex');
        if (digest !== info.node.sha256) throw new Error('安装包运行环境校验失败。');
        await rename(distribution, directory);
      } finally {
        if (await realpath(staged).catch(() => null) === staged) await rm(staged, { recursive: true, force: true });
      }
    } else {
      const digest = createHash('sha256').update(await readFile(binary)).digest('hex');
      if (digest !== info.node.sha256) throw new Error('已安装的运行环境校验失败。');
    }
    return binary;
  });
  if (!ready) throw new Error('另一个 XTools 安装任务正在准备运行环境。');
  return ready;
}

export async function installPackage(input, { base = defaultBase, startup, repair = false } = {}) {
  const cache = repair && await readJson(offlineCachePath(base)).catch(() => null);
  const desktop = inspectDesktop(!input && cache?.app ? cache.app : await packageTarget(input));
  if (!isWindowsDesktop(desktop.directory)) throw new Error('请选择 Windows 版 Kimi Code Desktop 的安装目录。');
  if (repair && cache?.app === desktop.directory && cache.releaseId && cache.releaseId !== info.release.id) {
    throw new Error('请用已安装版本的 Repair.cmd。Use Repair.cmd from the installed version.');
  }
  const updates = updateDirectory(base);
  const installed = await withProcessLock(join(updates, 'check.pid'), async () => {
    const receipt = await installDesktopWithElevation(desktop.directory, { base, startup, releaseId: info.release.id });
    try {
      const configPath = join(updates, 'config.json');
      const configured = await readJson(configPath);
      const { repository, remote } = info;
      const app = receipt.directory;
      if (!configured) await writeJson(configPath, { enabled: false, autoInstall: false, repository, remote, app,
        ...(canary ? { channel: 'canary' } : {}) });
      if (!configured || (configured.repository === repository && configured.app === app)) {
        const { revision, bridgeBuild } = receipt;
        const { tag } = info.release;
        const current = { ...info.release, commit: info.commit, repository, app, revision, bridgeBuild };
        const channel = configured ? configured.channel : canary ? 'canary' : undefined;
        await writeJson(join(updates, 'status.json'), { phase: 'installed', tag, channel, installed: current, checkedAt: Date.now() });
      }
    } catch {
      console.warn('安装已完成，未能保存 Release 更新来源。');
    }
    return receipt;
  });
  if (!installed) throw new Error('XTools 正在检查更新，请稍后再试。');
  return installed;
}

export async function removePackage(input, { base = defaultBase, startup } = {}) {
  const target = !input && (await readJson(offlineCachePath(base)))?.app || await packageTarget(input);
  const removed = await withProcessLock(join(updateDirectory(base), 'check.pid'), () => uninstallWindowsDesktop(target, { base, startup }));
  if (!removed) throw new Error('XTools 正在检查更新，请稍后再试。');
  return removed;
}

const usage = 'Install.cmd [--status | --safe on|off|status | --terminal on|off] [--app "Kimi Code Desktop directory"]\n' +
  'Repair.cmd / Uninstall.cmd [--app "Kimi Code Desktop directory"]';

export async function maintainPackage(input, command, mode, { base = defaultBase, startup } = {}) {
  const status = command === '--status' || (command === '--safe' && mode === 'status');
  if (!status && (!['--safe', '--terminal'].includes(command) || !['on', 'off'].includes(mode))) throw new Error(usage);
  const cached = () => readJson(offlineCachePath(base)).catch(() => null);
  if (status) {
    const target = !input && (await cached())?.app || await packageTarget(input);
    const { loader, safe, helper, terminal } = await doctor(target, { base });
    return { loader, safe, helperRunning: helper.running, terminalInstalled: terminal.installed };
  }
  const result = await withProcessLock(join(updateDirectory(base), 'check.pid'), async () => {
    const cache = await cached();
    if (!cache?.app || cache.releaseId !== info.release.id || (input && inspectDesktop(input).directory !== cache.app)) {
      throw new Error('请使用与当前安装匹配的包和目录。Use the matching installed package and Desktop directory.');
    }
    const options = { base, startup, releaseId: info.release.id };
    if (command === '--safe') return setDesktopSafe(cache.app, mode === 'on', options);
    return configureTerminal(cache.app, mode, options);
  });
  if (!result) throw new Error('XTools 正在检查更新，请稍后再试。');
  return result;
}

async function main() {
  const args = process.argv.slice(2);
  const action = ['install', 'repair', 'uninstall'].includes(args[0]) ? args.shift() : 'install';
  if (args.length === 1 && args[0] === '--help') {
    console.log(usage);
    return;
  }
  const flags = args.slice();
  const command = action === 'install' && ['--status', '--safe', '--terminal'].includes(flags[0]) ? flags.shift() : null;
  const mode = command && command !== '--status' ? flags.shift() : undefined;
  if (command && command !== '--status' && !['on', 'off'].includes(mode) && !(command === '--safe' && mode === 'status')) throw new Error(usage);
  if (flags.length && (flags.length !== 2 || flags[0] !== '--app' || !flags[1])) throw new Error(usage);
  const input = flags[1];
  if (process.platform !== 'win32' || process.arch !== 'x64') throw new Error('此安装包适用于 Windows x64。');
  if (action === 'uninstall') {
    await removePackage(input);
    console.log('XTools 已卸载。请重开 Kimi Code Desktop。\nXTools removed. Reopen Kimi Code Desktop.');
    return;
  }
  if (command === '--status' || mode === 'status') {
    console.log(JSON.stringify(await maintainPackage(input, command, mode), null, 2));
    return;
  }
  if (command === '--safe' && mode === 'on') {
    await maintainPackage(input, command, mode);
    console.log('安全模式已开启。请重开客户端。\nSafe mode enabled. Reopen Kimi Code Desktop.');
    return;
  }
  const runtime = await prepareRuntime();
  if (await realpath(process.execPath) !== runtime) {
    const code = await new Promise((resolve, reject) => {
      const child = spawn(runtime, [script, action, ...args], { stdio: 'inherit', windowsHide: true });
      child.once('error', reject);
      child.once('exit', resolve);
    });
    process.exitCode = code ?? 1;
    return;
  }
  if (command) {
    const result = await maintainPackage(input, command, mode);
    if (result.safe) console.log('设置已保存。退出安全模式后应用。\nSaved. Exit safe mode to apply.');
    else if (command === '--terminal' && mode === 'on' && !result.installed) {
      throw new Error('无法启用终端。请检查远控依赖及客户端兼容性。\nTerminal unavailable. Check remote features and Desktop compatibility.');
    } else console.log('设置已应用。请重开客户端。\nApplied. Reopen Kimi Code Desktop.');
    return;
  }
  await installPackage(input, { repair: action === 'repair' });
  console.log(action === 'repair' ? `XTools ${info.release.tag} 已修复。请重开 Kimi Code Desktop。` :
    `XTools ${info.release.tag} 已安装。请重开 Kimi Code Desktop。`);
  console.log('Reopen Kimi Code Desktop to load XTools.');
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try { await main(); }
  catch (error) { console.error(error.message); process.exitCode = 1; }
}
