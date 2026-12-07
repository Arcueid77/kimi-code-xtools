import { execFile } from 'node:child_process';
import { access, readFile, readdir, readlink, realpath, stat } from 'node:fs/promises';
import { constants } from 'node:fs';
import { homedir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { promisify } from 'node:util';

const execute = promisify(execFile);
const macNames = ['Kimi Code.app', 'Kimi Code Canary.app', 'Kimi Code Preview.app'];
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

export async function discoverKimi({ app, platform = process.platform, home = homedir(), locations = linuxLocations } = {}) {
  const supplied = app ? resolve(app) : undefined;
  if (platform === 'darwin') {
    const apps = supplied ? [supplied] : macNames.flatMap((name) => ['/Applications', join(home, 'Applications')].map((dir) => join(dir, name)));
    for (const bundle of apps) {
      const found = await macApp(bundle);
      if (found) return found;
    }
  } else if (platform === 'linux') {
    if (supplied) {
      const file = await executable(supplied);
      if (file && (linuxImage.test(basename(supplied)) || /^kimi-code(?:-desktop|-canary)?$/.test(basename(file)))) {
        return { file, format: linuxImage.test(basename(supplied)) ? 'appimage' : 'installed' };
      }
    } else {
      for (const location of locations) {
        const file = await executable(location);
        if (file) return { file, format: 'installed' };
      }
      const images = [];
      for (const directory of [join(home, 'Applications'), join(home, '.local', 'bin')]) {
        const entries = await readdir(directory).catch(() => []);
        for (const entry of entries.filter((name) => linuxImage.test(name))) {
          const file = await executable(join(directory, entry));
          if (file && !images.includes(file)) images.push(file);
        }
      }
      if (images.length === 1) return { file: images[0], format: 'appimage' };
      if (images.length > 1) throw new Error('找到多个 Kimi Code AppImage。用 --app 指定要打开的文件。');
    }
  } else {
    throw new Error('Windows 请使用现有 XTools 安装方式。');
  }
  throw new Error(platform === 'darwin' ? '找不到官方 Kimi Code.app。用 --app 指定应用路径。' :
    '找不到官方 Kimi Code。用 --app 指定 AppImage 或桌面客户端二进制。');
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

export async function ownsDebugPort(pid, port, platform = process.platform) {
  if (!Number.isInteger(pid) || pid < 1 || !Number.isInteger(port) || port < 1 || port > 65535) return false;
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
