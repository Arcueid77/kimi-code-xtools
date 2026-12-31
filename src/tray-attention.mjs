import { remoteHostOrigin, remoteIdOrigin } from './remote-identity.mjs';

const time = value => Date.parse(value ?? '') || 0;
const title = value => typeof value === 'string' ? value : '';

// Desktop 1.9 projects a single status. Earlier clients count unread and
// pending independently. Use the native result whenever it is available.
function counts(session, unread, pending) {
  const id = session.id;
  if (session.status) {
    const approval = session.status === 'awaiting-approval';
    return { unread: session.status === 'unread',
      approvals: approval ? Math.max(1, session.approvals || 0) : 0,
      questions: session.status === 'awaiting-question' ? Math.max(1, session.questions || 0) :
        approval ? session.questions || 0 : 0 };
  }
  const known = pending?.pendingBySession?.[id];
  const approvals = known?.approvals ?? pending?.approvalsBySession?.[id]?.length ?? 0;
  const questions = known?.questions ?? pending?.questionsBySession?.[id]?.length ?? 0;
  return { unread: unread?.[id] === true,
    approvals: approvals || Number(!questions && session.pendingInteraction === 'approval'),
    questions: questions || Number(!approvals && session.pendingInteraction === 'question') };
}

export function trayCounts(sessions, unread, pending, groups, { language = 'en', standalone } = {}) {
  const entries = new Map();
  const hosts = new Map((groups ?? []).filter(g => g.hostId && g.status === 'ready' && !g.stale)
    .map(g => [g.hostId, g]));
  const blocked = new Set();
  for (const session of sessions) {
    if (!session?.id) continue;
    if (session.archived || session.parentSessionId || session.hidden || session.excluded) {
      blocked.add(session.id);
      continue;
    }
    const host = groups && remoteIdOrigin(session.id)?.host;
    // An omitted groups argument requests the exact native projection for cleanup.
    if (groups && (host || remoteHostOrigin(session.hostId)) &&
        (!hosts.has(host) || hosts.get(host).excluded?.has(session.id) || (session.hostId && session.hostId !== host))) {
      blocked.add(session.id);
      continue;
    }
    entries.set(session.id, { sessionId: session.id, title: title(session.title), ...counts(session, unread, pending),
      workspaceName: title(session.workspaceName), updatedAt: title(session.updatedAt), host: hosts.get(host)?.name,
      kind: session.status === 'running' ? 'running' : session.status === 'aborted' ? 'failed' : undefined });
  }

  for (const group of hosts.values()) {
    for (const row of group.rows ?? []) {
      if (row.stale || blocked.has(row.id) || group.excluded?.has(row.id) || remoteIdOrigin(row.id)?.host !== group.hostId) continue;
      const existing = entries.get(row.id);
      const entry = existing ?? { sessionId: row.id, title: title(row.title), host: group.name, workspaceName: '',
        updatedAt: '', unread: false, approvals: 0, questions: 0 };
      const at = time(entry.updatedAt);
      const newer = row.at > at;
      entry.workspaceName ||= title(row.project);
      if (existing && (row.at ?? 0) < at) continue;
      // A newer snapshot supersedes a pending/active state still in the store.
      // With equal timestamps keep the native counters and prefer live work
      // over a completion from a previous turn.
      if (newer) {
        if (row.kind !== 'approval') entry.approvals = 0;
        if (row.kind !== 'question') entry.questions = 0;
        entry.unread = false;
        entry.kind = undefined;
      }
      if (!existing || newer) {
        if (row.at > 0 && Number.isFinite(new Date(row.at).getTime())) entry.updatedAt = new Date(row.at).toISOString();
        if (row.title) entry.title = title(row.title);
      }
      if (row.kind === 'completed') {
        if (entry.kind && entry.kind !== 'idle' || entry.approvals || entry.questions) continue;
        entry.unread = true;
      } else if (row.kind !== 'idle' || !entry.kind) {
        entry.kind = row.kind;
        if (row.kind !== 'idle') entry.unread = false;
        if (row.kind === 'approval') entry.approvals = Math.max(entry.approvals, 1);
        if (row.kind === 'question') entry.questions = Math.max(entry.questions, 1);
      }
      entries.set(row.id, entry);
    }
  }

  const zh = language === 'zh';
  const labels = zh ? { running: '工作中', background: '后台运行', failed: '失败', stopped: '已停止' }
    : { running: 'Working', background: 'Background', failed: 'Failed', stopped: 'Stopped' };
  const data = { items: [], recentItems: [], unread: 0, approvals: 0, questions: 0 };
  for (const { sessionId, title: name, workspaceName, updatedAt, unread, approvals, questions, host, kind } of entries.values()) {
    const project = host && standalone && /^\.kimi-code-xtools-standalone$/i.test(workspaceName) ? standalone : workspaceName;
    const caption = host ? [host, name || (zh ? '未命名会话' : 'Untitled session')].join(' · ') : name;
    if (unread || approvals || questions) {
      data.items.push({ sessionId, title: host && project ? caption + ' · ' + project : caption, unread, approvals, questions });
      data.unread += Number(unread);
      data.approvals += approvals;
      data.questions += questions;
    } else {
      const status = host && labels[kind];
      data.recentItems.push({ sessionId, title: status ? status + ' · ' + caption : caption, workspaceName: project, updatedAt });
    }
  }
  data.recentItems.sort((a, b) => time(b.updatedAt) - time(a.updatedAt));
  data.recentItems.length = Math.min(data.recentItems.length, 5);
  return data;
}

