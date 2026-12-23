import { remoteHost, remoteId } from './remote-identity.mjs';
import { anomalyCoverage, anomalyLabels, requestAnomalies } from './diagnostic-insights.mjs';
import { firstKinds, firstResponse, inputTokens, measuredFirstKinds, measurement, missingStreamingTiming,
  outputSpeed, requestSpeed, timingFields, usageFields } from './request-metrics.mjs';

const day = 24 * 60 * 60_000;
const pageSize = 40;
const copy = {
  zh: { title: '请求与错误', device: '设备', project: '项目', model: '模型', period: '时间', result: '状态', all: '全部',
    today: '最近 24 小时', week: '最近 7 天', slow: '首响应 ≥ 5 秒', time: '开始时间', first: '主机首响应', stream: '流式耗时', output: '输出 Token',
    completed: '完成', interrupted: '已中断', failed: '失败', running: '进行中', unknown: '未确认', delivery: '发送', offline: '设备未连接',
    turn: '会话轮次', local: '本机', open: '打开会话', actions: '操作', refresh: '刷新记录', refreshing: '正在刷新…',
    previous: '上一页', next: '下一页', empty: '当前范围暂无记录。', scopeDetails: '统计范围与异常规则',
    unavailable: '无法读取请求记录。', coverage: '仅统计这个客户端已观察的模型步骤。完整采集比例未知。', oldest: '最早记录',
    started: '开始采集', expired: '过期淘汰', evicted: '达到条数上限淘汰', writeFailed: '部分记录尚未保存', dropped: '缓冲区丢弃',
    requests: '已观察模型步骤', errors: '失败记录', tokens: '已知 Token 合计', cache: '加权缓存命中率', complete: 'Token 字段齐全',
    reverted: '已撤回', approximate: '≈ ', timing: '计时口径', details: '详情', close: '关闭详情',
    attempt: '整次模型调用吞吐', streamRate: '接口计时 TPS', unmeasured: '无计时', trends: '首响应与接口计时速度', samples: '样本',
    requested: '请求模型', returned: '返回模型', api: '接口计时',
    rateNote: '这里按接口报告的流式耗时计算 TPS。输入框还会核对输出时间。标有「均速」的数值包含首字等待，不计入这里的趋势。',
    bucket: '时间段', trendFirst: '首响应 P50', trendP95: '首响应 P95', exactStream: '接口计时 TPS',
    scope: '会话 / Agent / 轮次 / 步骤', input: '已知输入', updated: '更新时间', source: '来源',
    live: '实时事件', replay: '回放补全', legacy: '旧记录', partial: '未观察到开始', late: '运行时加载',
    compact: '观察到压缩', compactions: '本轮压缩次数', previousStep: '上一模型步骤', earlier: '此前尚无可比较的同会话步骤',
    cacheDown: '与前一步相比，缓存命中率下降', exportJson: '导出 JSON', exportCsv: '导出 CSV',
    sendFailed: '发送失败', modelFailed: '模型步骤失败', confirmed: '会话已确认接收',
  },
  en: { title: 'Requests & errors', device: 'Device', project: 'Project', model: 'Model', period: 'Period', result: 'Status', all: 'All',
    today: 'Last 24 hours', week: 'Last 7 days', slow: 'First response ≥ 5 s', time: 'Started', first: 'Host first response', stream: 'Streaming', output: 'Output tokens',
    completed: 'Completed', interrupted: 'Interrupted', failed: 'Failed', running: 'Running', unknown: 'Unconfirmed', delivery: 'Delivery', offline: 'Device disconnected',
    turn: 'Conversation turn', local: 'This computer', open: 'Open chat', actions: 'Actions', refresh: 'Refresh records', refreshing: 'Refreshing…',
    previous: 'Previous', next: 'Next', empty: 'No records in this range.', scopeDetails: 'Coverage and anomaly rules',
    unavailable: 'Could not load request history.', coverage: 'Counts model steps observed by this client. Total collection coverage is unknown.', oldest: 'Oldest record',
    started: 'Collection started', expired: 'Expired records', evicted: 'Evicted at record limit', writeFailed: 'Some records have not been saved', dropped: 'Dropped from buffer',
    requests: 'Observed model steps', errors: 'Failed records', tokens: 'Known tokens', cache: 'Weighted cache hit rate', complete: 'Complete token fields',
    reverted: 'Reverted', approximate: '≈ ', timing: 'Timing basis', details: 'Details', close: 'Close details',
    attempt: 'Whole model call throughput', streamRate: 'API-timed TPS', unmeasured: 'No timing', trends: 'First response and API-timed speed', samples: 'samples',
    requested: 'Requested model', returned: 'Returned model', api: 'API timing',
    rateNote: 'TPS here uses API-reported streaming time. The composer also checks output timing. Values marked “Avg” include time to first token and are excluded from these trends.',
    bucket: 'Interval', trendFirst: 'First response P50', trendP95: 'First response P95', exactStream: 'API-timed TPS',
    scope: 'Session / Agent / Turn / Step', input: 'Known input', updated: 'Updated', source: 'Source',
    live: 'Live event', replay: 'Filled from replay', legacy: 'Legacy record', partial: 'Start unobserved', late: 'Runtime attachment',
    compact: 'Compaction observed', compactions: 'Compactions in this turn', previousStep: 'Previous model step', earlier: 'No earlier comparable step in this chat',
    cacheDown: 'Lower cache hit rate than the previous step', exportJson: 'Export JSON', exportCsv: 'Export CSV',
    sendFailed: 'Delivery failures', modelFailed: 'Model step failures', confirmed: 'Conversation confirmed receipt',
  },
};

