import { inputTokens, measurement, usageFields } from './request-metrics.mjs';

const minute = 60_000;
const day = 24 * 60 * minute;
const periods = { limit5h: 5 * 60 * minute, limit7d: 7 * day };
const quotaKey = 'kimi-code-xtools.quota-samples.v1';
const roleNames = {
  zh: { system: '系统指令', definition: '工具定义', user: '用户消息', assistant: '助手回复', tool: '工具结果', reminder: '提醒', skill: '技能', compaction: '压缩摘要' },
  en: { system: 'System instructions', definition: 'Tool definitions', user: 'User messages', assistant: 'Assistant replies', tool: 'Tool results', reminder: 'Reminders', skill: 'Skills', compaction: 'Compaction summary' },
};
export const anomalyLabels = {
  zh: { drop: '缓存骤降', compact: '上下文压缩', cold: '冷缓存写入', model: '模型不一致' },
  en: { drop: 'Cache hit drop', compact: 'Context compaction', cold: 'Cold cache write', model: 'Model mismatch' },
};
export const anomalyCoverage = (locale) => locale === 'zh'
  ? '缓存骤降比较同会话、同模型 10 分钟内的完整记录（下降至少 30 个百分点）。冷缓存写入表示读取为零且写入大于零。实际返回模型和 Prefill 耗时缺少独立字段时显示未知。'
  : 'Cache drops compare complete steps for the same chat and model within 10 minutes (at least 30 percentage points). Cold cache writes have zero reads and positive writes. Returned model and prefill timing are unknown when separate fields are unavailable.';

const startedAt = (row) => measurement(row.at);
const seenAt = (row) => startedAt(row) ?? measurement(row.recordedAt);

export function requestAnomalies(rows) {
  const previous = new Map();
  const tags = new Map();
  for (const row of rows.toSorted((a, b) => (startedAt(a) ?? Infinity) - (startedAt(b) ?? Infinity))) {
    const flags = [];
    if (row.compacted || row.compactionCount > 0) flags.push('compact');
    if (row.requestedModel && row.returnedModel && row.requestedModel !== row.returnedModel) flags.push('model');
    if (row.kind === 'step') {
      const total = inputTokens(row.usage);
      if (total > 0) {
        const ratio = row.usage.input_cache_read / total;
        if (row.usage.input_cache_read === 0 && row.usage.input_cache_creation > 0) flags.push('cold');
        const at = startedAt(row);
        if (row.model && at !== undefined && !row.reverted) {
          const key = JSON.stringify([row.account, row.space, row.device, row.session, row.agent, row.model]);
          const last = previous.get(key);
          if (last && at > last.at && at - last.at <= 10 * minute && last.ratio - ratio >= 0.30 - Number.EPSILON) flags.push('drop');
          if (!last || last.at < at) previous.set(key, { at, ratio });
        }
      }
    }
    if (flags.length) tags.set(row, flags);
  }
  return tags;
}

export function observedCompactions(rows) {
  const turns = new Map();
  for (const row of rows) {
    if (!(row.compactionCount > 0 || row.compacted) || row.reverted) continue;
    const key = JSON.stringify([row.device, row.session, row.agent, row.turn]);
    turns.set(key, Math.max(turns.get(key) ?? 0, row.compactionCount ?? 1));
  }
  return [...turns.values()].reduce((sum, count) => sum + count, 0);
}

export function contextNumbers(value) {
  if (!Array.isArray(value?.groups)) return null;
  const groups = value.groups.filter((row) => Object.hasOwn(roleNames.en, row?.role) &&
    measurement(row.tokens) !== undefined && measurement(row.count) !== undefined)
    .map(({ role, tokens, count }) => ({ role, tokens, count }));
  const used = measurement(value.tokens?.used);
  const max = measurement(value.tokens?.max);
  return groups.length || used !== undefined ? { groups, used, max, capturedAt: measurement(value.captured_at) } : null;
}

function tokenTotal(row) {
  const counts = usageFields.map(field => measurement(row.usage?.[field])).filter(value => value !== undefined);
  return counts.length ? counts.reduce((sum, value) => sum + value, 0) : undefined;
}

