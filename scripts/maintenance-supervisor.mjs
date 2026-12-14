import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { unlink } from 'node:fs/promises';
import { createServer } from 'node:http';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { isSafeMode } from './feature-settings.mjs';
import { acceptRenderer, bridgeVersion, json } from './remote-bridge.mjs';
import { acquireProcessLock, bridgeRequest, liveBridge, readBridgeEndpoint, readJson, writeJson } from './update-state.mjs';

const descriptor = 'recovery.json';
const entry = join(dirname(fileURLToPath(import.meta.url)), 'control-host.mjs');
const logFile = 'maintenance-recovery.json';

export async function liveSupervisor(base) {
  const endpoint = await readBridgeEndpoint(base, descriptor);
  if (endpoint?.kind !== 'recovery') return null;
  try {
    const response = await bridgeRequest(endpoint, '/health');
    if (!response.ok) return null;
    const info = await response.json();
    return info.pid === endpoint.pid ? { ...endpoint, build: info.build } : null;
  } catch { return null; }
}

export async function stopSupervisor(base, endpoint) {
  await bridgeRequest(endpoint, '/shutdown', 'POST').catch(() => {});
  for (let tries = 0; tries < 80; tries++) {
    if ((await readBridgeEndpoint(base, descriptor))?.secret !== endpoint.secret) return;
    await delay(100);
  }
  throw new Error('XTools 后台恢复入口未能退出。');
}

function launchWorker({ stateDir, build, launcher, startupLauncher }) {
  const args = launcher && startupLauncher ? [startupLauncher.app, startupLauncher.bundle] : [];
  return spawn(process.execPath, [entry, stateDir, build, ...(launcher ? ['--launcher', ...args] : [])],
    { stdio: 'ignore', windowsHide: true });
}

