import { iconButton, nativeInstances } from './native-ui.mjs';
import { writeSessionSegment } from './remote-session-url.mjs';

const orderKey = 'kimi-code-xtools.session-order.v1';

function timestamp(value) {
  const time = typeof value === 'string' ? Date.parse(value) : value;
  return Number.isFinite(time) ? time : -Infinity;
}

function move(ids, from, to, after) {
  const index = ids.indexOf(from);
  if (index < 0 || from === to || !ids.includes(to)) return;
  ids.splice(index, 1);
  ids.splice(ids.indexOf(to) + Number(after), 0, from);
}

export function orderedSessions(sessions, order, details) {
  if (sessions.length < 2) return sessions;
  // A fork can inherit its source's updatedAt. WorkspaceGroup only exposes
  // updatedAt, while the native session store also has the creation time.
  const rows = sessions.map((row) => {
    const session = details?.get(row.id);
    const created = timestamp(row.createdAt ?? session?.createdAt);
    const updated = timestamp(row.updatedAt ?? session?.updatedAt);
    return { row, created, at: Math.max(created, updated) };
  });
  // Keep undated rows in their native slots. First observation could be a
  // page of history, a reconnect or an unpinned session, not a creation.
  const dated = rows.filter(({ at }) => Number.isFinite(at)).sort((a, b) => b.at - a.at || b.created - a.created);
  let next = 0;
  const ids = rows.map((item) => (Number.isFinite(item.at) ? dated[next++] : item).row.id);

  // Legacy snapshots lack drag endpoints. Reorder only their own slots,
  // leaving newly created, recently active and paginated rows in place.
  const legacy = Array.isArray(order) ? order : order?.legacy;
  if (legacy?.length) {
    const ranks = new Map(legacy.map((id, index) => [id, index]));
    const known = ids.filter((id) => ranks.has(id)).sort((a, b) => ranks.get(a) - ranks.get(b));
    let index = 0;
    for (let i = 0; i < ids.length; i++) if (ranks.has(ids[i])) ids[i] = known[index++];
  }
  for (const [from, to, after] of order?.moves ?? []) move(ids, from, to, after);
  if (ids.every((id, index) => id === sessions[index].id)) return sessions;
  const byId = new Map(sessions.map((row) => [row.id, row]));
  return ids.map((id) => byId.get(id));
}

export function workspacePageLimit({ group, visibleLimit } = {}) {
  const count = typeof visibleLimit === 'function' ? visibleLimit(group.workspace.id) : undefined;
  const limit = count ?? group?.initialCount;
  const loaded = group?.hasMore || group?.loadingMore ? group.sessions.length : Infinity;
  return Number.isSafeInteger(limit) && limit >= 0 ? Math.min(limit, loaded) : loaded;
}

// Empty parallel parents have no SessionRow until Kimi loads them. Sort the
// combined list once, but only move our own buttons. Vue owns all native rows.
export function orderWithParents(sessions, parents, order, details, props) {
  const nativeIds = new Set(sessions.map(row => row.id));
  const extra = new Map();
  for (const node of parents) {
    const id = node.dataset.sessionId;
    if (nativeIds.has(id) || extra.has(id)) continue;
    extra.set(id, node);
  }
  const rows = [...extra].map(([id, node]) => {
    const created = timestamp(details?.get(id)?.createdAt);
    return { id, createdAt: Number.isFinite(created) ? created : Number(node.dataset.xtoolsParentCreated) };
  });
  const ordered = orderedSessions(sessions.concat(rows), order, details);
  if (rows.length) {
    const list = parents[0].parentElement;
    const visible = new Map([...list.querySelectorAll(':scope > [data-session-id]')].map(n => [n.dataset.sessionId, n]));
    let before = list.querySelector(':scope > .xtools-run-more, :scope > .show-more-row, :scope > .group-empty');
    // Kimi slices WorkspaceGroup before our empty parents exist. Apply the
    // same limit to the merged order, preserving its extra active native row.
    const limit = workspacePageLimit(props);
    for (let i = ordered.length - 1; i >= 0; i--) {
      const { id } = ordered[i];
      const node = extra.get(id);
      const element = node ?? visible.get(id);
      if (props && element) element.toggleAttribute('data-xtools-page-overflow', i >= limit && (!!node || id !== props.activeId));
      if (node && node.nextElementSibling !== before) {
        const focused = node.ownerDocument.activeElement === node;
        list.insertBefore(node, before);
        if (focused) node.focus({ preventScroll: true });
      }
      before = element ?? before;
    }
  }
  const native = ordered.filter(row => nativeIds.has(row.id));
  return { ordered, native: native.every((row, i) => row === sessions[i]) ? sessions : native };
}

