import { icon, nativeInstances } from './native-ui.mjs';

const orderKey = 'kimi-code-xtools.session-order.v1';

export function orderedSessions(sessions, order) {
  if (!order?.length) return sessions;
  const ranks = new Map(order.map((id, index) => [id, index]));
  return sessions.toSorted((a, b) => (ranks.get(a.id) ?? order.length) - (ranks.get(b.id) ?? order.length));
}

export function moveSession(sessions, from, to, after) {
  const ids = sessions.map(({ id }) => id);
  if (from === to || !ids.includes(from) || !ids.includes(to)) return ids;
  ids.splice(ids.indexOf(from), 1);
  ids.splice(ids.indexOf(to) + Number(after), 0, from);
  return ids;
}

export function installSessionOrder(window, app, { scope, nativeUi, language, changed }) {
  const document = app.ownerDocument;
  const decorated = new Map();
  const byNode = new WeakMap();
  let saved = load();
  let dragging;
  let dropMarker;

  function load() {
    try {
      const entries = JSON.parse(window.localStorage.getItem(orderKey) ?? '[]');
      return new Map(entries.filter((entry) => Array.isArray(entry) && typeof entry[0] === 'string' &&
        Array.isArray(entry[1]) && entry[1].every((id) => typeof id === 'string')));
    } catch { return new Map(); }
  }

  function save(key, order) {
    // Merge changes from any other window before writing this project's order.
    saved = load();
    if (order) saved.set(key, order);
    else saved.delete(key);
    try { window.localStorage.setItem(orderKey, JSON.stringify([...saved])); } catch {}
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
    const list = group.instance.props.group.sessions;
    save(group.key, moveSession(list, from, to, after));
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
    const sessions = source.group.instance.props.group.sessions;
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
    byNode.delete(group.root);
  }

  scope.own(() => {
    mark();
    for (const group of decorated.values()) clear(group);
    decorated.clear();
  });

  return function render() {
    const visible = new Set();
    const sidebar = app.querySelector('.session-list-panel');
    for (const instance of sidebar ? nativeInstances(app, 'WorkspaceGroup', sidebar) : []) {
      const root = instance.subTree.el;
      const source = instance.props.group;
      const panel = root?.closest?.('.session-list-panel');
      if (!panel || !source?.workspace || !Array.isArray(source.sessions)) continue;
      const key = JSON.stringify([source.workspace.hostId ?? null, source.workspace.id]);
      const group = decorated.get(instance) ?? { instance, root, key, base: source };
      decorated.set(instance, group);
      byNode.set(root, group);
      visible.add(instance);
      if (source !== group.applied) group.base = source;
      const order = saved.get(key);
      if (group.order !== order || source !== group.applied || group.sessions !== group.base.sessions) {
        group.order = order;
        group.sessions = group.base.sessions;
        // Supply a view of the native group. The keyed SessionRows and pagination stay with Vue.
        group.applied = order ? { ...group.base, sessions: orderedSessions(group.base.sessions, order) } : group.base;
        if (source !== group.applied) instance.props.group = group.applied;
      }
      const actions = root.querySelector(':scope > .gh .gh-actions');
      if (order && actions && !group.reset?.isConnected && nativeUi.available) {
        group.reset = document.createElement('span');
        group.reset.className = 'xtools-session-order-reset';
        actions.prepend(group.reset);
        group.resetView = nativeUi.mount(group.reset, (api) => {
          const label = language() === 'zh' ? '恢复按最近活动排序' : 'Reset to recent activity order';
          return api.vnode(api.IconButton ?? api.Button, { size: 'sm', variant: 'ghost', label,
            'aria-label': label, tooltip: label, onClick(event) { event.stopPropagation(); save(key); } },
          { default: () => icon(api, 'refresh') ?? '↺' });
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
