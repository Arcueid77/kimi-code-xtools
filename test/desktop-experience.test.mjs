import assert from 'node:assert/strict';
import test from 'node:test';
import { projectActivity } from '../src/attention.mjs';
import { uniqueReferencePath } from '../src/file-references.mjs';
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

test('manual order keeps relative positions through pagination, pinning and reset', () => {
  const sessions = ['a', 'b', 'c'].map((id) => ({ id }));
  const order = moveSession(sessions, 'c', 'a', false);
  assert.deepEqual(order, ['c', 'a', 'b']);
  assert.equal(orderedSessions(sessions, undefined), sessions);
  assert.deepEqual(orderedSessions([sessions[1], sessions[2], { id: 'd' }], order).map(({ id }) => id), ['c', 'b', 'd']);
  assert.deepEqual(moveSession(sessions, 'a', 'x', true), ['a', 'b', 'c']);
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
