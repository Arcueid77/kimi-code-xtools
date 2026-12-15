import assert from 'node:assert/strict';
import test from 'node:test';
import { createScope } from '../src/feature-manager.mjs';
import { remoteHost, remoteId } from '../src/remote-identity.mjs';
import { installSessionOrder, orderedSessions } from '../src/sidebar-tools.mjs';

const storageKey = 'kimi-code-xtools.session-order.v1';
const key = (workspace) => JSON.stringify([workspace.hostId ?? null, workspace.id]);
const ids = (list) => list.map(({ id }) => id);
const time = (n) => new Date(Date.UTC(2026, 0, 1, 0, n)).toISOString();
const item = (id, updated, created = 0) => ({ id, updatedAt: time(updated), createdAt: time(created) });
const base = [item('a', 40), item('b', 30), item('c', 20), item('d', 10)];

test('legacy ranks occupy only their own recent-activity slots, even with a partial page', () => {
  const order = ['c', 'a', 'b'];
  const fresh = item('new', 50, 50);
  const fork = item('copy', 10, 60);
  const active = item('other', 35);
  const old = item('older', 1);
  const rows = Object.freeze([fresh, base[0], active, base[1], base[2], base[3], fork, old]);
  assert.deepEqual(ids(orderedSessions(rows, order)), ['copy', 'new', 'c', 'other', 'a', 'b', 'd', 'older']);
  assert.deepEqual(ids(orderedSessions([fresh, base[0], base[1]], order)), ['new', 'a', 'b']);
  assert.deepEqual(ids(orderedSessions([base[1], base[2], old], order)), ['c', 'b', 'older']);
  assert.equal(orderedSessions(rows, order)[0], fork);
  assert.deepEqual(order, ['c', 'a', 'b']);
});

test('a fork counts as activity without a manual order and never needs a title or local clock heuristic', () => {
  const fork = item('untitled', 10, 45);
  const oldFork = item('paged', 1, 5);
  const rows = [...base, fork, oldFork];
  assert.deepEqual(ids(orderedSessions(rows)), ['untitled', 'a', 'b', 'c', 'd', 'paged']);
  assert.deepEqual(ids(orderedSessions([...rows, item('active', 50)])), ['active', 'untitled', 'a', 'b', 'c', 'd', 'paged']);
  const undated = ['new', 'a', 'b', 'older'].map((id) => ({ id, updatedAt: 'unknown' }));
  assert.deepEqual(ids(orderedSessions(undated, ['b', 'a'])), ['new', 'b', 'a', 'older']);
  assert.equal(orderedSessions(undated), undated);
  assert.deepEqual(ids(orderedSessions([{ id: 'old', updatedAt: 0 }, undated[2], { id: 'recent', createdAt: 1 }])),
    ['recent', 'b', 'old']);
});

