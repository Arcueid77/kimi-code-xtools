import { createPatchManager } from './patch-manager.mjs';

const meterEvents = new Set(['turns', 'item.started', 'item.ended', 'turn.updated', 'turns.removed']);
const typeHint = /"type"\s*:\s*"(?:turns|item\.(?:started|ended)|turn\.updated|turns\.removed)"/;
const minStreamMs = 50;
const maxSessions = 64;
const maxTrackedSteps = 128;
const maxRequests = 24;

function cacheHitRate(usage) {
  const inputs = [usage?.input_other, usage?.input_cache_creation, usage?.input_cache_read];
  if (inputs.some((value) => !Number.isFinite(value) || value < 0)) return undefined;
  const total = inputs.reduce((sum, value) => sum + value, 0);
  return total > 0 ? usage.input_cache_read * 100 / total : undefined;
}

function makeSample(turnId, stepIndex, at, usage, streamMs, firstTokenMs, estimated) {
  const tokens = usage?.output;
  if (!Number.isFinite(tokens) || tokens <= 0 || !Number.isFinite(streamMs) || streamMs < minStreamMs) {
    return null;
  }
  return {
    turnId, stepIndex, at, tokens, streamMs, tps: tokens * 1_000 / streamMs, estimated,
    firstTokenMs: Number.isFinite(firstTokenMs) && firstTokenMs >= 0 ? firstTokenMs : undefined,
    firstTokenEstimated: estimated,
    cacheHitRate: cacheHitRate(usage),
  };
}

function exactSample(item, turnId, time) {
  const debug = item?.debug;
  return makeSample(turnId, item?.step_index, Date.parse(time ?? item?.created_at) || 0,
    debug?.usage, debug?.timing?.stream_ms, debug?.timing?.first_token_ms ?? debug?.timing?.server_first_token_ms, false);
}

function estimateSample(turnId, step, start) {
  const end = Date.parse(step?.ended_at);
  return makeSample(turnId, step?.index, end, step?.usage, end - start, start - Date.parse(step?.started_at), true);
}

function contentTime(item) {
  return item?.type === 'assistant_message' || item?.type === 'reasoning' ? Date.parse(item.created_at) : NaN;
}

function samplesInTurn(turn) {
  const items = Array.isArray(turn.items) ? turn.items : [];
  const steps = Array.isArray(turn.steps) ? turn.steps : [];
  const byIndex = new Map(steps.map((step) => [step.index, step]));
  const samples = new Map();
  const starts = new Map();
  for (const item of items) {
    const exact = exactSample(item, turn.turn_id, byIndex.get(item.step_index)?.ended_at ?? turn.ended_at);
    if (exact) samples.set(item.step_index, exact);
    const start = contentTime(item);
    if (Number.isFinite(start)) starts.set(item.step_index, Math.min(start, starts.get(item.step_index) ?? start));
  }
  for (const step of steps) {
    if (samples.has(step.index)) continue;
    const estimate = estimateSample(turn.turn_id, step, starts.get(step.index));
    if (estimate) samples.set(step.index, estimate);
  }
  return samples.values();
}

export function createTpsMeter(onChange) {
  const samples = new Map();
  const starts = new Map();

  function record(sessionId, sample) {
    if (!sample) return;
    const history = samples.get(sessionId) ?? [];
    const index = history.findIndex((known) => known.turnId === sample.turnId && known.stepIndex === sample.stepIndex);
    if (index !== -1) {
      const previous = history[index];
      const preferred = previous.estimated && !sample.estimated ? sample : previous;
      const other = preferred === previous ? sample : previous;
      const first = other.firstTokenMs !== undefined &&
        (preferred.firstTokenMs === undefined || (preferred.firstTokenEstimated && !other.firstTokenEstimated))
        ? other : preferred;
      const rate = preferred.cacheHitRate ?? other.cacheHitRate;
      if (preferred === previous && first === previous && rate === previous.cacheHitRate) return;
      history[index] = { ...preferred, firstTokenMs: first.firstTokenMs, firstTokenEstimated: first.firstTokenEstimated, cacheHitRate: rate };
    } else {
      if (history.length === maxRequests && sample.at < history[0].at) return;
      history.push(sample);
    }
    history.sort((left, right) => left.at - right.at);
    if (history.length > maxRequests) history.splice(0, history.length - maxRequests);
    samples.delete(sessionId);
    samples.set(sessionId, history);
    if (samples.size > maxSessions) samples.delete(samples.keys().next().value);
    onChange();
  }

  function noteContent(sessionId, turnId, item) {
    const at = contentTime(item);
    if (!Number.isFinite(at) || !Number.isInteger(item.step_index)) return;
    const key = `${sessionId}\0${turnId}\0${item.step_index}`;
    starts.set(key, Math.min(at, starts.get(key) ?? at));
    if (starts.size > maxTrackedSteps) starts.delete(starts.keys().next().value);
  }

  return {
    sample: (sessionId) => samples.get(sessionId)?.at(-1),
    history: (sessionId) => [...(samples.get(sessionId) ?? [])].reverse(),
    observe(message) {
      if (typeof message !== 'string' || !typeHint.test(message)) return;
      let frame;
      try {
        frame = JSON.parse(message);
      } catch {
        return;
      }
      const event = meterEvents.has(frame?.type) ? frame : frame?.payload;
      const sessionId = event?.session_id ?? frame?.session_id;
      const agentId = event?.agent_id ?? frame?.agent_id;
      if (!sessionId || agentId !== 'main') return;

      if (event.type === 'item.started' || event.type === 'item.ended') {
        noteContent(sessionId, event.turn_id, event.item);
        if (event.type === 'item.ended') record(sessionId, exactSample(event.item, event.turn_id, event.event_created_at));
      } else if (event.type === 'turn.updated' && event.step) {
        // Normal conversations omit the optional request debug fields. Use the
        // first visible model output and the engine's step-end timestamp instead.
        const key = `${sessionId}\0${event.turn_id}\0${event.step.index}`;
        record(sessionId, estimateSample(event.turn_id, event.step, starts.get(key)));
        starts.delete(key);
      } else if (event.type === 'turns' && Array.isArray(event.turns)) {
        for (const turn of event.turns.slice(-maxRequests)) for (const sample of samplesInTurn(turn)) record(sessionId, sample);
      } else if (event.type === 'turns.removed') {
        const history = samples.get(sessionId);
        if (!history || !Array.isArray(event.turn_ids)) return;
        const remaining = history.filter((sample) => !event.turn_ids.includes(sample.turnId));
        if (remaining.length === history.length) return;
        if (remaining.length) samples.set(sessionId, remaining);
        else samples.delete(sessionId);
        onChange();
      }
    },
  };
}

export function observeKapSocket(window, meter, patches = createPatchManager(window)) {
  return patches.registerSocket({
    feature: 'metrics.generation', name: 'generation-events',
    match(target) {
      const url = new URL(target, window.location?.href);
      return ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) && url.pathname === '/api/v1/ws';
    },
    observe(socket, { scope }) { scope.listen(socket, 'message', (event) => meter.observe(event.data)); },
  });
}