export async function startMaintenanceSupervisor({ stateDir, build, launcher = false, startupLauncher, startWorker = launchWorker,
  tick = 1_500, readyTimeout = 8_000 } = {}) {
  if (await isSafeMode(stateDir)) return null;
  const releaseLock = await acquireProcessLock(join(stateDir, 'recovery.pid'));
  if (!releaseLock) return null;
  const secret = randomBytes(32).toString('base64url');
  const path = join(stateDir, logFile);
  const saved = await readJson(path).catch(() => null);
  const events = Array.isArray(saved?.events) ? saved.events.slice(-20) : [];
  let worker, closing, pending, timer;
  let knownReady = false;
  let retryAt = 0;
  let failures = 0;
  let persisted = Promise.resolve();

  function persist() {
    const snapshot = { version: 1, events: events.map((event) => ({ ...event })) };
    persisted = persisted.catch(() => {}).then(() => writeJson(path, snapshot));
    void persisted.catch(() => {});
  }

  function noteExit(code, signal) {
    const previous = events.at(-1);
    if (previous?.result === 'waiting') previous.result = 'failed';
    events.push({ exitedAt: Date.now(), exitCode: Number.isInteger(code) ? code : null, signal: signal || undefined,
      result: closing ? 'stopped' : 'waiting' });
    if (events.length > 20) events.shift();
    knownReady = false;
    persist();
  }

  async function healthy() {
    const current = await liveBridge(stateDir);
    return current?.endpoint.kind === 'control' && current.health.build === build &&
      (!worker || current.endpoint.pid === worker.child.pid) ? current : null;
  }

  function launch() {
    const child = startWorker({ stateDir, build, launcher, startupLauncher });
    const running = { child };
    worker = running;
    running.done = new Promise((done) => {
      const exited = (code, signal) => {
        if (worker === running) {
          worker = undefined;
          noteExit(code, signal);
        }
        done();
      };
      child.once('exit', exited);
      child.once('error', () => exited(null, undefined));
    });
    return running;
  }

  function markReady() {
    knownReady = true;
    failures = retryAt = 0;
    const last = events.at(-1);
    if (last?.result === 'waiting' || last?.result === 'failed') {
      Object.assign(last, { result: 'ready', recoveredAt: Date.now() });
      persist();
    }
    return true;
  }

  function recover(force = false) {
    if (pending) return pending;
    if (closing || (!force && Date.now() < retryAt)) return Promise.resolve(false);
    pending = (async () => {
      if (await isSafeMode(stateDir) || closing) return false;
      if (await healthy()) return markReady();
      if (knownReady && !worker) noteExit(null, undefined);
      if (closing) return false;
      const running = worker ?? launch();
      const deadline = Date.now() + readyTimeout;
      while (!closing && worker === running && Date.now() < deadline) {
        if (await healthy()) return markReady();
        await delay(120);
      }
      if (!closing) {
        retryAt = Date.now() + Math.min(30_000, tick * 2 ** Math.min(failures++, 5));
        const last = events.at(-1);
        if (last?.result === 'waiting') { last.result = 'failed'; persist(); }
      }
      return false;
    })().finally(() => { pending = undefined; });
    return pending;
  }

  const status = async () => ({ healthy: Boolean(await healthy()), recovering: Boolean(pending), lastExit: events.at(-1) });
  const server = createServer(async (req, res) => {
    if (!acceptRenderer(req, res, secret)) return;
    try {
      if (req.url === '/health' && req.method === 'GET') return json(res, 200, { pid: process.pid, build });
      if (req.url === '/recovery' && req.method === 'GET') return json(res, 200, await status());
      if (req.url === '/recover' && req.method === 'POST') {
        await recover(true);
        return json(res, 200, await status());
      }
      if (req.url === '/shutdown' && req.method === 'POST') {
        res.once('finish', () => { void close(); });
        return json(res, 200, { stopping: true });
      }
      return json(res, 404, { error: 'unknown-recovery-route' });
    } catch { if (!res.destroyed) return json(res, 503, { error: 'recovery-unavailable' }); }
  });

  function close() {
    closing ??= Promise.resolve().then(async () => {
      clearInterval(timer);
      const running = worker;
      const live = await healthy();
      if (live) await bridgeRequest(live.endpoint, '/shutdown', 'POST').catch(() => {});
      if (running) {
        const timeout = new AbortController();
        try {
          await Promise.race([running.done, delay(2_500, null, { signal: timeout.signal })]);
          if (worker === running) {
            running.child.kill();
            const exit = new AbortController();
            try { await Promise.race([running.done, delay(2_000, null, { signal: exit.signal })]); }
            finally { exit.abort(); }
          }
        } finally { timeout.abort(); }
      }
      await pending?.catch(() => {});
      await persisted.catch(() => {});
      server.closeAllConnections();
      await new Promise((done) => server.close(done));
      if ((await readBridgeEndpoint(stateDir, descriptor))?.secret === secret) {
        await unlink(join(stateDir, descriptor)).catch(() => {});
      }
      await releaseLock();
    });
    return closing;
  }

  try {
    await new Promise((ready, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', ready);
    });
    const endpoint = { version: bridgeVersion, port: server.address().port, secret, pid: process.pid, kind: 'recovery' };
    await writeJson(join(stateDir, descriptor), endpoint);
    timer = setInterval(() => {
      void Promise.all([isSafeMode(stateDir), readBridgeEndpoint(stateDir, descriptor)])
        .then(([safe, current]) => safe || current?.secret !== secret ? close() : recover()).catch(() => {});
    }, tick).unref();
    void recover().catch(() => {});
    return { endpoint, close, recover };
  } catch (error) {
    await close();
    throw error;
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try {
    const [stateDir, build] = process.argv.slice(2);
    if (!stateDir || !/^[a-f0-9]{16}$/.test(build ?? '')) throw new Error('Invalid XTools maintenance startup.');
    const supervisor = await startMaintenanceSupervisor({ stateDir, build });
    if (supervisor) for (const signal of ['SIGTERM', 'SIGINT']) process.once(signal, () => { void supervisor.close(); });
  } catch {
    process.exitCode = 1;
  }
}