// Model the native split between the full Pinia sessions and the lighter
// WorkspaceGroup rows. Vue can replace a group without replacing its instance.
function sidebar(storage = new Map()) {
  const scope = createScope(assert.fail);
  const handlers = new Map();
  const listener = { addEventListener: (type, fn) => handlers.set(type, fn), removeEventListener: (type) => handlers.delete(type) };
  const window = { ...listener, localStorage: { getItem: (k) => storage.get(k), setItem: (k, v) => storage.set(k, v) } };
  const groups = [];
  const app = { ...listener, ownerDocument: { createElement: () => ({ remove() {} }) },
    querySelector: () => ({}), _vnode: { children: [] } };
  const nativeUi = { available: true, mount(el, render) {
    el.isConnected = true;
    el.reset = render({ vnode: (_, props) => props.onClick });
    return { dispose() { el.isConnected = false; }, update() {} };
  } };
  let sessions = [];
  const paint = installSessionOrder(window, app, {
    scope, nativeUi, language: () => 'en', changed() {}, getSessions: () => sessions,
  });
  function project(workspace) {
    const root = { closest: () => app, querySelector: () => ({ prepend: (el) => { root.button = el; } }) };
    const component = { type: { __name: 'WorkspaceGroup' }, props: {}, subTree: { el: root } };
    app._vnode.children.push({ component });
    const group = {
      component, root, items: [], ids: () => ids(component.props.group.sessions),
      load(items, next = workspace) {
        group.items = items;
        sessions = groups.flatMap((g) => g.items);
        const rows = items.toSorted((a, b) => b.updatedAt.localeCompare(a.updatedAt)).map(({ id, updatedAt }) => ({ id, updatedAt }));
        component.props.group = { workspace: next, sessions: rows, hasMore: true, initialCount: 3 };
        paint();
      },
      row(id) {
        const list = { parentElement: root };
        const target = {
          dataset: { sessionId: id },
          closest: (selector) => selector === '[data-session-id]' ? target : selector === '.group-sessions' ? list : null,
          getBoundingClientRect: () => ({ top: 0, height: 10 }),
          setAttribute(_, value) { target.side = value; },
          getAttribute() { return target.side; },
          removeAttribute() { delete target.side; },
        };
        return target;
      },
      reset() { root.button.reset({ stopPropagation() {} }); paint(); },
    };
    groups.push(group);
    return group;
  }
  function dispatch(type, target, data = {}) {
    let prevented = false;
    handlers.get(type)({ target, ...data, preventDefault() { prevented = true; }, stopPropagation() {} });
    return prevented;
  }
  return {
    project, storage, paint, close: () => scope.dispose(),
    refresh: () => { dispatch('storage', null, { key: storageKey }); paint(); },
    up(group, id) { assert.ok(dispatch('keydown', group.row(id), { key: 'ArrowUp', altKey: true })); paint(); },
    down(group, id) { assert.ok(dispatch('keydown', group.row(id), { key: 'ArrowDown', altKey: true })); paint(); },
    drag(from, to) {
      dispatch('dragstart', from);
      dispatch('dragover', to, { clientY: 1 });
      const moved = dispatch('drop', to);
      paint();
      return moved;
    },
  };
}

test('a drag only constrains its endpoints across new sessions, fork, refresh, pagination and reload', async () => {
  const first = sidebar();
  const local = first.project({ id: 'one' });
  local.load(base);
  assert.ok(first.drag(local.row('d'), local.row('a')));
  assert.deepEqual(local.ids(), ['d', 'a', 'b', 'c']);
  const saved = first.storage.get(storageKey);
  const rows = [item('new', 60, 60), ...base, item('fork', 10, 50)];
  local.load(rows);
  assert.deepEqual(local.ids(), ['new', 'fork', 'd', 'a', 'b', 'c']);
  local.load([item('history', 5), ...rows.toReversed()]);
  assert.deepEqual(local.ids(), ['new', 'fork', 'd', 'a', 'b', 'c', 'history']);
  assert.equal(first.storage.get(storageKey), saved);
  assert.equal(local.component.props.group.hasMore, true);
  await first.close();
  assert.deepEqual(local.ids(), ['new', 'a', 'b', 'c', 'fork', 'd', 'history']);

  const reopened = sidebar(first.storage);
  const again = reopened.project({ id: 'one' });
  again.load(rows.map((r) => r.id === 'b' ? item('b', 70) : r));
  assert.deepEqual(again.ids(), ['b', 'new', 'fork', 'd', 'a', 'c']);
  again.reset();
  assert.deepEqual(again.ids(), ['b', 'new', 'fork', 'a', 'c', 'd']);
  assert.deepEqual(JSON.parse(first.storage.get(storageKey)), []);
  await reopened.close();
});

