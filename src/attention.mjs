const day = 24 * 60 * 60_000;
const notificationKey = 'kimi-code-xtools.attention-notifications.v1';
const completionKey = 'kimi-code-xtools.completion-notifications.v1';
const deliveredKey = 'kimi-code-xtools.completion-delivered.v1';
const order = { approval: 0, question: 0, failed: 1, running: 2, background: 2 };

export function attentionRows(groups, now = Date.now()) {
  const rows = [];
  for (const group of groups) {
    if (group.status !== 'ready') continue;
    for (const session of group.sessions) {
      if (!session?.id || session.archived || session.parent_session_id) continue;
      const at = Date.parse(session.updated_at) || 0;
      const waiting = ['approval', 'question'].includes(session.pending_interaction) ? session.pending_interaction : undefined;
      const activity = session.activity === 'turn' ? 'running' : session.activity === 'background' ? 'background' : undefined;
      const failed = session.last_turn_outcome === 'failed' && at >= now - day;
      const kind = waiting ?? activity ?? (failed ? 'failed' : undefined);
      if (!kind) continue;
      const project = group.projects.get(session.workspace_id)?.name ||
        (session.workspace_root || session.cwd || '').split(/[\\/]/).filter(Boolean).at(-1);
      rows.push({ id: session.id, hostId: group.hostId, host: group.name, workspaceId: session.workspace_id, project, title: session.title, kind, at });
    }
  }
  return rows.sort((a, b) => order[a.kind] - order[b.kind] || b.at - a.at);
}

export function projectActivity(sessions, groups, { workspaceOf, hostOf, hostReady, pending, running }) {
  const items = new Map();
  for (const group of groups) {
    if (group.status !== 'ready' || !hostReady(group.hostId)) continue;
    for (const row of group.rows) {
      if (!row.workspaceId || row.kind === 'failed') continue;
      items.set(row.id, { workspace: row.workspaceId, at: row.at,
        kind: ['approval', 'question'].includes(row.kind) ? 'waiting' : 'running' });
    }
  }
  for (const session of sessions) {
    if (session.archived || session.parentSessionId || !hostReady(hostOf(session))) {
      items.delete(session.id);
      continue;
    }
    const workspace = workspaceOf(session);
    if (!workspace) continue;
    const at = Date.parse(session.updatedAt) || 0;
    const waiting = pending(session.id) || ['approval', 'question'].includes(session.pendingInteraction);
    if (!waiting && items.has(session.id) && at <= items.get(session.id).at) continue;
    const kind = waiting ? 'waiting' : running(session) ? 'running' : undefined;
    if (kind) items.set(session.id, { workspace, at, kind });
    else items.delete(session.id);
  }
  const counts = new Map();
  for (const { workspace, kind } of items.values()) {
    const count = counts.get(workspace) ?? { running: 0, waiting: 0 };
    count[kind]++;
    counts.set(workspace, count);
  }
  return counts;
}

export function attentionTransitions(previous, rows, observedHosts) {
  const known = new Map(previous);
  const current = new Set(rows.map((row) => row.id));
  for (const [id, row] of known) if (observedHosts.has(row.hostId) && !current.has(id)) known.delete(id);
  const notifications = [];
  for (const row of rows) {
    const prior = known.get(row.id);
    if (row.kind !== 'running' && row.kind !== 'background' && prior?.kind !== row.kind) notifications.push(row);
    known.set(row.id, row);
  }
  return { known, notifications };
}

export function attentionCompletions(previous, groups) {
  if (!previous) return [];
  const completed = [];
  for (const group of groups) {
    if (group.status !== 'ready') continue;
    const prior = previous.find((item) => item.hostId === group.hostId && item.status === 'ready');
    if (!prior) continue;
    const running = new Map(prior.sessions.filter((session) => session.activity === 'turn').map((session) => [session.id, session]));
    for (const session of group.sessions) {
      if (session.archived || session.parent_session_id || session.activity !== 'idle' || session.last_turn_outcome !== 'completed') continue;
      const before = running.get(session.id);
      const at = Date.parse(session.updated_at);
      if (before && at > Date.parse(before.updated_at)) completed.push({ id: session.id, hostId: group.hostId,
        host: group.name, title: session.title, kind: 'completed', at });
    }
  }
  return completed;
}

