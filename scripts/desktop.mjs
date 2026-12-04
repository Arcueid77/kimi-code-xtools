import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { bridgeReady, installBridge, isWindowsDesktop, uninstallBridge } from './desktop-bridge-install.mjs';
import { patchTerminalEntry } from './terminal-entry.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const extension = 'kimi-code-xtools';
const start = `<!-- ${extension}:start -->`;
const end = `<!-- ${extension}:end -->`;
const hostScript = /<script\b[^>]*\btype=["']module["'][^>]*\bsrc=["'](\/assets\/main-[\w.-]+\.js)["'][^>]*>\s*<\/script>/i;
const originalEntry = /<!-- kimi-code-xtools:entry ([A-Za-z0-9+/=]+) -->/;
const files = ['xtools.mjs', 'workspace.mjs', 'tps.mjs', 'styles.css',
  'remote-identity.mjs', 'remote-adapter.mjs', 'remote-sidebar.mjs', 'cross-device-search.mjs', 'remote-terminal.mjs'];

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
  return { html: html.slice(0, from) + entry + html.slice(to), installed: true, terminal: Boolean(saved) };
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

function terminalEntry(renderer, originalPath) {
  const asset = join(renderer.dir, originalPath.slice(1));
  if (!existsSync(asset)) return null;
  verifyInside(renderer.dir, asset);
  const patched = patchTerminalEntry(readFileSync(asset, 'utf8'));
  if (!patched) return null;
  const name = `kimi-code-xtools-terminal-${hash(patched).slice(0, 16)}.js`;
  writeOnce(dirname(asset), name, patched);
  return `/assets/${name}`;
}

function install(renderer) {
  const assets = files.map((name) => ({ name, contents: readFileSync(join(here, '..', 'src', name)) }));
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
  const target = terminalEntry(renderer, originalPath);
  const block = [start];
  if (target) {
    block.push(`<!-- ${extension}:entry ${Buffer.from(entry).toString('base64')} -->`,
      `<script type="importmap">${JSON.stringify({ imports: { [originalPath]: target } })}</script>`);
  }
  block.push(`<link rel="stylesheet" href="${path}/styles.css">`, `<script type="module" src="${path}/xtools.mjs"></script>`);
  if (target) block.push(entry.replace(originalPath, target));
  block.push(end, '');
  const html = renderer.html.slice(0, position) + block.join(newline) + renderer.html.slice(position + (target ? entry.length : 0));
  replaceIndex(renderer, html);
  return { revision, terminal: Boolean(target) };
}

export function runDesktop(command, input) {
  const renderer = loadRenderer(input);
  if (command === 'status') return { installed: renderer.installed, directory: renderer.dir, terminal: Boolean(renderer.terminal) };
  if (command === 'install') return { installed: true, directory: renderer.dir, ...install(renderer) };
  if (command === 'uninstall') {
    replaceIndex(renderer, renderer.html);
    return { installed: false, directory: renderer.dir };
  }
  throw new Error('用法：node scripts/desktop.mjs install|status|uninstall [--app 安装目录]');
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const [command, flag, input, extra] = process.argv.slice(2);
  try {
    if (extra || (flag && (flag !== '--app' || !input))) throw new Error('指定安装目录时请使用 --app "安装目录"。');
    const result = runDesktop(command, input);
    if (isWindowsDesktop(result.directory)) {
      if (command === 'install') await installBridge();
      if (command === 'uninstall') await uninstallBridge();
      if (command === 'status' && result.installed) {
        console.log(await bridgeReady() ? '远控后台已就绪。' : '远控后台未连接。');
      }
    }
    console.log(`XTools ${result.installed ? '已加载到启动入口' : '启动入口未加载'}。\n${result.directory}`);
  } catch (error) {
    console.error(error.message);
    if (error.code === 'EACCES' || error.code === 'EPERM') {
      console.error('系统拒绝写入客户端目录。若 Kimi Code 安装在 Program Files，请从管理员终端运行安装命令。');
    }
    process.exitCode = 1;
  }
}
