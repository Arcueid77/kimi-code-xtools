const periods = ['limit5h', 'limit7d', 'monthTotal'];
const preference = 'kimi-code-xtools.quota-reminders.v1';
const delivered = 'kimi-code-xtools.quota-delivered.v1';
const refreshEvery = 60_000;
const staleAfter = 2 * refreshEvery;
const threshold = 0.10;
const copy = {
  zh: { title: '当前账号额度', limit5h: '5 小时', limit7d: '每周', monthTotal: '每月', remaining: '剩余', reset: '恢复时间',
    unavailable: '暂无可用额度数据。', waiting: '正在读取当前账号额度…', fetched: '获取时间', stale: '已过期', reminder: '额度剩余 10% 时提醒',
    low: '额度即将用完', denied: '桌面提醒不可用。', interval: '开启后，在此窗口使用 Kimi 时每分钟检查一次。' },
  en: { title: 'Current account quota', limit5h: '5 hours', limit7d: 'Weekly', monthTotal: 'Monthly', remaining: 'Remaining', reset: 'Resets',
    unavailable: 'Quota data is unavailable.', waiting: 'Reading account quota…', fetched: 'Fetched', stale: 'Stale', reminder: 'Remind at 10% remaining',
    low: 'Quota is low', denied: 'Desktop notifications are unavailable.', interval: 'When enabled, checks every minute while this window is open.' },
};

export function quotaWindows(value) {
  return periods.flatMap((key) => {
    const entry = value?.kind === 'ok' ? value.quota?.usages?.[key] : undefined;
    if (!entry || !Number.isFinite(entry.usedRatio) || entry.usedRatio < 0) return [];
    const resetAt = Date.parse(entry.resetAt);
    return [{ key, remaining: Math.max(0, 1 - entry.usedRatio), resetAt: Number.isFinite(resetAt) ? resetAt : undefined }];
  });
}

export function createQuotaTracker({ window, read, identity, changed, onSnapshot = () => {}, clock = Date.now }) {
  let visible = false;
  let openTime;
  let timer;
  let owner;
  let loading;
  let snapshot;

  function disposeRequest() {
    loading?.abort();
    loading = undefined;
  }

  function scope() {
    const subject = identity();
    const key = subject ? JSON.stringify([subject.account, subject.space ?? null]) : undefined;
    if (key !== owner) {
      owner = key;
      snapshot = undefined;
      disposeRequest();
      changed();
    }
    return key;
  }

  function refresh() {
    const key = scope();
    if (!visible || !key || loading) return loading?.result;
    const controller = new AbortController();
    const valid = () => visible && loading === controller && !controller.signal.aborted && key === scope();
    loading = controller;
    controller.result = Promise.resolve().then(() => read(controller.signal)).then((value) => {
      if (!valid()) return;
      const entries = quotaWindows(value);
      snapshot = entries.length ? { state: 'fresh', entries, fetchedAt: clock() } : { state: 'unavailable' };
      if (snapshot.state === 'fresh') onSnapshot(snapshot, key);
    }).catch(() => {
      if (valid()) snapshot = snapshot?.entries?.length ? { ...snapshot, state: 'stale' } : { state: 'unavailable' };
    }).finally(() => {
      if (loading !== controller) return;
      loading = undefined;
      changed();
    });
    return controller.result;
  }

  return {
    refresh,
    visible(open) {
      if (open === visible) return;
      visible = open;
      if (open) {
        openTime = clock();
        void refresh();
        timer = window.setInterval(refresh, refreshEvery);
      } else {
        window.clearInterval(timer);
        disposeRequest();
        snapshot = undefined;
        owner = undefined;
      }
    },
    describe() {
      const previous = owner;
      const key = scope();
      if (visible && key && previous !== key) void refresh();
      if (snapshot?.state === 'fresh' && clock() - snapshot.fetchedAt >= staleAfter) return { ...snapshot, state: 'stale' };
      return snapshot ?? { state: key && (loading || clock() - openTime < staleAfter) ? 'loading' : 'unavailable' };
    },
  };
}

