import assert from 'node:assert/strict';
import test from 'node:test';
import { attentionCompletions, attentionRows, createAttention } from '../src/attention.mjs';
import { createScope } from '../src/feature-manager.mjs';

const now = Date.parse('2026-12-05T11:00:00Z');
const session = (id, fields = {}) => ({ id, title: id, updated_at: new Date(now).toISOString(), ...fields });
const group = (hostId, sessions) => ({ hostId, name: hostId, status: 'ready', sessions, projects: new Map() });

test('completion requires a newer successful end on a continuously observed host', () => {
  const working = group('remote', ['done', 'cancelled', 'stale', 'gone'].map((id) => session(id, { activity: 'turn' })));
  const ended = new Date(now + 2000).toISOString();
  const idle = group('remote', [
    session('done', { activity: 'idle', last_turn_outcome: 'completed', updated_at: ended }),
    session('cancelled', { activity: 'idle', last_turn_outcome: 'interrupted', updated_at: ended }),
    session('stale', { activity: 'idle', last_turn_outcome: 'completed' }),
  ]);
  assert.deepEqual(attentionCompletions([working], [idle]).map((row) => row.id), ['done']);
  assert.deepEqual(attentionCompletions([idle], [idle]), []);
  assert.deepEqual(attentionCompletions([{ ...working, status: 'disconnected' }], [idle]), []);
});

test('ranks approvals and questions ahead of recent failures and running sessions', () => {
  const remote = group('host', [
    session('approval', { pending_interaction: 'approval', activity: 'turn', workspace_id: 'ws' }),
    session('background', { activity: 'background', last_turn_outcome: 'completed' }),
    session('archived', { archived: true, pending_interaction: 'approval' }),
    session('child', { parent_session_id: 'approval', pending_interaction: 'approval' }),
  ]);
  remote.projects.set('ws', { name: 'Known project' });
  const local = group(null, [
    session('question', { pending_interaction: 'question' }),
    session('recent', { last_turn_outcome: 'failed', workspace_root: 'C:\\src\\local-project' }),
    session('old', { last_turn_outcome: 'failed', updated_at: '2026-12-03T00:00:00Z' }),
    session('done', { last_turn_outcome: 'completed' }),
  ]);
  const rows = attentionRows([remote, local, { hostId: 'offline', status: 'disconnected' }], now);
  assert.deepEqual(rows.map(({ id, hostId, kind, project }) => [id, hostId, kind, project]), [
    ['approval', 'host', 'approval', 'Known project'], ['question', null, 'question', undefined],
    ['recent', null, 'failed', 'local-project'], ['background', 'host', 'background', undefined],
  ]);
});

test('reminders are opt-in and repeated refresh and reconnect preserve the same reminder', async () => {
  const announcements = [];
  const navigation = [];
  const localStorage = new Map();
  class Notification {
    static permission = 'default';
    static async requestPermission() { return (this.permission = 'granted'); }
    constructor(title, options) { announcements.push({ title, options, item: this }); }
    close() { this.onclose?.(); }
  }
  const window = { Notification, setInterval, clearInterval, focus: () => {},
    localStorage: { getItem: (key) => localStorage.get(key), setItem: (key, value) => localStorage.set(key, value) } };
  const scope = createScope();
  let groups = [group('host', [session('remote-id', { activity: 'turn' })])];
  const tracker = createAttention(window, { load: async () => groups, openSession: (id) => navigation.push(id),
    onChange: () => {}, language: () => 'en' });
  try {
    tracker.start(scope);
    await tracker.refresh();
    assert.equal(tracker.describe().notify, false);
    await tracker.notifications(true);
    await tracker.refresh();
    assert.equal(announcements.length, 0);
    groups = [group('host', [session('remote-id', { activity: 'background', last_turn_outcome: 'completed' })])];
    await tracker.refresh();
    assert.equal(tracker.describe().groups[0].rows[0].kind, 'background');
    assert.equal(announcements.length, 0);
    groups = [group('host', [session('remote-id', { activity: 'idle', last_turn_outcome: 'completed' })])];
    await tracker.refresh();
    assert.deepEqual(tracker.describe().groups[0].rows, []);
    groups = [group('host', [session('remote-id', { pending_interaction: 'approval' })])];
    await tracker.refresh();
    await tracker.refresh();
    assert.equal(announcements.length, 1);
    assert.equal(announcements[0].title, 'XTools · Approval needed');
    announcements[0].item.onclick();
    assert.deepEqual(navigation, ['remote-id']);

    groups = [group(null, []), { hostId: 'host', status: 'disconnected' }];
    await tracker.refresh();
    assert.equal(tracker.describe().groups.find((row) => row.hostId === 'host').status, 'disconnected');
    groups = [group('host', [session('remote-id', { pending_interaction: 'approval' })])];
    await tracker.refresh();
    assert.equal(announcements.length, 1);
    await tracker.notifications(false);
    groups = [group('host', [session('remote-id', { pending_interaction: 'question' })])];
    await tracker.refresh();
    assert.equal(announcements.length, 1);
  } finally { await scope.dispose(); }
});

test('lists a selected online device before and after an empty read and follows its connection status', async () => {
  const host = { hostId: 'remote', name: 'Desk', status: 'online', selected: true };
  const scope = createScope();
  let sessions = [];
  const tracker = createAttention({ setInterval, clearInterval, localStorage: { getItem() {} } }, {
    devices: () => [host, { hostId: 'other', status: 'online', selected: false }],
    load: async () => [group(null, []), group(host.hostId, sessions)], openSession: assert.fail,
    onChange() {}, language: () => 'en',
  });
  try {
    tracker.start(scope);
    const selected = () => tracker.describe().groups.find((entry) => entry.hostId === host.hostId);
    assert.equal(selected().status, 'loading');
    await tracker.refresh();
    assert.deepEqual(selected(), { hostId: 'remote', name: 'Desk', status: 'ready', partial: false, rows: [] });
    sessions = [session('chat', { activity: 'turn' })];
    await tracker.refresh();
    assert.equal(selected().rows[0].kind, 'running');
    host.status = 'offline';
    assert.equal(selected().status, 'offline');
    assert.deepEqual(selected().rows, []);
    assert.equal(tracker.describe().groups.length, 2);
  } finally { await scope.dispose(); }
});
