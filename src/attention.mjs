const day = 24 * 60 * 60_000;
const notificationKey = 'kimi-code-xtools.attention-notifications.v1';
const order = { approval: 0, question: 0, failed: 1, running: 2 };

export function attentionRows(groups, now = Date.now()) {
  const rows = [];
  for (const group of groups) {
    if (group.status !== 'ready') continue;
    for (const session of group.sessions) {
      if (!session?.id || session.archived || session.parent_session_id) continue;
      const at = Date.parse(session.updated_at) || 0;
      const waiting = ['approval', 'question'].includes(session.pending_interaction) ? session.pending_interaction : undefined;
      const activity = ['turn', 'background'].includes(session.activity) ? 'running' : undefined;
      const failed = session.last_turn_outcome === 'failed' && at >= now - day;
      const kind = waiting ?? activity ?? (failed ? 'failed' : undefined);
      if (!kind) continue;
      const project = group.projects.get(session.workspace_id)?.name ||
        (session.workspace_root || session.cwd || '').split(/[\\/]/).filter(Boolean).at(-1);
      rows.push({ id: session.id, hostId: group.hostId, host: group.name, project, title: session.title, kind, at });
    }
  }
  return rows.sort((a, b) => order[a.kind] - order[b.kind] || b.at - a.at);
}

export function attentionTransitions(previous, rows, observedHosts) {
  const known = new Map(previous);
  const current = new Set(rows.map((row) => row.id));
  for (const [id, row] of known) if (observedHosts.has(row.hostId) && !current.has(id)) known.delete(id);
  const notifications = [];
  for (const row of rows) {
    const prior = known.get(row.id);
    if (row.kind !== 'running' && prior?.kind !== row.kind) notifications.push(row);
    known.set(row.id, row);
  }
  return { known, notifications };
}

export function createAttention(window, { load, devices, openSession, onChange, language }) {
  let scope;
  let visible = false;
  let notify = false;
  let notice;
  let pending;
  let groups = [];
  let rows = [];
  let error = false;
  let previous;
  const openNotifications = new Set();
  try { notify = window.localStorage.getItem(notificationKey) === 'true' && window.Notification?.permission === 'granted'; } catch {}

  function closeNotifications() {
    for (const item of openNotifications) item.close();
    openNotifications.clear();
  }

  function announce(row) {
    if (!scope || window.Notification?.permission !== 'granted') return;
    try {
      const zh = language() === 'zh';
      const titles = zh ? { approval: '等待审批', question: '等待回复', failed: '运行失败' } :
        { approval: 'Approval needed', question: 'Answer needed', failed: 'Run failed' };
      const item = new window.Notification(`XTools · ${titles[row.kind]}`, {
        body: [row.host || (zh ? '本机' : 'This computer'), row.title].filter(Boolean).join(' · '),
        tag: `xtools-attention-${row.id}`,
      });
      openNotifications.add(item);
      item.onclose = () => openNotifications.delete(item);
      item.onclick = () => {
        item.close();
        if (scope && rows.some((candidate) => candidate.id === row.id)) {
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
      active.interval(window, () => { if (visible || notify) void refresh(); }, 15_000);
      active.own(() => {
        scope = undefined;
        pending = undefined;
        groups = [];
        rows = [];
        error = false;
        previous = undefined;
        closeNotifications();
      });
      if (visible || notify) void refresh();
    },
    visible(open) {
      if (visible === open) return;
      visible = open;
      if (open) void refresh();
    },
    async notifications(enabled) {
      const current = scope;
      if (!current) return;
      notice = undefined;
      if (enabled) {
        try {
          const permission = window.Notification?.permission === 'granted' ? 'granted' : await window.Notification?.requestPermission();
          if (scope !== current) return;
          notify = permission === 'granted';
          if (!notify) notice = permission === 'denied' ? 'notificationsDenied' : 'notificationsUnavailable';
        } catch {
          if (scope !== current) return;
          notify = false;
          notice = 'notificationsUnavailable';
        }
      } else {
        notify = false;
        closeNotifications();
      }
      previous = undefined;
      try { window.localStorage.setItem(notificationKey, String(notify)); } catch {}
      if (notify) void refresh();
      onChange();
    },
    refresh,
    describe: () => ({ groups: visibleGroups(), loading: Boolean(pending), notify, notice }),
  };
}
