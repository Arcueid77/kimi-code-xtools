import assert from 'node:assert/strict';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import { liveSupervisor, startMaintenanceSupervisor, stopSupervisor } from '../scripts/maintenance-supervisor.mjs';
import { bridgeRequest, liveBridge, readJson } from '../scripts/update-state.mjs';

const build = 'f159d2ac71bce912';

async function fixture(t, tick) {
  const parent = await realpath(tmpdir());
  const stateDir = await mkdtemp(join(parent, 'xtools-supervisor-test-'));
  let supervisor;
  t.after(async () => {
    await supervisor?.close();
    if (dirname(stateDir) === parent && await realpath(stateDir) === stateDir) {
      await rm(stateDir, { recursive: true, force: true, maxRetries: 2 });
    }
  });
  supervisor = await startMaintenanceSupervisor({ stateDir, build, tick, launcher: true });
  assert.ok(supervisor);
  assert.equal(await supervisor.recover(), true);
  const old = await liveBridge(stateDir);
  assert.equal(old.health.build, build);
  assert.notEqual(old.endpoint.pid, supervisor.endpoint.pid);
  return { stateDir, supervisor, old };
}

async function until(check) {
  const deadline = Date.now() + 7_000;
  do {
    const match = await check();
    if (match) return match;
    await delay(60);
  } while (Date.now() < deadline);
  assert.fail('Maintenance recovery did not complete');
}

test('a crashed maintenance child restarts automatically and leaves a bounded exit and recovery record', async (t) => {
  const { stateDir, supervisor, old } = await fixture(t, 160);
  const exited = Date.now();
  process.kill(old.endpoint.pid, 'SIGKILL');
  const replacement = await until(async () => {
    const live = await liveBridge(stateDir);
    return live?.endpoint.pid !== old.endpoint.pid && live;
  });
  assert.equal(replacement.health.build, build);
  const last = await until(async () => {
    const event = (await readJson(join(stateDir, 'maintenance-recovery.json')))?.events.at(-1);
    return event?.result === 'ready' && event;
  });
  assert.ok(last.exitedAt >= exited && last.recoveredAt >= last.exitedAt);
  assert.ok(last.exitCode === null || Number.isInteger(last.exitCode));
  assert.equal((await liveSupervisor(stateDir)).pid, supervisor.endpoint.pid);
  await stopSupervisor(stateDir, supervisor.endpoint);
  assert.equal(await liveBridge(stateDir), null);
  assert.equal(await liveSupervisor(stateDir), null);
});

test('the independent recovery entry is authenticated, waits for health, and coalesces concurrent recovery actions', async (t) => {
  const { stateDir, supervisor, old } = await fixture(t, 60_000);
  const endpoint = supervisor.endpoint;
  process.kill(old.endpoint.pid, 'SIGKILL');
  await until(async () => !(await liveBridge(stateDir)));
  const local = 'http://127.0.0.1:' + endpoint.port;
  assert.equal((await fetch(local + '/recover', { method: 'POST', headers: { origin: 'app://renderer' } })).status, 401);
  const offline = await (await bridgeRequest(endpoint, '/recovery')).json();
  assert.equal(offline.healthy, false);
  const recovery = () => fetch(local + '/recover', { method: 'POST', signal: AbortSignal.timeout(10_000),
    headers: { origin: 'app://renderer', authorization: 'Bearer ' + endpoint.secret } }).then((response) => response.json());
  const result = await Promise.all([recovery(), recovery()]);
  assert.ok(result.every((item) => item.healthy && item.lastExit.result === 'ready'));
  const current = await liveBridge(stateDir);
  assert.notEqual(current.endpoint.pid, old.endpoint.pid);
  assert.equal((await bridgeRequest(current.endpoint, '/updates')).status, 200);
  assert.equal((await readJson(join(stateDir, 'maintenance-recovery.json'))).events.length, 1);
});