export function moveSession(sessions, from, to, after) {
  const ids = sessions.map(({ id }) => id);
  move(ids, from, to, after);
  return ids;
}

function readOrder(value) {
  const legacy = Array.isArray(value) ? value : value?.legacy;
  const moves = value?.moves ?? [];
  if (!Array.isArray(legacy) || !legacy.every((id) => typeof id === 'string') || !Array.isArray(moves) ||
      !moves.every((m) => Array.isArray(m) && typeof m[0] === 'string' && typeof m[1] === 'string' &&
        typeof m[2] === 'boolean') || (!legacy.length && !moves.length)) return;
  return {
    legacy: legacy.map(writeSessionSegment),
    moves: moves.map(([from, to, after]) => [writeSessionSegment(from), writeSessionSegment(to), after]),
  };
}

export function installSessionOrder(window, app, { scope, nativeUi, language, changed, getSessions }) {
  const document = app.ownerDocument;
  const decorated = new Map();
  const byNode = new WeakMap();
  let saved = load();
  let previousSessions;
  let dragging;
  let dropMarker;

  function load() {
    try {
      const entries = JSON.parse(window.localStorage.getItem(orderKey) ?? '[]');
      const orders = new Map();
      for (const entry of entries) {
        if (!Array.isArray(entry) || typeof entry[0] !== 'string') continue;
        const order = readOrder(entry[1]);
        if (order) orders.set(entry[0].replace(/xrc\.[A-Za-z0-9_-]+/g, writeSessionSegment), order);
      }
      return orders;
    } catch { return new Map(); }
  }

  function save(key, placement) {
    // Merge changes from any other window before writing this project's order.
    saved = load();
    if (placement) {
      const order = saved.get(key) ?? { legacy: [], moves: [] };
      // Replace an earlier placement unless another row used it as an anchor.
      const last = order.moves.findLastIndex(([from, to]) => from === placement[0] || to === placement[0]);
      if (order.moves[last]?.[0] === placement[0]) order.moves.splice(last, 1);
      order.moves.push(placement);
      saved.set(key, order);
    } else saved.delete(key);
    const entries = [...saved].map(([id, order]) => [id, order.moves.length ? order : order.legacy]);
    try { window.localStorage.setItem(orderKey, JSON.stringify(entries)); } catch {}
    changed();
  }

  function mark(row, side) {
    dropMarker?.removeAttribute('data-xtools-session-drop');
    dropMarker = row;
    row?.setAttribute('data-xtools-session-drop', side);
  }

  function findRow(target) {
    const row = target.closest?.('[data-session-id]');
    const list = row?.closest('.group-sessions');
    const group = list && byNode.get(list.parentElement);
    return group ? { row, group, id: row.dataset.sessionId } : undefined;
  }

  function reorder(group, from, to, after) {
    const list = group.ordered;
    if (moveSession(list, from, to, after).every((id, index) => id === list[index].id)) return;
    save(group.key, [from, to, after]);
  }

  scope.listen(window, 'storage', (event) => {
    if (event.key === orderKey || event.key === null) { saved = load(); changed(); }
  });
  scope.listen(app, 'dragstart', (event) => { dragging = findRow(event.target); }, true);
  scope.listen(app, 'dragend', () => { dragging = undefined; mark(); }, true);
  scope.listen(app, 'dragleave', (event) => {
    if (dropMarker && !dropMarker.contains(event.relatedTarget)) mark();
  }, true);
  scope.listen(app, 'dragover', (event) => {
    const target = findRow(event.target);
    if (!dragging || target?.group !== dragging.group || target.id === dragging.id) { mark(); return; }
    event.preventDefault();
    event.stopPropagation();
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
    const rect = target.row.getBoundingClientRect();
    mark(target.row, event.clientY > rect.top + rect.height / 2 ? 'after' : 'before');
  }, true);
  scope.listen(app, 'drop', (event) => {
    const target = findRow(event.target);
    const side = dropMarker?.getAttribute('data-xtools-session-drop');
    if (dragging && target?.group === dragging.group && target.row === dropMarker && side) {
      event.preventDefault();
      event.stopPropagation();
      reorder(target.group, dragging.id, target.id, side === 'after');
    }
    dragging = undefined;
    mark();
  }, true);
  scope.listen(app, 'keydown', (event) => {
    if (!event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || event.isComposing ||
        !['ArrowUp', 'ArrowDown'].includes(event.key) || event.target.closest('input, [contenteditable="true"]')) return;
    const source = findRow(event.target);
    if (!source) return;
    const down = event.key === 'ArrowDown';
    const sessions = source.group.ordered;
    const adjacent = sessions[sessions.findIndex((item) => item.id === source.id) + (down ? 1 : -1)];
    if (!adjacent) return;
    event.preventDefault();
    event.stopPropagation();
    reorder(source.group, source.id, adjacent.id, down);
  }, true);

  function clear(group) {
    if (!group.instance.isUnmounted && group.instance.props.group === group.applied) group.instance.props.group = group.base;
    group.resetView?.dispose();
    group.reset?.remove();
    if (byNode.get(group.root) === group) byNode.delete(group.root);
  }

  scope.own(() => {
    mark();
    for (const group of decorated.values()) clear(group);
    decorated.clear();
  });

  return function render() {
    const visible = new Set();
    const sidebar = app.querySelector('.session-list-panel');
    const sessions = getSessions?.();
    const sessionsChanged = sessions !== previousSessions;
    previousSessions = sessions;
    let details;
    for (const instance of sidebar ? nativeInstances(app, 'WorkspaceGroup', sidebar) : []) {
      const root = instance.subTree.el;
      const source = instance.props.group;
      const panel = root?.closest?.('.session-list-panel');
      if (!panel || !source?.workspace || !Array.isArray(source.sessions)) continue;
      const key = JSON.stringify([source.workspace.hostId ?? null, source.workspace.id]);
      let group = decorated.get(instance);
      if (group && (group.key !== key || group.root !== root)) {
        clear(group);
        group = undefined;
      }
      if (!group) {
        group = { instance, root, key };
        decorated.set(instance, group);
        byNode.set(root, group);
      }
      visible.add(instance);
      const replaced = instance.props.group !== group.applied;
      if (replaced) group.base = instance.props.group;
      const order = saved.get(key);
      const parents = root.querySelectorAll?.(':scope > .group-sessions > [data-xtools-parent-created]');
      if (replaced || group.order !== order || group.sessions !== group.base.sessions || sessionsChanged ||
          parents?.length || group.hasParents) {
        group.hasParents = Boolean(parents?.length);
        group.order = order;
        group.sessions = group.base.sessions;
        if (!details && Array.isArray(sessions)) details = new Map(sessions.map((session) => [session.id, session]));
        // Supply a view of the native group. The keyed SessionRows and pagination stay with Vue.
        const layout = group.hasParents && orderWithParents(group.sessions, parents, order, details, instance.props);
        const sorted = layout ? layout.native : orderedSessions(group.sessions, order, details);
        group.ordered = layout ? layout.ordered : sorted;
        if (sorted === group.sessions) group.applied = group.base;
        else if (replaced || sorted.length !== group.applied.sessions.length ||
            sorted.some((row, index) => row !== group.applied.sessions[index])) {
          group.applied = { ...group.base, sessions: sorted };
        }
        if (instance.props.group !== group.applied) instance.props.group = group.applied;
      }
      const actions = root.querySelector(':scope > .gh .gh-actions');
      if (order && actions && !group.reset?.isConnected && nativeUi.available) {
        group.reset = document.createElement('span');
        group.reset.className = 'xtools-session-order-reset';
        actions.prepend(group.reset);
        group.resetView = nativeUi.mount(group.reset, (api) => {
          const label = language() === 'zh' ? '恢复按最近活动排序' : 'Reset to recent activity order';
          return iconButton(api, 'refresh', label, { fallback: '↺',
            onClick(event) { event.stopPropagation(); save(key); },
          });
        });
      } else if (!order && group.reset) {
        group.resetView?.dispose();
        group.reset.remove();
        group.resetView = group.reset = undefined;
      } else group.resetView?.update();
    }
    for (const [instance, group] of decorated) {
      if (visible.has(instance)) continue;
      clear(group);
      decorated.delete(instance);
    }
  };
}

