import assert from 'node:assert/strict';
import test from 'node:test';
import { projectActivity } from '../src/attention.mjs';
import { createScope } from '../src/feature-manager.mjs';
import { suggestReferenceFiles, uniqueReferencePath } from '../src/file-references.mjs';
import { installNativeWorkspaceHosts } from '../src/native-workspace-hosts.mjs';
import { remoteHost } from '../src/remote-identity.mjs';
import { moveSession, orderedSessions } from '../src/sidebar-tools.mjs';

test('a bare file reference resolves only a unique file within the session roots', () => {
  const file = (path) => ({ kind: 'file', path });
  const result = (root, ...items) => ({ root, items });
  assert.equal(uniqueReferencePath('tool.py', [result('C:\\Project', file('src/Tool.py'))]), 'C:/Project/src/Tool.py');
  assert.equal(uniqueReferencePath('tool.py', [result('/repo', file('/repo-other/tool.py'), file('../tool.py'))]), undefined);
  assert.equal(uniqueReferencePath('tool.py', [result('/repo', file('a/tool.py'), file('b/tool.py'))]), undefined);
  assert.equal(uniqueReferencePath('tool.py', [result('/repo', file('tool.py')), result('/extras', file('tool.py'))]), undefined);
  assert.equal(uniqueReferencePath('tool.py', [result('/repo', file('TOOL.py'))]), undefined);
  assert.equal(uniqueReferencePath('tool.py', [result('/repo', ...Array.from({ length: 20 }, () => file('tool.py')))]), undefined);
});

test('file suggestions use the owning KAP endpoint and reject a truncated response', async () => {
  const signal = new AbortController().signal;
  const calls = [];
  const file = { kind: 'file', path: 'src/tool.py' };
  const kap = async (path, options) => {
    calls.push([path, options]);
    return { items: [file], truncated: options.body.roots[0] === '/ambiguous' };
  };
  const host = remoteHost('account', 'device');
  for (const [owner, prefix] of [
    [undefined, ''],
    ['ssh-fixture', '/hosts/ssh-fixture/proxy/api/v1'],
    [host, `/hosts/${host}/proxy/api/v1`],
  ]) {
    assert.deepEqual(await suggestReferenceFiles(kap, 'tool.py', { root: '/repo', host: owner, signal }), [file]);
    assert.deepEqual(calls.at(-1), [prefix + '/fs:suggest', { body: { roots: ['/repo'], query: 'tool.py', limit: 20 }, signal }]);
  }
  assert.equal(await suggestReferenceFiles(kap, 'tool.py', { root: '/ambiguous', host, signal }), undefined);
});

test('manual order keeps relative positions through pagination, pinning and reset', () => {
  const sessions = ['a', 'b', 'c'].map((id) => ({ id }));
  const order = moveSession(sessions, 'c', 'a', false);
  assert.deepEqual(order, ['c', 'a', 'b']);
  assert.equal(orderedSessions(sessions, undefined), sessions);
  assert.deepEqual(orderedSessions([sessions[1], sessions[2], { id: 'd' }], order).map(({ id }) => id), ['c', 'b', 'd']);
  assert.deepEqual(moveSession(sessions, 'a', 'x', true), ['a', 'b', 'c']);
});

test('project creation uses native SSH sources when both host types share a name', async () => {
  const ssh = { id: 'native-ssh', name: 'Laptop' };
  const device = { id: remoteHost('account', 'device'), name: ssh.name };
  const merged = [ssh, device];
  const props = { mode: 'create', hosts: merged };
  let syncChoices;
  let onMutation;
  const dialog = { props, type: { __name: 'WorkspaceEditDialog' }, proxy: {
    $watch(_sources, callback) { syncChoices = callback; return () => { syncChoices = undefined; }; },
  } };
  const app = {};
  const panel = { matches: (selector) => selector === '.we-panel' };
  const attributes = new Set();
  const window = {
    document: {
      body: {}, querySelector: () => app._vnode && panel,
      documentElement: { setAttribute: (name) => attributes.add(name), removeAttribute: (name) => attributes.delete(name) },
    },
    MutationObserver: class {
      constructor(callback) { onMutation = callback; }
      observe() {}
      disconnect() {}
    },
  };
  const scope = createScope();
  const originalDefault = function () { return this.activeHost; };
  const workspaces = { activeHost: ssh.id, defaultCreateHostId: originalDefault };
  const updateDefault = installNativeWorkspaceHosts(window, app, { scope, getWorkspaces: () => workspaces });
  updateDefault();
  assert.equal(workspaces.defaultCreateHostId(), ssh.id);
  workspaces.activeHost = device.id;
  assert.equal(workspaces.defaultCreateHostId(), undefined);

  app._vnode = { component: dialog };
  onMutation([{ addedNodes: [panel], removedNodes: [] }]);
  assert.deepEqual(props.hosts, [ssh]);
  assert.deepEqual(merged, [ssh, device]);

  const refreshed = [device, { ...ssh, name: 'Updated Laptop' }];
  props.hosts = refreshed;
  syncChoices();
  assert.deepEqual(props.hosts, [refreshed[1]]);
  props.mode = 'edit';
  syncChoices();
  assert.equal(props.hosts, refreshed);
  props.mode = 'create';
  syncChoices();

  await scope.dispose();
  assert.equal(props.hosts, refreshed);
  assert.equal(workspaces.defaultCreateHostId, originalDefault);
  assert.equal(syncChoices, undefined);
  assert.equal(attributes.size, 0);
});

test('project activity merges live and polled sessions without counting offline or archived work', () => {
  const at = Date.parse('2026-12-07T00:00:00Z');
  const sessions = [
    { id: 'running', workspaceId: 'local', busy: true },
    { id: 'approval', workspaceId: 'local', busy: true },
    { id: 'finished', workspaceId: 'local', updatedAt: new Date(at + 1).toISOString() },
    { id: 'remote', workspaceId: 'remote-project', hostId: 'offline', busy: true },
    { id: 'archived', workspaceId: 'local', archived: true },
  ];
  const groups = [
    { hostId: null, status: 'ready', rows: [
      { id: 'running', workspaceId: 'local', kind: 'running', at },
      { id: 'finished', workspaceId: 'local', kind: 'running', at },
      { id: 'archived', workspaceId: 'local', kind: 'running', at },
    ] },
    { hostId: 'online', status: 'ready', rows: [{ id: 'background', workspaceId: 'another-project', kind: 'background', at }] },
    { hostId: 'offline', status: 'ready', rows: [{ id: 'remote', workspaceId: 'remote-project', kind: 'running', at }] },
  ];
  const counts = projectActivity(sessions, groups, {
    workspaceOf: (row) => row.workspaceId, hostOf: (row) => row.hostId, hostReady: (host) => host !== 'offline',
    pending: (id) => id === 'approval', running: (row) => row.busy,
  });
  assert.deepEqual(counts, new Map([
    ['local', { running: 1, waiting: 1 }],
    ['another-project', { running: 1, waiting: 0 }],
  ]));
});
