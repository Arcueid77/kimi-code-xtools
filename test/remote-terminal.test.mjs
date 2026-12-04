import assert from 'node:assert/strict';
import test from 'node:test';
import { createRemoteTerminal, sshDestination } from '../src/remote-terminal.mjs';

test('accepts SSH destinations and rejects extra options or invalid ports', () => {
  for (const target of ['my-host', 'user@my-host', 'ssh://user@[::1]:2222']) assert.equal(sshDestination(target), target);
  for (const target of ['--version', 'host -o x', 'ssh://user:pass@host', 'ssh://host:65536', 'ssh://host:0']) assert.equal(sshDestination(target), null);
});

test('terminal routing keeps local and device-owned tabs separate across switches', async () => {
  const entries = new Map();
  const storage = { getItem: (key) => entries.get(key), setItem: (key, value) => entries.set(key, value),
    removeItem: (key) => entries.delete(key) };
  const hosts = new Map([
    ['a', { status: 'ready', name: 'Office', remote_platform: 'linux' }],
    ['b', { status: 'ready', name: 'Desk', remote_platform: 'win32' }],
  ]);
  const calls = [];
  let context = {};
  const terminal = createRemoteTerminal({ storage, getHost: (id) => hosts.get(id), getContext: () => context,
    language: () => 'en', onReady: () => {} });
  const [bridge, resolve] = terminal.integrate({ async createNativeTerminal(options) {
    calls.push(options);
    return { id: 'native', shell: 'ssh', cwd: options.cwd };
  } }, () => undefined);
  assert.equal(resolve(), undefined);
  await bridge.createNativeTerminal({ cwd: 'C:/local' });
  context = { host: 'a' };
  assert.throws(resolve, /Bind this device/);
  assert.equal(terminal.bind('a', 'office'), true);
  assert.equal(terminal.bind('b', 'win'), true);
  assert.equal(terminal.bind('c', 'unselected'), false);
  const office = resolve();
  context = { host: 'b', switching: true };
  assert.throws(resolve, /finish switching/);
  context.switching = false;
  const desk = resolve();
  assert.equal((await bridge.createNativeTerminal({ ssh: office, cwd: '/home/dev/project', cols: 90, rows: 35 })).shell, 'ssh · Office');
  await bridge.createNativeTerminal({ ssh: desk, cwd: 'C:/workspace' });
  assert.deepEqual(calls, [
    { cwd: 'C:/local' },
    { ssh: { host: 'office' }, cwd: '/home/dev/project', cols: 90, rows: 35 },
    { ssh: { host: 'win' }, cwd: undefined, cols: undefined, rows: undefined },
  ]);
  terminal.bind('a', 'new-office');
  await assert.rejects(bridge.createNativeTerminal({ ssh: office }), /SSH address changed/);
  hosts.delete('b');
  await assert.rejects(bridge.createNativeTerminal({ ssh: desk }), /unavailable/);
});