function workspaceRows(app) {
  const rows = new Map();
  const sidebar = app.querySelector('.session-list-panel');
  if (!sidebar) return rows;
  for (const instance of nativeInstances(app, 'WorkspaceGroup', sidebar)) {
    const title = instance.subTree.el?.querySelector?.(':scope > .gh > .gh-top');
    const workspace = instance.props.group?.workspace;
    if (title && workspace) rows.set(title, workspace.id);
  }
  for (const instance of nativeInstances(app, 'WorkspaceDirectory', sidebar)) {
    const stack = [instance.subTree];
    while (stack.length) {
      const node = stack.pop();
      if (typeof node?.key === 'string' && node.el?.matches?.('.ws-dir')) {
        const title = node.el.querySelector('.ws-dir-row');
        if (title) rows.set(title, node.key);
      } else if (Array.isArray(node?.children)) stack.push(...node.children);
    }
  }
  return rows;
}

export function installProjectActivity(app, { scope, language, counts }) {
  const badges = new Map();
  scope.own(() => { for (const badge of badges.values()) badge.remove(); badges.clear(); });

  return function render() {
    const rows = workspaceRows(app);
    const projects = counts();
    for (const [row, badge] of badges) {
      if (projects.has(rows.get(row)) && row.isConnected) continue;
      badge.remove();
      badges.delete(row);
    }
    for (const [row, id] of rows) {
      const count = projects.get(id);
      if (!count) continue;
      let badge = badges.get(row);
      if (badge?.parentNode !== row) {
        badge = app.ownerDocument.createElement('span');
        badge.className = 'xtools-project-activity';
        badge.setAttribute('role', 'img');
        badges.set(row, badge);
        row.insertBefore(badge, row.querySelector(':scope > :is(.gh-actions, .ws-dir-act)'));
      }
      const zh = language() === 'zh';
      const titles = [count.running && (zh ? count.running + ' 个运行中' : count.running + ' running'),
        count.waiting && (zh ? count.waiting + ' 个待确认' : count.waiting + ' waiting')].filter(Boolean);
      const label = titles.join(' · ');
      if (badge.title === label) continue;
      badge.title = label;
      badge.setAttribute('aria-label', label);
      badge.replaceChildren(...['running', 'waiting'].filter((kind) => count[kind]).map((kind) => {
        const value = app.ownerDocument.createElement('span');
        value.dataset.activity = kind;
        value.textContent = count[kind];
        value.setAttribute('aria-hidden', 'true');
        return value;
      }));
    }
  };
}
