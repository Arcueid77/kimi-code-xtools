import { quotaWindows } from './quota-card.mjs';
import { nativeInstances } from './native-ui.mjs';
import { matchesHandoffDraft } from './cli-import-session.mjs';
import { remoteHostOrigin, remoteIdOrigin } from './remote-identity.mjs';
import { sessionIdAtPath } from './remote-session-url.mjs';

const prefix = 'kimi-code-xtools.quota-continue.v1';
const words = {
  zh: { title: '额度恢复后继续', idle: '仅此会话，最多发送一次“继续”，会消耗额度。', checking: '正在核对额度和队列…',
    waiting: '等待官方额度窗口恢复', reminder: '仅提醒。请核对额度和会话状态。', watching: '仅提醒，等待额度恢复',
    occupied: '已有会话预约', consumed: '本周期已尝试继续，不会重试。', draft: '请核对队列后手动发送草稿。',
    unsafe: '无法安全继续，请检查当前会话和草稿。', submitted: '已点击发送，不会重试。', manual: '一键继续', text: '继续' },
  en: { title: 'Continue after a quota reset', idle: 'This chat only. Sending “Continue” once uses quota.', checking: 'Checking quota and queues…',
    waiting: 'Waiting for a confirmed quota reset', reminder: 'Reminder only. Check quota and chat status.', watching: 'Reminder only. Waiting for a reset.',
    occupied: 'Another chat is reserved.', consumed: 'Already attempted this cycle. No retry.', draft: 'Check the queue before sending this draft.',
    unsafe: 'Check the current chat and draft before continuing.', submitted: 'Send clicked. No retry.', manual: 'Continue now', text: 'Continue' },
};

// An absent Pinia store, an unknown KAP shape or an in-flight prompt cannot prove idleness.
export function localQueue(id, prompts, approvals) {
  const maps = ['queueBySession', 'queuedBySession', 'optimisticMessagesBySession'];
  if (![...maps, 'inFlightBySession', 'pendingCompactionBySession', 'heldFirstPromptBySession'].every(k => prompts?.[k]) ||
      !approvals?.approvalsBySession || !approvals.questionsBySession) return 'unknown';
  const lists = [...maps.map(k => prompts[k][id]), approvals.approvalsBySession[id], approvals.questionsBySession[id]];
  if (lists.some(value => value != null && !Array.isArray(value))) return 'unknown';
  return lists.some(value => value?.length) || prompts.inFlightBySession[id] || prompts.pendingCompactionBySession[id] !== undefined ||
    prompts.heldFirstPromptBySession[id] != null ? 'busy' : 'empty';
}

function evidence({ id, host }, { session, turn, auth, prompts } = {}) {
  if (session?.id !== id || (session.host_id ?? undefined) !== host || session.archived !== false ||
      session.activity !== 'idle' || session.pending_interaction !== 'none' || session.last_turn_outcome !== 'failed' ||
      turn?.status !== 'ended' || turn.outcome !== 'failed' || typeof turn.turn_id !== 'string' || !turn.turn_id) return;
  if (prompts?.active || prompts?.queued?.length) return;
  const empty = prompts?.active === null && Array.isArray(prompts.queued) && prompts.queued.length === 0;
  const limited = turn.error?.code === 'provider.rate_limit' || turn.error?.status_code === 429;
  // A remote device's own unsent composer queue and account cannot be attested by this renderer.
  const auto = !host && limited && empty && auth?.models_ready === true &&
    auth.providers_count === 1 && auth.managed_provider?.status === 'authenticated';
  return { turn: turn.turn_id, empty, auto };
}

function windows(value) {
  const rows = quotaWindows(value);
  // Desktop 1.8 shows monthCode as the code share of monthTotal, not a separate cap.
  const usages = value?.quota?.usages ?? {};
  if (Object.keys(usages).some(key => !(key === 'monthCode' && usages.monthTotal) &&
      !rows.some(row => row.key === key))) return [];
  const valid = rows.length && rows.every(row => Number.isFinite(row.resetAt) && row.resetAt > 0);
  return valid ? rows : [];
}

export function quotaRecovery(before, after) {
  const limited = before.filter(row => row.remaining === 0);
  if (!limited.length || after.length !== before.length) return;
  const cycles = [];
  for (const entry of before) {
    const next = after.find(item => item.key === entry.key);
    if (!next || next.resetAt < entry.resetAt) return;
    if (!entry.remaining) {
      if (next.remaining && next.resetAt === entry.resetAt) return;
      cycles.push({ key: entry.key, previous: entry.resetAt, current: next.resetAt });
    }
  }
  return after.every(row => row.remaining > 0) ? cycles : false;
}

// Hold one origin-wide lock for the entire reservation, including the final synchronous claim.
function acquire(locks) {
  if (!locks?.request) return;
  return new Promise(resolve => {
    locks.request(prefix, { ifAvailable: true }, lock => {
      if (!lock) return resolve(false);
      return new Promise(release => resolve(release));
    }).catch(() => resolve(undefined));
  });
}