export function createQuotaCard(window, { read, identity, language, nativeUi, capture = () => {} }) {
  const document = window.document;
  const root = document.createElement('div');
  root.className = 'xtools-quota-card';
  const title = document.createElement('h3');
  const group = document.createElement('dl');
  group.className = 'xtools-workspace-metrics xtools-request-totals';
  const note = document.createElement('p');
  note.className = 'xtools-workspace-note';
  const toggle = document.createElement('button');
  toggle.type = 'button';
  toggle.className = 'xtools-switch';
  toggle.setAttribute('role', 'switch');
  const reminder = document.createElement('label');
  reminder.className = 'xtools-attention-reminder';
  const label = document.createElement('span');
  reminder.append(label, toggle);
  const header = document.createElement('div');
  header.className = 'xtools-page-heading';
  header.append(title, reminder);
  root.append(header, group, note);
  root.hidden = true;
  let toggleView;
  let rendered;
  let enabled = false;
  let permissionError = false;
  let active = false;
  let viewOpen = false;
  let viewEpoch = 0;
  try { enabled = window.localStorage.getItem(preference) === 'true' && window.Notification?.permission === 'granted'; } catch {}

  const tracker = createQuotaTracker({ window, read, identity, changed: render, onSnapshot(snapshot, key) {
    capture(snapshot, key);
    if (!enabled || window.Notification?.permission !== 'granted') return;
    const locale = language();
    const words = copy[locale] ?? copy.en;
    const percent = new Intl.NumberFormat(locale, { style: 'percent', maximumFractionDigits: 1 });
    try {
      const saved = JSON.parse(window.localStorage.getItem(delivered) ?? '[]');
      const seen = new Set(Array.isArray(saved) ? saved.slice(-99) : []);
      for (const entry of snapshot.entries) {
        if (entry.remaining > threshold || !(entry.resetAt > snapshot.fetchedAt)) continue;
        const id = JSON.stringify([key, entry.key, entry.resetAt, threshold]);
        if (seen.has(id)) continue;
        seen.add(id);
        window.localStorage.setItem(delivered, JSON.stringify([...seen]));
        new window.Notification(words.low, { body: words[entry.key] + ' · ' + percent.format(entry.remaining), tag: 'xtools-quota-' + entry.key });
      }
    } catch {}
  } });

  function syncPolling() {
    tracker.visible(active && (viewOpen || (enabled && window.Notification?.permission === 'granted')));
  }

  toggle.onclick = async () => {
    const epoch = viewEpoch;
    permissionError = false;
    try {
      const allowed = !enabled && (window.Notification?.permission === 'granted' ||
        await window.Notification?.requestPermission() === 'granted');
      if (!viewOpen || viewEpoch !== epoch) return;
      permissionError = !enabled && !allowed;
      enabled = allowed;
      window.localStorage.setItem(preference, String(enabled));
    } catch { permissionError = true; }
    if (viewOpen && viewEpoch === epoch) { syncPolling(); render(); }
  };

  function render() {
    if (!active) return;
    if (enabled && window.Notification?.permission !== 'granted') {
      enabled = false;
      permissionError = true;
      syncPolling();
    }
    if (!viewOpen && !enabled) return;
    // Keep account scoping and request cancellation active between overview visits.
    const data = tracker.describe();
    if (!viewOpen) return;
    const locale = language();
    const key = JSON.stringify([locale, data, enabled, permissionError]);
    if (rendered === key) return;
    rendered = key;
    const strings = copy[locale] ?? copy.en;
    title.textContent = strings.title;
    note.textContent = [
      data.entries ? strings.fetched + ' · ' + new Date(data.fetchedAt).toLocaleString(locale) :
        data.state === 'loading' ? strings.waiting : strings.unavailable,
      data.state === 'stale' ? strings.stale : '',
      strings.interval,
      permissionError ? strings.denied : '',
    ].filter(Boolean).join(' · ');
    label.textContent = strings.reminder;
    toggle.setAttribute('aria-label', strings.reminder);
    toggle.setAttribute('aria-checked', String(enabled));
    if (!toggleView) toggleView = nativeUi?.replace(toggle, 'Switch', api => api.vnode(api.Switch, {
      label: label.textContent, modelValue: enabled, 'onUpdate:modelValue': toggle.onclick,
    }));
    else toggleView.update();
    const percent = new Intl.NumberFormat(locale, { style: 'percent', maximumFractionDigits: 1 });
    group.replaceChildren(...(data.entries ?? []).map((entry) => {
      const card = document.createElement('div');
      const label = document.createElement('dt');
      const value = document.createElement('dd');
      label.textContent = strings[entry.key] + ' · ' + strings.remaining;
      value.textContent = percent.format(entry.remaining);
      card.append(label, value);
      if (entry.resetAt) {
        const reset = document.createElement('small');
        reset.className = 'xtools-workspace-note';
        reset.textContent = strings.reset + ' ' + new Date(entry.resetAt).toLocaleString(locale);
        card.append(reset);
      }
      return card;
    }));
  }

  function visible(open) {
    if (viewOpen !== open) viewEpoch += 1;
    viewOpen = open;
    syncPolling();
    root.hidden = !active || !open;
    if (open) render();
    else if (rendered !== undefined) { rendered = undefined; group.replaceChildren(); note.textContent = ''; }
  }
  return { root, render, visible, start(scope) {
    active = true;
    scope.own(() => {
      active = false;
      visible(false);
      toggleView?.dispose();
      toggleView = undefined;
    });
    syncPolling();
  } };
}