const names = {
  zh: { 'attempt-first': '调用开始至首片段', 'sent-first': '请求发出至首片段', 'observed-first': '步骤至首输出（估算）',
    'legacy': '计时口径未记录', 'attempt-stream': '模型流式耗时' },
  en: { 'attempt-first': 'Call start to first part', 'sent-first': 'Request sent to first part', 'observed-first': 'Step start to first output (estimate)',
    'legacy': 'Unspecified timing basis', 'attempt-stream': 'Model streaming duration' },
};
export function timingLabel(kind, locale) { return (names[locale] ?? names.en)[kind]; }

const rowTime = (row) => row.at ?? row.recordedAt;
const timingFor = (row, kind) => kind === 'sent-first' ? row.sentFirst : row.first?.kind === kind ? row.first : undefined;
export function filterRequests(rows, filters, now = Date.now(), flags = filters.anomaly ? requestAnomalies(rows) : undefined) {
  return rows.filter((row) => (!filters.device || (row.device ?? '@local') === filters.device) &&
    (!filters.project || row.project === filters.project) && (!filters.model || row.model === filters.model) &&
    (!filters.period || rowTime(row) >= now - Number(filters.period) * day) &&
    (!filters.anomaly || flags?.get(row)?.includes(filters.anomaly)) &&
    (!filters.timing || timingFor(row, filters.timing)) && (!filters.result ||
      (filters.result === 'slow' ? timingFor(row, filters.timing || 'attempt-first')?.value >= 5000 :
        filters.result === 'sendFailed' ? row.kind === 'delivery' && row.outcome === 'failed' :
        filters.result === 'modelFailed' ? row.kind === 'step' && row.outcome === 'failed' : row.outcome === filters.result)));
}

export function summarizeRequests(rows) {
  let steps = 0, failed = 0, tokens, input = 0, hits = 0, complete = 0, completeInput = 0;
  for (const row of rows) {
    if (row.outcome === 'failed') failed++;
    if (row.kind !== 'step') continue;
    steps++;
    const usage = row.usage ?? {};
    for (const key of usageFields) {
      const value = measurement(usage[key]);
      if (value !== undefined) tokens = (tokens ?? 0) + value;
    }
    const count = inputTokens(usage);
    if (count !== undefined) {
      completeInput++;
      input += count;
      hits += usage.input_cache_read;
      if (measurement(usage.output) !== undefined) complete++;
    }
  }
  return { steps, failed, tokens, complete, completeInput, cache: input ? 100 * hits / input : undefined };
}

function quantile(values, pct) {
  if (values.length < (pct === 0.5 ? 3 : 10)) return undefined;
  const sorted = values.toSorted((a, b) => a - b);
  return sorted[Math.ceil(sorted.length * pct) - 1];
}

