import { execFile, execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, open, readFile, realpath, rename, unlink, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { basename, dirname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import { isDesktopCanary } from '../src/compatibility.mjs';

const execute = promisify(execFile);

// The client installation owns its profile. Changing XTools update channels
// must never switch the maintenance worker to another copy of Desktop.
export function isCanaryProfile(base) {
  const parent = dirname(base);
  return basename(basename(parent) === 'portable' ? dirname(parent) : parent) === 'canary';
}

export function isCanaryDesktop(directory) {
  return basename(windowsDesktopExecutable(directory) ?? '') === 'Kimi Code Canary.exe';
}

export function windowsDesktopExecutable(directory) {
  if (process.platform !== 'win32') return;
  const root = dirname(dirname(directory));
  return ['Kimi Code.exe', 'Kimi Code Canary.exe'].map(file => join(root, file)).find(existsSync);
}

export function readDesktopVersion(directory) {
  const exe = windowsDesktopExecutable(directory);
  if (!exe) return;
  // A cold PowerShell start can time out just after unpacking Desktop.
  // Retry the read only. Never substitute ProductVersion (it drops the Canary suffix).
  for (const timeout of [4000, 8000]) {
    try {
      const version = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
        '(Get-Item -LiteralPath $env:XTOOLS_OFFICIAL_EXE).VersionInfo.FileVersion'], {
        env: { ...process.env, XTOOLS_OFFICIAL_EXE: exe }, encoding: 'utf8', timeout, windowsHide: true,
      }).trim();
      if (basename(exe) === 'Kimi Code Canary.exe') return isDesktopCanary(version) ? version : undefined;
      return /^\d+(?:\.\d+){1,3}$/.test(version) ? version : undefined;
    } catch (error) {
      if (error.code !== 'ETIMEDOUT') return;
    }
  }
}