test('repeated moves keep the last placement and retain positions used by other rows', async () => {
  const desktop = sidebar();
  const group = desktop.project({ id: 'one' });
  group.load(base);
  desktop.up(group, 'd');
  desktop.up(group, 'd');
  assert.deepEqual(group.ids(), ['a', 'd', 'b', 'c']);
  desktop.drag(group.row('c'), group.row('d'));
  desktop.down(group, 'd');
  assert.deepEqual(group.ids(), ['a', 'c', 'b', 'd']);
  desktop.refresh();
  assert.deepEqual(group.ids(), ['a', 'c', 'b', 'd']);
  group.load(base.slice(0, 3));
  assert.deepEqual(group.ids(), ['a', 'b', 'c']);
  group.load([...base, item('new', 70, 70)]);
  assert.deepEqual(group.ids(), ['new', 'a', 'c', 'b', 'd']);
  const untouched = group.component.props.group;
  desktop.project({ id: 'another' }).load([item('elsewhere', 80)]);
  assert.equal(group.component.props.group, untouched);
  await desktop.close();
});

test('projects and remote accounts keep separate orders through partial loads, host reconnect and storage events', async () => {
  const host = remoteHost('account', 'device');
  const other = remoteHost('another', 'device');
  const peer = remoteHost('account', 'peer');
  const workspace = (hostId) => ({ hostId, id: remoteId(hostId, 'project') });
  const scoped = (items, hostId = host) => items.map((entry) => ({ ...entry, id: remoteId(hostId, entry.id), hostId }));
  const remoteIds = (...names) => names.map((name) => remoteId(host, name));
  const legacy = (id) => id.replace('xrc_', 'xrc.');
  const storage = new Map([[storageKey, JSON.stringify([
    [legacy(key(workspace(host))), remoteIds('c', 'a', 'b').map(legacy)],
    [key({ id: 'project' }), ['b', 'a']],
  ])]]);
  const first = sidebar(storage);
  const local = first.project({ id: 'project' });
  const remote = first.project(workspace(host));
  const second = first.project(workspace(other));
  const third = first.project(workspace(peer));
  local.load(base);
  remote.load(scoped(base));
  second.load(scoped(base, other));
  third.load(scoped(base, peer));
  assert.deepEqual(local.ids(), ['b', 'a', 'c', 'd']);
  assert.deepEqual(remote.ids(), remoteIds('c', 'a', 'b', 'd'));
  assert.deepEqual(second.ids(), ids(scoped(base, other)));
  assert.equal(first.drag(local.row('b'), remote.row(remoteId(host, 'c'))), false);
  remote.load(scoped(base.slice(0, 2)));
  first.up(remote, remoteId(host, 'b'));
  remote.load([]);
  remote.load(scoped([...base, item('fork', 10, 55), item('old', 1)]));
  assert.deepEqual(remote.ids(), remoteIds('fork', 'c', 'b', 'a', 'd', 'old'));
  assert.deepEqual(third.ids(), ids(scoped(base, peer)));
  const next = sidebar(storage);
  const reopened = next.project(workspace(host));
  reopened.load(scoped(base));
  assert.deepEqual(reopened.ids(), remoteIds('c', 'b', 'a', 'd'));
  reopened.reset();
  first.refresh();
  assert.deepEqual(remote.ids(), remoteIds('fork', 'a', 'b', 'c', 'd', 'old'));
  assert.deepEqual(local.ids(), ['b', 'a', 'c', 'd']);
  await next.close();
  await first.close();
});

test('a reused Vue instance updates both keyboard movement and reset to the new project', async () => {
  const desktop = sidebar();
  const group = desktop.project({ id: 'one' });
  group.load(base);
  desktop.up(group, 'b');
  group.load(base, { id: 'two' });
  assert.deepEqual(group.ids(), ids(base));
  desktop.up(group, 'd');
  assert.deepEqual(group.ids(), ['a', 'b', 'd', 'c']);
  group.reset();
  group.load(base);
  assert.deepEqual(group.ids(), ['b', 'a', 'c', 'd']);
  await desktop.close();
});