export function requestTrends(rows) {
  const steps = rows.filter((row) => row.kind === 'step');
  const first = measuredFirstKinds.map((kind) => {
    const values = steps.flatMap((row) => {
      const entry = timingFor(row, kind);
      return entry?.estimated === false && measurement(entry.value) !== undefined ? [entry.value] : [];
    });
    return { kind, count: values.length, median: quantile(values, 0.5), p95: quantile(values, 0.95) };
  });
  let count = 0, output = 0, ms = 0;
  for (const row of steps) {
    if (requestSpeed(row.stream) === undefined) continue;
    count++;
    output += row.stream.output;
    ms += row.stream.value;
  }
  return { first, streams: [{ kind: 'attempt-stream', count, speed: outputSpeed(output, ms) }] };
}

export function requestTrendBuckets(rows, period = 1, now = Date.now()) {
  const width = period === 7 ? day : day / 24;
  const start = now - period * day;
  const groups = new Map();
  for (const row of rows) {
    const at = rowTime(row);
    if (!(at >= start && at <= now) || row.kind !== 'step') continue;
    const bucket = Math.floor(at / width) * width;
    const list = groups.get(bucket) ?? [];
    list.push(row);
    groups.set(bucket, list);
  }
  return [...groups].sort(([a], [b]) => a - b).map(([at, steps]) => ({ at, ...requestTrends(steps) }))
    .filter(({ first, streams }) => first.some((entry) => entry.count > 0) || streams.some((entry) => entry.count > 0));
}

function column(value) {
  const text = String(value ?? '');
  const safe = typeof value === 'string' && /^[\s]*[=+\-@\t\r\n]/.test(text) ? "'" + text : text;
  return '"' + safe.replaceAll('"', '""') + '"';
}

export function exportRequests(rows, format, coverage = {}) {
  const records = rows.map((row) => ({
    device: row.device ?? null, project: row.project ?? null, session: row.session, model: row.model ?? null,
    requestedModel: row.requestedModel ?? null, returnedModel: row.returnedModel ?? null, compactionCount: row.compactionCount ?? null,
    agent: row.agent, turn: row.turn, step: row.step ?? null, kind: row.kind, outcome: row.outcome ?? 'unknown',
    startedAt: row.at ?? null, endedAt: row.end ?? null, updatedAt: row.updatedAt ?? row.recordedAt ?? null,
    provenance: row.provenance ?? 'legacy', observedStart: row.observedStart === true, lateAttach: row.lateAttach === true,
    reverted: row.reverted === true, compacted: row.compacted === true, errorCode: row.errorCode ?? null,
    http: row.http ?? null, reason: row.reason ?? null, confirmedAt: row.confirmedAt ?? null, first: row.first ?? null, sentFirst: row.sentFirst ?? null,
    stream: requestSpeed(row.stream) === undefined ? null : row.stream,
    attempt: requestSpeed(row.attempt, 'attempt-total') === undefined ? null : row.attempt,
    usage: Object.fromEntries(usageFields.map((field) => [field, row.usage?.[field] ?? null])),
    usageSources: row.usageSources ?? {}, timing: Object.fromEntries(timingFields.map((field) => [field, row.timings?.[field] ?? null])),
  }));
  if (format === 'json') return JSON.stringify({ schema: 1, coverage, records }, null, 2);
  const fields = ['device', 'project', 'session', 'model', 'agent', 'turn', 'step', 'kind', 'outcome', 'startedAt', 'endedAt', 'updatedAt',
    'provenance', 'observedStart', 'lateAttach', 'reverted', 'compacted', 'errorCode', 'http', 'reason', 'confirmedAt',
    'requestedModel', 'returnedModel', 'compactionCount'];
  const timing = ['first', 'sentFirst', 'stream', 'attempt'];
  const header = [...fields, ...timing.flatMap((key) => [key + '_ms', key + '_basis']), ...usageFields,
    ...usageFields.map((key) => key + '_source'), ...timingFields, 'stream_output', 'attempt_output'];
  return [header, ...records.map((row) => [...fields.map((key) => row[key]), ...timing.flatMap((key) => [row[key]?.value, row[key]?.kind]),
    ...usageFields.map((key) => row.usage[key]), ...usageFields.map((key) => row.usageSources[key]), ...timingFields.map((key) => row.timing[key]),
    row.stream?.output, row.attempt?.output])]
    .map((line) => line.map(column).join(',')).join('\r\n');
}

