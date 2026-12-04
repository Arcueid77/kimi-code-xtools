import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { unlink } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { bridgeReady, bridgeStatus, installBridge, isWindowsDesktop, npmCli, profileDirectory, uninstallBridge } from './desktop-bridge-install.mjs';
import { patchTerminalEntry } from './terminal-entry.mjs';
import { patchSessionEntry, patchWorkspacePicker } from './session-entry.mjs';
import { cacheSource, offlineCachePath, probeRepair } from './repair-state.mjs';
import { readJson, rendererBuild, updateDirectory, withProcessLock, writeJson } from './update-state.mjs';
import { repositoryOrigin } from './release-updater.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const sourceRoot = dirname(here);
const extension = 'kimi-code-xtools';
const start = `<!-- ${extension}:start -->`;
const end = `<!-- ${extension}:end -->`;
const hostScript = /<script\b[^>]*\btype=["']module["'][^>]*\bsrc=["'](\/assets\/main-[\w.-]+\.js)["'][^>]*>\s*<\/script>/i;
const originalEntry = /<!-- kimi-code-xtools:entry ([A-Za-z0-9+/=]+) -->/;
const files = ['xtools.mjs', 'workspace.mjs', 'tps.mjs', 'styles.css',
  'remote-identity.mjs', 'remote-adapter.mjs', 'remote-sidebar.mjs', 'cross-device-search.mjs', 'remote-terminal.mjs',
  'desktop-update.mjs', 'remote-session-url.mjs', 'project-groups.mjs', 'workspace-page.mjs'];
const cacheScripts = ['desktop.mjs', 'desktop-bridge-install.mjs', 'terminal-entry.mjs', 'session-entry.mjs',
  'remote-auth.mjs', 'remote-bridge.mjs', 'release-updater.mjs', 'update-state.mjs', 'repair-state.mjs'];
const execute = promisify(execFile);

function hash(data) {
  return createHash('sha256').update(data).digest('hex');
}

function splitLoader(html) {
  const starts = html.split(start).length - 1;
  const ends = html.split(end).length - 1;
  if (starts === 0 && ends === 0) return { html, installed: false };
  if (starts !== 1 || ends !== 1 || html.indexOf(start) > html.indexOf(end)) {
    throw new Error('发现不完整的 XTools 标记，未覆盖客户端文件。');
  }
  const from = html.indexOf(start);
  let to = html.indexOf(end) + end.length;
  const saved = html.slice(from, to).match(originalEntry);
  const entry = saved ? Buffer.from(saved[1], 'base64').toString('utf8') : '';
  if (saved && entry.match(hostScript)?.[0] !== entry) throw new Error('无法还原 Kimi Code 原始启动入口。');
  const newline = html.slice(to).match(/^(?:\r\n|\n)/)?.[0];
  if (newline) to += newline.length;
  return { html: html.slice(0, from) + entry + html.slice(to), installed: true,
    terminal: html.slice(from, to).includes('/assets/kimi-code-xtools-terminal-') };
}

function loadRenderer(input) {
  const roots = input ? [input] : [
    process.env.LOCALAPPDATA && join(process.env.LOCALAPPDATA, 'Programs', 'Kimi Code'),
    process.env.ProgramW6432 && join(process.env.ProgramW6432, 'Kimi Code'),
    process.env.ProgramFiles && join(process.env.ProgramFiles, 'Kimi Code'),
  ].filter(Boolean);
  for (const root of roots) {
    for (const candidate of [join(root, 'resources', 'desktop-dist'), join(root, 'Contents', 'Resources', 'desktop-dist'), root]) {
      const index = join(candidate, 'index.html');
      if (!existsSync(index)) continue;
      const html = readFileSync(index, 'utf8');
      const clean = splitLoader(html);
      if (!/<title>\s*Kimi Code\s*<\/title>/i.test(clean.html) || !hostScript.test(clean.html)) continue;
      const dir = realpathSync(candidate);
      if (realpathSync(index) !== join(dir, 'index.html')) throw new Error('Kimi Code 渲染入口指向其他位置。');
      return { dir, index, original: html, ...clean };
    }
  }
  throw new Error('找不到可识别的 Kimi Code Desktop 渲染目录。可用 --app 指定安装目录。');
}

function verifyInside(parent, child) {
  const path = relative(parent, realpathSync(child));
  if (path === '..' || path.startsWith('..\\') || path.startsWith('../') || isAbsolute(path)) {
    throw new Error('XTools 资源路径指向客户端目录之外。');
  }
}

function createDirectory(parent, name) {
  const directory = join(parent, name);
  mkdirSync(directory, { recursive: true });
  verifyInside(parent, directory);
  return directory;
}

function writeOnce(dir, filename, contents) {
  const file = join(dir, filename);
  try {
    writeFileSync(file, contents, { flag: 'wx' });
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
    verifyInside(dir, file);
    if (!statSync(file).isFile() || !readFileSync(file).equals(Buffer.from(contents))) {
      throw new Error(`现有 XTools 文件内容不匹配：${file}`);
    }
  }
}

function replaceIndex(renderer, html) {
  if (html === renderer.original) return;
  const staged = join(renderer.dir, `.${extension}-${randomUUID()}.tmp`);
  try {
    writeFileSync(staged, html, { flag: 'wx', mode: statSync(renderer.index).mode });
    if (readFileSync(renderer.index, 'utf8') !== renderer.original) {
      throw new Error('Kimi Code 的渲染入口在操作期间发生了变化，请重试。');
    }
    renameSync(staged, renderer.index);
  } finally {
    if (existsSync(staged)) rmSync(staged);
  }
}

function rendererEntries(renderer, originalPath) {
  const load = (path) => {
    const asset = join(renderer.dir, path.slice(1));
    if (!existsSync(asset)) return null;
    verifyInside(renderer.dir, asset);
    return readFileSync(asset, 'utf8');
  };
  const imports = {};
  const main = load(originalPath);
  if (!main) return { imports, terminal: false, sessions: false };
  const save = (path, data, role) => {
    const name = `kimi-code-xtools-${role}-${hash(data).slice(0, 16)}.js`;
    writeOnce(join(renderer.dir, 'assets'), name, data);
    imports[path] = `/assets/${name}`;
  };
  const routes = patchSessionEntry(main);
  const terminal = patchTerminalEntry(routes ?? main);
  const patched = patchWorkspacePicker(terminal ?? routes ?? main);
  if (patched !== main) save(originalPath, patched, terminal ? 'terminal' : 'entry');
  if (routes) return { imports, terminal: Boolean(terminal), sessions: true };

  // Recent Desktop builds put the session router in a shared module.
  for (const match of main.matchAll(/\bfrom\s*["']\.\/([\w.-]+\.js)["']/g)) {
    const path = '/assets/' + match[1];
    const source = load(path);
    const updated = source && patchSessionEntry(source);
    if (updated) {
      save(path, updated, 'session-route');
      return { imports, terminal: Boolean(terminal), sessions: true };
    }
  }
  return { imports, terminal: Boolean(terminal), sessions: false };
}

function prepareRenderer(renderer, { releaseId, repairId, bridgeBuild, sourceDir = sourceRoot }) {
  for (const [value, pattern] of [
    [releaseId, /^[0-9]+$/], [repairId, /^[a-f0-9-]{36}$/], [bridgeBuild, /^[a-f0-9]{16}$/],
  ]) {
    if (value !== undefined && (typeof value !== 'string' || !pattern.test(value))) throw new Error('无效的安装版本标识。');
  }
  const assets = files.map((name) => ({ name, contents: readFileSync(join(sourceDir, 'src', name)) }));
  const revision = hash(Buffer.concat(assets.map((asset) => asset.contents))).slice(0, 16);
  const extensionDir = createDirectory(renderer.dir, extension);
  const release = createDirectory(extensionDir, revision);
  for (const asset of assets) writeOnce(release, asset.name, asset.contents);
  const backup = createDirectory(extensionDir, 'backup');
  writeOnce(backup, `index-${hash(renderer.html)}.html`, renderer.html);

  const newline = renderer.html.includes('\r\n') ? '\r\n' : '\n';
  const path = `/${extension}/${revision}`;
  const [entry, originalPath] = renderer.html.match(hostScript);
  const position = renderer.html.indexOf(entry);
  const { imports, terminal, sessions } = rendererEntries(renderer, originalPath);
  const patched = Object.keys(imports).length > 0;
  const block = [start];
  if (releaseId) block.push(`<meta name="kimi-code-xtools-release" content="${releaseId}">`);
  if (repairId) block.push(`<meta name="kimi-code-xtools-repair" content="${repairId}">`);
  if (bridgeBuild) block.push(`<meta name="kimi-code-xtools-bridge-build" content="${bridgeBuild}">`);
  if (sessions) block.push('<meta name="kimi-code-xtools-session-route" content="1">');
  if (patched) {
    block.push(`<!-- ${extension}:entry ${Buffer.from(entry).toString('base64')} -->`,
      `<script type="importmap">${JSON.stringify({ imports })}</script>`);
  }
  block.push(`<link rel="stylesheet" href="${path}/styles.css">`, `<script type="module" src="${path}/xtools.mjs"></script>`);
  if (patched) block.push(entry.replace(originalPath, imports[originalPath] ?? originalPath));
  block.push(end, '');
  const html = renderer.html.slice(0, position) + block.join(newline) + renderer.html.slice(position + (patched ? entry.length : 0));
  return { html, assets, revision, releaseId, repairId, bridgeBuild, terminal };
}

function activateRenderer(renderer, { html, assets: _assets, ...metadata }) {
  replaceIndex(renderer, html);
  if (readFileSync(renderer.index, 'utf8') !== html) throw new Error('无法确认客户端已写入新版加载入口。');
  return { installed: true, directory: renderer.dir, ...metadata };
}

export function runDesktop(command, input, options = {}) {
  const renderer = loadRenderer(input);
  if (command === 'status') return { installed: renderer.installed, directory: renderer.dir, terminal: Boolean(renderer.terminal),
    ...rendererBuild(renderer.original) };
  if (command === 'install') return activateRenderer(renderer, prepareRenderer(renderer, options));
  if (command === 'uninstall') {
    replaceIndex(renderer, renderer.html);
    return { installed: false, directory: renderer.dir };
  }
  throw new Error('用法：node scripts/desktop.mjs install|status|uninstall [--app 安装目录]');
}

async function installCachedRenderer(input, options) {
  const { base, sourceDir, bridgeBuild, repairId } = options;
  const renderer = loadRenderer(input);
  const plan = prepareRenderer(renderer, options);
  if ((await bridgeStatus(base))?.build !== bridgeBuild) throw new Error('新版后台尚未就绪。');
  try {
    const result = activateRenderer(renderer, plan);
    if ((await bridgeStatus(base))?.build !== bridgeBuild) throw new Error('写入入口后未能确认新版后台仍在运行。');
    if (!repairId) {
      await writeJson(offlineCachePath(base), {
        id: basename(sourceDir), app: renderer.dir, releaseId: plan.releaseId, revision: plan.revision, bridgeBuild,
        assets: plan.assets.map(({ name, contents }) => ({ name, hash: hash(contents) })),
      });
    }
    return { ...result, cacheSaved: true };
  } catch (error) {
    if (plan.html !== renderer.original && existsSync(renderer.index) && readFileSync(renderer.index, 'utf8') === plan.html) {
      replaceIndex({ ...renderer, original: plan.html }, renderer.original);
    }
    throw error;
  }
}

function stageOfflineCache(base, app, bridge) {
  const assets = files.map((name) => ({ name, contents: readFileSync(join(sourceRoot, 'src', name)) }));
  const scripts = cacheScripts.map((name) => ({ name, contents: readFileSync(join(here, name)) }));
  const revision = hash(Buffer.concat(assets.map(({ contents }) => contents))).slice(0, 16);
  const id = hash(Buffer.concat([...assets, ...scripts].map(({ contents }) => contents).concat(Buffer.from(bridge.revision)))).slice(0, 16);
  const root = createDirectory(base, 'updates');
  const directory = createDirectory(createDirectory(root, 'cache'), id);
  for (const [subdirectory, entries] of [['src', assets], ['scripts', scripts]]) {
    const target = createDirectory(directory, subdirectory);
    for (const { name, contents } of entries) writeOnce(target, name, contents);
  }
  const dependency = createDirectory(createDirectory(directory, 'node_modules'), 'ws');
  cpSync(bridge.dependency, dependency, { recursive: true, force: false });
  return { id, app, revision, bridgeBuild: bridge.revision,
    assets: assets.map(({ name, contents }) => ({ name, hash: hash(contents) })) };
}

export async function installWindowsDesktop(input, {
  base = profileDirectory(), startup, applyRenderer, repair, release,
} = {}) {
  const renderer = loadRenderer(input);
  const app = isWindowsDesktop(renderer.dir) ? dirname(dirname(renderer.dir)) : renderer.dir;
  const cacheLocation = relative(app, base);
  if (!cacheLocation || (!isAbsolute(cacheLocation) && !/^\.\.(?:[\\/]|$)/.test(cacheLocation))) {
    throw new Error('离线缓存必须位于客户端安装目录之外。');
  }
  const result = await withProcessLock(join(base, 'install.pid'), async () => {
    let cached;
    if (repair) {
      const probe = await probeRepair(base);
      if (probe.phase !== 'needs-repair' || probe.cache.id !== repair.cacheId ||
          probe.cache.app !== renderer.dir || probe.stamp !== repair.stamp) return { skipped: true };
      cached = probe.cache;
    }
    if (release) {
      const config = await readJson(join(updateDirectory(base), 'config.json'));
      if (!config?.enabled || config.app !== renderer.dir || !loadRenderer(input).installed) {
        throw new Error('客户端安装或自动更新设置已经变更。');
      }
    }
    const activeBridge = await installBridge({ base, startup });
    try {
      cached ??= stageOfflineCache(base, renderer.dir, activeBridge);
      const info = { base, sourceDir: cacheSource(base, cached.id), bridgeBuild: activeBridge.revision };
      const { cacheSaved, ...installed } = applyRenderer
        ? await applyRenderer(renderer.dir, info) : await installCachedRenderer(renderer.dir, info);
      if (installed.revision !== cached.revision) throw new Error('客户端版本与离线缓存不一致。');
      if (!cacheSaved && !repair) await writeJson(offlineCachePath(base), { ...cached, releaseId: installed.releaseId });
      return { ...installed, bridgeBuild: activeBridge.revision };
    } catch (error) {
      try { await activeBridge.rollback(); } catch (failure) {
        throw new Error(`${error.message} 恢复原后台失败：${failure.message}`);
      }
      throw error;
    }
  });
  if (!result) throw new Error('另一个 XTools 安装任务正在运行。');
  return result;
}

async function applyWindowsRenderer(input, options, receipt) {
  try {
    return await installCachedRenderer(input, options);
  } catch (error) {
    if (!['EACCES', 'EPERM'].includes(error.code)) throw error;
  }
  const { releaseId, repairId, bridgeBuild, sourceDir, base } = options;
  const args = [join(sourceDir, 'scripts', 'desktop.mjs'), 'renderer-install', '--app', input,
    '--bridge-build', bridgeBuild, '--result', receipt, '--state-dir', base];
  if (releaseId) args.push('--release-id', releaseId);
  if (repairId) args.push('--repair-id', repairId);
  // These values are paths or validated version identifiers.
  if (args.some((arg) => /["\r\n]/.test(arg))) throw new Error('客户端安装路径无效。');
  const script = [
    "$ErrorActionPreference = 'Stop'",
    '$process = Start-Process -FilePath $env:XTOOLS_RENDERER_NODE -ArgumentList $env:XTOOLS_RENDERER_ARGS -Verb RunAs -WindowStyle Hidden -PassThru',
    '$process.WaitForExit()',
    'exit $process.ExitCode',
  ].join('\r\n');
  const matches = (result) => result.revision && result.releaseId === releaseId &&
    result.repairId === repairId && result.bridgeBuild === bridgeBuild;
  try {
    await execute('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand',
      Buffer.from(script, 'utf16le').toString('base64')], {
      env: { ...process.env, XTOOLS_RENDERER_NODE: process.execPath, XTOOLS_RENDERER_ARGS: args.map((arg) => `"${arg}"`).join(' ') },
      timeout: 5 * 60_000, windowsHide: true,
    });
  } catch {
    const status = runDesktop('status', input);
    if (matches(status) && (repairId || (await readJson(offlineCachePath(base)))?.id === basename(sourceDir))) {
      return { ...status, cacheSaved: true };
    }
    const result = await readJson(receipt);
    throw new Error(result?.error ?? 'Windows 管理员授权未完成，无法写入客户端安装目录。');
  }
  const status = runDesktop('status', input);
  if (!matches(status)) throw new Error('管理员安装完成后未找到新版客户端入口。');
  return { ...status, cacheSaved: true };
}

async function disableUpdates(base) {
  const path = join(updateDirectory(base), 'config.json');
  const config = await readJson(path);
  if (config?.enabled) await writeJson(path, { ...config, enabled: false });
}

async function associateUpdateSource(app) {
  const settings = join(updateDirectory(profileDirectory()), 'config.json');
  if (await readJson(settings)) return;
  const origin = await repositoryOrigin(sourceRoot).catch(() => null);
  const npm = npmCli();
  if (origin && npm) await writeJson(settings, { enabled: false, ...origin, app, npm });
}

function parseArgs(command, args) {
  const allowed = ['release-install', 'repair-install', 'renderer-install'].includes(command)
    ? new Set(['--app', '--release-id', '--state-dir', '--result', '--repair-id', '--cache-id', '--stamp', '--bridge-build']) : new Set(['--app']);
  const parsed = Object.create(null);
  for (let i = 0; i < args.length; i += 2) {
    const option = args[i];
    const value = args[i + 1];
    if (!allowed.has(option) || !value || value.startsWith('--') || parsed[option]) throw new Error('无效的安装参数。');
    parsed[option] = value;
  }
  return parsed;
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const [command, ...args] = process.argv.slice(2);
  let receipt;
  try {
    const flags = parseArgs(command, args);
    const input = flags['--app'];
    const releaseId = flags['--release-id'];
    const repairId = flags['--repair-id'];
    receipt = flags['--result'];
    if (['release-install', 'repair-install', 'renderer-install'].includes(command)) {
      if (!input || !receipt || (!releaseId && !repairId)) throw new Error('安装参数不完整。');
      if (command === 'renderer-install' && (!flags['--state-dir'] || !flags['--bridge-build'])) throw new Error('缺少后台版本信息。');
      if (!isWindowsDesktop(loadRenderer(input).dir)) throw new Error('自动更新仅支持 Windows 版 Kimi Code Desktop。');
      const repair = command === 'repair-install' ? { cacheId: flags['--cache-id'], stamp: flags['--stamp'] } : undefined;
      const result = command === 'renderer-install' ? await installCachedRenderer(input, {
        sourceDir: sourceRoot, releaseId, repairId, bridgeBuild: flags['--bridge-build'], base: flags['--state-dir'],
      }) : await installWindowsDesktop(input, {
        base: flags['--state-dir'], release: command === 'release-install', repair,
        applyRenderer: (path, info) => applyWindowsRenderer(path, { ...info, releaseId, repairId }, receipt + '.renderer'),
      });
      await writeJson(receipt, result);
    } else {
      const windows = isWindowsDesktop(loadRenderer(input).dir);
      let result;
      if (windows && command === 'install') {
        result = await installWindowsDesktop(input);
        await associateUpdateSource(result.directory).catch(() => console.warn('未能保存 Release 检查来源。'));
      }
      else if (windows && command === 'uninstall') {
        const base = profileDirectory();
        result = await withProcessLock(join(base, 'install.pid'), async () => {
          await disableUpdates(base);
          const uninstalled = runDesktop('uninstall', input);
          await unlink(offlineCachePath(base)).catch((error) => { if (error.code !== 'ENOENT') throw error; });
          await uninstallBridge();
          return uninstalled;
        });
        if (!result) throw new Error('另一个 XTools 安装任务正在运行。');
      } else result = runDesktop(command, input);
      if (windows && command === 'status' && result.installed) {
        console.log(await bridgeReady() ? '远控后台已就绪。' : '远控后台未连接。');
      }
      console.log(`XTools ${result.installed ? '已加载到启动入口' : '启动入口未加载'}。\n${result.directory}`);
    }
  } catch (error) {
    if (receipt) await writeJson(receipt, { error: error.message }).catch(() => {});
    console.error(error.message);
    if (error.code === 'EACCES' || error.code === 'EPERM') {
      console.error('系统拒绝写入客户端目录。若 Kimi Code 安装在 Program Files，请从管理员终端运行安装命令。');
    }
    process.exitCode = 1;
  }
}
