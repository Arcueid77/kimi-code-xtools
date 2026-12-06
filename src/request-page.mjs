import { remoteHost, remoteId } from './remote-identity.mjs';

const day = 24 * 60 * 60_000;
const pageSize = 40;
const copy = {
  zh: { title: '请求与错误', device: '设备', project: '项目', model: '模型', period: '时间', result: '状态', all: '全部',
    today: '最近 24 小时', week: '最近 7 天', slow: '首字 ≥ 5 秒', time: '开始时间', first: '首字', stream: '生成', output: '输出 Token',
    completed: '完成', interrupted: '已取消', failed: '失败', running: '进行中', unknown: '未确认', delivery: '发送', offline: '设备未连接',
    turn: '会话轮次', local: '本机', missing: '未知', open: '打开会话', refresh: '刷新记录', previous: '上一页', next: '下一页', empty: '当前范围暂无记录。',
    unavailable: '无法读取请求记录。', coverage: '记录当前客户端观察到的请求。历史回放补齐已有记录。', oldest: '最早记录',
    requests: '模型步骤', errors: '失败记录', tokens: 'Token 合计', cache: '加权缓存命中率', reverted: '已撤回', estimated: '≈ ',
  },
  en: { title: 'Requests & errors', device: 'Device', project: 'Project', model: 'Model', period: 'Period', result: 'Status', all: 'All',
    today: 'Last 24 hours', week: 'Last 7 days', slow: 'First token ≥ 5 s', time: 'Started', first: 'First token', stream: 'Streaming', output: 'Output tokens',
    completed: 'Completed', interrupted: 'Cancelled', failed: 'Failed', running: 'Running', unknown: 'Unconfirmed', delivery: 'Delivery', offline: 'Device disconnected',
    turn: 'Conversation turn', local: 'This computer', missing: 'Unknown', open: 'Open chat', refresh: 'Refresh records', previous: 'Previous', next: 'Next', empty: 'No records in this range.',
    unavailable: 'Could not load request history.', coverage: 'Covers requests observed by this client. Replayed history fills existing records.', oldest: 'Oldest record',
    requests: 'Model steps', errors: 'Failed records', tokens: 'Total tokens', cache: 'Weighted cache hit rate', reverted: 'Reverted', estimated: '≈ ',
  },
};

const rowTime = (row) => row.at ?? row.recordedAt;
export function filterRequests(rows, filters, now = Date.now()) {
  return rows.filter((row) => (!filters.device || (row.device ?? '@local') === filters.device) &&
    (!filters.project || row.project === filters.project) && (!filters.model || row.model === filters.model) &&
    (!filters.period || rowTime(row) >= now - Number(filters.period) * day) &&
    (!filters.result || (filters.result === 'slow' ? row.first?.value >= 5000 : row.outcome === filters.result)));
}

export function summarizeRequests(rows) {
  let steps = 0, failed = 0, tokens, input = 0, hits = 0;
  for (const row of rows) {
    if (row.outcome === 'failed') failed++;
    if (row.kind !== 'step') continue;
    steps++;
    const { input_other, input_cache_creation, input_cache_read, output } = row.usage ?? {};
    const counts = [input_other, input_cache_creation, input_cache_read];
    for (const value of [...counts, output]) if (value !== undefined) tokens = (tokens ?? 0) + value;
    if (counts.every(Number.isFinite)) {
      input += input_other + input_cache_creation + input_cache_read;
      hits += input_cache_read;
    }
  }
  return { steps, failed, tokens, cache: input ? 100 * hits / input : undefined };
}

