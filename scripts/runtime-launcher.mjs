import { execFile, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { chmod, mkdir, readFile, realpath, stat, unlink } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Script } from 'node:vm';
import { connectCdp, createRuntimeAttachment, isRendererTarget, localDebuggerAddress } from './runtime-cdp.mjs';
import { discoverKimi, ownsDebugPort, sameWindowsPath, verifyPortableEntry, windowsDebugIdentity, windowsDesktopRunning } from './runtime-platform.mjs';
import { setWindowsShortcut } from './runtime-shortcuts.mjs';
import { createDesktopStartup } from './desktop-startup.mjs';
import { desktopInstances, kimiDirectory } from './remote-auth.mjs';
import { canaryBuild } from '../src/compatibility.mjs';
import { startMaintenanceSupervisor } from './maintenance-supervisor.mjs';
import { diagnosticsPath, isSafeMode, readFeatures, setSafeMode } from './feature-settings.mjs';
import { acquireProcessLock, inspectProcessLock, isCanaryProfile, liveBridge, readJson, writeAtomic, writeJson } from './update-state.mjs';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const runtimeHome = (platform = process.platform, canary = false) => join(homedir(), '.kimi-code-xtools',
  ...(canary ? ['canary'] : []), ...(platform === 'win32' ? ['portable'] : []), 'remote');
const launchFile = (base) => join(base, 'runtime-instance.json');
const lockFile = (base) => join(base, 'runtime.pid');
const safeOpen = '请正常退出 Kimi Code，再从 XTools 启动入口重开。';

