import assert from 'node:assert/strict';
import test from 'node:test';
import { createScope } from '../src/feature-manager.mjs';
import { createAttention } from '../src/attention.mjs';
import { remoteHost, remoteId } from '../src/remote-identity.mjs';
import { syncTray, trayCounts, trayInput } from '../src/tray-attention.mjs';

const alpha = remoteHost('a', 'one');
const beta = remoteHost('a', 'two');
const iso = s => new Date(1000 * s).toISOString();
const recent = (id, time, extra = {}) => ({ id, title: 'Example', updatedAt: iso(time), ...extra });
const group = (hostId, name, rows) => ({ hostId, name, rows, status: 'ready' });
const row = (host, id, kind, seconds = 8) => ({ hostId: host, id: remoteId(host, id), kind, title: 'Example',
  project: 'Project', at: seconds * 1000 });

test('native 1.9 projection retains visible recents, pending precedence and strict IPC fields', () => {
  const sessions = Array.from({ length: 8 }, (_, i) => recent(String(i), i, { status: 'idle' }));
  sessions.push(recent('hidden', 99), recent('archived', 101, { archived: true }),
    recent('child', 201, { parentSessionId: 'hidden' }),
    recent('approval', 20, { status: 'awaiting-approval', approvals: 2, questions: 1, unread: true }),
    recent('question', 22, { status: 'awaiting-question' }), recent('unread', 100, { status: 'unread' }));
  const visible = sessions.filter(s => s.id !== 'hidden').map(s => ({ id: s.id, title: 'private draft',
    workspaceName: s.id === '7' ? 'SSH project' : '无项目会话' }));
  const input = trayInput(() => ({}), { sessions: { value: sessions }, sessionsForView: { value: visible } }, []);
  const data = trayCounts(...input);
  assert.deepEqual(data.recentItems.map(r => r.sessionId), ['7', '6', '5', '4', '3']);
  assert.deepEqual(data.recentItems[0], { sessionId: '7', title: 'Example', workspaceName: 'SSH project', updatedAt: iso(7) });
  assert.equal(data.recentItems[1].workspaceName, '无项目会话');
  assert.deepEqual([data.approvals, data.questions, data.unread], [2, 2, 1]);
  assert.ok(!JSON.stringify(data).includes('private draft'));
  assert.deepEqual(trayCounts([], {}, {}).recentItems, []);
});

test('legacy Pinia model keeps simultaneous unread and pending and uses native workspace labels', () => {
  const stores = {
    'kimi.sessions': { sessions: [recent('a', 1), recent('b', 3, { title: undefined, updatedAt: null, workspaceId: 'p' })] },
    'kimi.sessionViews': { pendingBySession: { a: { approvals: 3 } }, unreadBySession: { a: true } },
  };
  const input = trayInput(key => stores[key], undefined, [{ id: 'p', name: 'Local' }]);
  const result = trayCounts(...input);
  assert.equal(result.approvals, 3);
  assert.equal(result.unread, 1);
  assert.deepEqual(result.recentItems, [{ sessionId: 'b', title: '', workspaceName: 'Local', updatedAt: '' }]);
});

test('merges real host-scoped identifiers, ignores stale, hidden and mismatched rows, and sorts across devices', () => {
  const id = remoteId(alpha, 'same');
  const entries = [recent('same', 4, { workspaceName: 'Local' }), recent(id, 6, { status: 'awaiting-approval', approvals: 2 }),
    recent(remoteId(beta, 'private'), 4, { excluded: true })];
  const groups = [group(alpha, 'Alpha', [row(alpha, 'same', 'approval'), row(beta, 'wrong', 'question'),
    { id: 'same', kind: 'question' }, { ...row(alpha, 'cached', 'completed'), stale: true }]),
    group(beta, 'Beta', [row(beta, 'same', 'question'), row(beta, 'private', 'completed'), row(beta, 'work', 'running'),
      { ...row(beta, 'bg', 'background', 5), project: '.kimi-code-xtools-standalone' }])];
  const data = trayCounts(entries, {}, {}, groups, { language: 'zh', standalone: '无项目会话' });
  assert.deepEqual(data.items.map(r => r.sessionId), [id, remoteId(beta, 'same')]);
  assert.deepEqual([data.approvals, data.questions, data.unread], [2, 1, 0]);
  assert.match(data.items[0].title, /Alpha .*Project/);
  assert.match(data.items[1].title, /Beta/);
  assert.deepEqual(data.recentItems.map(r => r.sessionId), [remoteId(beta, 'work'), remoteId(beta, 'bg'), 'same']);
  assert.equal(data.recentItems[1].workspaceName, '无项目会话');
  assert.match(data.recentItems[1].title, /后台运行/);
  groups[0].status = 'offline';
  groups[1].stale = true;
  const offline = trayCounts(entries, {}, {}, groups);
  assert.deepEqual(offline.items, []);
  assert.deepEqual(offline.recentItems.map(i => i.sessionId), ['same']);
});