export function usageBuckets(rows, since, group) {
  const buckets = new Map();
  for (const row of rows) {
    const at = seenAt(row);
    if (row.kind !== 'step' || at === undefined || at < since || at > 8.64e15) continue;
    const key = group(row, at);
    const bucket = buckets.get(key) ?? { requests: 0, tokens: undefined, complete: 0 };
    bucket.requests++;
    const tokens = tokenTotal(row);
    if (tokens !== undefined) bucket.tokens = (bucket.tokens ?? 0) + tokens;
    if (inputTokens(row.usage) !== undefined && measurement(row.usage?.output) !== undefined) bucket.complete++;
    buckets.set(key, bucket);
  }
  return buckets;
}

function validSample(row) {
  return Object.hasOwn(periods, row?.key) && measurement(row.at) !== undefined &&
    measurement(row.resetAt) !== undefined && row.at <= row.resetAt &&
    row.resetAt - row.at <= periods[row.key] && measurement(row.used) <= 1;
}

export function recordQuotaSamples(samples, snapshot) {
  const at = measurement(snapshot?.fetchedAt);
  if (at === undefined) return samples;
  const next = new Map(samples.filter(row => validSample(row) && row.at >= at - 14 * day)
    .map(row => [JSON.stringify([row.key, row.resetAt, Math.floor(row.at / (10 * minute))]), row]));
  for (const { key, remaining, resetAt } of snapshot.entries ?? []) {
    const row = { key, at, resetAt, used: 1 - remaining };
    if (validSample(row)) next.set(JSON.stringify([key, resetAt, Math.floor(at / (10 * minute))]), row);
  }
  return [...next.values()].sort((a, b) => a.at - b.at).slice(-2100);
}

export function quotaCurves(samples) {
  return Object.entries(periods).flatMap(([key, length]) => {
    const list = samples.filter(row => key === row.key && validSample(row)).sort((a, b) => a.at - b.at);
    const resetAt = list.at(-1)?.resetAt;
    if (resetAt === undefined) return [];
    return [{ key, resetAt, points: list.filter(row => row.resetAt === resetAt).map(({ at, used }) =>
      ({ at, elapsed: 1 - (resetAt - at) / length, used })) }];
  });
}

const copy = {
  zh: { title: '诊断与用量', model: '模型', context: '上下文结构', estimate: '构成是原生估算，可能存在舍入差异。', missingContext: '此会话暂无原生上下文结构。',
    observed: '已观察压缩次数', current: '当前会话的请求异常', none: '已收集的样本中暂无标记', unavailable: '暂无可用请求记录',
    heat: '最近 14 天按模型活动（UTC）', heatNote: '每格为已观察的步骤数 / 已知 Token，不完整样本只计已知值。',
    device: '已观察的设备汇总', local: '本机', dev: '远程设备', quota: '额度消耗曲线', noQuota: '等待有恢复时间的额度快照。',
    limit5h: '5 小时', limit7d: '每周', resets: '恢复时间', noActivity: '最近 14 天暂无已观察的步骤。',
    pace: '虚线为按窗口均匀消耗的参考，不代表预测。' },
  en: { title: 'Diagnostics & usage', model: 'Model', context: 'Context breakdown', estimate: 'Composition is estimated by Kimi and may include rounding.',
    missingContext: 'Native context breakdown is unavailable for this chat.', observed: 'Observed compactions', current: 'Current chat anomalies',
    none: 'No flags in the collected samples', unavailable: 'Request history is unavailable',
    heat: 'Activity by model, last 14 days (UTC)', heatNote: 'Each cell has observed steps / known tokens. Partial samples contribute known fields only.',
    device: 'Observed usage by device', local: 'This computer', dev: 'Remote device', quota: 'Quota consumption',
    noQuota: 'Waiting for quota snapshots with a reset time.', limit5h: '5 hours', limit7d: 'Weekly',
    resets: 'Resets', noActivity: 'No observed steps in the last 14 days.',
    pace: 'The dashed line shows an even consumption rate for reference.' },
};

