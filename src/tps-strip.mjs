import { lineIcon } from './native-ui.mjs';
import { formatGenerationRate, generationRate } from './tps.mjs';
import { missingStreamingTiming } from './request-metrics.mjs';
import { timingLabel } from './request-page.mjs';

const copy = {
  zh: {
    cache: '缓存命中', context: '上下文占用', inputTokens: '输入 Token', details: '固定生成指标详情',
    cacheTokens: '缓存读取 / 写入', openContext: '查看上下文用量',
    speed: '生成速度', firstToken: '主机首响应', cacheHit: '缓存命中率', outputTokens: '输出 Token', waiting: '当前会话还没有速度样本。',
    liveSpeed: '实时估算', waitingForStream: '正在等待足够的流式输出…',
    liveDetail: '根据收到的回答和思考文本估算。',
    previous: '上一请求', previousSpeed: '上一请求生成速度',
    measured: (seconds) => `从首字到请求结束用时 ${seconds} 秒。`,
    recorded: (seconds) => `Kimi 记录的流式耗时为 ${seconds} 秒，已核对本次请求的内容时间。`,
    stream: (seconds) => `根据连续输出估算，首段至结束用时 ${seconds} 秒。`,
    average: (seconds) => `全程均速按本次输出 Token 除以步骤总耗时 ${seconds} 秒计算，包含首字等待。`,
    unsuccessful: '请求失败或中断，未计算速度。', noOutput: '缺少有效的输出 Token 数。', noTime: '缺少本次请求的完整计时。',
  },
  en: {
    cache: 'Cache hit', context: 'Context used', inputTokens: 'Input tokens', details: 'Pin generation details',
    cacheTokens: 'Cache read / write', openContext: 'View context usage',
    speed: 'Generation speed', firstToken: 'Host first response', cacheHit: 'Cache hit rate', outputTokens: 'Output tokens',
    waiting: 'No speed sample for this chat yet.',
    liveSpeed: 'Live estimate', waitingForStream: 'Waiting for enough streaming output…',
    liveDetail: 'Estimated from streamed answers and reasoning text.',
    previous: 'Previous request', previousSpeed: 'Previous request speed',
    measured: (seconds) => `${seconds} seconds from first output to request end.`,
    recorded: (seconds) => `Kimi recorded ${seconds} seconds of streaming, verified against this request’s content timestamps.`,
    stream: (seconds) => `Estimated from continuous output over ${seconds} seconds, starting with the first chunk.`,
    average: (seconds) => `Average over the full ${seconds}-second step, including the wait for the first token.`,
    unsuccessful: 'The request failed or was interrupted.', noOutput: 'No valid output token count.', noTime: 'This request has incomplete timing data.',
  },
};

const number = { zh: new Intl.NumberFormat('zh'), en: new Intl.NumberFormat('en') };

export function generationReadout(meter, id, locale, active = false) {
  const labels = copy[locale];
  const history = meter?.history(id) ?? [];
  const sample = history[0];
  const live = meter?.live(id);
  const generating = live !== undefined || meter?.running(id) || active;
  const empty = { badge: '— TPS', speedLabel: labels.speed, firstToken: '—', cacheHit: '—', tokens: '—', history };
  if (live?.tps !== undefined) {
    const rate = { kind: 'live', tps: live.tps };
    const badge = formatGenerationRate(rate, locale);
    return { ...empty, badge, rate, speed: `${badge} · ${labels.liveSpeed}`, detail: labels.liveDetail, sampleDetail: labels.liveDetail };
  }
  const rate = generationRate(sample);
  if (generating && !rate) {
    return { ...empty, speed: labels.waitingForStream, detail: labels.waitingForStream };
  }
  if (!sample) return { ...empty, speed: `— · ${missingStreamingTiming(locale)}`, detail: labels.waiting };
  const speed = formatGenerationRate(rate, locale);
  const sampleDetail = rate ? labels[rate.kind]((rate.ms / 1_000).toFixed(2))
    : sample.unsuccessful ? labels.unsuccessful : sample.tokens > 0 ? labels.noTime : labels.noOutput;
  const ms = sample.firstTokenMs;
  const latency = ms === undefined ? '—' : ms < 1_000 ? `${Math.round(ms)} ms` : `${(ms / 1_000).toFixed(2)} s`;
  return {
    rate, sample, previous: generating,
    badge: generating ? `${labels.previous} · ${speed}` : speed,
    speedLabel: generating ? labels.previousSpeed : labels.speed,
    speed,
    sampleDetail,
    detail: sampleDetail,
    firstToken: ms !== undefined && sample.firstTokenEstimated ? `≈ ${latency}` : latency,
    firstTokenLabel: timingLabel(sample.firstKind, locale),
    cacheHit: sample.cacheHitRate === undefined ? '—' : `${sample.cacheHitRate.toFixed(1)}%`,
    tokens: sample.tokens === undefined ? '—' : number[locale].format(sample.tokens),
    history,
  };
}

const known = value => Number.isFinite(value) && value >= 0;
const rounded = value => Number(value.toFixed(1));

function shortCount(value) {
  if (!known(value)) return '—';
  // Match the composer's binary token units and rounding at 100K.
  const k = value / 1024;
  if (k >= 1024) return rounded(k / 1024) + 'M';
  return k >= 1 ? (k >= 100 ? Math.round(k) : rounded(k)) + 'K' : String(value);
}