export function desktopEntry(executable) {
  if (!executable.startsWith('/') || /[\r\n\0]/.test(executable)) throw new Error('无效的启动入口路径。');
  const exec = executable.replace(/["$\x60\\]/g, (character) => '\\' + character).replaceAll('\\', '\\\\').replaceAll('%', '%%');
  return ['[Desktop Entry]', 'Type=Application', 'Name=Kimi XTools', 'Exec="' + exec + '"', 'Terminal=false',
    'Categories=Development;', 'StartupNotify=true', ''].join('\n');
}

async function setDesktopEntry(wrapper, install, app, startMenu, canary) {
  if (process.platform === 'win32') return setWindowsShortcut({ wrapper, app, install, startMenu, canary });
  if (startMenu) throw new Error('此开始菜单入口适用于 Windows。');
  if (process.platform !== 'linux') throw new Error('.desktop 入口适用于 Linux。');
  const folder = join(process.env.XDG_DATA_HOME || join(homedir(), '.local', 'share'), 'applications');
  const path = join(folder, 'kimi-code-xtools.desktop');
  if (install) {
    if (!wrapper) throw new Error('请从解压后的 kimi-xtools 启动器运行此命令。');
    await mkdir(folder, { recursive: true });
    await writeAtomic(path, desktopEntry(await realpath(wrapper)));
  } else {
    await unlink(path).catch((error) => { if (error.code !== 'ENOENT') throw error; });
  }
  return path;
}

function reportLauncherError(message) {
  if (process.platform === 'darwin') {
    execFile('/usr/bin/osascript', ['-e', 'on run argv', '-e', 'display notification (item 1 of argv) with title "Kimi XTools"',
      '-e', 'end run', message], { timeout: 4_000 }, () => {});
  } else if (process.platform === 'linux') {
    execFile('notify-send', ['Kimi XTools', message], { timeout: 4_000 }, () => {});
  }
}

async function privateDirectory(base) {
  await mkdir(base, { recursive: true, mode: 0o700 });
  const path = await realpath(base);
  if (process.platform === 'win32' ? !sameWindowsPath(path, base) : path !== base) throw new Error('XTools 运行目录指向其他位置。');
  if (process.getuid && (await stat(base)).uid !== process.getuid()) throw new Error('XTools 运行目录不属于当前用户。');
  if (process.platform !== 'win32') await chmod(base, 0o700);
}

async function loadBundle(path, previous) {
  const file = await stat(path);
  const stamp = file.mtimeMs + ':' + file.size;
  if (previous?.stamp === stamp) return previous;
  if (!file.isFile() || file.size > 12 * 1024 * 1024) throw new Error('XTools 运行时资源无效。');
  const content = await readFile(path, 'utf8');
  new Script(content, { filename: path });
  return { stamp, content, revision: createHash('sha256').update(content).digest('hex').slice(0, 16) };
}

function launchNative(app) {
  const child = spawn(app.file, ['--remote-debugging-address=127.0.0.1', '--remote-debugging-port=0', '--enable-logging=stderr'],
    { cwd: dirname(app.file), stdio: ['ignore', 'ignore', 'pipe'], detached: app.format === 'windows', windowsHide: true });
  const exited = new Promise((resolve) => { child.once('exit', resolve); child.once('error', resolve); });
  const debugUrl = new Promise((resolve, reject) => {
    let buffer = '';
    let found = false;
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (text) => {
      if (found) return;
      buffer = (buffer + text).slice(-4_096);
      const endpoint = buffer.match(/DevTools listening on (ws:\/\/[^\s]+)/)?.[1];
      if (endpoint && localDebuggerAddress(endpoint)) { found = true; resolve(endpoint); }
    });
    child.once('error', reject);
    child.once('exit', () => reject(new Error('Kimi Code 在调试端点就绪前退出。' + safeOpen)));
  });
  return { child, exited, debugUrl };
}

async function waitUntil(urlPromise, maxMs) {
  const timer = new AbortController();
  try {
    return await Promise.race([urlPromise, delay(maxMs, null, { signal: timer.signal }).then(() => {
      throw new Error('未获取到新 Kimi Code 实例的本机调试端点。' + safeOpen);
    })]);
  } finally { timer.abort(); }
}

async function reuse(base, app, revision, platform, owns, log) {
  const portable = platform === 'win32';
  for (let attempt = 0; attempt < 24; attempt++) {
    if (await isSafeMode(base)) throw new Error('XTools 正处于安全模式。');
    const state = await readJson(launchFile(base));
    const lock = portable ? await inspectProcessLock(lockFile(base)) : { state: 'active',
      pid: Number(await readFile(lockFile(base), 'utf8').catch(() => '')) };
    const endpoint = localDebuggerAddress(state?.url);
    const same = portable ? sameWindowsPath(state?.file, app.file) : state?.file === app.file;
    if (lock.state === 'active' && state?.launcher === lock.pid && endpoint && same &&
        await owns(state.pid, Number(endpoint.port), platform, { ...state, address: endpoint.hostname })) {
      const cdp = await connectCdp(endpoint.href);
      try {
        const { targetInfos } = await cdp.call('Target.getTargets');
        const target = targetInfos.find((value) => isRendererTarget(value, true));
        if (target) {
          const { sessionId } = await cdp.call('Target.attachToTarget', { targetId: target.targetId, flatten: true });
          await cdp.call('Page.bringToFront', undefined, sessionId).catch(() => {});
        }
      } finally { cdp.close(); }
      log(state.revision === revision ? '已复用正在运行的 Kimi Code XTools。' : '现有 Kimi Code 正在运行另一版 XTools。' + safeOpen);
      return { reused: true };
    }
    await delay(250);
  }
  throw new Error('已有 XTools 启动器正在运行，但无法确认可复用的客户端。' + safeOpen);
}

export async function launchRuntime({ app, platform = process.platform, base = runtimeHome(platform),
  bundlePath = join(root, 'dist', 'runtime.js'), owns = ownsDebugPort, launch = launchNative,
  instances = () => desktopInstances(kimiDirectory()), log = console.log, signal, tickMs = 1500 } = {}) {
  const portable = platform === 'win32';
  if (portable) await verifyPortableEntry(app);
  await privateDirectory(base);
  const bundleFile = await realpath(bundlePath);
  let bundle = await loadBundle(bundleFile);
  if (await isSafeMode(base)) throw new Error('XTools 正处于安全模式。用启动器的 --enable 恢复增强。');
  const release = await acquireProcessLock(lockFile(base));
  if (!release) return reuse(base, app, bundle.revision, platform, owns, log);
  let helper, processState, client, attachment;
  let reported;
  let hasRun = false;
  const ended = new AbortController();
  const stop = AbortSignal.any([ended.signal, ...(signal ? [signal] : [])]);
  async function startHelper() {
    if (helper) return;
    helper = await startMaintenanceSupervisor({ stateDir: base, build: bundle.revision, launcher: true,
      startupLauncher: portable ? { app: app.file, bundle: bundleFile } : undefined });
    if (!helper) throw new Error('无法启动这个用户的 XTools 后台。');
    if (!await helper.recover()) throw new Error('XTools 维护后台未就绪。');
  }
  const report = (message) => { if (reported !== message) { reported = message; log(message); } };
  try {
    if ((portable && await windowsDesktopRunning(app.file)) || (await instances()).length > 0) {
      throw new Error('Kimi Code 已在运行，当前窗口没有本启动器验证的调试端口。' + safeOpen);
    }
    await startHelper();
    stop.throwIfAborted();
    processState = launch(app);
    const pid = processState.child.pid;
    void processState.exited.then(() => ended.abort());
    const raw = await waitUntil(processState.debugUrl, 25_000);
    const url = localDebuggerAddress(raw);
    const port = Number(url?.port);
    const owner = { launcher: process.pid, pid, file: app.file, address: url?.hostname };
    const identity = portable && url ? await windowsDebugIdentity({ ...owner, port }) : null;
    if (!url || (portable ? !identity : !await owns(pid, port, platform))) {
      throw new Error('未能验证本机调试端点的进程归属。' + safeOpen);
    }
    stop.throwIfAborted();
    const record = { ...owner, url: url.href, started: identity?.started, revision: bundle.revision };
    await writeJson(launchFile(base), record);
    while (!stop.aborted) {
      if (await isSafeMode(base)) { report('XTools 已停止增强，官方 Kimi Code 可继续运行。'); break; }
      try {
        await startHelper();
        const next = await loadBundle(bundleFile, bundle).catch(() => bundle);
        if (next !== bundle) {
          bundle = next;
          await writeJson(launchFile(base), { ...record, revision: bundle.revision });
        }
        if (!client?.open) {
          if (portable) await verifyPortableEntry(app);
          if (!await owns(pid, port, platform, record)) throw new Error('调试端点已丢失。' + safeOpen);
          client?.close();
          client = await connectCdp(url.href);
          attachment = createRuntimeAttachment(client);
        }
        const preferences = await readFeatures(base);
        const states = await attachment.update(bundle.content, { revision: bundle.revision, desktopVersion: app.version ?? identity?.version,
          runtime: true, portable, canary: isCanaryProfile(base), terminal: false, settings: preferences.settings });
        if (states.some((state) => state.phase === 'running')) {
          hasRun = true;
          report('Kimi Code 已加载 XTools ' + bundle.revision.slice(0, 8) + '。');
        }
      } catch (error) {
        report('XTools 正在等待本机客户端恢复。' + error.message);
      }
      await delay(tickMs, null, { signal: stop }).catch(() => {});
    }
    if (!hasRun && !signal?.aborted) report('Kimi Code 未完成运行时加载。' + safeOpen);
    return { reused: false, loaded: hasRun };
  } finally {
    if (client?.open) await attachment?.dispose();
    client?.close();
    await helper?.close();
    await unlink(launchFile(base)).catch(() => {});
    await release();
    // Disposing the enhancement must never terminate the official client's tasks.
    processState?.child.stderr?.unref?.();
    processState?.child.unref();
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  let wrapper;
  try {
    const values = process.argv.slice(2);
    const take = (flag) => {
      const index = values.indexOf(flag);
      if (index === -1) return undefined;
      const value = values[index + 1];
      if (!value || value.startsWith('--')) throw new Error(flag + ' 需要一个路径参数。');
      values.splice(index, 2);
      return value;
    };
    const app = take('--app');
    const bundle = take('--bundle') ?? join(root, 'dist', 'runtime.js');
    wrapper = take('--wrapper');
    const shortcut = values[0]?.match(/^--(remove-)?(desktop|start-menu)-entry$/);
    if (values.length > 1 || (values.length && !shortcut &&
        !['--enable', '--safe', '--status', '--verify-package', '--inspect', '--remove-login-entry', '--login'].includes(values[0]))) {
      throw new Error('用法：runtime-launcher [--app 路径] [--bundle 文件] [--enable | --safe | --status | --inspect | --[remove-]desktop-entry | --[remove-]start-menu-entry | --remove-login-entry]');
    }
    const target = canaryBuild ? 'canary' : 'stable';
    const packaged = (await readJson(join(root, 'package.json')))?.xtoolsDesktopTarget;
    if (packaged && packaged !== target) throw new Error('启动器与兼容策略不匹配。Launcher target mismatch.');
    const base = runtimeHome(process.platform, canaryBuild);
    if (values.includes('--verify-package')) {
      const data = await loadBundle(bundle);
      console.log(JSON.stringify({ revision: data.revision, platform: process.platform, arch: process.arch }));
    } else if (values.includes('--login')) {
      // The normal launcher must survive the minimized shortcut process exiting.
      if (process.platform !== 'win32' || !app || wrapper) throw new Error('无效的 Windows 登录启动入口。');
      const child = spawn(process.execPath, [fileURLToPath(import.meta.url), '--bundle', bundle, '--app', app],
        { detached: true, windowsHide: true, stdio: 'ignore' });
      await once(child, 'spawn');
      child.unref();
    } else if (shortcut) {
      console.log(await setDesktopEntry(wrapper, !shortcut[1], app, shortcut[2] === 'start-menu', canaryBuild));
    } else if (values.includes('--remove-login-entry')) {
      if (process.platform !== 'win32') throw new Error('此开机启动入口适用于 Windows。');
      await createDesktopStartup({ stateDir: base, portable: true }).removePortable();
    } else if (values.includes('--safe') || values.includes('--enable')) {
      await privateDirectory(base);
      await setSafeMode(base, values.includes('--safe'));
      if (values.includes('--enable')) console.log('安全模式已关闭，从 XTools 启动入口重新打开客户端后生效。');
    } else if (values.includes('--status')) {
      const [state, diagnostics, helper] = await Promise.all([readJson(launchFile(base)), readJson(diagnosticsPath(base)), liveBridge(base)]);
      const renderer = state && helper && diagnostics?.revision === state.revision ? diagnostics.revision : undefined;
      console.log(JSON.stringify({ safe: await isSafeMode(base), launcher: state?.revision, renderer,
        desktopVersion: diagnostics?.desktopVersion, helperReady: Boolean(helper) }));
    } else {
      const installation = await discoverKimi({ app, target });
      if (values.includes('--inspect')) console.log(JSON.stringify(installation));
      else {
        const shutdown = new AbortController();
        for (const name of ['SIGINT', 'SIGTERM']) process.once(name, () => shutdown.abort());
        const state = await launchRuntime({ app: installation, base, bundlePath: bundle, signal: shutdown.signal,
          log(message) {
            console.log(message);
            if (wrapper && message.includes(safeOpen)) reportLauncherError(message);
          } });
        if (!state.reused && !state.loaded) process.exitCode = 1;
      }
    }
  } catch (error) {
    console.error(error.message);
    if (wrapper) reportLauncherError(error.message);
    process.exitCode = 1;
  }
}
