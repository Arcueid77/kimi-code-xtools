import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { unlink } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { bridgeStatus, installBridge, isWindowsDesktop, profileDirectory, uninstallBridge } from './desktop-bridge-install.mjs';
import { patchTerminalEntry } from './terminal-entry.mjs';
import { cacheSource, offlineCachePath, probeRepair, recoveryTarget } from './repair-state.mjs';
import { isCanaryDesktop, isCanaryProfile, readDesktopVersion, readJson, rendererBuild, updateDirectory, withProcessLock, writeJson } from './update-state.mjs';
import { canaryBuild, desktopSupport } from '../src/compatibility.mjs';
import { automaticInstallation, defaultUpdateOrigin, previousInstallation, releaseChannel, repositoryOrigin, versionAtLeast } from './release-updater.mjs';
import { featurePreset, modes, setFeatureMode } from '../src/feature-config.mjs';
import { isSafeMode, readFeatures, saveFeatures, setSafeMode } from './feature-settings.mjs';
import { nativeControls } from './native-ui.mjs';
import { createDesktopStartup, repairShortcut } from './desktop-startup.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const sourceRoot = dirname(here);
const extension = 'kimi-code-xtools';
const start = `<!-- ${extension}:start -->`;
const end = `<!-- ${extension}:end -->`;
const hostScript = /<script\b[^>]*\btype=["']module["'][^>]*\bsrc=["'](\/assets\/main-[\w.-]+\.js)["'][^>]*>\s*<\/script>/i;
const originalEntry = /<!-- kimi-code-xtools:entry ([A-Za-z0-9+/=]+) -->/;
const files = ['xtools.mjs', 'workspace.mjs', 'tps.mjs', 'tps-strip.mjs', 'styles.css',
  'remote-identity.mjs', 'remote-adapter.mjs', 'remote-sidebar.mjs', 'remote-project.mjs', 'remote-project-dialog.mjs',
  'cross-device-search.mjs', 'remote-terminal.mjs',
  'desktop-update.mjs', 'remote-session-url.mjs', 'project-groups.mjs', 'native-workspace-hosts.mjs',
  'remote-workspace-order.mjs', 'workspace-page.mjs', 'cli-import-page.mjs', 'cli-import-session.mjs', 'handoff-delivery.mjs', 'project-handoff.mjs',
  'feature-config.mjs', 'feature-manager.mjs', 'patch-manager.mjs', 'local-control.mjs', 'feature-runtime.mjs', 'render-scheduler.mjs', 'feature-page.mjs', 'native-ui.mjs',
  'attention.mjs', 'tray-attention.mjs', 'session-markdown.mjs', 'request-events.mjs', 'request-page.mjs', 'quota-card.mjs', 'quota-continue.mjs', 'session-tools.mjs', 'bookmarks.mjs',
  'project-files.mjs', 'project-file-panel.mjs', 'project-references.mjs',
  'file-references.mjs', 'preview-tools.mjs', 'history-images.mjs', 'sidebar-tools.mjs', 'request-metrics.mjs', 'runtime-bootstrap.mjs',
  'diagnostic-insights.mjs', 'editor-flow.mjs', 'local-search.mjs', 'appearance.mjs', 'workflow-page.mjs',
  'advisor.mjs', 'advisor-kap.mjs', 'advisor-engine.mjs', 'advisor-sessions.mjs', 'advisor-instructions.mjs', 'advisor-panel.mjs',
  'parallel-panel.mjs', 'parallel-sidebar.mjs', 'parallel-file-picker.mjs',
  'advisor-ui.mjs', 'advisor-settings.mjs', 'advisor-sidebar.mjs', 'advisor-records.mjs',
  'secret-redaction.mjs', 'cli-sources.mjs', 'prompt-snippets.mjs', 'config-repair.mjs', 'compatibility.mjs'];
const cacheScripts = ['desktop.mjs', 'desktop-bridge-install.mjs', 'terminal-entry.mjs', 'repair-notice.mjs',
  'remote-auth.mjs', 'remote-bridge.mjs', 'release-updater.mjs', 'update-state.mjs', 'repair-state.mjs',
  'feature-settings.mjs', 'control-host.mjs', 'maintenance-supervisor.mjs', 'native-ui.mjs', 'request-history.mjs', 'windows-startup.mjs',
  'cli-import.mjs', 'cli-import-formats.mjs', 'cli-adapters.mjs', 'cli-handoff.mjs', 'parallel.mjs', 'parallel-kap.mjs', 'parallel-files.mjs', 'parallel-runner.mjs', 'parallel-review.mjs', 'parallel-remote.mjs',
  'parallel-source.mjs', 'parallel-validation.mjs',
  'workflow-services.mjs', 'session-timing.mjs', 'kimi-config-repair.mjs', 'desktop-startup.mjs', 'runtime-platform.mjs', 'runtime-shortcuts.mjs'];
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
  const name = canaryBuild ? 'Kimi Code Canary' : 'Kimi Code';
  const roots = input ? [input] : [
    process.env.LOCALAPPDATA && join(process.env.LOCALAPPDATA, 'Programs', name),
    process.env.ProgramW6432 && join(process.env.ProgramW6432, name),
    process.env.ProgramFiles && join(process.env.ProgramFiles, name),
  ].filter(Boolean);
  for (const root of roots) {
    for (const candidate of [join(root, 'resources', 'desktop-dist'), join(root, 'Contents', 'Resources', 'desktop-dist'), root]) {
      const index = join(candidate, 'index.html');
      if (!existsSync(index)) continue;
      const html = readFileSync(index, 'utf8');
      const clean = splitLoader(html);
      if (!/<title>\s*Kimi Code(?: Canary)?\s*<\/title>/i.test(clean.html) || !hostScript.test(clean.html)) continue;
      const dir = realpathSync(candidate);
      if (realpathSync(index) !== join(dir, 'index.html')) throw new Error('Kimi Code 渲染入口指向其他位置。');
      if (isWindowsDesktop(dir) && isCanaryDesktop(dir) !== canaryBuild) {
        throw new Error('请使用对应客户端的 XTools 包。Use the matching Stable/Beta or Canary package.');
      }
      return { dir, index, original: html, ...clean };
    }
  }
  throw new Error('找不到可识别的 Kimi Code Desktop 渲染目录。可用 --app 指定安装目录。');
}