export function createRequestPage({ window, language, identity, read, describeDevice, openSession }) {
  const document = window.document;
  const root = document.createElement('section');
  root.dataset.xtoolsSection = 'requests';
  root.hidden = true;
  root.setAttribute('aria-labelledby', 'xtools-requests-title');
  root.innerHTML = `<h2 id="xtools-requests-title"></h2>
    <p class="xtools-workspace-note" data-coverage></p>
    <div class="xtools-request-filters"></div>
    <dl class="xtools-workspace-metrics xtools-request-totals"></dl>
    <p class="xtools-workspace-note" data-status role="status"></p>
    <div class="xtools-workspace-group xtools-request-table"><table><thead><tr></tr></thead><tbody></tbody></table></div>
    <div class="xtools-request-footer"><button type="button" data-previous></button><button type="button" data-next></button><button type="button" data-refresh></button></div>`;
  const filters = {};
  const selectors = new Map();
  for (const field of ['device', 'project', 'model', 'period', 'result']) {
    const label = document.createElement('label');
    const title = document.createElement('span');
    const select = document.createElement('select');
    select.name = field;
    label.append(title, select);
    root.querySelector('.xtools-request-filters').append(label);
    selectors.set(field, { title, select });
    select.addEventListener('change', () => { filters[field] = select.value; page = 0; paint(); });
  }
  let rows = [];
  let visible = false;
  let timer;
  let page = 0;
  let readKey;
  let error;
  let pending;
  let painted;
  const find = (selector) => root.querySelector(selector);
  const element = (tag, text) => {
    const node = document.createElement(tag);
    node.textContent = text;
    return node;
  };

  function paint() {
    if (!visible) return;
    const locale = language();
    const strings = copy[locale] ?? copy.en;
    const deviceState = new Map([['@local', { name: strings.local, online: true }]]);
    for (const row of rows) if (row.device && !deviceState.has(row.device)) deviceState.set(row.device, describeDevice(row));
    const devices = [...deviceState].map(([id, device]) => [id, device.name]);
    const chosen = filterRequests(rows, filters);
    const key = JSON.stringify([locale, rows, [...deviceState], chosen.length, page, filters, error]);
    if (key === painted) return;
    painted = key;
    const fmt = new Intl.NumberFormat(locale);
    const display = (value) => value === undefined ? '—' : fmt.format(value);
    const date = (at) => new Date(at).toLocaleString(locale);
    const duration = (value) => value ? `${value.estimated ? strings.estimated : ''}${fmt.format(Math.round(value.value))} ms` : '—';
    const choices = (key) => [...new Set(rows.map((row) => row[key]).filter(Boolean))].sort((a, b) => a.localeCompare(b)).map((value) => [value, value]);
    const options = { device: devices, project: choices('project'), model: choices('model'),
      period: [['1', strings.today], ['7', strings.week]], result: ['failed', 'slow', 'completed', 'running', 'interrupted', 'unknown'].map((key) => [key, strings[key]]) };
    for (const [field, { title, select }] of selectors) {
      title.textContent = strings[field];
      const entries = [['', strings.all], ...options[field]];
      if (filters[field] && !entries.some(([value]) => value === filters[field])) entries.push([filters[field], filters[field]]);
      select.replaceChildren(...entries.map(([value, label]) => { const option = element('option', label); option.value = value; return option; }));
      select.value = filters[field] ?? '';
    }
    const oldest = rows.length ? date(Math.min(...rows.map(rowTime))) : '—';
    find('h2').textContent = strings.title;
    find('[data-coverage]').textContent = `${strings.coverage} ${strings.oldest} · ${oldest}`;
    find('[data-status]').textContent = error ? strings.unavailable : chosen.length ? '' : strings.empty;
    const totals = summarizeRequests(chosen);
    find('.xtools-request-totals').replaceChildren(...[
      ['requests', display(totals.steps)], ['errors', display(totals.failed)], ['tokens', display(totals.tokens)],
      ['cache', totals.cache === undefined ? '—' : `${totals.cache.toFixed(1)}%`],
    ].map(([label, value]) => { const card = document.createElement('div'); card.append(element('dt', strings[label]), element('dd', value)); return card; }));
    find('thead tr').replaceChildren(...['time', 'device', 'project', 'model', 'result', 'first', 'stream', 'output', 'open'].map((key) => element('th', strings[key])));
    page = Math.min(page, Math.max(0, Math.ceil(chosen.length / pageSize) - 1));
    find('tbody').replaceChildren(...chosen.slice(page * pageSize, (page + 1) * pageSize).map((row) => {
      const tr = document.createElement('tr');
      const device = deviceState.get(row.device ?? '@local');
      const result = [row.kind !== 'step' ? strings[row.kind] : '', strings[row.outcome] ?? strings.unknown,
        row.errorCode ?? row.reason, row.http ? `HTTP ${row.http}` : '', row.reverted ? strings.reverted : ''].filter(Boolean).join(' · ');
      for (const value of [date(rowTime(row)), row.device ? device.name : strings.local, row.project ?? '—', row.model ?? '—',
        result, duration(row.first), duration(row.stream), display(row.usage?.output)]) tr.append(element('td', value));
      if (row.agent !== 'main') tr.children[4].append(element('small', row.agent));
      const cell = document.createElement('td');
      const button = element('button', strings.open);
      button.type = 'button';
      button.disabled = Boolean(row.device && !device.online);
      if (button.disabled) button.title = strings.offline;
      button.onclick = () => openSession(row.device ? remoteId(remoteHost(row.account, row.device), row.session) : row.session);
      cell.append(button);
      tr.append(cell);
      return tr;
    }));
    for (const key of ['previous', 'next', 'refresh']) {
      const button = find(`[data-${key}]`);
      button.className = 'xtools-workspace-button';
      button.textContent = strings[key];
      button.disabled = key === 'previous' ? page === 0 : key === 'next' ? (page + 1) * pageSize >= chosen.length : false;
    }
  }

  async function refresh() {
    if (!visible) return pending;
    const scope = identity();
    const key = JSON.stringify(scope);
    if (key !== readKey) { readKey = key; rows = []; page = 0; paint(); }
    if (pending) return pending;
    pending = Promise.resolve().then(() => read(scope)).then((data) => {
      if (JSON.stringify(identity()) !== key) return;
      rows = data.rows;
      error = false;
    }).catch(() => { error = true; }).finally(() => {
      pending = undefined;
      if (key !== JSON.stringify(identity())) void refresh();
      else paint();
    });
    return pending;
  }

  find('[data-previous]').onclick = () => { page--; paint(); };
  find('[data-next]').onclick = () => { page++; paint(); };
  find('[data-refresh]').onclick = () => { void refresh(); };
  return {
    root,
    visible(open) {
      if (visible === open) return;
      visible = open;
      if (open) { void refresh(); timer = window.setInterval(refresh, 3000); }
      else window.clearInterval(timer);
    },
    render() { if (visible && JSON.stringify(identity()) !== readKey) void refresh(); paint(); },
  };
}