// Read only the fields consumed by Desktop. In particular, never use the
// sessionsForView title fallback, which can contain the first draft message.
export function trayInput(store, views, workspaces) {
  const pinia = store('kimi.sessionViews');
  const catalog = store('kimi.sessions')?.sessions ?? [];
  const projected = views?.sessions?.value;
  const visible = views?.sessionsForView?.value ?? pinia?.sessionsForView;
  const byId = Array.isArray(visible) ? new Map(visible.map(row => [row.id, row])) : null;
  const projects = new Map(workspaces.map(row => [row.id, row]));
  const sessions = (Array.isArray(projected) ? projected : catalog).map(row => {
    const view = byId?.get(row.id);
    const project = projects.get(view?.workspaceId ?? row.workspaceId);
    return { id: row.id, title: row.title, archived: row.archived, parentSessionId: row.parentSessionId,
      hidden: row.hidden, excluded: Boolean(byId && !view), updatedAt: row.updatedAt,
      workspaceName: view?.workspaceName ?? project?.name ?? row.workspaceName, hostId: view?.hostId ?? project?.hostId ?? row.hostId,
      status: Array.isArray(projected) ? row.status : undefined, approvals: row.approvals,
      questions: row.questions, pendingInteraction: row.pendingInteraction };
  });
  return [sessions, pinia?.unreadBySession, { pendingBySession: views?.pendingBySession?.value ?? pinia?.pendingBySession,
    approvalsBySession: store('kimi.approvals')?.approvalsBySession, questionsBySession: store('kimi.approvals')?.questionsBySession }];
}

// Vue publishes the native menu after a store change. Coalesce the overlay
// after that flush, including when a hidden window has no animation frames.
export function syncTray(window, scope, { store, input, groups, options, onSelect, onPublish }) {
  const publish = data => window.kimiDesktop.setTrayAttention(data);
  let previous;
  let timer;
  const update = scope.guard(() => {
    timer = undefined;
    const args = input();
    const baseline = trayCounts(...args);
    const data = trayCounts(...args, groups(), options());
    const native = JSON.stringify(baseline);
    const merged = JSON.stringify(data);
    if (merged === native) {
      if (previous) publish(baseline);
      previous = undefined;
      onPublish?.(false);
    } else if (previous?.native !== native || previous?.merged !== merged) {
      publish(data);
      previous = { native, merged };
      onPublish?.([...data.items, ...data.recentItems].some(row => remoteIdOrigin(row.sessionId)));
    }
  });
  function request() {
    if (timer === undefined && !scope.signal.aborted) timer = window.setTimeout(update, 40);
  }
  for (const name of ['kimi.sessions', 'kimi.sessionViews', 'kimi.approvals', 'kimi.workspaces', 'kimi.hosts', 'kimi.auth']) {
    scope.subscribe(store(name), request);
  }
  scope.listen(window, 'focus', request);
  scope.listen(window.document, 'visibilitychange', request);
  scope.own(window.kimiDesktop.onTraySelectSession?.(scope.guard(id => {
    onSelect(id);
    request();
  })));
  scope.own(() => {
    if (timer !== undefined) window.clearTimeout(timer);
    if (previous) publish(trayCounts(...input()));
  });
  request();
  return request;
}