export function createAttention(window, { load, devices, openSession, onChange, language }) {
  let scope;
  let visible = false;
  let projectsVisible = false;
  let notify = false;
  let completion = false;
  let notice;
  let pending;
  let groups = [];
  let rows = [];
  let error = false;
  let previous;
  const openNotifications = new Set();
  try { notify = window.localStorage.getItem(notificationKey) === 'true' && window.Notification?.permission === 'granted'; } catch {}
  try { completion = window.localStorage.getItem(completionKey) === 'true' && window.Notification?.permission === 'granted'; } catch {}
  function observing() { return visible || projectsVisible || notify || completion; }

  function newCompletion(row) {
    const key = JSON.stringify([row.id, row.at]);
    try {
      const recent = JSON.parse(window.localStorage.getItem(deliveredKey) ?? '[]');
      if (Array.isArray(recent)) {
        if (recent.includes(key)) return false;
        window.localStorage.setItem(deliveredKey, JSON.stringify([...recent.slice(-199), key]));
      }
    } catch {}
    return true;
  }

  function closeNotifications() {
    for (const item of openNotifications) item.close();
    openNotifications.clear();
  }

  function announce(row) {
    if (!scope || window.Notification?.permission !== 'granted') return;
    try {
      const zh = language() === 'zh';
      const titles = zh ? { approval: '等待审批', question: '等待回复', failed: '运行失败', completed: '已完成' } :
        { approval: 'Approval needed', question: 'Answer needed', failed: 'Run failed', completed: 'Completed' };
      const item = new window.Notification(`XTools · ${titles[row.kind]}`, {
        body: [row.host || (zh ? '本机' : 'This computer'), row.title].filter(Boolean).join(' · '),
        tag: `xtools-attention-${row.id}`,
      });
      openNotifications.add(item);
      item.onclose = () => openNotifications.delete(item);
      item.onclick = () => {
        item.close();
        const reachable = row.kind === 'completed' ? (!row.hostId || devices?.().some((device) => device.hostId === row.hostId && device.selected && device.status === 'online')) :
          rows.some((candidate) => candidate.id === row.id);
        if (scope && reachable) {
          window.focus();
          openSession(row.id);
        }
      };
    } catch { notice = 'notificationsUnavailable'; }
  }

  function refresh() {
    if (!scope || pending) return pending;
    const current = scope;
    const request = Promise.resolve().then(() => load(current.signal)).then((data) => {
      if (current !== scope) return;
      if (completion) for (const row of attentionCompletions(groups, data)) if (newCompletion(row)) announce(row);
      groups = data;
      rows = attentionRows(groups);
      error = false;
      if (notify) {
        const ready = new Set(groups.filter((group) => group.status === 'ready').map((group) => group.hostId));
        const next = attentionTransitions(previous ?? new Map(), rows, ready);
        if (previous) for (const row of next.notifications) announce(row);
        if (ready.size) previous = new Map([...next.known].filter(([, row]) => groups.some((group) => group.hostId === row.hostId)));
      }
    }).catch(() => {
      if (scope !== current || current.signal.aborted) return;
      groups = [];
      rows = [];
      error = true;
    }).finally(() => {
      if (pending === request) { pending = undefined; onChange(); }
    });
    pending = request;
    onChange();
    return request;
  }

  async function toggleNotification(enabled, completed) {
    const current = scope;
    if (!current) return;
    notice = undefined;
    let granted = false;
    if (enabled) {
      try {
        const permission = window.Notification?.permission === 'granted' ? 'granted' : await window.Notification?.requestPermission();
        if (scope !== current) return;
        granted = permission === 'granted';
        if (!granted) notice = permission === 'denied' ? 'notificationsDenied' : 'notificationsUnavailable';
      } catch {
        if (scope !== current) return;
        notice = 'notificationsUnavailable';
      }
    }
    if (completed) { completion = granted; groups = []; rows = []; }
    else { notify = granted; previous = undefined; }
    if (!notify && !completion) closeNotifications();
    try { window.localStorage.setItem(completed ? completionKey : notificationKey, String(granted)); } catch {}
    if (observing()) void refresh();
    onChange();
  }

  function visibleGroups() {
    const current = devices ? [
      groups.find((group) => group.hostId === null) ?? { hostId: null, status: error ? 'failed' : 'loading' },
      ...devices().filter((device) => device.selected).map(({ hostId, name, status }) => {
        if (status !== 'online') return { hostId, name, status };
        const group = groups.find((entry) => entry.hostId === hostId);
        return { hostId, name, status: error ? 'failed' : ['ready', 'failed'].includes(group?.status) ? group.status : 'loading', partial: group?.partial };
      }),
    ] : groups;
    return current.map(({ hostId, name, status, partial }) => ({
      hostId, name, status, partial: Boolean(partial),
      rows: status === 'ready' ? rows.filter((row) => row.hostId === hostId) : [],
    }));
  }

  return {
    start(active) {
      scope = active;
      active.interval(window, () => { if (observing()) void refresh(); }, 15_000);
      active.own(() => {
        scope = undefined;
        pending = undefined;
        groups = [];
        rows = [];
        error = false;
        previous = undefined;
        closeNotifications();
      });
      if (observing()) void refresh();
    },
    visible(open) {
      if (visible === open) return;
      visible = open;
      if (open) void refresh();
    },
    projectsVisible(open) {
      if (projectsVisible === open) return;
      projectsVisible = open;
      if (open) void refresh();
    },
    notifications: (enabled) => toggleNotification(enabled, false),
    completionNotifications: (enabled) => toggleNotification(enabled, true),
    refresh,
    describe: () => ({ groups: visibleGroups(), loading: Boolean(pending), notify, completion, notice }),
  };
}
