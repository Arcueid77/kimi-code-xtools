import { execFile } from 'node:child_process';
import { access, readFile, readdir, readlink, realpath, stat } from 'node:fs/promises';
import { constants } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { promisify } from 'node:util';

const execute = promisify(execFile);
const macNames = ['Kimi Code.app', 'Kimi Code Canary.app', 'Kimi Code Preview.app'];
const windowsNames = ['Kimi Code', 'Kimi Code Canary', 'Kimi Code Preview'];
const linuxImage = /^kimi[ -]code(?:[ -].+)?\.AppImage$/i;
const linuxLocations = ['/opt/Kimi Code/kimi-code', '/opt/Kimi Code Canary/kimi-code-canary', '/usr/lib/kimi-code/kimi-code',
  '/usr/lib/kimi-code-desktop/kimi-code', '/usr/local/lib/kimi-code/kimi-code'];

async function executable(file) {
  try {
    const path = await realpath(file);
    if (!(await stat(path)).isFile()) return null;
    await access(path, constants.X_OK);
    return path;
  } catch { return null; }
}

async function plist(file, key) {
  try {
    const result = await execute('/usr/bin/plutil', ['-extract', key, 'raw', '-o', '-', file], { timeout: 3_000 });
    return result.stdout.trim();
  } catch { return undefined; }
}

async function macApp(bundle) {
  const info = join(bundle, 'Contents', 'Info.plist');
  const [id, name, version] = await Promise.all(['CFBundleIdentifier', 'CFBundleExecutable', 'CFBundleShortVersionString'].map((key) => plist(info, key)));
  if (!/^com\.kimi\.code\.desktop(?:\.(?:canary|preview))?$/.test(id ?? '') || !/^Kimi Code(?: (?:Canary|Preview))?$/.test(name ?? '')) return null;
  const file = await executable(join(bundle, 'Contents', 'MacOS', name));
  return file ? { file, bundle, version, format: 'app' } : null;
}

export function sameWindowsPath(first, second) {
  const key = (path) => path.replaceAll('/', '\\').toLowerCase();
  return typeof first === 'string' && typeof second === 'string' && key(first) === key(second);
}

export function windowsPowerShell(script, { env = process.env, timeout = 8_000 } = {}) {
  return execute('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand',
    Buffer.from("[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false); $ErrorActionPreference = 'Stop';\n" + script, 'utf16le').toString('base64')],
  { env, timeout, windowsHide: true, maxBuffer: 512 * 1024 });
}

async function windowsRenderer(file) {
  const directory = join(dirname(file), 'resources', 'desktop-dist');
  const index = join(directory, 'index.html');
  if (!sameWindowsPath(await realpath(index), index)) throw new Error('Kimi Code 渲染入口指向其他位置。');
  const info = await stat(index);
  if (!info.isFile() || info.size > 1024 * 1024) throw new Error('Kimi Code 渲染入口无效。');
  return readFile(index, 'utf8');
}