export function createDiagnosticInsights(window, { language, identity, session, read, readContext, deviceSummary }) {
  const document = window.document;
  const root = document.createElement('section');
  root.className = 'xtools-insights';
  root.hidden = true;
  let scope, timer, owner, pending, rows, context, painted, quotaVersion = 0;
  const element = (tag, label = '') => {
    const node = document.createElement(tag);
    node.textContent = label;
    return node;
  };

  function samples(key) {
    try { return JSON.parse(window.localStorage.getItem(quotaKey) ?? 'null')?.[key] ?? []; }
    catch { return []; }
  }

  function capture(snapshot, key) {
    if (!scope || scope.signal.aborted || !key) return;
    try {
      const old = JSON.parse(window.localStorage.getItem(quotaKey) ?? 'null') ?? {};
      delete old[key];
      const next = Object.fromEntries(Object.entries(old).slice(-3));
      next[key] = recordQuotaSamples(samples(key), snapshot);
      window.localStorage.setItem(quotaKey, JSON.stringify(next));
      quotaVersion++;
    } catch {}
    if (!root.hidden) paint();
  }

  function chart(curve, text) {
    const figure = element('figure');
    const caption = element('figcaption');
    const used = new Intl.NumberFormat(language(), { style: 'percent', maximumFractionDigits: 1 }).format(curve.points.at(-1).used);
    caption.append(element('strong', text[curve.key]), element('span', used));
    figure.append(caption);
    const svg = (tag, props) => {
      const node = document.createElementNS('http://www.w3.org/2000/svg', tag);
      for (const [name, value] of Object.entries(props)) node.setAttribute(name, value);
      return node;
    };
    const canvas = svg('svg', { viewBox: '0 0 240 88', role: 'img', 'aria-label': text[curve.key] + ' · ' + text.quota });
    canvas.append(svg('path', { d: 'M8,8 H232 M8,44 H232 M8,80 H232', class: 'xtools-quota-grid' }),
      svg('path', { d: 'M8,80 L232,8', class: 'xtools-quota-reference' }),
      svg('polyline', { points: curve.points.map(p => (8 + 224 * p.elapsed) + ',' + (80 - 72 * p.used)).join(' '),
        class: 'xtools-quota-line' }));
    for (const point of curve.points) {
      const circle = svg('circle', { cx: 8 + 224 * point.elapsed, cy: 80 - 72 * point.used, r: 2, class: 'xtools-quota-point' });
      const tip = svg('title', {});
      tip.textContent = new Date(point.at).toLocaleString(language()) + ' · ' + Math.round(point.used * 100) + '%';
      circle.append(tip);
      canvas.append(circle);
    }
    figure.append(canvas, element('p', text.resets + ' · ' + new Date(curve.resetAt).toLocaleString(language())));
    return figure;
  }

  function panel(title, ...children) {
    const section = element('section');
    section.className = 'xtools-insight-panel';
    section.append(element('h4', title), ...children);
    return section;
  }

  function paint() {
    const locale = language(), text = copy[locale] ?? copy.en;
    const key = [locale, owner, rows, context, deviceSummary(), quotaVersion];
    if (painted && key.every((part, index) => part === painted[index])) return;
    painted = key;
    const format = value => value === undefined ? '—' : new Intl.NumberFormat(locale).format(value);
    const visible = session();
    const matching = (rows ?? []).filter(r => r.session === visible?.session && r.device === visible?.device);
    const flags = [...new Set([...requestAnomalies(matching).values()].flat())];
    const nodes = [element('h3', text.title)];
    const sessionPanels = element('div');
    sessionPanels.className = 'xtools-insight-session';
    const anomalies = flags.length ? element('div') : element('p', rows ? text.none : text.unavailable);
    if (flags.length) {
      anomalies.className = 'xtools-request-flags';
      anomalies.append(...flags.map(key => element('span', (anomalyLabels[locale] ?? anomalyLabels.en)[key])));
    }
    sessionPanels.append(panel(text.current, anomalies,
      element('p', text.observed + ' · ' + (matching.length ? observedCompactions(matching) : '—'))));
    if (context) {
      const usage = element('strong', format(context.used) + ' / ' + format(context.max) + ' Token');
      usage.className = 'xtools-context-usage';
      const list = element('ul');
      list.className = 'xtools-context-breakdown';
      const bar = element('div');
      bar.className = 'xtools-context-bar';
      bar.setAttribute('aria-hidden', 'true');
      for (const row of context.groups) {
        const item = element('li');
        item.dataset.contextRole = row.role;
        item.append(element('span', (roleNames[locale] ?? roleNames.en)[row.role]), element('strong', '≈ ' + format(row.tokens)));
        list.append(item);
        if (row.tokens > 0) {
          const part = element('span');
          part.dataset.contextRole = row.role;
          part.style.flexGrow = String(row.tokens);
          bar.append(part);
        }
      }
      sessionPanels.append(panel(text.context, usage, bar, list, element('p', text.estimate)));
    } else sessionPanels.append(panel(text.context, element('p', text.missingContext)));
    nodes.push(sessionPanels);
    const account = identity();
    const curves = account ? quotaCurves(samples(JSON.stringify([account.account, account.space ?? null]))) : [];
    if (curves.length) {
      const group = element('div');
      group.className = 'xtools-quota-curves';
      group.append(...curves.map(curve => chart(curve, text)));
      nodes.push(panel(text.quota, group, element('p', text.pace)));
    } else nodes.push(panel(text.quota, element('p', text.noQuota)));
    const today = new Date().setUTCHours(0, 0, 0, 0), since = today - 13 * day;
    const dateKey = at => new Date(at).toISOString().slice(0, 10);
    const days = Array.from({ length: 14 }, (_, i) => dateKey(since + i * day));
    const cells = usageBuckets(rows ?? [], since, (row, at) => JSON.stringify([row.model ?? '—', dateKey(at)]));
    const models = [...new Set([...cells.keys()].map(key => JSON.parse(key)[0]))].slice(0, 25);
    const activity = panel(text.heat, element('p', text.heatNote));
    if (models.length) {
      const table = element('table'), head = element('tr');
      head.append(element('th', text.model), ...days.map(d => element('th', d.slice(5))));
      const h = element('thead'), b = element('tbody');
      h.append(head);
      for (const model of models) {
        const line = element('tr'), label = element('th', model);
        label.scope = 'row';
        line.append(label, ...days.map(d => {
          const cell = cells.get(JSON.stringify([model, d]));
          const td = element('td', cell ? cell.requests + ' / ' + format(cell.tokens) : '—');
          if (cell) td.dataset.level = String(Math.min(4, 1 + Math.floor(Math.log2(cell.requests))));
          return td;
        }));
        b.append(line);
      }
      table.append(h, b);
      const scroll = element('div');
      scroll.className = 'xtools-usage-heatmap';
      scroll.tabIndex = 0;
      scroll.setAttribute('role', 'region');
      scroll.setAttribute('aria-label', text.heat);
      scroll.append(table);
      activity.append(scroll);
    } else activity.append(element('p', text.noActivity));
    nodes.push(activity);
    if (deviceSummary()) {
      const byDevice = usageBuckets(rows ?? [], since, row => row.device ?? '');
      const names = new Map((rows ?? []).filter(row => row.device && row.deviceName).map(row => [row.device, row.deviceName]));
      const list = element('ul');
      let index = 0;
      for (const [device, values] of byDevice) list.append(element('li',
        (device ? names.get(device) ?? text.dev + ' ' + ++index : text.local) + ' · ' + format(values.requests) + ' / ' + format(values.tokens) + ' Token'));
      nodes.push(panel(text.device, list));
    }
    root.replaceChildren(...nodes);
  }

  function refresh() {
    const subject = identity(), target = session();
    const key = JSON.stringify([subject, target]);
    if (owner !== key) { owner = key; rows = context = undefined; pending?.abort(); pending = undefined; }
    if (!scope || root.hidden || pending) return;
    const controller = new AbortController();
    pending = controller;
    const signal = AbortSignal.any([controller.signal, scope.signal]);
    void Promise.allSettled([subject ? read(subject, signal) : undefined, readContext(target, signal)]).then(([history, info]) => {
      if (signal.aborted || pending !== controller) return;
      pending = undefined;
      if (JSON.stringify([identity(), session()]) !== key) return refresh();
      rows = history.status === 'fulfilled' ? history.value?.rows : undefined;
      context = info.status === 'fulfilled' ? contextNumbers(info.value) : null;
      paint();
    });
  }

  return {
    root, capture,
    start(currentScope) {
      scope = currentScope;
      currentScope.own(() => {
        root.hidden = true;
        window.clearInterval(timer);
        pending?.abort();
        scope = pending = rows = context = owner = painted = undefined;
        root.replaceChildren();
      });
    },
    visible(visible) {
      const next = !visible || !scope;
      if (next === root.hidden) return;
      root.hidden = next;
      if (next) { pending?.abort(); pending = undefined; window.clearInterval(timer); }
      else { refresh(); paint(); timer = window.setInterval(refresh, 15_000); }
    },
    render() {
      if (root.hidden) return;
      if (JSON.stringify([identity(), session()]) !== owner) refresh();
      paint();
    },
  };
}
