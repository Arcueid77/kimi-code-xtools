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
      if (!session?.id || session.archived || session.hidden || session.parent_session_id) continue;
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
      if (!row.workspaceId || row.stale || !['approval', 'question', 'running', 'background'].includes(row.kind)) continue;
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
  const current = new Set(rows.map(hostKey));
  for (const [id, row] of known) if (observedHosts.has(row.hostId) && !current.has(id)) known.delete(id);
  const notifications = [];
  for (const row of rows) {
    const prior = known.get(hostKey(row));
    if (row.kind !== 'running' && row.kind !== 'background' && prior?.kind !== row.kind) notifications.push(row);
    known.set(hostKey(row), row);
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
      if (session.archived || session.hidden || session.parent_session_id || session.activity !== 'idle' || session.last_turn_outcome !== 'completed') continue;
      const before = running.get(session.id);
      const at = Date.parse(session.updated_at);
      if (before && at > Date.parse(before.updated_at)) completed.push({ id: session.id, hostId: group.hostId,
        host: group.name, title: session.title, kind: 'completed', at });
    }
  }
  return completed;
}

const hostKey = (row) => JSON.stringify([row.hostId ?? null, row.id]);
const freshFor = 45_000;

export function completedTurn(turn) {
  const at = Date.parse(turn?.ended_at);
  return typeof turn?.turn_id === 'string' && turn.outcome === 'completed' && turn.continuation !== 'turn' &&
    turn.kind !== 'system' && Number.isFinite(at) ? { turn: turn.turn_id, at } : null;
}