test('new remote activity clears resolved prompts and supersedes stale completions, never a newer turn', () => {
  const id = remoteId(alpha, 'work');
  const status = (native, ...rows) => trayCounts([recent(id, 5, { status: native })], {}, {}, [group(alpha, 'Alpha', rows)]);
  const update = (kind, at) => row(alpha, 'work', kind, at);
  const running = status('awaiting-question', update('running', 8), update('completed', 7));
  assert.equal(running.items.length, 0);
  assert.match(running.recentItems[0].title, /Working/);
  assert.equal(status('awaiting-approval', update('idle', 8)).approvals, 0);
  assert.equal(status('running', update('completed', 6)).unread, 1);
  assert.equal(status('running', update('idle', 5), update('completed', 5)).unread, 0);
  assert.equal(status('unread', update('approval', 6)).unread, 0);
  assert.equal(status('awaiting-question', update('running', 4)).questions, 1);
  const wrong = trayCounts([recent(id, 2, { hostId: beta }), recent('raw', 2, { hostId: alpha })], {}, {},
    [group(alpha, 'Alpha', [update('running', 8)])]);
  assert.deepEqual(wrong.recentItems, []);
});

test('tray uses existing session metadata, including collapsed hosts, and retires read completions without fetching text', async () => {
  const scope = createScope();
  const device = { hostId: alpha, selected: true, status: 'online', name: 'Alpha' };
  let identity = { account: 'a', space: 'one' };
  const id = remoteId(alpha, 'id');
  let record = { id, title: 'Example', workspace_id: 'project', updated_at: iso(2), activity: 'turn', last_prompt: 'private' };
  let reads = 0;
  const groups = () => [{ ...group(alpha, device.name, []), projects: new Map([['project', { name: 'Remote' }]]),
    sessions: [record, { id: remoteId(alpha, 'nested'), parent_session_id: id },
      { id: remoteId(alpha, 'hidden'), hidden: true, pending_interaction: 'approval' }] }];
  const tracker = createAttention({ setInterval, clearInterval }, { identity: () => identity, devices: () => [device],
    load: async () => groups(), verify: async () => { reads++; }, onChange() {}, language: () => 'en' });
  tracker.start(scope);
  scope.own(tracker.subscribe('tray-badge'));
  const data = current => trayCounts([], {}, {}, tracker.trayGroups(current));
  try {
    await tracker.refresh();
    assert.equal(data().recentItems.length, 1);
    assert.equal(data().approvals, 0);
    assert.match(data().recentItems[0].title, /Working/);
    assert.ok(!JSON.stringify(data()).includes('private'));
    record = { ...record, activity: 'idle', last_turn_outcome: 'completed', updated_at: iso(4) };
    await tracker.refresh();
    assert.equal(data().unread, 1);
    record.hidden = true;
    await tracker.refresh();
    assert.equal(data().unread, 0);
    record.hidden = false;
    await tracker.refresh();
    assert.equal(data(id).unread, 0);
    assert.equal(data().unread, 0);
    assert.equal(tracker.describe().groups.find(g => g.hostId === alpha).rows[0].kind, 'completed');
    assert.equal(data().recentItems[0].workspaceName, 'Remote');
    assert.equal(reads, 0);
    device.status = 'offline';
    assert.equal(data().recentItems.length, 0);
    device.status = 'online';
    identity = { account: 'a', space: 'two' };
    assert.equal(data().recentItems.length, 0);
  } finally { await scope.dispose(); }
});

test('hidden windows coalesce changes, preserve native updates and release subscriptions on toggle', async () => {
  const timers = new Map(), sent = [], listeners = new Set(), trayListeners = new Set();
  const win = Object.assign(new EventTarget(), {
    document: Object.assign(new EventTarget(), { hidden: true }),
    setTimeout(fn) { timers.set(fn, fn); return fn; }, clearTimeout(fn) { timers.delete(fn); },
    kimiDesktop: { setTrayAttention(value) { sent.push(value); },
      onTraySelectSession(fn) { trayListeners.add(fn); return () => trayListeners.delete(fn); } },
  });
  const store = { $subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); } };
  const flush = () => { for (const fn of [...timers.keys()]) { timers.delete(fn); fn(); } };
  const local = [recent('local', 1)];
  const remote = [group(alpha, 'Alpha', [row(alpha, 'one', 'approval')])];
  for (let i = 0; i < 3; i++) {
    const scope = createScope();
    const changes = [];
    const request = syncTray(win, scope, { store: name => name === 'kimi.sessions' ? store : null,
      input: () => [local, {}, {}], groups: () => remote, options: () => ({}), onSelect: id => changes.push(id) });
    const count = sent.length;
    request(); request();
    assert.equal(timers.size, 1);
    flush();
    assert.equal(sent.at(-1).approvals, 1);
    request(); flush();
    assert.equal(sent.length, count + 1);
    local[0].title += 'x';
    for (const listener of listeners) listener();
    flush();
    assert.equal(sent.at(-1).recentItems[0].title, local[0].title);
    for (const fn of trayListeners) fn(remoteId(alpha, 'one'));
    assert.deepEqual(changes, [remoteId(alpha, 'one')]);
    await scope.dispose();
    assert.deepEqual([timers.size, listeners.size, trayListeners.size], [0, 0, 0]);
    assert.deepEqual(sent.at(-1), trayCounts(local, {}, {}));
  }
});