function claim(storage, cycles) {
  try {
    // Only window types and reset timestamps are persisted. Never persist a prompt, account or session ID.
    const raw = storage.getItem(prefix);
    const record = raw === null ? {} : JSON.parse(raw);
    if (!record || typeof record !== 'object' || Array.isArray(record)) return;
    for (const { key, previous, current } of cycles) {
      if (Object.hasOwn(record, key)) {
        if (!Number.isFinite(record[key])) return;
        if (record[key] > previous || record[key] >= current) return false;
      }
      record[key] = current;
    }
    const value = JSON.stringify(record);
    storage.setItem(prefix, value);
    return storage.getItem(prefix) === value ? true : undefined;
  } catch { return; }
}

export function createQuotaReservation({ locks, storage, context, inspect, read, submit, notify, changed }) {
  let job, message = 'idle', owner;
  function finish(status = 'idle') {
    const old = job;
    job = undefined;
    old?.abort.abort();
    old?.release?.();
    if (status === 'idle') owner = undefined;
    message = status;
    changed();
  }
  function remind() {
    finish('reminder');
    notify();
  }
  function current(task) {
    if (job !== task) return;
    const value = context();
    if (!value || value.key !== owner || value.blocked || value.queue === 'busy') { finish(); return; }
    return value;
  }
  function ready(task, value) {
    return value.connected && value.generation === task.generation && value.queue === 'empty' && value.focused;
  }
  async function send(task, click) {
    const result = await submit(task.id, click, () => {
      const value = current(task);
      return Boolean(value && ready(task, value));
    });
    if (job === task) finish(result);
  }
  async function start(manual = false) {
    const value = context();
    if (!value || job || value.blocked || value.queue === 'busy' ||
        (manual && (message !== 'reminder' || value.key !== owner))) return;
    owner = value.key;
    const task = { ...value, abort: new AbortController() };
    job = task;
    message = 'checking';
    changed();
    try {
      const release = await acquire(locks);
      if (job !== task) { if (release) release(); return; }
      if (release === false) return finish('occupied');
      if (!release && !manual) return remind();
      task.release = release;
      if (!current(task)) return;
      const signal = task.abort.signal;
      if (manual) {
        const state = await inspect(task.id, signal).catch(() => undefined);
        const now = current(task);
        if (!now) return;
        const checked = evidence(task, state);
        if (state && !checked) return finish('unsafe');
        return await send(task, Boolean(release && checked?.empty && ready(task, now)));
      }
      const [quota, state] = await Promise.all([read(signal, task.host), inspect(task.id, signal)]);
      const now = current(task);
      if (!now) return;
      const checked = evidence(task, state);
      if (!checked) return remind();
      task.before = windows(quota);
      if (!task.before.some(row => row.remaining === 0)) return remind();
      task.turn = checked.turn;
      task.auto = Boolean(release && storage && checked.auto && value.queue === 'empty' &&
        value.connected && now.connected && now.generation === task.generation && now.queue === 'empty');
      message = task.auto ? 'waiting' : 'watching';
      changed();
    } catch { if (job === task) manual ? finish('unsafe') : remind(); }
  }
  async function poll() {
    const task = job;
    if (!task || !['waiting', 'watching'].includes(message) || task.polling || !current(task)) return;
    task.polling = true;
    try {
      const signal = task.abort.signal;
      const after = windows(await read(signal, task.host));
      const value = current(task);
      if (!value) return;
      const cycles = quotaRecovery(task.before, after);
      if (cycles === false) return;
      if (!cycles || !task.auto || !ready(task, value)) return remind();
      const checked = evidence(task, await inspect(task.id, signal));
      const now = current(task);
      if (!now) return;
      if (!checked || checked.turn !== task.turn) return finish('unsafe');
      if (!checked.auto || !ready(task, now)) return remind();
      const claimed = claim(storage, cycles);
      if (claimed === false) return finish('consumed');
      if (!claimed) return remind();
      // Once claimed, even a rejected or interrupted submission must never be retried.
      message = 'checking';
      try { await send(task, true); } catch { if (job === task) finish('unsafe'); }
    } catch { if (job === task) remind(); }
    finally { task.polling = false; }
  }
  function sync() {
    if (!owner) return;
    const value = context();
    if (owner && value?.key !== owner) return finish();
    if (!job) return;
    if (!current(job)) return;
    if (message !== 'checking' && (!value.connected || value.generation !== job.generation)) remind();
  }
  return { start, poll, sync, cancel: () => finish(), get active() { return Boolean(job); }, get status() { return message; } };
}

function composer(app, id) {
  for (const pane of nativeInstances(app, 'ConversationPane')) {
    if (pane.props?.sessionId !== id || !pane.exposed?.isComposerEmpty || !pane.exposed.loadComposerForEdit) continue;
    const root = pane.subTree.el;
    const editor = root?.querySelector?.('.composer .ProseMirror[contenteditable="true"]');
    if (editor) return { pane, root, editor };
  }
}

