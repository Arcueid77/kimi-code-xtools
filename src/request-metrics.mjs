export const usageFields = ['input_other', 'input_cache_creation', 'input_cache_read', 'output'];
export const timingFields = ['first_token_ms', 'server_first_token_ms', 'stream_ms', 'request_build_ms',
  'server_decode_ms', 'client_consume_ms', 'client_blocked_ms'];
export const measuredFirstKinds = ['attempt-first', 'sent-first'];
export const firstKinds = [...measuredFirstKinds, 'observed-first', 'legacy'];

export const measurement = (value) => Number.isFinite(value) && value >= 0 ? value : undefined;
export const timestamp = (value) => measurement(Date.parse(value));

export function measuredFields(source, fields) {
  return Object.fromEntries(fields.flatMap((key) => measurement(source?.[key]) === undefined ? [] : [[key, source[key]]]));
}

const timing = (value, kind) => measurement(value) === undefined ? undefined : {
  value, kind, estimated: kind.startsWith('observed-'),
};

function pairedTiming(value, kind, output) {
  const sample = { value, kind, estimated: false, output };
  return requestSpeed(sample, kind) === undefined ? undefined : sample;
}

export function stepMetrics(debug, step, firstOutput) {
  const timings = measuredFields(debug?.timing, timingFields);
  const reported = measuredFields(debug?.usage, usageFields);
  const usage = { ...measuredFields(step?.usage, usageFields), ...reported };
  const usageSources = Object.fromEntries(Object.keys(usage).map((key) => [key, Object.hasOwn(reported, key) ? 'debug' : 'step']));
  const started = timestamp(step?.started_at);
  // Only pair measurements reported together in one model request's debug payload.
  const stream = pairedTiming(timings.stream_ms, 'attempt-stream', reported.output);
  return {
    timings, usage, usageSources,
    first: timing(timings.first_token_ms, 'attempt-first') ?? timing(firstOutput - started, 'observed-first'),
    sentFirst: timing(timings.server_first_token_ms, 'sent-first'),
    stream,
    attempt: stream && pairedTiming(timings.first_token_ms + stream.value, 'attempt-total', stream.output),
  };
}

export function firstResponse(record) {
  if (record.first?.kind === 'attempt-first') return record.first;
  return record.sentFirst ?? record.first;
}

export function unsuccessfulRequest(report) {
  return report?.outcome === 'failed' || report?.outcome === 'interrupted' ||
    report?.finish_reason === 'error' || report?.finish_reason === 'interrupted';
}

export function inputTokens(usage) {
  const counts = usageFields.slice(0, 3).map((key) => measurement(usage?.[key]));
  return counts.every((value) => value !== undefined) ? counts.reduce((sum, value) => sum + value, 0) : undefined;
}

export function outputSpeed(output, duration) {
  return measurement(output) > 0 && measurement(duration) > 0 ? measurement(output / duration * 1000) : undefined;
}

export function requestSpeed(timing, kind = 'attempt-stream') {
  if (timing?.kind === kind && timing.estimated === false) return outputSpeed(timing.output, timing.value);
}

export function missingStreamingTiming(locale) {
  return locale === 'zh' ? '缺少实测计时' : 'Measured streaming time unavailable';
}

export function formatTps(speed, locale) {
  return speed === undefined ? '—' : new Intl.NumberFormat(locale, { maximumFractionDigits: 1 }).format(speed);
}
