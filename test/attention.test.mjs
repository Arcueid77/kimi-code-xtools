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
    assert.equal(selected().rows[0].kind, 'running');
    assert.equal(selected().rows[0].stale, true);
    assert.equal(tracker.describe().groups.length, 2);
  } finally { await scope.dispose(); }
});

test('deduplicates live and verified completions, delegates covered events, and releases unused polling', async () => {
  const announced = [];
  const timers = new Map();
  const memory = new Map();
  let serial = 0;
  let subject = { account: 'owner', space: 'one' };
  const window = {
    Notification: class { static permission = 'granted'; constructor(title) { announced.push(title); } close() {} },
    localStorage: { getItem: (key) => memory.get(key), setItem: (key, value) => memory.set(key, value) },
    setInterval: (fn) => { timers.set(++serial, fn); return serial; }, clearInterval: (key) => timers.delete(key),
  };
  const scope = createScope();
  const end = new Date(now + 2000).toISOString();
  let groups = [group('host', [session('x', { activity: 'turn' })])];
  const turn = { turn_id: 'short', ended_at: end, outcome: 'completed', kind: 'agent' };
  const tracker = createAttention(window, { identity: () => subject, hostOf: () => 'host',
    load: async () => groups, verify: async () => ({ turns: [turn] }), lookup: () => ({ title: 'Fixture' }),
    nativeCovers: (row) => row.turn === 'native', onChange() {}, openSession: assert.fail, language: () => 'en' });
  tracker.start(scope);
  try {
    assert.equal(timers.size, 0);
    tracker.projectsVisible(true);
    await tracker.refresh();
    await tracker.completionNotifications(true);
    const emit = (value) => tracker.observe(JSON.stringify({ type: 'turn.ended', session_id: 'x', agent_id: 'main', turn: value }));
    emit(turn);
    emit(turn);
    groups = [group('host', [session('x', { activity: 'background', last_turn_outcome: 'completed', updated_at: end })])];
    await tracker.refresh();
    assert.deepEqual(announced, ['XTools · Conversation completed']);
    assert.deepEqual(tracker.describe().groups[0].rows.map(({ kind }) => kind), ['completed', 'background']);
    emit({ ...turn, turn_id: 'native', ended_at: new Date(now + 3000).toISOString() });
    assert.equal(announced.length, 1);
    tracker.enable(false);
    assert.equal(timers.size, 1);
    tracker.projectsVisible(false);
    assert.equal(timers.size, 0);
    subject = { account: 'owner', space: 'two' };
    assert.deepEqual(tracker.describe().groups, []);
  } finally { await scope.dispose(); }
});

test('reconciles a short task across a disconnect only from a newer completed turn', async () => {
  const announced = [];
  const scope = createScope();
  const end = new Date(now + 5000).toISOString();
  const memory = new Map();
  const device = { hostId: 'host', name: 'Fixture host', selected: true, status: 'online' };
  let groups = [group('host', [session('chat', { activity: 'idle', last_turn_outcome: 'completed' })])];
  let verified = [];
  const tracker = createAttention({
    Notification: class { static permission = 'granted'; constructor(title) { announced.push(title); } close() {} },
    setInterval, clearInterval, localStorage: { getItem: (key) => memory.get(key), setItem: (key, value) => memory.set(key, value) },
  }, {
    devices: () => [device], load: async () => groups, verify: async () => ({ turns: verified }),
    openSession: assert.fail, onChange() {}, language: () => 'en',
  });
  tracker.start(scope);
  try {
    await tracker.completionNotifications(true);
    await tracker.refresh();
    device.status = 'offline';
    groups = [{ hostId: 'host', status: 'disconnected' }];
    await tracker.refresh();
    device.status = 'online';
    groups = [group('host', [session('chat', { activity: 'idle', last_turn_outcome: 'completed', updated_at: end })])];
    verified = [{ turn_id: 'new', ended_at: end, outcome: 'completed', kind: 'agent' },
      { turn_id: 'before', ended_at: new Date(now - 100).toISOString(), outcome: 'completed', kind: 'agent' }];
    await tracker.refresh();
    await tracker.refresh();
    assert.deepEqual(announced, ['XTools · Conversation completed']);
    assert.deepEqual(tracker.describe().groups.find((entry) => entry.hostId === 'host').rows.map(({ turn }) => turn), ['new']);
  } finally { await scope.dispose(); }
});
