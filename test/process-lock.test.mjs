import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, realpath, rm, utimes, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { startControlHost } from '../scripts/control-host.mjs';
import { startRemoteBridge } from '../scripts/remote-bridge.mjs';
import { bridgeRequest, inspectProcessLock, liveBridge, readBridgeEndpoint, writeJson } from '../scripts/update-state.mjs';

async function sandbox(context) {
  const parent = await realpath(tmpdir());
  const base = await mkdtemp(join(parent, 'xtools-process-lock-'));
  const children = [];
  context.after(async () => {
    for (const { child, exit } of children) {
      if (child.exitCode === null && child.signalCode === null) child.kill();
      await exit.catch(() => {});
    }
    if (await realpath(base) === base && dirname(base) === parent) await rm(base, { recursive: true, force: true });
  });
  return {
    base,
    launch(command, args, stdio) {
      const child = spawn(command, args, { stdio, windowsHide: true });
      const exit = once(child, 'exit');
      void exit.catch(() => {});
      children.push({ child, exit });
      return { child, exit };
    },
  };
}

async function recycledLocks(fixture) {
  const { child } = fixture.launch('cmd.exe', ['/d', '/q'], ['pipe', 'ignore', 'inherit']);
  await once(child, 'spawn');
  const previousWrite = new Date(Date.now() - 120_000);
  for (const name of ['control.pid', 'bridge.pid']) {
    const path = join(fixture.base, name);
    await writeFile(path, String(child.pid));
    await utimes(path, previousWrite, previousWrite);
    assert.deepEqual(await inspectProcessLock(path), { pid: child.pid, state: 'stale' });
  }
  return child;
}

test('a second start preserves the active maintenance endpoint', async (context) => {
  const { base } = await sandbox(context);
  const options = { stateDir: base, monitorUpdates: false };
  const controller = await startControlHost(options);
  try {
    assert.equal(await startControlHost(options), null);
    assert.equal((await liveBridge(base)).endpoint.secret, controller.endpoint.secret);
    assert.deepEqual(await inspectProcessLock(join(base, 'control.pid')), { pid: process.pid, state: 'active' });
  } finally {
    await controller.close();
  }
});

test('recovers both legacy locks when a Windows PID now belongs to cmd.exe', {
  skip: process.platform !== 'win32',
}, async (context) => {
  const fixture = await sandbox(context);
  const replacement = await recycledLocks(fixture);
  const { base } = fixture;
  const closedPort = createServer();
  await new Promise((ready) => closedPort.listen(0, '127.0.0.1', ready));
  const port = closedPort.address().port;
  await new Promise((closed) => closedPort.close(closed));
  const staleEndpoint = { port, version: 1, secret: 's'.repeat(43), pid: replacement.pid };
  await writeJson(join(base, 'control.json'), { ...staleEndpoint, kind: 'control' });
  await writeJson(join(base, 'endpoint.json'), staleEndpoint);
  assert.equal(await liveBridge(base), null);

  let devices = [{ id: 'first', name: 'First fixture device', online: true }];
  const controller = await startControlHost({ stateDir: base, monitorUpdates: false,
    startBridge: (options) => startRemoteBridge({
      ...options, loadAccount: async () => ({ account: 'fixture', region: 'mainland-cn' }),
      relay: { clear() {}, async devices() { return { devices }; } },
    }),
  });
  try {
    assert.ok(controller);
    const response = await fetch('http://127.0.0.1:' + controller.endpoint.port + '/features/remote', {
      method: 'POST', signal: AbortSignal.timeout(8_000),
      headers: { origin: 'app://renderer', authorization: 'Bearer ' + controller.endpoint.secret },
    });
    assert.deepEqual(await response.json(), { remoteActive: true });
    const remote = await readBridgeEndpoint(base);
    assert.equal(remote.pid, process.pid);
    assert.notEqual(remote.secret, staleEndpoint.secret);
    assert.deepEqual((await (await bridgeRequest(remote, '/state')).json()).devices, devices);
    devices = [{ id: 'second', name: 'Second fixture device', online: true }];
    assert.deepEqual((await (await bridgeRequest(remote, '/state?refresh=1')).json()).devices, devices);
    assert.equal(replacement.exitCode, null);
  } finally {
    await controller?.close();
  }
  assert.equal((await inspectProcessLock(join(base, 'control.pid'))).state, 'absent');
  assert.equal((await inspectProcessLock(join(base, 'bridge.pid'))).state, 'absent');
});

const competingStart = [
  "import { once } from 'node:events';",
  'const { startControlHost } = await import(process.argv[1]);',
  "const start = once(process, 'message');",
  "process.send('ready');",
  'await start;',
  'const host = await startControlHost({ stateDir: process.argv[2], monitorUpdates: false });',
  'if (host) {',
  "  const stop = once(process, 'message');",
  "  process.send('started');",
  '  await stop;',
  '  await host.close();',
  "} else process.send('busy');",
  'process.disconnect();',
].join('\n');

test('two independent startup requests have a single owner and leave it reachable', async (context) => {
  const fixture = await sandbox(context);
  if (process.platform === 'win32') await recycledLocks(fixture);
  const entry = new URL('../scripts/control-host.mjs', import.meta.url).href;
  const contenders = Array.from({ length: 2 }, () => fixture.launch(process.execPath,
    ['--input-type=module', '-e', competingStart, entry, fixture.base], ['ignore', 'ignore', 'inherit', 'ipc']));
  const message = ({ child, exit }) => Promise.race([
    once(child, 'message', { signal: AbortSignal.timeout(10_000) }).then(([value]) => value),
    exit.then(([code]) => { throw new Error('Startup fixture exited before replying: ' + code); }),
  ]);
  assert.deepEqual(await Promise.all(contenders.map(message)), ['ready', 'ready']);
  const replies = contenders.map(message);
  for (const { child } of contenders) child.send('start');
  const status = await Promise.all(replies);
  assert.deepEqual([...status].sort(), ['busy', 'started']);
  const winner = contenders[status.indexOf('started')];
  const lock = join(fixture.base, 'control.pid');
  assert.equal(await readFile(lock, 'utf8'), String(winner.child.pid));
  assert.equal((await liveBridge(fixture.base)).endpoint.pid, winner.child.pid);
  winner.child.send('stop');
  assert.deepEqual(await winner.exit, [0, null]);
  assert.equal((await inspectProcessLock(lock)).state, 'absent');
});
