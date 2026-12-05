import { randomUUID } from 'node:crypto';
import { mkdir, open, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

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

export async function writeAtomic(path, value) {
  const temporary = `${path}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, value, { flag: 'wx', mode: 0o600 });
    for (let attempt = 0; ; attempt += 1) {
      try {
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

export async function acquireProcessLock(path) {
  await mkdir(dirname(path), { recursive: true });
  let handle;
  try {
    handle = await open(path, 'wx', 0o600);
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
    const observed = await readFile(path, 'utf8').catch(() => '');
    const pid = Number(observed);
    if (Number.isSafeInteger(pid) && pid > 0) {
      try {
        process.kill(pid, 0);
        return undefined;
      } catch (failure) {
        if (failure.code !== 'ESRCH') return undefined;
      }
    } else {
      const record = await stat(path).catch(() => null);
      if (!record || Date.now() - record.mtimeMs < 30_000) return undefined;
    }
    if (await readFile(path, 'utf8').catch(() => null) !== observed) return undefined;
    await unlink(path);
    return acquireProcessLock(path);
  }
  try {
    try { await handle.writeFile(String(process.pid)); } finally { await handle.close(); }
    return () => unlink(path).catch(() => {});
  } catch (error) {
    await unlink(path).catch(() => {});
    throw error;
  }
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
  const version = document.match(/<meta name="kimi-code-xtools-version" content="(\d+\.\d+\.\d+)">/);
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
