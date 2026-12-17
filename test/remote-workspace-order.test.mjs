import assert from 'node:assert/strict';
import test from 'node:test';
import { createScope } from '../src/feature-manager.mjs';
import { remoteHost, remoteId } from '../src/remote-identity.mjs';
import { installRemoteWorkspaceOrder, readNativeWorkspaceOrder } from '../src/remote-workspace-order.mjs';

const nativeKey = 'kimi-web.workspace-order';
const local = ['local-b', 'native-ssh', 'local-a'];
const alpha = remoteHost('account', 'alpha');
const beta = remoteHost('account', 'beta');
const [a, b, c] = ['first', 'second', 'third'].map((id) => remoteId(alpha, id));
const [x, y] = ['first', 'second'].map((id) => remoteId(beta, id));

function desktop(storage = new Map()) {
  const window = new EventTarget();
  window.localStorage = { getItem: (key) => storage.get(key), setItem: (key, value) => storage.set(key, value) };
  const listeners = new Set();
  let projects = [];
  const store = {
    workspaceOrder: JSON.parse(storage.get(nativeKey) ?? '[]'),
    workspaceSortMode: 'manual',
    get workspacesView() {
      const ranks = new Map(this.workspaceOrder.map((id, index) => [id, index]));
      return projects.toSorted((left, right) => (ranks.get(left) ?? -1) - (ranks.get(right) ?? -1)).map((id) => ({ id }));
    },
    $onAction(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    reorderWorkspaces(ids) {
      const callbacks = [];
      for (const listener of listeners) listener({ name: 'reorderWorkspaces', args: [ids], after: (fn) => callbacks.push(fn) });
      this.workspaceOrder = ids;
      storage.set(nativeKey, JSON.stringify(ids));
      for (const callback of callbacks) callback();
    },
  };
  return {
    window, store, storage,
    load(ids) {
      projects = ids;
      // Kimi reconciles the preference against the catalog available at this point.
      const current = new Set(ids);
      const previous = new Set(store.workspaceOrder);
      store.workspaceOrder = [...ids.filter((id) => !previous.has(id)), ...store.workspaceOrder.filter((id) => current.has(id))];
      storage.set(nativeKey, JSON.stringify(store.workspaceOrder));
    },
    ids(projectIds) { return store.workspacesView.map(({ id }) => id).filter((id) => projectIds.includes(id)); },
  };
}

function attach(fixture, { initialOrder, preferencesReady = () => true, getOrdered } = {}) {
  const scope = createScope();
  const restore = installRemoteWorkspaceOrder(fixture.window, {
    scope, getWorkspaces: () => fixture.store, changed() {}, initialOrder, preferencesReady, getOrdered,
  });
  return { restore, close: () => scope.dispose() };
}

test('1.7.1 waits for the separate computed project list before restoring or recording a drag', async () => {
  const fixture = desktop();
  const { store } = fixture;
  const computed = Object.getOwnPropertyDescriptor(store, 'workspacesView').get.bind(store);
  delete store.workspacesView;
  let ready = false;
  const view = attach(fixture, { getOrdered: () => ready ? computed() : undefined });
  try {
    fixture.load([...local, a, b]);
    view.restore();
    ready = true;
    store.reorderWorkspaces([...local, b, a]);
    fixture.load(local);
    fixture.load([...local, a, b]);
    ready = false;
    view.restore();
    assert.deepEqual(store.workspaceOrder.slice(0, 2), [a, b]);
    ready = true;
    view.restore();
    assert.deepEqual(store.workspaceOrder, [b, a, ...local]);
  } finally { await view.close(); }
});

test('native project drag survives reopening ahead of the remote catalog and a later reconnect', async () => {
  const first = desktop();
  first.load([...local, a, b, c, x, y]);
  const initial = attach(first);
  initial.restore();
  first.store.reorderWorkspaces([...local, c, a, b, y, x]);
  await initial.close();

  const reopened = desktop(first.storage);
  reopened.load([...local]);
  assert.deepEqual(reopened.store.workspaceOrder, local);
  const next = attach(reopened);
  try {
    next.restore();
    reopened.load([...local, a, b, c]);
    next.restore();
    assert.deepEqual(reopened.ids([a, b, c]), [c, a, b]);
    assert.deepEqual(reopened.ids(local), local);

    reopened.load([...local, a, b]);
    next.restore();
    reopened.store.reorderWorkspaces([...local, b, a]);
    reopened.load([...local, a, b, c, x, y]);
    next.restore();
    assert.deepEqual(reopened.ids([a, b, c]), [c, b, a]);
    assert.deepEqual(reopened.ids([x, y]), [y, x]);
    assert.deepEqual(reopened.ids(local), local);
  } finally { await next.close(); }
});

test('migrates the previous native order before pruning and waits for native preferences to finish loading', async () => {
  const legacy = (id) => `xrc.${id.slice(4)}`;
  const storage = new Map([[nativeKey, JSON.stringify([...local, legacy(b), legacy(a)])]]);
  const fixture = desktop(storage);
  const initialOrder = readNativeWorkspaceOrder(fixture.window);
  fixture.load([...local]);
  let ready = false;
  const binding = attach(fixture, { initialOrder, preferencesReady: () => ready });
  const sameDeviceOtherAccount = remoteHost('other-account', 'alpha');
  const other = ['first', 'second'].map((id) => remoteId(sameDeviceOtherAccount, id));
  try {
    fixture.load([...local, a, b, ...other]);
    binding.restore();
    assert.deepEqual(fixture.ids([a, b]), [a, b]);
    ready = true;
    fixture.store.workspaceSortMode = 'recent';
    binding.restore();
    assert.deepEqual(fixture.ids([a, b]), [a, b]);
    fixture.store.workspaceSortMode = 'manual';
    binding.restore();
    assert.deepEqual(fixture.ids([a, b]), [b, a]);
    assert.deepEqual(fixture.ids(other), other);
    assert.deepEqual(fixture.ids(local), local);
  } finally { await binding.close(); }
});