export function createAttention(window, { load, devices, identity, verify, lookup, hostOf, nativeCovers, watching, openSession, onChange, language }) {
  let scope;
  let enabled = false;
  let visible = false;
  let projectsVisible = false;
  let notify = false;
  let completion = false;
  let notice;
  let pending;
  let timer;
  let groups = [];
  let rows = [];
  let previous;
  let error = false;
  let account;
  const last = new Map();
  const completed = new Map();
  const trayRead = new WeakSet();
  const openNotifications = new Set();
  const queuedNotifications = new Set();
  try { notify = window.localStorage.getItem(notificationKey) === 'true' && window.Notification?.permission === 'granted'; } catch {}
  try { completion = window.localStorage.getItem(completionKey) === 'true' && window.Notification?.permission === 'granted'; } catch {}

  const background = new Set();
  const observing = () => Boolean(scope && (projectsVisible || (enabled && (visible || notify || completion || background.size))));

  function closeNotifications() {
    for (const item of openNotifications) item.close();
    for (const handle of queuedNotifications) window.clearTimeout?.(handle);
    openNotifications.clear();
    queuedNotifications.clear();
  }

  function rekey() {
    const key = identity ? JSON.stringify(identity()) : 'local';
    if (account === key) return key;
    account = key;
    pending?.abort();
    pending = undefined;
    groups = [];
    rows = [];
    previous = undefined;
    error = false;
    last.clear();
    completed.clear();
    closeNotifications();
    return key;
  }

  function remember(row, kind) {
    if (!row.turn && !row.at) return true;
    const key = JSON.stringify([account, hostKey(row), row.turn ?? row.at, kind]);
    // Check the original completion history as well so upgrading cannot re-send the same completion.
    const legacy = JSON.stringify([row.id, row.at]);
    try {
      const stored = JSON.parse(window.localStorage.getItem(deliveredKey) ?? '[]');
      const recent = Array.isArray(stored) ? stored : [];
      if (recent.includes(key) || (kind === 'completed' && recent.includes(legacy))) return false;
      window.localStorage.setItem(deliveredKey, JSON.stringify([...recent.slice(-399), key]));
    } catch {}
    return true;
  }

  function reachable(row) {
    return !row.stale && (!row.hostId || (devices ? devices().some((device) =>
      device.hostId === row.hostId && device.selected && device.status === 'online') : true));
  }

  function open(row) {
    if (!scope || !reachable(row)) return;
    if (row.kind === 'completed') completed.delete(hostKey(row));
    try { window.kimiDesktop?.showWindow?.(); window.focus?.(); } catch {}
    openSession(row.id);
    onChange();
  }

  function announce(row) {
    const key = account;
    const send = () => {
      if (!scope || !enabled || key !== rekey() || window.Notification?.permission !== 'granted' ||
          !reachable(row) || watching?.(row) || nativeCovers?.(row)) return;
      if (row.kind === 'completed' ? !completion : !notify || !rows.some((entry) => hostKey(entry) === hostKey(row) && entry.kind === row.kind)) return;
      try {
        const zh = language() === 'zh';
        const titles = zh ? { approval: '等待审批', question: '等待回复', failed: '运行失败', completed: '对话已完成' } :
          { approval: 'Approval needed', question: 'Answer needed', failed: 'Run failed', completed: 'Conversation completed' };
        const item = new window.Notification('XTools · ' + titles[row.kind], {
          body: [row.host || (zh ? '本机' : 'This computer'), row.title].filter(Boolean).join(' · '),
          tag: 'xtools-attention-' + row.id,
        });
        openNotifications.add(item);
        item.onclose = () => openNotifications.delete(item);
        item.onclick = () => { item.close(); if (key === rekey()) open(row); };
      } catch { notice = 'notificationsUnavailable'; }
    };
    if (!nativeCovers || !window.setTimeout) send();
    else {
      // Let the official frame consumer update its inbox and desktop notification first.
      const timer = window.setTimeout(() => { queuedNotifications.delete(timer); send(); }, 250);
      queuedNotifications.add(timer);
    }
  }

  function recordCompletion(row) {
    if (!enabled || watching?.(row) || !remember(row, 'completed')) return;
    const key = hostKey(row);
    if ((completed.get(key)?.at ?? 0) >= row.at) return;
    completed.set(key, { ...row, kind: 'completed', observedAt: Date.now() });
    if (completed.size > 80) completed.delete(completed.keys().next().value);
    if (completion) announce(row);
    onChange();
  }

  async function reconcile(data, signal, key) {
    if (!enabled) return;
    // The tray needs metadata only. A list refresh must not download
    // conversation history just because the Desktop window is hidden.
    if (!verify || (!visible && !completion && background.size === 1 && background.has('tray-badge'))) {
      for (const row of attentionCompletions(groups, data)) recordCompletion(row);
      return;
    }
    const candidates = [];
    for (const group of data) {
      if (group.status !== 'ready') continue;
      const prior = last.get(group.hostId);
      if (!prior) continue;
      const byId = new Map(prior.group.sessions.map((session) => [session.id, session]));
      const watermark = Math.max(0, ...prior.group.sessions.map((session) => Date.parse(session.updated_at) || 0));
      for (const session of group.sessions) {
        if (session.archived || session.hidden || session.parent_session_id ||
            !['idle', 'background'].includes(session.activity) || session.last_turn_outcome !== 'completed') continue;
        const lowerBound = byId.has(session.id) ? Date.parse(byId.get(session.id).updated_at) : watermark;
        if (!(lowerBound > 0) || Date.parse(session.updated_at) <= lowerBound) continue;
        candidates.push({ group, session, lowerBound });
      }
    }
    await Promise.allSettled(candidates.slice(0, 8).map(async ({ group, session, lowerBound }) => {
      const data = await verify(session.id, AbortSignal.any([signal, AbortSignal.timeout(5000)]));
      if (signal.aborted || key !== rekey() || !enabled) return;
      for (const item of (data?.turns ?? []).slice(-10)) {
        const match = completedTurn(item);
        if (!match || match.at <= lowerBound) continue;
        recordCompletion({ ...match, kind: 'completed', id: session.id, title: session.title,
          hostId: group.hostId, host: group.name, project: group.projects.get(session.workspace_id)?.name });
      }
    }));
  }

  function refresh() {
    const key = rekey();
    if (!scope || pending || key === 'null') return pending?.result;
    const active = scope;
    const request = new AbortController();
    pending = request;
    const signal = AbortSignal.any([active.signal, request.signal]);
    request.result = Promise.resolve().then(() => load(signal)).then(async (data) => {
      if (signal.aborted || key !== rekey()) return;
      const reconciling = reconcile(data, signal, key);
      groups = data;
      rows = attentionRows(groups);
      error = false;
      const at = Date.now();
      for (const group of groups) {
        if (group.status === 'ready') last.set(group.hostId, { group, rows: rows.filter((row) => row.hostId === group.hostId), at });
      }
      if (enabled && notify) {
        const ready = new Set(groups.filter((group) => group.status === 'ready' && !group.partial).map((group) => group.hostId));
        const next = attentionTransitions(previous ?? new Map(), rows, ready);
        if (previous) for (const row of next.notifications) announce(row);
        previous = new Map([...next.known].filter(([, row]) => groups.some((group) => group.hostId === row.hostId)));
      }
      onChange();
      await reconciling;
    }).catch(() => {
      if (signal.aborted || key !== rekey()) return;
      groups = [];
      rows = [];
      error = true;
    }).finally(() => {
      if (pending !== request) return;
      pending = undefined;
      onChange();
    });
    return request.result;
  }

  function demand() {
    if (observing() && timer === undefined) {
      timer = window.setInterval(refresh, 15_000);
      void refresh();
    } else if (!observing()) {
      if (timer !== undefined) window.clearInterval(timer);
      timer = undefined;
      pending?.abort();
      pending = undefined;
    }
  }

  async function toggleNotification(on, completed) {
    const current = scope;
    const key = rekey();
    if (!current || !enabled) return;
    notice = undefined;
    let granted = false;
    if (on) {
      try {
        const permission = window.Notification?.permission === 'granted' ? 'granted' : await window.Notification?.requestPermission();
        if (scope !== current || !enabled || key !== rekey()) return;
        granted = permission === 'granted';
        if (!granted) notice = permission === 'denied' ? 'notificationsDenied' : 'notificationsUnavailable';
      } catch { if (scope !== current || !enabled) return; notice = 'notificationsUnavailable'; }
    }
    if (completed) completion = granted;
    else { notify = granted; previous = undefined; }
    if (!notify && !completion) closeNotifications();
    try { window.localStorage.setItem(completed ? completionKey : notificationKey, String(granted)); } catch {}
    demand();
    onChange();
  }

  function visibleGroups(tray = false) {
    rekey();
    const local = groups.find((group) => group.hostId === null) ?? { hostId: null, status: error ? 'failed' : 'loading' };
    const current = devices ? [local, ...devices().filter((device) => device.selected).map(({ hostId, name, status }) => {
      if (status !== 'online') return { hostId, name, status };
      const group = groups.find((entry) => entry.hostId === hostId);
      return { hostId, name, status: error ? 'failed' : ['ready', 'failed'].includes(group?.status) ? group.status : 'loading', partial: group?.partial };
    })] : groups;
    return current.map(({ hostId, name, status, partial }) => {
      const known = last.get(hostId);
      const stale = status !== 'ready' || (known && Date.now() - known.at >= freshFor);
      if (tray && hostId && (!known || stale)) return { hostId, name, status, stale: true, rows: [] };
      const live = (stale ? known?.rows ?? [] : rows.filter((row) => row.hostId === hostId)).map((row) =>
        ({ ...row, stale: Boolean(stale), observedAt: known?.at }));
      const recent = enabled ? [...completed.values()].filter((row) => row.hostId === hostId &&
        (!tray || !trayRead.has(row)) && Date.now() - row.observedAt < day)
        .map((row) => ({ ...row, stale: Boolean(stale) })) : [];
      if (tray && hostId) {
        const seen = new Set(live.map(row => row.id));
        const { projects, sessions } = known.group;
        const excluded = new Set();
        for (const session of sessions) {
          if (!session.id) continue;
          if (session.archived || session.hidden || session.parent_session_id) {
            excluded.add(session.id);
            continue;
          }
          if (seen.has(session.id)) continue;
          const project = projects.get(session.workspace_id)?.name ||
            session.workspace_root?.split(/[\\/]/).filter(Boolean).at(-1);
          live.push({ id: session.id, title: session.title, project, at: Date.parse(session.updated_at) || 0,
            kind: ['interrupted', 'cancelled'].includes(session.last_turn_outcome) ? 'stopped' : 'idle' });
        }
        return { hostId, name, status, excluded, rows: [...live, ...recent] };
      }
      return { hostId, name, status, partial: Boolean(partial), rows: [...live, ...recent].sort((a, b) =>
        (a.stale ? 4 : order[a.kind] ?? 1.5) - (b.stale ? 4 : order[b.kind] ?? 1.5) || b.at - a.at) };
    });
  }

  return {
    start(active, initialEnabled = true) {
      scope = active;
      enabled = initialEnabled;
      active.own(() => {
        scope = undefined;
        demand();
        groups = [];
        rows = [];
        last.clear();
        completed.clear();
        previous = undefined;
        error = false;
        closeNotifications();
      });
      demand();
    },
    enable(on) {
      enabled = on;
      if (!on) { previous = undefined; completed.clear(); closeNotifications(); }
      demand();
    },
    visible(open) { visible = open; demand(); },
    projectsVisible(open) { projectsVisible = open; demand(); },
    subscribe(name) {
      background.add(name);
      demand();
      return () => { background.delete(name); demand(); };
    },
    identityChanged() { rekey(); if (observing()) void refresh(); },
    trayGroups(current) {
      rekey();
      if (current) {
        for (const row of completed.values()) if (row.hostId && row.id === current) trayRead.add(row);
      }
      return visibleGroups(true).filter(group => group.hostId);
    },
    observe(message) {
      if (!scope || !enabled || typeof message !== 'string' || !message.includes('"turn.ended"')) return;
      let frame;
      try { frame = JSON.parse(message); } catch { return; }
      const event = frame?.payload?.type ? frame.payload : frame;
      const id = event?.session_id ?? frame?.session_id;
      if (event?.type !== 'turn.ended' || (event.agent_id ?? frame.agent_id) !== 'main' || !id || rekey() === 'null') return;
      const match = completedTurn(event.turn);
      if (!match) return;
      const hostId = hostOf?.(id) ?? null;
      const info = lookup?.(id);
      recordCompletion({ ...match, id, hostId, title: info?.title, project: info?.project, host: info?.host, kind: 'completed' });
    },
    open,
    notifications: (on) => toggleNotification(on, false),
    completionNotifications: (on) => toggleNotification(on, true),
    refresh,
    describe: () => ({ groups: visibleGroups(), loading: Boolean(pending), notify, completion, notice }),
  };
}

export { trayCounts } from './tray-attention.mjs';

export function liveOutboundRows(groups, since) {
  return groups.flatMap(group => group.status === 'ready' ? (group.rows ?? []).flatMap(row => {
    if (row.stale || !row.id || !(row.at >= since) || !['approval', 'failed', 'completed'].includes(row.kind)) return [];
    return [{ status: row.kind, device: group.hostId || 'local', session: row.id, event: row.turn ?? String(row.at) }];
  }) : []).slice(0, 25);
}