export function installQuotaContinue(window, app, { scope, store, identity, remote, language, workspaceOpen }) {
  const doc = window.document;
  const t = () => words[language()] ?? words.en;
  let storage, locks, writing = false;
  try { storage = window.localStorage; locks = window.navigator.locks; } catch {}
  const box = doc.createElement('div');
  box.className = 'xtools-quota-continue';
  const label = doc.createElement('label');
  label.className = 'xtools-attention-reminder';
  const check = doc.createElement('input');
  check.type = 'checkbox';
  const title = doc.createElement('span');
  const note = doc.createElement('span');
  note.setAttribute('role', 'status');
  const button = doc.createElement('button');
  button.type = 'button';
  label.append(check, title);
  box.append(label, note, button);

  function context() {
    const sessions = store('kimi.sessions');
    const id = sessions?.activeSessionId;
    if (!id || id !== sessionIdAtPath(window.location.pathname) || workspaceOpen()) return;
    const row = sessions.sessions?.find(item => item.id === id);
    const host = remoteIdOrigin(id)?.host;
    if (!row || row.lastTurnReason !== 'failed' || row.archived || row.busy || row.mainTurnActive ||
        row.pendingInteraction !== 'none' || (row.hostId && row.hostId !== host) || (!host && /^xrc[_.]/.test(id))) return;
    const subject = identity();
    const connection = store('kimi.connection');
    const generation = connection?.connectionGeneration;
    const connected = Boolean(subject?.account && subject.account !== 'local' && !store('kimi.auth')?.switchingWorkspaceKey &&
      connection?.connected === true && Number.isSafeInteger(generation) &&
      (!host || (remoteHostOrigin(host)?.account === subject.account &&
        remote.describe().devices.some(d => d.hostId === host && d.selected && d.status === 'online'))));
    const target = composer(app, id);
    const blocked = !target || (!writing && !target.pane.exposed.isComposerEmpty());
    return { id, host, key: JSON.stringify([subject?.account, subject?.space, id, row.updatedAt]), generation, connected,
      queue: localQueue(id, store('kimi.prompt'), store('kimi.approvals')), target, blocked,
      focused: !doc.hidden && doc.hasFocus() && Boolean(target?.editor.getClientRects().length) };
  }

  async function submit(id, click, valid) {
    const target = composer(app, id);
    const text = t().text;
    if (!target?.pane.exposed.isComposerEmpty() || !target.editor.getClientRects().length || (click && !valid())) return 'unsafe';
    writing = true;
    try {
      if (!target.pane.exposed.loadComposerForEdit(text, [])) return 'unsafe';
      await Promise.resolve();
      const next = composer(app, id);
      if (scope.signal.aborted || next?.editor !== target.editor || next.pane !== target.pane ||
          !matchesHandoffDraft(window, id, next, text)) return 'unsafe';
      const send = next.editor.closest('.composer')?.querySelector('button.send:not(:disabled)');
      if (!click || !send?.getClientRects().length || !valid()) return 'draft';
      send.click();
      return 'submitted';
    } finally { writing = false; }
  }

  function notify() {
    try {
      if (window.Notification?.permission === 'granted') new window.Notification(t().title, { body: t().reminder, tag: prefix });
    } catch { /* The in-page reminder stays available. */ }
  }
  const reservation = createQuotaReservation({ storage, locks, context, notify, submit,
    inspect: remote.readContinuation, read: remote.readQuota, changed: paint });
  scope.listen(check, 'click', event => {
    // A synthetic .click() can still generate a trusted change event in Chromium.
    if (!event.isTrusted) { event.preventDefault(); return; }
    if (!check.checked) return reservation.cancel();
    if (window.Notification?.permission === 'default') void window.Notification.requestPermission().catch(() => {});
    void reservation.start();
  });
  scope.listen(button, 'click', event => { if (event.isTrusted) void reservation.start(true); });
  scope.listen(app, 'beforeinput', event => {
    if (reservation.active && event.target.closest?.('.composer')) reservation.cancel();
  }, true);
  scope.listen(app, 'click', event => {
    if (event.isTrusted && reservation.active && event.target.closest?.('.composer button.send')) reservation.cancel();
  }, true);
  scope.listen(window, 'popstate', reservation.cancel);
  const sessions = store('kimi.sessions');
  let selected = sessions?.activeSessionId;
  if (sessions?.$subscribe) scope.own(sessions.$subscribe(() => {
    if (selected === sessions.activeSessionId) return;
    selected = sessions.activeSessionId;
    reservation.cancel();
  }, { detached: true, flush: 'sync' }));
  scope.interval(window, reservation.poll, 60_000);
  scope.own(() => { reservation.cancel(); box.remove(); });
  function paint() {
    if (scope.signal.aborted) return;
    reservation.sync();
    const value = context();
    const parent = value?.target?.editor.closest('.composer');
    if (!parent) return box.remove();
    if (parent.previousElementSibling !== box) parent.before(box);
    const copy = t();
    check.checked = reservation.active;
    check.disabled = !reservation.active && (value.blocked || value.queue === 'busy');
    button.hidden = reservation.status !== 'reminder';
    button.disabled = check.disabled;
    for (const [node, text] of [[title, copy.title], [note, copy[reservation.status]], [button, copy.manual]]) {
      if (node.textContent !== text) node.textContent = text;
    }
  }
  return paint;
}