export async function readDesktopBuild(directory) {
  const html = await readFile(join(directory, 'index.html'), 'utf8');
  const encoded = html.match(/<!-- kimi-code-xtools:entry ([A-Za-z0-9+/=]+) -->/)?.[1];
  const native = encoded ? Buffer.from(encoded, 'base64').toString('utf8') : html;
  const main = native.match(/<script\b[^>]*\bsrc=["']\/assets\/(main-[\w.-]+\.js)["']/)?.[1];
  const bytes = main && await readFile(join(directory, 'assets', main)).catch(() => null);
  return { desktopVersion: readDesktopVersion(directory),
    bundleHash: bytes ? createHash('sha256').update(bytes).digest('hex') : undefined };
}

export function updateDirectory(stateDir) {
  return join(stateDir, 'updates');
}

export async function readJson(path) {
  try {
    return JSON.parse(await readFile(path, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

export async function writeAtomic(path, value, beforeReplace) {
  const temporary = `${path}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, value, { flag: 'wx', mode: 0o600 });
    for (let attempt = 0; ; attempt += 1) {
      try {
        if (beforeReplace) await beforeReplace();
        await rename(temporary, path);
        return;
      } catch (error) {
        // Windows can temporarily deny replacing an open destination.
        if (process.platform !== 'win32' || attempt >= 3 || !['EACCES', 'EBUSY', 'EPERM'].includes(error.code)) throw error;
        await delay(50 * (attempt + 1));
      }
    }
  } finally {
    await unlink(temporary).catch(() => {});
  }
}

export function writeJson(path, value) {
  return writeAtomic(path, JSON.stringify(value, null, 2) + '\n');
}

async function readLock(path) {
  const file = await open(path, 'r').catch((error) => {
    if (error.code !== 'ENOENT') throw error;
  });
  if (!file) return undefined;
  try {
    const text = await file.readFile('utf8');
    const value = Number(text);
    const pid = Number.isSafeInteger(value) && value > 0 ? value : undefined;
    return { pid, text, stamp: await file.stat({ bigint: true }) };
  } finally {
    await file.close();
  }
}

async function lockOwnerState({ pid, stamp }) {
  if (!pid) return Date.now() - Number(stamp.mtimeMs) >= 30_000 ? 'stale' : 'unverified';
  try {
    process.kill(pid, 0);
  } catch (error) {
    return error.code === 'ESRCH' ? 'stale' : 'unverified';
  }
  if (process.platform !== 'win32' || pid === process.pid) return 'active';

  // Keep the numeric PID format for older installers. A process born after the
  // record was written cannot be its owner, even when the PID still exists.
  try {
    const { stdout } = await execute('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
      '$p = Get-Process -Id ' + pid + ' -ErrorAction Stop; [Console]::Write([DateTimeOffset]::new($p.StartTime).ToUnixTimeMilliseconds())',
    ], { windowsHide: true, timeout: 4_000, maxBuffer: 4_096 });
    if (/^\d+$/.test(stdout.trim())) return BigInt(stdout.trim()) * 1_000_000n > stamp.mtimeNs ? 'stale' : 'active';
  } catch {}
  return 'unverified';
}

export async function inspectProcessLock(path) {
  try {
    const record = await readLock(path);
    return record ? { pid: record.pid, state: await lockOwnerState(record) } : { state: 'absent' };
  } catch {
    return { state: 'unverified' };
  }
}

async function reserveWindowsLock(path) {
  const hash = createHash('sha256').update(path.toLowerCase()).digest('hex');
  const address = '\\\\.\\pipe\\kimi-code-xtools-lock-' + hash;
  const server = createServer((connection) => connection.destroy());
  try {
    await new Promise((ready, reject) => {
      server.once('error', reject);
      server.listen(address, () => {
        server.off('error', reject);
        ready();
      });
    });
  } catch (error) {
    if (error.code !== 'EADDRINUSE') throw error;
    return undefined;
  }
  server.unref();
  return () => new Promise((done) => server.close(done));
}

const sameFile = (left, right) => left.dev === right.dev && left.ino === right.ino;

async function claimLock(path) {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const file = await open(path, 'wx', 0o600).catch((error) => {
      if (error.code !== 'EEXIST') throw error;
    });
    if (file) {
      try {
        try {
          await file.writeFile(String(process.pid));
          return await file.stat({ bigint: true });
        } finally {
          await file.close();
        }
      } catch (error) {
        await unlink(path).catch(() => {});
        throw error;
      }
    }
    const observed = await readLock(path);
    if (!observed) continue;
    if (await lockOwnerState(observed) !== 'stale') return undefined;
    const current = await readLock(path);
    if (!current) continue;
    if (current.text !== observed.text || !sameFile(current.stamp, observed.stamp) ||
        current.stamp.mtimeNs !== observed.stamp.mtimeNs) return undefined;
    await unlink(path).catch((error) => {
      if (error.code !== 'ENOENT') throw error;
    });
  }
  return undefined;
}

export async function acquireProcessLock(path) {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  path = join(await realpath(dirname(path)), basename(path));
  // A Windows pipe is exclusive and disappears when its owner exits. Hold it
  // across legacy lock reclamation, creation and release.
  const releasePipe = process.platform === 'win32' ? await reserveWindowsLock(path) : undefined;
  if (process.platform === 'win32' && !releasePipe) return undefined;
  let owner;
  try {
    owner = await claimLock(path);
  } finally {
    if (!owner) await releasePipe?.();
  }
  if (!owner) return undefined;
  let released;
  return () => released ??= (async () => {
    try {
      const record = await readLock(path).catch(() => undefined);
      if (record?.pid === process.pid && sameFile(record.stamp, owner)) await unlink(path).catch(() => {});
    } finally {
      await releasePipe?.();
    }
  })();
}

export async function withProcessLock(path, work) {
  const release = await acquireProcessLock(path);
  if (!release) return undefined;
  try { return await work(); } finally { await release(); }
}

export function rendererBuild(html) {
  const document = html.replace(/<!--[\s\S]*?-->/g, '');
  const loaded = document.match(/<script\b[^>]*\bsrc=["']\/kimi-code-xtools\/([a-f0-9]{16})\/xtools\.mjs["']/);
  const release = document.match(/<meta name="kimi-code-xtools-release" content="([0-9]+)">/);
  const version = document.match(/<meta name="kimi-code-xtools-version" content="(\d+\.\d+\.\d+(?:-(?:beta|canary)\.\d+)?)">/);
  const repair = document.match(/<meta name="kimi-code-xtools-repair" content="([a-f0-9-]{36})">/);
  const bridge = document.match(/<meta name="kimi-code-xtools-bridge-build" content="([a-f0-9]{16})">/);
  return { revision: loaded?.[1], version: version?.[1], releaseId: release?.[1], repairId: repair?.[1], bridgeBuild: bridge?.[1] };
}

export async function readBridgeEndpoint(stateDir, file = 'endpoint.json') {
  try {
    const info = await readJson(join(stateDir, file));
    return info?.version === 1 && Number.isInteger(info.port) && info.port >= 1 && info.port <= 65535 &&
      typeof info.secret === 'string' && /^[A-Za-z0-9_-]{43}$/.test(info.secret) ? info : null;
  } catch { return null; }
}

export async function readHelperEndpoint(stateDir) {
  return await readBridgeEndpoint(stateDir, 'control.json') ?? await readBridgeEndpoint(stateDir);
}

export function bridgeRequest(endpoint, path, method = 'GET') {
  return fetch(`http://127.0.0.1:${endpoint.port}${path}`, {
    method, signal: AbortSignal.timeout(1_200), redirect: 'error',
    headers: { origin: 'app://renderer', authorization: `Bearer ${endpoint.secret}` },
  });
}

export async function liveBridge(stateDir) {
  const endpoint = await readHelperEndpoint(stateDir);
  if (!endpoint) return null;
  try {
    const result = await bridgeRequest(endpoint, '/health');
    if (!result.ok) return null;
    const health = await result.json();
    return health.version === endpoint.version ? { endpoint, health } : null;
  } catch { return null; }
}
