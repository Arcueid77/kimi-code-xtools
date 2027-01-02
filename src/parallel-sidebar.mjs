import { lineIcon, nativeInstances } from './native-ui.mjs';
import { orderWithParents, workspacePageLimit } from './sidebar-tools.mjs';
import { projectOptions } from './project-groups.mjs';
import { remoteIdOrigin } from './remote-identity.mjs';

// Older releases made visible implicit projects. Keep them accessible through
// the right pane and leave KAP history, explicit projects and renamed rows alone.
export function isLegacyCopy(group, owner) {
  const { workspace: w, sessions = [] } = group ?? {};
  if (w?.kind !== 'implicit' || typeof w.root !== 'string' || w.additionalDirs?.length || w.additional_dirs?.length ||
      w.sessionCount > 1 || w.session_count > 1 || sessions.length > 1 || group.hasMore) return false;
  const parts = w.root.replaceAll('\\', '/').split('/');
  const id = parts.at(-1), run = parts.at(-2);
  const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
  if (w.name !== id) return false;
  if (owner) {
    const { task, child } = owner;
    if (!child.copy || !child.session || task.host !== w.hostId || w.id === task.workspace ||
        (sessions.length && (sessions[0].id !== child.session ||
          sessions[0].title !== 'Parallel · ' + child.label + ' · ' + task.id.slice(0, 8)))) return false;
    // Hidden sessions need not appear in the native first page. The job
    // index supplies both UUIDs and the scoped ID, even after a reload.
    return w.hostId ? id === '.kimi-xtools-parallel-' + child.id && uuid.test(child.id) &&
      remoteIdOrigin(w.id)?.host === w.hostId && remoteIdOrigin(child.session)?.host === w.hostId :
      !remoteIdOrigin(w.id) && !remoteIdOrigin(child.session) && parts.at(-3) === '.kimi-xtools-parallel' &&
      uuid.test(run) && uuid.test(id) && run === task.id && id === child.id;
  }
  if (!/^Parallel · (?:[ABCD]|Review|Final) · [a-f0-9]{8}$/.test(sessions[0]?.title)) return false;
  if (w.hostId) return remoteIdOrigin(w.id)?.host === w.hostId &&
    remoteIdOrigin(sessions[0].id)?.host === w.hostId && id?.startsWith('.kimi-xtools-parallel-') &&
    uuid.test(id.slice('.kimi-xtools-parallel-'.length));
  return !remoteIdOrigin(w.id) && !remoteIdOrigin(sessions[0].id) && parts.at(-3) === '.kimi-xtools-parallel' &&
    uuid.test(run) && uuid.test(id) && sessions[0].title.endsWith(run.slice(0, 8));
}

const belongs = (id, host) => host ? remoteIdOrigin(id)?.host === host : /^session_[\w-]+$/.test(id);
export function indexParallelRuns(runs, hosts) {
  const tasks = new Map(), children = new Map(), copies = new Map();
  for (const task of runs) {
    if (!task.workspace || !Array.isArray(task.children) || tasks.has(task.parent) ||
        !belongs(task.parent, task.host) || remoteIdOrigin(task.workspace)?.host !== task.host ||
        (task.host && !hosts.some(h => h.id === task.host))) continue;
    tasks.set(task.parent, task);
    for (const child of task.children) {
      if (!child.session || !belongs(child.session, task.host) || child.session === task.parent) continue;
      const owner = { task, child };
      children.set(child.session, owner);
      if (child.copy) copies.set(task.host ? '.kimi-xtools-parallel-' + child.id : child.id, owner);
    }
  }
  return { tasks, children, copies };
}

// 1.9 drops kind from workspacesView. Join the full record by ID, never by
// its displayed name. A changed path, host or additional session wins.
export function parallelCopies(index, workspaces, sessions, groups) {
  const ids = new Set();
  if (!index.copies.size) return ids;
  for (const w of workspaces) {
    const owner = index.copies.get(w.name);
    if (!owner) continue;
    const group = groups.get(w.id);
    const view = group?.workspace;
    if (view && (view.root !== w.root || view.name !== w.name || view.hostId !== w.hostId ||
        view.additionalDirs?.length || view.sessionCount > 1)) continue;
    const rows = new Map((group?.sessions ?? []).map(row => [row.id, row]));
    for (const row of sessions) if (row.workspaceId === w.id) rows.set(row.id, row);
    if (isLegacyCopy({ workspace: w, sessions: [...rows.values()], hasMore: group?.hasMore }, owner)) ids.add(w.id);
  }
  return ids;
}

