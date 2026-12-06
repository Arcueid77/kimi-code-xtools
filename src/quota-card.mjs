const periods = ['limit5h', 'limit7d', 'monthTotal'];
const copy = {
  zh: { title: '当前账号额度', limit5h: '5 小时', limit7d: '每周', monthTotal: '每月', remaining: '剩余', reset: '恢复时间', unavailable: '暂无可用额度数据。' },
  en: { title: 'Current account quota', limit5h: '5 hours', limit7d: 'Weekly', monthTotal: 'Monthly', remaining: 'Remaining', reset: 'Resets', unavailable: 'Quota data is unavailable.' },
};

export function quotaWindows(value) {
  return periods.flatMap((key) => {
    const entry = value?.kind === 'ok' ? value.quota?.usages?.[key] : undefined;
    if (!entry || !Number.isFinite(entry.usedRatio) || entry.usedRatio < 0) return [];
    const resetAt = Date.parse(entry.resetAt);
    return [{ key, remaining: Math.max(0, 1 - entry.usedRatio), resetAt: Number.isFinite(resetAt) ? resetAt : undefined }];
  });
}

export function createQuotaCard(window, read, language) {
  const document = window.document;
  const root = document.createElement('div');
  root.className = 'xtools-quota-card';
  const title = document.createElement('h3');
  const group = document.createElement('dl');
  group.className = 'xtools-workspace-metrics xtools-request-totals';
  const note = document.createElement('p');
  note.className = 'xtools-workspace-note';
  root.append(title, group, note);
  let visible = false;
  let timer;
  let data;
  let loading;
  let rendered;

  function render() {
    const locale = language();
    const key = JSON.stringify([locale, data]);
    if (rendered === key) return;
    rendered = key;
    const strings = copy[locale] ?? copy.en;
    title.textContent = strings.title;
    note.textContent = data?.length || !data ? '' : strings.unavailable;
    const percent = new Intl.NumberFormat(locale, { style: 'percent', maximumFractionDigits: 1 });
    group.replaceChildren(...(data ?? []).map((entry) => {
      const card = document.createElement('div');
      const label = document.createElement('dt');
      const value = document.createElement('dd');
      label.textContent = `${strings[entry.key]} · ${strings.remaining}`;
      value.textContent = percent.format(entry.remaining);
      card.append(label, value);
      if (entry.resetAt) {
        const reset = document.createElement('small');
        reset.className = 'xtools-workspace-note';
        reset.textContent = `${strings.reset} ${new Date(entry.resetAt).toLocaleString(locale)}`;
        card.append(reset);
      }
      return card;
    }));
  }

  function refresh() {
    if (loading) return;
    const request = new AbortController();
    loading = request;
    void Promise.resolve().then(() => read(request.signal)).then((value) => {
      if (!request.signal.aborted) data = quotaWindows(value);
    }).catch(() => { if (!request.signal.aborted) data = []; }).finally(() => {
      if (loading === request) loading = undefined;
      render();
    });
  }

  return { root, render, visible(open) {
    if (open === visible) return;
    visible = open;
    if (visible) { render(); refresh(); timer = window.setInterval(refresh, 60_000); }
    else { window.clearInterval(timer); loading?.abort(); loading = undefined; }
  } };
}