function patchedRenderer(html) {
  return /<!--\s*kimi-code-xtools:|id=["']xtools-bootstrap["']|(?:src|href)=["'][^"']*(?:\/kimi-code-xtools\/|\/assets\/kimi-code-xtools-terminal-)/i.test(html);
}

export async function verifyPortableEntry(app) {
  const html = await windowsRenderer(app.file);
  if (patchedRenderer(html)) {
    throw new Error('目标客户端已安装 XTools 入口补丁。请使用安装模式，或运行 Uninstall.cmd 后再用便携启动器。');
  }
  if (!/<title>\s*Kimi Code(?: (?:Canary|Preview))?\s*<\/title>/i.test(html) ||
      !/<script\b[^>]*\bsrc=["']\/assets\/main-[\w.-]+\.js["']/i.test(html)) {
    throw new Error('找不到可识别的 Kimi Code Desktop 渲染入口。');
  }
}

async function windowsApp(supplied, env, target) {
  const canaryOnly = target === 'canary';
  const roots = [env.LOCALAPPDATA && join(env.LOCALAPPDATA, 'Programs'), env.ProgramW6432, env.ProgramFiles].filter(Boolean);
  const names = canaryOnly ? ['Kimi Code Canary'] : windowsNames;
  const inDirectory = (directory) => names.map((name) => join(directory, name + '.exe'));
  const paths = supplied ? (/\.exe$/i.test(supplied) ? [supplied] : inDirectory(supplied))
    : names.flatMap((name) => roots.flatMap((root) => inDirectory(join(root, name))));
  for (const path of new Set(paths)) {
    const file = await executable(path);
    if (!file || !/\.exe$/i.test(file)) continue;
    if (target && canaryOnly !== (basename(file).toLowerCase() === 'kimi code canary.exe')) continue;
    const html = await windowsRenderer(file).catch(() => null);
    if (html && (patchedRenderer(html) || /<title>\s*Kimi Code(?: (?:Canary|Preview))?\s*<\/title>/i.test(html))) {
      return { file, format: 'windows' };
    }
  }
  if (canaryOnly) throw new Error('未找到 Kimi Code Canary，请用 --app 指定安装目录。Kimi Code Canary not found. Specify its directory with --app.');
  throw new Error('找不到 Windows Kimi Code Desktop。用 --app 指定客户端 EXE 或安装目录。');
}

export async function discoverKimi({ app, platform = process.platform, home = homedir(), locations = linuxLocations,
  env = process.env, canaryOnly = false, target = canaryOnly ? 'canary' : undefined } = {}) {
  const matches = file => !target || (target === 'canary') === /canary/i.test(basename(file));
  const supplied = app ? resolve(app) : undefined;
  if (platform === 'win32') return windowsApp(supplied, env, target);
  if (platform === 'darwin') {
    const names = macNames.filter(matches);
    const apps = supplied ? [supplied] : names.flatMap((name) => ['/Applications', join(home, 'Applications')].map((dir) => join(dir, name)));
    for (const bundle of apps) {
      const found = await macApp(bundle);
      if (found && matches(bundle)) return found;
    }
  } else if (platform === 'linux') {
    if (supplied) {
      const file = await executable(supplied);
      if (file && matches(file) &&
          (linuxImage.test(basename(supplied)) || /^kimi-code(?:-desktop|-canary)?$/.test(basename(file)))) {
        return { file, format: linuxImage.test(basename(supplied)) ? 'appimage' : 'installed' };
      }
    } else {
      for (const location of locations) {
        const file = await executable(location);
        if (file && matches(file)) return { file, format: 'installed' };
      }
      const images = [];
      for (const directory of [join(home, 'Applications'), join(home, '.local', 'bin')]) {
        const entries = await readdir(directory).catch(() => []);
        for (const entry of entries.filter((name) => linuxImage.test(name))) {
          const file = await executable(join(directory, entry));
          if (file && matches(file) && !images.includes(file)) images.push(file);
        }
      }
      if (images.length === 1) return { file: images[0], format: 'appimage' };
      if (images.length > 1) throw new Error('找到多个 Kimi Code AppImage。用 --app 指定要打开的文件。');
    }
  }
  if (target === 'canary') throw new Error('未找到 Kimi Code Canary。Kimi Code Canary not found. Specify its path with --app.');
  throw new Error(platform === 'darwin' ? '找不到官方 Kimi Code.app。用 --app 指定应用路径。' :
    '找不到官方 Kimi Code。用 --app 指定 AppImage 或桌面客户端二进制。');
}

export async function windowsDesktopRunning(file) {
  const { stdout } = await windowsPowerShell(`
    $session = (Get-Process -Id $PID).SessionId
    [Console]::Write([int][bool](Get-Process | Where-Object {
      $_.SessionId -eq $session -and $_.ProcessName -eq $env:XTOOLS_DESKTOP_IMAGE -and
        (!$_.Path -or $_.Path -eq $env:XTOOLS_DESKTOP_PATH)
    } | Select-Object -First 1))
  `, { env: { ...process.env, XTOOLS_DESKTOP_IMAGE: basename(file).replace(/\.exe$/i, ''), XTOOLS_DESKTOP_PATH: file } });
  if (!/^[01]$/.test(stdout)) throw new Error('无法确认 Kimi Code 客户端进程状态。');
  return stdout === '1';
}

export function windowsListenerIdentity(snapshot, expected) {
  if (!snapshot || snapshot.pid !== expected.pid || snapshot.parent !== expected.launcher ||
      !sameWindowsPath(snapshot.file, expected.file) || !/^\d{17,19}$/.test(snapshot.started) ||
      (expected.started && snapshot.started !== expected.started) || !Array.isArray(snapshot.listeners)) return null;
  const address = expected.address === '[::1]' ? '::1' : expected.address;
  const local = new Set(['127.0.0.1', '::1']);
  if (!local.has(address) || !snapshot.listeners.some((item) => item.address === address) ||
      snapshot.listeners.some(({ pid, address, port }) => pid !== expected.pid || !local.has(address) || port !== expected.port)) return null;
  return { started: snapshot.started, version: typeof snapshot.version === 'string' ? snapshot.version : undefined };
}

export async function windowsDebugIdentity(expected) {
  const { pid, port, launcher } = expected;
  if (![pid, port, launcher].every((value) => Number.isSafeInteger(value) && value > 0) || port > 65535) return null;
  const result = await windowsPowerShell(`
    $before = Get-Process -Id ${pid}
    $started = $before.StartTime.ToUniversalTime().Ticks.ToString()
    $ancestry = Get-CimInstance -ClassName Win32_Process -Filter 'ProcessId = ${pid}'
    $listeners = @(Get-NetTCPConnection -State Listen -LocalPort ${port} | ForEach-Object {
      @{pid=[int]$_.OwningProcess; address=$_.LocalAddress; port=[int]$_.LocalPort}
    })
    $after = Get-Process -Id ${pid}
    if ($after.StartTime.ToUniversalTime().Ticks.ToString() -ne $started) { throw 'Process changed during verification' }
    @{
      pid=[int]$after.Id; parent=[int]$ancestry.ParentProcessId; file=$after.Path; started=$started;
      version=$after.FileVersionInfo.FileVersion; listeners=$listeners
    } | ConvertTo-Json -Depth 3 -Compress
  `).catch(() => null);
  if (!result) return null;
  try { return windowsListenerIdentity(JSON.parse(result.stdout), expected); }
  catch { return null; }
}

async function descendants(root) {
  const output = await execute('ps', ['-ax', '-o', 'pid=', '-o', 'ppid='], { timeout: 3_000 });
  const pairs = output.stdout.trim().split('\n').map((line) => line.trim().split(/\s+/).map(Number));
  const pids = new Set([root]);
  while (true) {
    const count = pids.size;
    for (const [pid, parent] of pairs) if (pid > 0 && pids.has(parent)) pids.add(pid);
    if (count === pids.size) return [...pids];
  }
}

export function linuxDebugSockets(tables, port) {
  const listeners = tables.flatMap((table) => table.trim().split('\n').slice(1).map((line) => line.trim().split(/\s+/)))
    .filter((fields) => fields[3] === '0A' && parseInt(fields[1]?.split(':').at(-1), 16) === port);
  const local = new Set(['0100007F', '00000000000000000000000001000000']);
  if (!listeners.length || listeners.some((fields) => !local.has(fields[1].split(':')[0].toUpperCase()))) return [];
  return listeners.map((fields) => 'socket:[' + fields[9] + ']');
}

export async function ownsDebugPort(pid, port, platform = process.platform, owner) {
  if (!Number.isInteger(pid) || pid < 1 || !Number.isInteger(port) || port < 1 || port > 65535) return false;
  if (platform === 'win32') return Boolean(owner?.started && await windowsDebugIdentity({ ...owner, pid, port }));
  const pids = await descendants(pid).catch(() => []);
  if (!pids.length) return false;
  if (platform === 'darwin') {
    const result = await execute('/usr/sbin/lsof', ['-nP', '-a', '-p', pids.join(','), '-iTCP:' + port, '-sTCP:LISTEN', '-Fn'],
      { timeout: 3_000 }).catch(() => null);
    const addresses = (result?.stdout ?? '').split('\n').filter((line) => line.startsWith('n'));
    return addresses.length > 0 && addresses.every((line) => line === 'n127.0.0.1:' + port || line === 'n[::1]:' + port);
  }
  if (platform === 'linux') {
    const tables = await Promise.all(['/proc/net/tcp', '/proc/net/tcp6'].map((path) => readFile(path, 'utf8').catch(() => '')));
    const sockets = new Set(linuxDebugSockets(tables, port));
    if (!sockets.size) return false;
    // A listening socket must belong to the process launched by this wrapper or one of its children.
    const owned = new Set();
    for (const processId of pids) {
      const dir = '/proc/' + processId + '/fd';
      const descriptors = await readdir(dir).catch(() => []);
      for (const fd of descriptors) {
        const entry = await readlink(join(dir, fd)).catch(() => '');
        if (sockets.has(entry)) owned.add(entry);
      }
    }
    return owned.size === sockets.size;
  }
  return false;
}