export function mountParallelSidebar(window, app, {
  scope, context, historyContext, request, changed, open, el, button, t,
}) {
  const doc = app.ownerDocument;
  const views = new Map(), pages = new Map();
  let hidden = new Set(), index = indexParallelRuns([], []), sourceKey, pending, lastRead = 0, retry;
  const keyOf = source => source && JSON.stringify([source.profile, source.hosts.map(h => h.id).sort()]);
  const current = () => !scope.signal.aborted && sourceKey && sourceKey === keyOf(historyContext());
  const online = host => !host || historyContext()?.hosts.some(h => h.id === host && h.online);
  const parentOf = id => current() && index.children.get(id)?.task.parent;
  function update(run) {
    if (!current()) return;
    if (pending) pending.updates.set(run.parent, run);
    const rows = new Map(index.tasks);
    rows.set(run.parent, run);
    index = indexParallelRuns([...rows.values()].sort((a, b) => b.created - a.created), historyContext().hosts);
  }
  async function load() {
    const source = historyContext();
    if (pending || !source || !current()) return;
    const ticket = pending = { updates: new Map() };
    lastRead = Date.now();
    retry = false;
    try {
      const { runs } = await request({ action: 'recent', profile: source.profile, hosts: source.hosts.map(h => h.id) }, scope.signal);
      if (ticket !== pending || !current()) return;
      index = indexParallelRuns([...ticket.updates.values(), ...runs], source.hosts);
      changed();
    } catch {
      // The control host can still be restarting when the desktop opens.
      if (ticket === pending && current()) retry = true;
    }
    finally { if (pending === ticket) pending = undefined; }
  }
  // Opening an empty parent can replace the temporary button with a native
  // SessionRow. Keep its icon independent of title replacement and selection.
  function showParent(task, native, title, active, list, sortable) {
    const prev = views.get(task.parent);
    const selected = active === task.parent || parentOf(active) === task.parent;
    const offline = !online(task.host);
    const left = native?.querySelector('.row-main .left') ?? native;
    const lead = native?.querySelector('.row-main .lead');
    const slot = lead && !lead.querySelector(':scope > :not(.xtools-run-icon)') ? lead : left;
    const original = left?.querySelector(':scope > .t');
    const alias = original && !left.querySelector('input') && title !== original.textContent;
    const sig = JSON.stringify([task.id, title, offline, Boolean(alias), sortable, t('zh', 'en')]);
    if (prev?.sig === sig && (native ? prev.icon.parentNode === slot && (!alias || prev.alias?.parentNode === left)
      : prev.button?.parentNode === list)) {
      if (prev.button) select(prev.button, selected);
      return;
    }
    const focused = prev?.button === doc.activeElement;
    prev?.dispose();
    const icon = lineIcon(doc, 'parallel');
    icon.classList.add('xtools-run-icon');
    const view = { sig, icon, dispose() { icon.remove(); this.alias?.remove(); this.button?.remove(); } };
    if (native) {
      slot.prepend(icon);
      if (alias) {
        view.alias = el('span', title, 'xtools-run-alias');
        view.alias.title = title;
        left.append(view.alias);
      }
    } else {
      const node = view.button = button('', () => {
        if (current() && online(task.host) && index.tasks.get(task.parent)?.id === task.id) open(task.parent);
      }, 'xtools-run-main');
      node.title = title;
      node.disabled = offline;
      node.draggable = sortable && !offline;
      node.dataset.sessionId = task.parent;
      node.dataset.xtoolsParentCreated = String(task.created);
      select(node, selected);
      node.append(icon, el('span', title, 'xtools-run-name'));
      list.append(node);
      if (focused) node.focus({ preventScroll: true });
    }
    views.set(task.parent, view);
  }
  function select(node, selected) {
    if (selected) node.setAttribute('aria-current', 'page');
    else node.removeAttribute('aria-current');
  }

  function mark(next) {
    for (const node of hidden) if (!next.has(node)) node.removeAttribute('data-xtools-parallel-copy');
    for (const node of next) if (!hidden.has(node)) node.setAttribute('data-xtools-parallel-copy', '');
    hidden = next;
  }
  function clearPage(list) {
    pages.get(list)?.remove();
    pages.delete(list);
    for (const row of list.querySelectorAll(':scope > [data-xtools-page-overflow]')) {
      row.removeAttribute('data-xtools-page-overflow');
    }
  }
  function pageParents(list, instance, details, sortable) {
    const { props } = instance;
    const { group } = props;
    const parents = list.querySelectorAll(':scope > [data-xtools-parent-created]');
    const limit = workspacePageLimit(props);
    // At the end of the native list, only a supplemental parent may cause
    // overflow. Delegate expansion to WorkspaceGroup so "Show less" still works.
    const extraPage = group.sessions.length <= limit && group.sessions.length + parents.length > limit &&
      !group.hasMore && !group.loadingMore && typeof instance.emit === 'function';
    let more = pages.get(list);
    if (extraPage) {
      if (!more) {
        more = button('', () => {
          if (!current() || instance.isUnmounted || !list.isConnected) return;
          instance.emit('expand', instance.props.group.workspace.id);
          changed();
        }, 'xtools-run-more');
        more.append(lineIcon(doc, 'down'), el('span'));
        list.insertBefore(more, list.querySelector(':scope > .show-more-row, :scope > .group-empty'));
      }
      const label = t('展开更多', 'Show more');
      if (more.lastElementChild.textContent !== label) more.lastElementChild.textContent = label;
    } else {
      more?.remove();
      more = undefined;
    }
    pages.set(list, more);
    if (!sortable) orderWithParents(group.sessions, parents, undefined, details, props);
  }
  function paint() {
    const panel = app.querySelector('.session-list-panel');
    const key = keyOf(historyContext());
    if (sourceKey !== key) {
      pending = retry = undefined;
      lastRead = 0;
      sourceKey = key;
      index = indexParallelRuns([], []);
    }
    if (key && panel && !lastRead) void load();
    const seen = new Set(), hide = new Set(), supplemental = new Map();
    if (index.tasks.size) {
      const { active, workspaces, sessions, ordered, pathLabel, sortable = false } = context();
      const details = new Map(sessions.map(s => [s.id, s]));
      const groups = new Map(), instances = new Map();
      for (const instance of panel ? nativeInstances(app, 'WorkspaceGroup', panel) : []) {
        const { props, subTree } = instance;
        const id = props.group?.workspace?.id;
        if (!id || !panel.contains(subTree.el)) continue;
        groups.set(id, props.group);
        instances.set(id, instance);
      }
      const copies = parallelCopies(index, workspaces, sessions, groups);
      for (const id of copies) {
        const root = instances.get(id)?.subTree.el;
        if (root) hide.add(root.closest('[data-ws-id]') ?? root);
      }
      for (const list of app.querySelectorAll('.ws-panel .ws-list')) {
        for (const { row, id } of projectOptions(list, ordered, pathLabel)) if (copies.has(id)) hide.add(row);
      }
      const rows = new Map();
      for (const row of panel?.querySelectorAll('[data-session-id]:not([data-xtools-parent-created])') ?? []) {
        const id = row.dataset.sessionId;
        const owner = index.children.get(id);
        if (owner && !owner.child.copy && row.closest('[data-ws-id]')?.dataset.wsId === owner.task.workspace &&
            row.querySelector('.t')?.textContent === 'Parallel · ' + owner.child.label + ' · ' + owner.task.id.slice(0, 8)) hide.add(row);
        rows.set(id, row);
      }
      for (const task of index.tasks.values()) {
        const group = groups.get(task.workspace);
        if (!group || group.workspace.hostId !== task.host) continue;
        const instance = instances.get(task.workspace);
        const list = instance.subTree.el.querySelector(':scope > .group-sessions');
        if (!list) continue;
        const native = rows.get(task.parent);
        const session = details.get(task.parent);
        const row = group.sessions?.find(s => s.id === task.parent);
        // Respect native pagination and pinned rows. A parent outside the
        // visible slice should not reappear above the "Show more" control.
        if (session?.archived || session?.hidden || (session?.workspaceId && session.workspaceId !== task.workspace) ||
            (!native && (row || session?.pinned))) continue;
        const name = session?.title || row?.title;
        const title = name && !['并行实现', 'Parallel'].includes(name) ? name : task.task.replace(/\s+/g, ' ').trim() || t('并行实现', 'Parallel');
        showParent(task, native, title, active, list, sortable);
        if (!native) supplemental.set(list, { instance, details, sortable });
        seen.add(task.parent);
      }
    }
    mark(hide);
    for (const [id, view] of views) if (!seen.has(id)) { view.dispose(); views.delete(id); }
    for (const list of pages.keys()) if (!supplemental.has(list)) clearPage(list);
    for (const [list, { instance, details, sortable }] of supplemental) pageParents(list, instance, details, sortable);
  }
  scope.listen(window, 'focus', () => { if (Date.now() - lastRead > 15000) void load(); });
  scope.interval(window, () => {
    if ((retry && Date.now() - lastRead >= 15000) ||
        [...index.tasks.values()].some(task => task.active && task.parent !== context().active)) void load();
  }, 5000);
  scope.own(() => {
    mark(new Set());
    for (const list of pages.keys()) clearPage(list);
    for (const view of views.values()) view.dispose();
    views.clear();
  });
  return { paint, update, parentOf };
}