export function createRequestPage({ window, language, identity, read, describeDevice, openSession, writeStatus = () => ({}),
  insights = () => false }) {
  const document = window.document;
  const root = document.createElement('section');
  root.dataset.xtoolsSection = 'requests';
  root.hidden = true;
  root.setAttribute('aria-labelledby', 'xtools-requests-title');
  root.innerHTML = '<header class="xtools-page-heading"><h2 id="xtools-requests-title"></h2>' +
    '<button type="button" class="xtools-workspace-button" data-refresh></button></header>' +
    '<dl class="xtools-workspace-metrics xtools-request-totals"></dl><div class="xtools-request-filters"></div>' +
    '<details class="xtools-request-coverage"><summary data-coverage-title></summary>' +
    '<p class="xtools-workspace-note" data-coverage></p><p class="xtools-workspace-note" data-anomaly-coverage hidden></p></details>' +
    '<details class="xtools-workspace-group xtools-request-trends"><summary></summary><ul></ul>' +
    '<div class="xtools-request-table" role="region" tabindex="0"><table><thead><tr></tr></thead><tbody></tbody></table></div></details>' +
    '<p class="xtools-workspace-note" data-status role="status"></p><div id="xtools-request-detail" class="xtools-workspace-group xtools-request-detail" hidden></div>' +
    '<div class="xtools-workspace-group xtools-request-table" role="region" tabindex="0" aria-labelledby="xtools-requests-title">' +
    '<table><thead><tr></tr></thead><tbody></tbody></table></div>' +
    '<div class="xtools-request-footer"><div class="xtools-request-pagination"><button type="button" data-previous></button>' +
    '<span data-page-position></span><button type="button" data-next></button></div>' +
    '<div class="xtools-request-export"><button type="button" data-export-json></button><button type="button" data-export-csv></button></div></div>';
  const find = (selector) => root.querySelector(selector);
  const element = (tag, text) => { const node = document.createElement(tag); node.textContent = text; return node; };
  const button = (label, action) => {
    const node = element('button', label);
    node.type = 'button';
    node.className = 'xtools-workspace-button';
    node.onclick = action;
    return node;
  };
  const filters = { period: '1' };
  const selectors = new Map();
  for (const field of ['device', 'project', 'model', 'period', 'result', 'timing', 'anomaly']) {
    const label = document.createElement('label');
    const title = document.createElement('span');
    const select = document.createElement('select');
    select.name = field;
    label.append(title, select);
    find('.xtools-request-filters').append(label);
    selectors.set(field, { title, select });
    select.onchange = () => { filters[field] = select.value; page = 0; paint(); };
  }
  const keyOf = (row) => JSON.stringify([row.device, row.session, row.agent, row.turn, row.step, row.kind]);
  let rows = [];
  let coverage = {};
  let detailKey;
  let visible = false;
  let timer;
  let page = 0;
  let readKey, readSnapshot;
  let error;
  let pending;
  let painted;
  let revision = 0;
  let flaggedRevision, flagsByRow, hasModelPair;
  const rowButtons = new Map();

  function paintDetail(row, strings, locale, display, duration, date) {
    const panel = find('.xtools-request-detail');
    panel.hidden = !row;
    if (!row) { panel.replaceChildren(); return; }
    const slower = [row.device ? describeDevice(row).name : strings.local, row.project, row.model].filter(Boolean).join(' · ');
    const sameChat = rows.filter((entry) => entry.kind === 'step' && entry.session === row.session && entry.device === row.device &&
      entry.agent === row.agent && rowTime(entry) < rowTime(row)).toSorted((a, b) => rowTime(b) - rowTime(a));
    const prior = row.kind === 'step' ? sameChat[0] : undefined;
    const cache = summarizeRequests([row]).cache;
    const previousCache = prior && summarizeRequests([prior]).cache;
    const speed = requestSpeed(row.stream);
    const compare = prior ? [date(rowTime(prior)), prior.model, strings.input + ' ' + display(inputTokens(prior.usage)),
      previousCache === undefined ? '' : previousCache.toFixed(1) + '%', prior.compacted ? strings.compact : ''].filter(Boolean).join(' · ') : strings.earlier;
    const notes = [
      [strings.scope, [row.session, row.agent, row.turn, row.step].filter(Boolean).join(' / ')],
      [strings.result, [strings[row.outcome] ?? strings.unknown, row.errorCode, row.http && 'HTTP ' + row.http, row.reason].filter(Boolean).join(' · ')],
      [strings.source, [strings[row.provenance] ?? strings.legacy, row.observedStart ? '' : strings.partial, row.lateAttach ? strings.late : ''].filter(Boolean).join(' · ')],
      [strings.updated, date(row.updatedAt ?? row.recordedAt)],
      [strings.requested, row.requestedModel ?? '—'], [strings.returned, row.returnedModel ?? '—'],
      [strings.input, display(inputTokens(row.usage))], [strings.output, display(speed === undefined ? row.usage?.output : row.stream.output)],
      ...usageFields.map((key) => [key, display(row.usage?.[key])]),
      ...timingFields.map((key) => [key, measurement(row.timings?.[key]) === undefined ? '—' : duration({ value: row.timings[key] })]),
      [strings.attempt, display(requestSpeed(row.attempt, 'attempt-total'))],
      [strings.streamRate, speed === undefined && row.kind === 'step' ? '— / ' + missingStreamingTiming(locale) : display(speed)],
      [strings.previousStep, compare],
    ];
    if (cache !== undefined && previousCache !== undefined && cache < previousCache) notes.push([strings.cacheDown, previousCache.toFixed(1) + '% → ' + cache.toFixed(1) + '%']);
    if (row.compacted) notes.push([strings.compact, date(rowTime(row))]);
    if (row.compactionCount) notes.push([strings.compactions, String(row.compactionCount)]);
    if (row.confirmedAt !== undefined) notes.push([strings.confirmed, date(row.confirmedAt)]);
    const data = document.createElement('dl');
    for (const [label, value] of notes) data.append(element('dt', label), element('dd', value));
    const title = element('h3', slower || strings.details);
    title.tabIndex = -1;
    title.dataset.requestAction = 'detail-heading';
    const close = button(strings.close, () => {
      const original = detailKey;
      detailKey = undefined;
      paint();
      rowButtons.get(original)?.details.focus();
    });
    close.dataset.requestAction = 'close';
    const header = document.createElement('header');
    header.className = 'xtools-page-heading';
    header.append(title, close);
    panel.replaceChildren(header, data);
  }

  function paint() {
    if (!visible) return;
    const locale = language();
    const strings = copy[locale] ?? copy.en;
    const deviceState = new Map([['@local', { name: strings.local, online: true }]]);
    for (const row of rows) if (row.device && !deviceState.has(row.device)) deviceState.set(row.device, describeDevice(row));
    const useAnomalies = insights();
    if (useAnomalies && flaggedRevision !== revision) {
      flaggedRevision = revision;
      flagsByRow = requestAnomalies(rows);
      hasModelPair = rows.some(row => row.requestedModel && row.returnedModel);
    }
    const flags = useAnomalies ? flagsByRow : undefined;
    if (!useAnomalies) delete filters.anomaly;
    if (!hasModelPair && filters.anomaly === 'model') delete filters.anomaly;
    const chosen = filterRequests(rows, filters, Date.now(), flags);
    const writes = writeStatus();
    const refreshButton = find('[data-refresh]');
    refreshButton.textContent = pending ? strings.refreshing : strings.refresh;
    refreshButton.setAttribute('aria-busy', String(Boolean(pending)));
    const key = JSON.stringify([locale, revision, [...deviceState], chosen.length, page, filters, error, detailKey, writes,
      useAnomalies, Boolean(pending && !chosen.length)]);
    if (key === painted) return;
    painted = key;
    const fmt = new Intl.NumberFormat(locale, { maximumFractionDigits: 1 });
    const display = (value) => measurement(value) === undefined ? '—' : fmt.format(value);
    const date = (at) => measurement(at) === undefined ? '—' : new Date(at).toLocaleString(locale);
    const calendarDay = new Intl.DateTimeFormat(locale, { dateStyle: 'short' });
    const clockTime = new Intl.DateTimeFormat(locale, { timeStyle: 'medium' });
    const duration = (value) => value ? (value.estimated ? strings.approximate : '') + display(value.value) + ' ms' : '—';
    const choices = (key) => [...new Set(rows.map((row) => row[key]).filter(Boolean))].sort((a, b) => a.localeCompare(b)).map((value) => [value, value]);
    const options = { device: [...deviceState].map(([id, device]) => [id, device.name]), project: choices('project'), model: choices('model'),
      period: [['1', strings.today], ['7', strings.week]], timing: firstKinds.map((kind) => [kind, timingLabel(kind, locale)]),
      result: ['failed', 'sendFailed', 'modelFailed', 'slow', 'completed', 'running', 'interrupted', 'unknown'].map((key) => [key, strings[key]]) };
    for (const [field, { title, select }] of selectors) {
      title.parentElement.hidden = field === 'anomaly' && !useAnomalies;
      title.textContent = field === 'anomaly' ? (locale === 'zh' ? '异常类型' : 'Anomaly type') : strings[field];
      const entries = [['', strings.all], ...(field === 'anomaly' ? Object.entries(anomalyLabels[locale] ?? anomalyLabels.en) : options[field])];
      if (filters[field] && !entries.some(([value]) => value === filters[field])) entries.push([filters[field], filters[field]]);
      const signature = JSON.stringify(entries);
      if (select.dataset.choices !== signature) {
        select.dataset.choices = signature;
        select.replaceChildren(...entries.map(([value, label]) => { const option = element('option', label); option.value = value; return option; }));
      }
      select.value = filters[field] ?? '';
      if (field === 'anomaly') {
        const model = [...select.options].find(option => option.value === 'model');
        if (model) model.disabled = !hasModelPair;
      }
    }
    find('h2').textContent = strings.title;
    find('[data-coverage-title]').textContent = strings.scopeDetails;
    find('[data-anomaly-coverage]').hidden = !useAnomalies;
    find('[data-anomaly-coverage]').textContent = useAnomalies ? anomalyCoverage(locale) : '';
    find('[data-coverage]').textContent = [strings.coverage, strings.rateNote, strings.oldest + ' · ' + date(coverage.oldestAt),
      strings.started + ' · ' + date(coverage.startedAt), coverage.expired && strings.expired + ' ' + coverage.expired,
      coverage.evicted && strings.evicted + ' ' + coverage.evicted].filter(Boolean).join(' · ');
    find('[data-status]').textContent = [error ? strings.unavailable : chosen.length ? '' : pending ? strings.refreshing : strings.empty,
      (writes.failed || coverage.writeFailed) && strings.writeFailed, writes.dropped && strings.dropped + ' ' + writes.dropped].filter(Boolean).join(' · ');
    const totals = summarizeRequests(chosen);
    find('.xtools-request-totals').replaceChildren(...[
      ['requests', display(totals.steps)], ['errors', display(totals.failed)], ['tokens', display(totals.tokens)],
      ['complete', totals.complete + ' / ' + totals.steps], ['cache', totals.cache === undefined ? '—' : totals.cache.toFixed(1) + '% (' + totals.completeInput + ')'],
    ].map(([label, value]) => { const card = document.createElement('div'); card.append(element('dt', strings[label]), element('dd', value)); return card; }));
    const trends = requestTrends(chosen);
    find('.xtools-request-trends summary').textContent = strings.trends;
    find('.xtools-request-trends [role="region"]').setAttribute('aria-label', strings.trends);
    find('.xtools-request-trends ul').replaceChildren(
      ...trends.first.map((entry) => element('li', timingLabel(entry.kind, locale) + ' · ' + entry.count + ' ' + strings.samples +
        ' · P50 ' + display(entry.median) + ' ms · P95 ' + display(entry.p95) + ' ms')),
      ...trends.streams.map((entry) => element('li', timingLabel(entry.kind, locale) + ' · ' + entry.count + ' ' + strings.samples +
        ' · ' + display(entry.speed) + ' TPS')),
    );
    const basis = measuredFirstKinds.includes(filters.timing) ? filters.timing : 'attempt-first';
    find('.xtools-request-trends thead tr').replaceChildren(element('th', strings.bucket),
      element('th', timingLabel(basis, locale)), ...['trendFirst', 'trendP95', 'exactStream'].map((key) => element('th', strings[key])));
    find('.xtools-request-trends tbody').replaceChildren(...requestTrendBuckets(chosen, Number(filters.period) === 7 ? 7 : 1).map(({ at, first, streams }) => {
      const latency = first.find((entry) => entry.kind === basis);
      const row = document.createElement('tr');
      const speed = (entry) => entry.speed === undefined ? '—' : display(entry.speed) + ' (' + entry.count + ')';
      row.append(...[date(at), String(latency.count), latency.median === undefined ? '—' : display(latency.median) + ' ms',
        latency.p95 === undefined ? '—' : display(latency.p95) + ' ms', ...streams.map(speed)].map((value) => element('td', value)));
      return row;
    }));
    const focused = document.activeElement?.dataset?.requestAction;
    const focusedRow = document.activeElement?.closest('[data-request-row]')?.dataset.requestRow;
    paintDetail(chosen.find((row) => detailKey === keyOf(row)), strings, locale, display, duration, date);
    find(':scope > .xtools-request-table').hidden = !chosen.length;
    find(':scope > .xtools-request-table thead tr').replaceChildren(...['time', 'device', 'project', 'model', 'result', 'first', 'stream', 'output', 'actions']
      .map((key) => { const header = element('th', strings[key]); header.scope = 'col'; return header; }));
    rowButtons.clear();
    page = Math.min(page, Math.max(0, Math.ceil(chosen.length / pageSize) - 1));
    find(':scope > .xtools-request-table tbody').replaceChildren(...chosen.slice(page * pageSize, (page + 1) * pageSize).map((row) => {
      const tr = document.createElement('tr');
      const rowKey = keyOf(row);
      tr.dataset.requestRow = rowKey;
      const anomalous = flags?.get(row);
      if (anomalous?.length) tr.dataset.xtoolsAnomaly = '';
      const device = deviceState.get(row.device ?? '@local');
      const result = [row.kind !== 'step' ? strings[row.kind] : '', strings[row.outcome] ?? strings.unknown].filter(Boolean).join(' · ');
      const explanation = [row.errorCode ?? row.reason, row.http ? 'HTTP ' + row.http : '', row.reverted ? strings.reverted : '']
        .filter(Boolean).join(' · ');
      const first = filters.timing ? timingFor(row, filters.timing) : firstResponse(row);
      const speed = requestSpeed(row.stream);
      const stream = speed === undefined ? undefined : row.stream;
      for (const value of ['—', device.name, row.project ?? '—', row.model ?? '—',
        '', duration(first), duration(stream), display(stream?.output ?? row.usage?.output)]) tr.append(element('td', value));
      const started = new Date(rowTime(row) ?? NaN);
      if (Number.isFinite(started.getTime())) {
        const at = element('time', clockTime.format(started));
        at.dateTime = started.toISOString();
        tr.children[0].replaceChildren(at, element('small', calendarDay.format(started)));
      }
      const outcome = element('span', result);
      outcome.className = 'xtools-status-label';
      outcome.dataset.tone = row.outcome ?? 'muted';
      tr.children[4].append(outcome);
      if (explanation) tr.children[4].append(element('small', explanation));
      if (first) tr.children[5].append(element('small', timingLabel(first.kind ?? 'legacy', locale)));
      if (anomalous?.length) {
        const list = document.createElement('div');
        list.className = 'xtools-request-flags';
        list.append(...anomalous.map((flag) => element('span', (anomalyLabels[locale] ?? anomalyLabels.en)[flag])));
        tr.children[4].append(list);
      }
      if (row.kind === 'step') {
        const note = element('small', speed === undefined ? strings.unmeasured : display(speed) + ' TPS · ' + strings.api);
        note.title = speed === undefined ? missingStreamingTiming(locale) : strings.rateNote;
        tr.children[6].append(note);
      }
      const cell = document.createElement('td');
      const jump = button(strings.open, () => {
        if (scopeKey() === readKey) openSession(row.device ? remoteId(remoteHost(row.account, row.device), row.session) : row.session);
      });
      jump.disabled = Boolean(row.device && !device.online);
      if (jump.disabled) jump.title = strings.offline;
      const details = button(strings.details, () => {
        if (scopeKey() !== readKey) return;
        detailKey = rowKey;
        paint();
        find('#xtools-request-detail h3')?.focus();
      });
      jump.dataset.requestAction = 'open';
      details.dataset.requestAction = 'details';
      details.setAttribute('aria-controls', 'xtools-request-detail');
      details.setAttribute('aria-expanded', String(detailKey === rowKey));
      const actions = document.createElement('div');
      actions.className = 'xtools-request-row-actions';
      actions.append(details, jump);
      cell.append(actions);
      tr.append(cell);
      rowButtons.set(rowKey, { open: jump, details });
      return tr;
    }));
    if (focusedRow) rowButtons.get(focusedRow)?.[focused]?.focus({ preventScroll: true });
    else if (focused === 'close') find('#xtools-request-detail [data-request-action="close"]')?.focus({ preventScroll: true });
    else if (focused === 'detail-heading') find('#xtools-request-detail h3')?.focus({ preventScroll: true });
    const pageCount = Math.max(1, Math.ceil(chosen.length / pageSize));
    find('[data-page-position]').textContent = page + 1 + ' / ' + pageCount;
    find('.xtools-request-pagination').hidden = pageCount === 1;
    for (const [key, label] of [['previous', 'previous'], ['next', 'next'], ['export-json', 'exportJson'], ['export-csv', 'exportCsv']]) {
      const control = find('[data-' + key + ']');
      control.className = 'xtools-workspace-button';
      control.textContent = strings[label];
      control.disabled = key === 'previous' ? page === 0 : key === 'next' ? (page + 1) * pageSize >= chosen.length : !chosen.length;
    }
  }

  const scopeKey = () => JSON.stringify(identity());
  function stop() { pending?.abort(); pending = undefined; }
  async function refresh() {
    if (!visible) return;
    const scope = identity();
    const key = JSON.stringify(scope);
    if (key !== readKey) {
      stop();
      readKey = key;
      readSnapshot = undefined;
      rows = [];
      coverage = {};
      page = 0;
      detailKey = undefined;
      error = false;
      revision++;
      paint();
    }
    if (!scope || pending) return;
    const request = new AbortController();
    pending = request;
    paint();
    try {
      const data = await read(scope, request.signal);
      if (pending !== request || scopeKey() !== key) return;
      const snapshot = JSON.stringify([data.rows, data.coverage]);
      if (snapshot !== readSnapshot) {
        readSnapshot = snapshot;
        rows = data.rows;
        coverage = data.coverage ?? {};
        revision++;
      }
      error = false;
    } catch {
      if (pending === request && scopeKey() === key) error = true;
    } finally {
      if (pending === request) { pending = undefined; if (scopeKey() === key) paint(); else void refresh(); }
    }
  }

  function save(format) {
    if (scopeKey() !== readKey) return;
    const bytes = exportRequests(filterRequests(rows, filters), format, coverage);
    const url = URL.createObjectURL(new Blob([bytes], { type: format === 'json' ? 'application/json' : 'text/csv;charset=utf-8' }));
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = 'XTools - observed requests.' + format;
    anchor.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  find('[data-previous]').onclick = () => { page--; paint(); };
  find('[data-next]').onclick = () => { page++; paint(); };
  find('[data-refresh]').onclick = () => { void refresh(); };
  find('[data-export-json]').onclick = () => save('json');
  find('[data-export-csv]').onclick = () => save('csv');
  return {
    root,
    visible(open) {
      if (visible === open) return;
      visible = open;
      if (open) { void refresh(); timer = window.setInterval(refresh, 3000); }
      else { stop(); window.clearInterval(timer); find('.xtools-request-detail').replaceChildren(); detailKey = undefined; painted = undefined; }
    },
    render() { if (visible && scopeKey() !== readKey) void refresh(); paint(); },
  };
}
