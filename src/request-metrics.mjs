export const usageFields = ['input_other', 'input_cache_creation', 'input_cache_read', 'output'];
export const timingFields = ['first_token_ms', 'server_first_token_ms', 'stream_ms', 'request_build_ms',
  'server_decode_ms', 'client_consume_ms', 'client_blocked_ms'];
export const firstKinds = ['attempt-first', 'sent-first', 'observed-first', 'legacy'];

export const measurement = (value) => Number.isFinite(value) && value >= 0 ? value : undefined;
export const timestamp = (value) => measurement(Date.parse(value));

export function measuredFields(source, fields) {
  return Object.fromEntries(fields.flatMap((key) => measurement(source?.[key]) === undefined ? [] : [[key, source[key]]]));
}

const timing = (value, kind) => measurement(value) === undefined ? undefined : {
  value, kind, estimated: kind.startsWith('observed-'),
};

export function stepMetrics(debug, step, firstOutput) {
  const timings = measuredFields(debug?.timing, timingFields);
  const reported = measuredFields(debug?.usage, usageFields);
  const usage = { ...measuredFields(step?.usage, usageFields), ...reported };
  const usageSources = Object.fromEntries(Object.keys(usage).map((key) => [key, Object.hasOwn(reported, key) ? 'debug' : 'step']));
  const started = timestamp(step?.started_at);
  const ended = timestamp(step?.ended_at);
  return {
    timings, usage, usageSources,
    first: timing(timings.first_token_ms, 'attempt-first') ?? timing(firstOutput - started, 'observed-first'),
    sentFirst: timing(timings.server_first_token_ms, 'sent-first'),
    stream: timing(timings.stream_ms, 'attempt-stream') ?? timing(ended - firstOutput, 'observed-stream'),
    attempt: timing(timings.first_token_ms + timings.stream_ms, 'attempt-total'),
  };
}

export function firstResponse(record) {
  if (record.first?.kind === 'attempt-first') return record.first;
  return record.sentFirst ?? record.first;
}

export function inputTokens(usage) {
  const counts = usageFields.slice(0, 3).map((key) => measurement(usage?.[key]));
  return counts.every((value) => value !== undefined) ? counts.reduce((sum, value) => sum + value, 0) : undefined;
}

export function outputSpeed(output, duration) {
  return measurement(output) > 0 && measurement(duration) >= 50 ? output * 1000 / duration : undefined;
}