// Context belongs to the active session's native ring. All request fields
// come from the displayed sample, which can be absent during a live estimate.
export function stripValues(view, locale) {
  const labels = copy[locale];
  const format = value => known(value) ? number[locale].format(value) : '—';
  const { rate, sample, contextTokens, contextLimit: limit } = view;
  // Before the session loads, Kimi initializes both counters to zero.
  const used = contextTokens > 0 || limit > 0 ? contextTokens : undefined;
  const ms = sample?.firstTokenMs;
  const first = !known(ms) ? '—' : (sample.firstTokenEstimated ? '≈ ' : '') +
    (ms < 1000 ? Math.round(ms) + 'ms' : rounded(ms / 1000) + 's');
  const speed = rate ? formatGenerationRate(rate, locale, 'tok/s') : '— tok/s';
  const cache = known(sample?.cacheHitRate) ? rounded(sample.cacheHitRate) + '%' : '—';
  const fraction = known(used) && limit > 0 ? Math.min(100, Math.ceil(used / limit * 100)) : undefined;
  return {
    ttft: 'TTFT ' + first,
    speed: view.previous ? labels.previous + ' · ' + speed : speed,
    context: shortCount(used),
    cache: labels.cache + ' ' + cache,
    contextDetail: fraction === undefined ? format(used) : format(used) + ' / ' + format(limit) + ' (' + fraction + '%)',
    input: format(sample?.inputTokens),
    cacheTokens: format(sample?.cacheRead) + ' / ' + format(sample?.cacheWrite),
  };
}

let tooltipId = 0;

export function createTpsStrip(app, scope) {
  const doc = app.ownerDocument;
  const strip = doc.createElement('div');
  strip.className = 'xtools-tps';
  const id = 'xtools-tps-details-' + ++tooltipId;
  strip.innerHTML = `
    <span class="xtools-tps-pair">
      <span data-icon="target"><span data-field="ttft"></span></span>
      <span data-icon="bolt"><span data-field="speed"></span></span>
    </span>
    <span class="xtools-tps-pair">
      <button type="button" data-icon="database"><span data-field="context"></span></button>
      <span class="xtools-tps-end">
        <span data-icon="archive"><span data-field="cache"></span></span>
        <button type="button" data-icon="time" aria-pressed="false" aria-describedby="${id}"></button>
      </span>
    </span>
    <span class="xtools-tps-tooltip" role="tooltip" id="${id}">
      <span class="xtools-tps-metrics"></span>
      <span class="xtools-tps-detail"></span>
    </span>`;
  for (const slot of strip.querySelectorAll('[data-icon]')) slot.prepend(lineIcon(doc, slot.dataset.icon));
  const context = strip.querySelector('[data-icon="database"]');
  const pin = strip.querySelector('[data-icon="time"]');
  const detail = strip.querySelector('.xtools-tps-detail');
  const grid = strip.querySelector('.xtools-tps-metrics');
  const fields = Object.fromEntries([...strip.querySelectorAll('[data-field]')].map(el => [el.dataset.field, el]));
  const rows = ['speed', 'firstToken', 'context', 'cacheHit', 'inputTokens', 'outputTokens', 'cacheTokens'];
  for (const key of rows) {
    const label = doc.createElement('span');
    const value = doc.createElement('strong');
    grid.append(label, value);
    fields[key + 'Label'] = label;
    fields[key + 'Value'] = value;
  }
  const trigger = () => strip.previousElementSibling?.querySelector('button.ctx-group[aria-haspopup="dialog"]:enabled');
  const unpin = () => pin.setAttribute('aria-pressed', 'false');
  const dismiss = () => { unpin(); strip.dataset.dismissed = ''; };
  const reset = () => strip.removeAttribute('data-dismissed');
  scope.listen(strip, 'pointerenter', reset);
  scope.listen(strip, 'focusin', reset);
  scope.listen(strip, 'focusout', event => {
    if (!strip.contains(event.relatedTarget)) unpin();
  });
  scope.listen(doc, 'keydown', event => {
    if (event.key === 'Escape' && strip.matches(':hover, :focus-within, :has([aria-pressed="true"])')) dismiss();
  });
  scope.listen(pin, 'click', () => {
    if (pin.getAttribute('aria-pressed') === 'true') return dismiss();
    reset();
    pin.setAttribute('aria-pressed', 'true');
  });
  scope.listen(context, 'click', () => {
    dismiss();
    trigger()?.click();
  });
  scope.own(() => strip.remove());

  return (view, locale) => {
    const card = [...app.querySelectorAll('.composer > .composer-card')].find(el => !el.closest('.sc-composer'));
    if (!card) return strip.remove();
    if (strip.previousElementSibling !== card) {
      unpin();
      card.after(strip);
    }
    const labels = copy[locale];
    const values = stripValues(view, locale);
    const set = (node, value) => { if (node.textContent !== value) node.textContent = value; };
    for (const name of ['ttft', 'speed', 'context', 'cache']) set(fields[name], values[name]);
    const details = { ...view, context: values.contextDetail, inputTokens: values.input,
      outputTokens: view.tokens, cacheTokens: values.cacheTokens };
    for (const key of rows) {
      set(fields[key + 'Label'], view[key + 'Label'] ?? labels[key]);
      set(fields[key + 'Value'], details[key]);
    }
    set(detail, view.sampleDetail ?? '');
    const disabled = !trigger();
    if (context.disabled !== disabled) context.disabled = disabled;
    context.setAttribute('aria-label', (context.disabled ? labels.context : labels.openContext) + ' · ' + values.contextDetail);
    pin.setAttribute('aria-label', labels.details);
  };
}