function desktopProfile(input) {
  return profileDirectory(input && isCanaryDesktop(loadRenderer(input).dir));
}

function checkProfile(renderer, base) {
  if (process.platform === 'win32' && isCanaryDesktop(renderer.dir) !== isCanaryProfile(base)) {
    throw new Error('安装目录与 XTools 后台不匹配。Use the matching Desktop or Canary installation.');
  }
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

function desktopVersion(renderer) {
  return readDesktopVersion(renderer.dir);
}

function nativeIdentity(renderer, originalPath) {
  const file = join(renderer.dir, originalPath.slice(1));
  const bundle = basename(file);
  if (!existsSync(file)) return { bundle };
  verifyInside(renderer.dir, file);
  return { bundle, bundleHash: hash(readFileSync(file)) };
}

function terminalEntry(renderer, originalPath, settings) {
  if (['remote.core', 'remote.sessions', 'remote.terminal'].some((id) => settings.features[id] === 'off')) return null;
  const file = join(renderer.dir, originalPath.slice(1));
  if (!existsSync(file)) return null;
  verifyInside(renderer.dir, file);
  const patched = patchTerminalEntry(readFileSync(file, 'utf8'));
  if (!patched) return null;
  const name = `kimi-code-xtools-terminal-${hash(patched).slice(0, 16)}.js`;
  writeOnce(dirname(file), name, patched);
  return `/assets/${name}`;
}

function prepareRenderer(renderer, { releaseId, repairId, bridgeBuild, sourceDir = sourceRoot,
  settings = featurePreset('standard', { terminalInstalled: renderer.terminal }) }) {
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
  writeOnce(release, 'assets.json', JSON.stringify(assets.map(({ name, contents }) => ({ name, hash: hash(contents) }))));
  const backup = createDirectory(extensionDir, 'backup');
  writeOnce(backup, `index-${hash(renderer.html)}.html`, renderer.html);

  const newline = renderer.html.includes('\r\n') ? '\r\n' : '\n';
  const path = `/${extension}/${revision}`;
  const [entry, originalPath] = renderer.html.match(hostScript);
  const position = renderer.html.indexOf(entry);
  const target = terminalEntry(renderer, originalPath, settings);
  const terminal = Boolean(target);
  const native = nativeIdentity(renderer, originalPath);
  const readAsset = (name) => {
    const file = join(renderer.dir, 'assets', name);
    if (!existsSync(file)) return null;
    verifyInside(renderer.dir, file);
    return readFileSync(file, 'utf8');
  };
  const main = readAsset(native.bundle);
  const nativeUi = main && nativeControls(main, readAsset);
  const terminalRequested = ['remote.core', 'remote.sessions', 'remote.terminal'].every((id) => settings.features[id] !== 'off');
  const boot = { settings, revision, terminal, terminalRequested, nativeUi, desktopVersion: desktopVersion(renderer),
    canary: isCanaryDesktop(renderer.dir), ...native };
  const version = JSON.parse(readFileSync(join(sourceDir, 'package.json'), 'utf8')).version;
  const block = [start];
  if (releaseChannel('v' + version)) block.push(`<meta name="kimi-code-xtools-version" content="${version}">`);
  if (releaseId) block.push(`<meta name="kimi-code-xtools-release" content="${releaseId}">`);
  if (repairId) block.push(`<meta name="kimi-code-xtools-repair" content="${repairId}">`);
  if (bridgeBuild) block.push(`<meta name="kimi-code-xtools-bridge-build" content="${bridgeBuild}">`);
  block.push(`<script type="application/json" id="xtools-bootstrap">${JSON.stringify(boot).replaceAll('<', '\\u003c')}</script>`);
  if (terminal) {
    block.push(`<!-- ${extension}:entry ${Buffer.from(entry).toString('base64')} -->`,
      `<script type="importmap">${JSON.stringify({ imports: { [originalPath]: target } })}</script>`);
  }
  block.push(`<link rel="stylesheet" href="${path}/styles.css">`, `<script type="module" src="${path}/xtools.mjs"></script>`);
  if (terminal) block.push(entry.replace(originalPath, target));
  block.push(end, '');
  const html = renderer.html.slice(0, position) + block.join(newline) + renderer.html.slice(position + (terminal ? entry.length : 0));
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

export function inspectDesktop(input) {
  const renderer = loadRenderer(input);
  const [, path] = renderer.html.match(hostScript);
  return { ...nativeIdentity(renderer, path), desktopVersion: desktopVersion(renderer), directory: renderer.dir,
    installed: renderer.installed, terminal: Boolean(renderer.terminal), ...rendererBuild(renderer.original),
    index: renderer.original };
}

export function checkDesktopSupport(identity, automatic) {
  const support = desktopSupport(identity);
  if (support === 'incompatible' || (automatic && support !== 'matched')) {
    throw Object.assign(new Error(support === 'incompatible'
      ? '此版 XTools 与当前客户端不兼容。Incompatible Desktop build.'
      : '当前客户端构建未验证，已保留原版。请手动确认安装。Unverified Desktop build. Manual approval required.'), { support });
  }
}

async function checkRecoveryInstall(base, app, recovery, mode) {
  const current = await recoveryTarget(base, app, recovery);
  const config = await readJson(join(updateDirectory(base), 'config.json'));
  const tag = 'v' + JSON.parse(readFileSync(join(sourceRoot, 'package.json'), 'utf8')).version;
  const identity = inspectDesktop(app);
  checkDesktopSupport(identity, true);
  if (!isWindowsDesktop(app) || config?.app !== app || !['auto', 'manual'].includes(mode) ||
      releaseChannel(tag) !== (config.channel ?? 'stable') || versionAtLeast('v' + current.version, tag) ||
      (mode !== 'manual' && (!config.enabled || !automaticInstallation(config))) ||
      identity.desktopVersion !== recovery.desktopVersion || identity.bundleHash !== recovery.bundleHash) {
    throw new Error('desktop-changed');
  }
}

async function installCachedRenderer(input, options) {
  const { base, sourceDir, bridgeBuild, repairId } = options;
  const renderer = loadRenderer(input);
  checkProfile(renderer, base);
  if (await isSafeMode(base)) throw new Error('XTools 安全模式已开启。');
  if (isWindowsDesktop(renderer.dir)) checkDesktopSupport(inspectDesktop(input), options.automatic);
  const { settings } = await readFeatures(base, { terminalInstalled: renderer.terminal });
  const plan = prepareRenderer(renderer, { ...options, settings });
  if ((await bridgeStatus(base))?.build !== bridgeBuild) throw new Error('新版后台尚未就绪。');
  if (options.recovery) await checkRecoveryInstall(base, renderer.dir, options.recovery, options.release);
  if (await isSafeMode(base)) throw new Error('XTools 安全模式已开启。');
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
  const metadata = readFileSync(join(sourceRoot, 'package.json'));
  const revision = hash(Buffer.concat(assets.map(({ contents }) => contents))).slice(0, 16);
  const id = hash(Buffer.concat([...assets, ...scripts].map(({ contents }) => contents).concat(metadata, Buffer.from(bridge.revision)))).slice(0, 16);
  const root = createDirectory(base, 'updates');
  const directory = createDirectory(createDirectory(root, 'cache'), id);
  writeOnce(directory, 'package.json', metadata);
  for (const [subdirectory, entries] of [['src', assets], ['scripts', scripts]]) {
    const target = createDirectory(directory, subdirectory);
    for (const { name, contents } of entries) writeOnce(target, name, contents);
  }
  const modules = createDirectory(directory, 'node_modules');
  for (const [name, source] of Object.entries(bridge.dependencies)) {
    cpSync(source, createDirectory(modules, name), { recursive: true, force: false });
  }
  return { id, app, revision, bridgeBuild: bridge.revision,
    assets: assets.map(({ name, contents }) => ({ name, hash: hash(contents) })) };
}

async function syncRepairShortcut(renderer, base, startup, cache) {
  if (!isWindowsDesktop(renderer.dir)) return;
  const update = startup ? startup.repairShortcut : repairShortcut;
  if (!update) return;
  let result;
  try { result = await update(base, cache); } catch { /* The verified installation remains usable. */ }
  if (result?.state !== (cache ? 'on' : 'off')) {
    console.warn('未能同步开始菜单修复快捷方式。Could not update the Start menu repair shortcut.');
  }
}

export async function installWindowsDesktop(input, {
  base = desktopProfile(input), startup, applyRenderer, repair, release, recovery, refresh = false,
} = {}) {
  const renderer = loadRenderer(input);
  checkProfile(renderer, base);
  const app = isWindowsDesktop(renderer.dir) ? dirname(dirname(renderer.dir)) : renderer.dir;
  const cacheLocation = relative(app, base);
  if (!cacheLocation || (!isAbsolute(cacheLocation) && !/^\.\.(?:[\\/]|$)/.test(cacheLocation))) {
    throw new Error('离线缓存必须位于客户端安装目录之外。');
  }
  const result = await withProcessLock(join(base, 'install.pid'), async () => {
    if (await isSafeMode(base)) throw new Error('XTools 安全模式已开启。');
    const identity = inspectDesktop(input);
    // Cache recovery is unattended too, even when Release checks are disabled.
    const automatic = Boolean(repair || recovery) || release === 'auto';
    if (isWindowsDesktop(renderer.dir)) checkDesktopSupport(identity, automatic);
    const migrated = await readFeatures(base, { terminalInstalled: renderer.terminal });
    if (migrated.origin === 'default') await saveFeatures(base, migrated.settings);
    let cached;
    if (repair) {
      const probe = await probeRepair(base);
      if (probe.phase !== 'needs-repair' || probe.cache.id !== repair.cacheId ||
          probe.cache.app !== renderer.dir || probe.stamp !== repair.stamp) return { skipped: true };
      cached = probe.cache;
    }
    if (recovery) {
      if (repair || !/^[a-f0-9-]{36}$/.test(recovery.id)) throw new Error('invalid-recovery-request');
      await checkRecoveryInstall(base, renderer.dir, recovery, release);
    } else if (release) {
      const config = await readJson(join(updateDirectory(base), 'config.json'));
      if (config?.app !== renderer.dir || (release !== 'manual' && !automaticInstallation(config)) || !loadRenderer(input).installed) {
        throw new Error('客户端安装或自动更新设置已经变更。');
      }
    }
    const previous = !repair && identity.releaseId && await previousInstallation(base, identity,
      JSON.parse(readFileSync(join(sourceRoot, 'package.json'), 'utf8')).version).catch(() => null);
    const activeBridge = await installBridge({ base, startup });
    try {
      cached ??= stageOfflineCache(base, renderer.dir, activeBridge);
      const info = { base, sourceDir: cacheSource(base, cached.id), bridgeBuild: activeBridge.revision, automatic };
      if (recovery) Object.assign(info, { recovery, release, repairId: recovery.id });
      // An explicitly requested local refresh uses the same idle-only handoff as
      // a repair. Never invent a release ID or replace the user's running process.
      if (refresh && !repair && !release) info.repairId = randomUUID();
      const { cacheSaved, ...installed } = applyRenderer
        ? await applyRenderer(renderer.dir, info) : await installCachedRenderer(renderer.dir, info);
      if (installed.revision !== cached.revision) throw new Error('客户端版本与离线缓存不一致。');
      if ((!cacheSaved || info.repairId) && !repair) await writeJson(offlineCachePath(base), { ...cached, releaseId: installed.releaseId });
      if (info.repairId) {
        if (inspectDesktop(input).repairId !== info.repairId || (await probeRepair(base)).phase !== 'healthy' ||
            (await bridgeStatus(base))?.build !== activeBridge.revision) throw new Error('本机安装回读失败，未请求窗口重载。');
        await writeJson(join(updateDirectory(base), 'repair.json'), {
          phase: 'pending-refresh', id: info.repairId, cacheId: cached.id, attemptedAt: Date.now(),
        });
      }
      if (previous && installed.releaseId && installed.releaseId !== previous.id) {
        await writeJson(join(updateDirectory(base), 'rollback.json'),
          { ...previous, fromId: installed.releaseId, fromRevision: installed.revision })
          .catch(() => console.warn('无法保存回退记录。Could not save rollback metadata.'));
      }
      await syncRepairShortcut(renderer, base, startup, cached);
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
  if (options.recovery) {
    const { cacheId, stamp, desktopVersion, bundleHash } = options.recovery;
    args.push('--cache-id', cacheId, '--stamp', stamp, '--desktop-version', desktopVersion,
      '--bundle-hash', bundleHash, '--update-mode', options.release);
  } else if (options.automatic) args.push('--update-mode', 'auto');
  const matches = (result) => result.revision && result.releaseId === releaseId &&
    result.repairId === repairId && result.bridgeBuild === bridgeBuild;
  try {
    await elevate(args);
  } catch {
    const status = runDesktop('status', input);
    if (matches(status) && (repairId || (await readJson(offlineCachePath(base)))?.id === basename(sourceDir))) {
      return { ...status, cacheSaved: true };
    }
    const result = await readJson(receipt);
    throw Object.assign(new Error(result?.error ?? 'Windows 管理员授权未完成，无法写入客户端安装目录。'), { support: result?.support });
  }
  const status = runDesktop('status', input);
  if (!matches(status)) throw new Error('管理员安装完成后未找到新版客户端入口。');
  return { ...status, cacheSaved: true };
}

function elevate(args) {
  if (args.some((arg) => /["\r\n]/.test(arg))) throw new Error('客户端安装路径无效。');
  const script = [
    "$ErrorActionPreference = 'Stop'",
    '$process = Start-Process -FilePath $env:XTOOLS_RENDERER_NODE -ArgumentList $env:XTOOLS_RENDERER_ARGS -Verb RunAs -WindowStyle Hidden -PassThru',
    '$process.WaitForExit()',
    'exit $process.ExitCode',
  ].join('\r\n');
  return execute('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand',
    Buffer.from(script, 'utf16le').toString('base64')], {
    env: { ...process.env, XTOOLS_RENDERER_NODE: process.execPath, XTOOLS_RENDERER_ARGS: args.map((arg) => `"${arg}"`).join(' ') },
    timeout: 5 * 60_000, windowsHide: true,
  });
}

async function applyConfiguredEntry(input, base, startup, releaseId) {
  const renderer = loadRenderer(input);
  if (!isWindowsDesktop(renderer.dir) && !startup) {
    return runDesktop('install', renderer.dir, { settings: (await readFeatures(base)).settings });
  }
  return installDesktopWithElevation(renderer.dir, { base, startup, releaseId });
}

export async function installDesktopWithElevation(input, { base = desktopProfile(input), startup, releaseId, refresh = false } = {}) {
  const receipt = join(base, `renderer-install-${randomUUID()}.json`);
  try {
    return await installWindowsDesktop(input, { base, startup, refresh, applyRenderer: (app, info) =>
      applyWindowsRenderer(app, { ...info, releaseId }, receipt) });
  } finally {
    await unlink(receipt).catch(() => {});
  }
}

export async function setDesktopSafe(input, enabled, { base = desktopProfile(input), startup, releaseId } = {}) {
  const cached = await readJson(offlineCachePath(base)).catch(() => null);
  const target = input ?? cached?.app;
  if (enabled) {
    await setSafeMode(base, true);
    try {
      const restored = await withProcessLock(join(base, 'install.pid'), async () => {
        const renderer = loadRenderer(target);
        checkProfile(renderer, base);
        const preferences = await readFeatures(base, { terminalInstalled: renderer.terminal });
        if (preferences.origin === 'default') await saveFeatures(base, preferences.settings);
        try { runDesktop('uninstall', renderer.dir); }
        catch (error) {
          if (!isWindowsDesktop(renderer.dir) || !['EACCES', 'EPERM'].includes(error.code)) throw error;
          await elevate([fileURLToPath(import.meta.url), 'restore-entry', '--app', renderer.dir, '--state-dir', base]);
        }
        return true;
      });
      if (!restored) throw new Error('安全模式标志已启用。请待现有安装任务退出后再次运行 on 以恢复入口。');
    } finally { await uninstallBridge({ base, startup }); }
    return { safe: true, restartRequired: true };
  }
  await setSafeMode(base, false);
  try {
    const installed = await applyConfiguredEntry(target, base, startup, releaseId);
    return { safe: false, restartRequired: true, revision: installed.revision };
  } catch (error) {
    await setSafeMode(base, true);
    await uninstallBridge({ base, startup }).catch(() => {});
    throw error;
  }
}

export async function configureTerminal(input, mode, { base = desktopProfile(input), startup, releaseId } = {}) {
  if (!modes.includes(mode)) throw new Error('终端选项必须是 auto、on 或 off。');
  const renderer = loadRenderer(input);
  checkProfile(renderer, base);
  const { settings } = await readFeatures(base, { terminalInstalled: renderer.terminal });
  const next = await saveFeatures(base, setFeatureMode(settings, 'remote.terminal', mode));
  if (await isSafeMode(base)) return { settings: next, safe: true, restartRequired: true };
  const installed = await applyConfiguredEntry(renderer.dir, base, startup, releaseId);
  return { settings: next, installed: installed.terminal, restartRequired: true };
}

async function disableUpdates(base) {
  const path = join(updateDirectory(base), 'config.json');
  const config = await readJson(path);
  if (config) await writeJson(path, { ...config, enabled: false, autoInstall: false });
}

export async function uninstallWindowsDesktop(input, { base = desktopProfile(input), startup } = {}) {
  const cache = await readJson(offlineCachePath(base)).catch(() => null);
  const renderer = loadRenderer(input ?? cache?.app);
  checkProfile(renderer, base);
  const result = await withProcessLock(join(base, 'install.pid'), async () => {
    let uninstalled;
    try { uninstalled = runDesktop('uninstall', renderer.dir); }
    catch (error) {
      if (!isWindowsDesktop(renderer.dir) || !['EACCES', 'EPERM'].includes(error.code)) throw error;
      await elevate([fileURLToPath(import.meta.url), 'renderer-uninstall', '--app', renderer.dir]);
      uninstalled = runDesktop('status', renderer.dir);
      if (uninstalled.installed) throw new Error('卸载后未能确认官方入口。');
    }
    await disableUpdates(base);
    await unlink(offlineCachePath(base)).catch((error) => { if (error.code !== 'ENOENT') throw error; });
    await uninstallBridge({ base, startup });
    await syncRepairShortcut(renderer, base, startup);
    await createDesktopStartup({ stateDir: base }).removeInstalled(renderer.dir);
    return uninstalled;
  });
  if (!result) throw new Error('另一个 XTools 安装任务正在运行。');
  return result;
}

async function associateUpdateSource(app) {
  const settings = join(updateDirectory(desktopProfile(app)), 'config.json');
  if (await readJson(settings)) return;
  const origin = await repositoryOrigin(sourceRoot).catch(() => null) ?? defaultUpdateOrigin;
  await writeJson(settings, { enabled: false, autoInstall: false, ...origin, app, ...(canaryBuild ? { channel: 'canary' } : {}) });
}

function parseArgs(command, args) {
  const allowed = ['release-install', 'repair-install', 'renderer-install'].includes(command)
    ? new Set(['--app', '--release-id', '--state-dir', '--result', '--repair-id', '--cache-id', '--stamp', '--bridge-build'])
    : command === 'configure' ? new Set(['--app', '--terminal'])
    : ['safe', 'restore-entry'].includes(command) ? new Set(['--app', '--state-dir']) : new Set(['--app']);
  if (['release-install', 'renderer-install'].includes(command)) {
    for (const key of ['--update-mode', '--desktop-version', '--bundle-hash']) allowed.add(key);
  }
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
    if (command === 'safe') {
      const [action, ...parameters] = args;
      const flags = parseArgs(command, parameters);
      const base = flags['--state-dir'] ?? desktopProfile(flags['--app']);
      if (!['on', 'off', 'status'].includes(action)) throw new Error('用法：npm run desktop:safe -- on|off|status');
      const result = action === 'status' ? { safe: await isSafeMode(base) } : await setDesktopSafe(flags['--app'], action === 'on', { base });
      console.log(result.safe ? 'XTools 安全模式开启。' : 'XTools 安全模式关闭。');
      if (result.restartRequired) console.log('请正常重开 Kimi Code Desktop 以加载启动入口。');
    } else {
    const flags = parseArgs(command, args);
    const input = flags['--app'];
    const releaseId = flags['--release-id'];
    const repairId = flags['--repair-id'];
    receipt = flags['--result'];
    if (command === 'renderer-uninstall') {
      if (!input || !isWindowsDesktop(loadRenderer(input).dir)) throw new Error('请选择 Windows 版 Kimi Code Desktop 的安装目录。');
      runDesktop('uninstall', input);
    } else if (command === 'restore-entry') {
      if (!(await isSafeMode(flags['--state-dir'] ?? profileDirectory()))) throw new Error('安全模式标志不存在。');
      runDesktop('uninstall', input);
    } else if (command === 'configure') {
      const result = await configureTerminal(input, flags['--terminal']);
      console.log(result.safe ? '已保存终端设置。安全模式仍开启。' :
        result.installed ? '终端补丁已应用。请正常重开客户端。' : '终端补丁未加载。请正常重开客户端。');
    } else if (['release-install', 'repair-install', 'renderer-install'].includes(command)) {
      if (!input || !receipt || (command !== 'renderer-install' && !releaseId && !repairId)) throw new Error('安装参数不完整。');
      if (command === 'renderer-install' && (!flags['--state-dir'] || !flags['--bridge-build'])) throw new Error('缺少后台版本信息。');
      if (!isWindowsDesktop(loadRenderer(input).dir)) throw new Error('自动更新仅支持 Windows 版 Kimi Code Desktop。');
      const updateMode = flags['--update-mode'] ?? 'auto';
      if (!['auto', 'manual'].includes(updateMode)) throw new Error('无效的更新方式。');
      const repair = command === 'repair-install' ? { cacheId: flags['--cache-id'], stamp: flags['--stamp'] } : undefined;
      const recovery = !repair && flags['--cache-id'] ? {
        id: repairId, cacheId: flags['--cache-id'], stamp: flags['--stamp'],
        desktopVersion: flags['--desktop-version'], bundleHash: flags['--bundle-hash'],
      } : undefined;
      if (recovery && (!releaseId || !repairId || !recovery.stamp || !recovery.desktopVersion || !recovery.bundleHash)) {
        throw new Error('invalid-recovery-request');
      }
      const result = command === 'renderer-install' ? await installCachedRenderer(input, {
        sourceDir: sourceRoot, releaseId, repairId, bridgeBuild: flags['--bridge-build'], base: flags['--state-dir'],
        automatic: Boolean(recovery) || flags['--update-mode'] === 'auto', recovery, release: updateMode,
      }) : await installWindowsDesktop(input, {
        base: flags['--state-dir'], release: command === 'release-install' ? updateMode : undefined, repair, recovery,
        applyRenderer: (path, info) => applyWindowsRenderer(path, { ...info, releaseId, repairId }, receipt + '.renderer'),
      });
      await writeJson(receipt, result);
    } else {
      const windows = isWindowsDesktop(loadRenderer(input).dir);
      let result;
      if (windows && command === 'install') {
        result = await installDesktopWithElevation(input);
        await associateUpdateSource(result.directory).catch(() => console.warn('未能保存 Release 检查来源。'));
      }
      else if (windows && command === 'uninstall') {
        result = await uninstallWindowsDesktop(input);
      } else result = runDesktop(command, input);
      if (windows && command === 'status' && result.installed) {
        console.log(await bridgeStatus(desktopProfile(input)) ? 'XTools 维护后台已就绪。' : 'XTools 维护后台未连接。');
      }
      console.log(`XTools ${result.installed ? '已加载到启动入口' : '启动入口未加载'}。\n${result.directory}`);
    }
    }
  } catch (error) {
    if (receipt) await writeJson(receipt, { error: error.message, support: error.support }).catch(() => {});
    console.error(error.message);
    if (error.code === 'EACCES' || error.code === 'EPERM') {
      console.error('系统拒绝写入客户端目录。若 Kimi Code 安装在 Program Files，请从管理员终端运行安装命令。');
    }
    process.exitCode = 1;
  }
}
