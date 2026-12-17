import { remoteId, remoteIdOrigin } from './remote-identity.mjs';

const storageKey = 'kimi-code-xtools.remote-workspace-order.v1';

function projectsByHost(ids) {
  const groups = new Map();
  const seen = new Set();
  for (const value of Array.isArray(ids) ? ids : []) {
    const origin = remoteIdOrigin(value);
    if (!origin) continue;
    const id = remoteId(origin.host, origin.id);
    if (seen.has(id)) continue;
    seen.add(id);
    if (!groups.has(origin.host)) groups.set(origin.host, []);
    groups.get(origin.host).push(id);
  }
  return groups;
}

function readOrder(window, key) {
  try { return projectsByHost(JSON.parse(window.localStorage.getItem(key) ?? '[]')); }
  catch { return new Map(); }
}

export function readNativeWorkspaceOrder(window) {
  return readOrder(window, 'kimi-web.workspace-order');
}

function sameOrder(left, right) {
  return left?.length === right.length && right.every((id, index) => id === left[index]);
}

function restoreOrder(order, visibleIds, saved) {
  const replacements = new Map();
  const rankMissing = new Set();
  for (const [host, ids] of projectsByHost(visibleIds)) {
    const remembered = saved.get(host);
    if (!remembered?.length) continue;
    const listed = new Set(ids);
    const known = new Set(remembered);
    const current = ids.filter((id) => known.has(id));
    const desired = remembered.filter((id) => listed.has(id));
    if (sameOrder(current, desired)) continue;
    current.forEach((id, index) => replacements.set(id, desired[index]));
    for (const id of ids) rankMissing.add(id);
  }
  if (!replacements.size) return order;
  const ranked = new Set(order);
  // Kimi places unranked projects before its saved order. Keep those positions
  // and replace only the remembered slots within each remote device.
  const missing = visibleIds.filter((id) => rankMissing.has(id) && !ranked.has(id));
  return [...missing, ...order].map((id) => replacements.get(id) ?? id);
}

export function installRemoteWorkspaceOrder(window, {
  scope, getWorkspaces, changed, preferencesReady, initialOrder = readNativeWorkspaceOrder(window),
  getOrdered = (store) => store.workspacesView,
}) {
  let saved = readOrder(window, storageKey);
  let bound;
  let unsubscribe;
  let restoring = false;

  function save(order) {
    saved = order;
    try { window.localStorage.setItem(storageKey, JSON.stringify([...saved.values()].flat())); } catch {}
    changed();
  }

  // Import any native order still available before the initial local catalog
  // can prune it. Once a device has its own saved order, that copy takes priority.
  const legacy = [...initialOrder].filter(([host]) => !saved.has(host));
  if (legacy.length) save(new Map([...saved, ...legacy]));

  scope.listen(window, 'storage', (event) => {
    if (event.key === storageKey || event.key === null) {
      saved = readOrder(window, storageKey);
      changed();
    }
  });
  scope.own(() => unsubscribe?.());

  function recordDrag(store, args, after) {
    if (restoring || store.workspaceSortMode !== 'manual') return;
    const view = getOrdered(store);
    if (!Array.isArray(view)) return;
    const before = projectsByHost(view.map(({ id }) => id));
    const edits = [...projectsByHost(args[0])].filter(([host, ids]) => !sameOrder(before.get(host), ids));
    if (!edits.length) return;
    after(scope.guard(() => {
      const latest = readOrder(window, storageKey);
      for (const [host, ids] of edits) {
        const visible = new Set(ids);
        let index = 0;
        const preserved = (latest.get(host) ?? []).map((id) => visible.has(id) ? ids[index++] : id);
        latest.set(host, [...preserved, ...ids.slice(index)]);
      }
      save(latest);
    }));
  }

  return function restore() {
    const store = getWorkspaces();
    if (store !== bound) {
      unsubscribe?.();
      bound = store;
      unsubscribe = store?.$onAction?.(scope.guard(({ name, args, after }) => {
        if (name === 'reorderWorkspaces') recordDrag(store, args, after);
      }));
    }
    if (!saved.size || store?.workspaceSortMode !== 'manual' || !preferencesReady() ||
        typeof store.reorderWorkspaces !== 'function' || !Array.isArray(store.workspaceOrder)) return;
    const view = getOrdered(store);
    if (!Array.isArray(view)) return;
    const order = store.workspaceOrder;
    const next = restoreOrder(order, view.map(({ id }) => id), saved);
    if (next === order) return;
    restoring = true;
    try { store.reorderWorkspaces(next); }
    finally { restoring = false; }
  };
}
