import { createPatchManager } from './patch-manager.mjs';
import { firstResponse, inputTokens, requestSpeed, stepMetrics, timestamp } from './request-metrics.mjs';

const meterEvents = new Set(['turns', 'item.started', 'item.ended', 'turn.updated', 'turn.ended', 'turns.removed']);
const typeHint = /"type"\s*:\s*"(?:turns|item\.(?:started|ended)|turn\.(?:updated|ended)|turns\.removed)"/;
const maxSessions = 64;
const maxTrackedSteps = 128;
const maxRequests = 24;
const requestItemId = /^([a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}):/i;

function cacheHitRate(usage) {
  const total = inputTokens(usage);
  return total > 0 ? usage.input_cache_read * 100 / total : undefined;
}

function makeSample(turnId, stepIndex, at, metrics, requestId) {
  if (typeof turnId !== 'string' || !Number.isInteger(stepIndex)) return null;
  const { usage, stream, first, sentFirst } = metrics;
  const tokens = stream?.output ?? usage.output;
  const response = firstResponse(metrics);
  const cache = cacheHitRate(usage);
  if (tokens === undefined && !response && cache === undefined) return null;
  return {
    turnId, stepIndex, at, requestId, tokens, streamMs: stream?.value, tps: requestSpeed(stream),
    first, sentFirst, firstTokenMs: response?.value, firstTokenEstimated: response?.estimated, firstKind: response?.kind,
    cacheHitRate: cache,
  };
}

function itemSample(item, turnId, time) {
  return makeSample(turnId, item.step_index, timestamp(time ?? item.created_at) ?? 0, stepMetrics(item.debug),
    requestItemId.exec(item.item_id)?.[1]);
}

function contentTime(item) {
  return item?.type === 'assistant_message' || item?.type === 'reasoning' ? Date.parse(item.created_at) : NaN;
}

function* samplesInTurn(turn) {
  const items = Array.isArray(turn.items) ? turn.items : [];
  const steps = Array.isArray(turn.steps) ? turn.steps : [];
  const byIndex = new Map(steps.map((step) => [step.index, step]));
  const starts = new Map();
  const requests = new Map();
  for (const item of items) {
    if (item?.debug) yield itemSample(item, turn.turn_id, byIndex.get(item.step_index)?.ended_at ?? turn.ended_at);
    const requestId = requestItemId.exec(item?.item_id)?.[1];
    if (requestId) requests.set(item.step_index, requestId);
    const start = contentTime(item);
    if (Number.isFinite(start)) starts.set(item.step_index, Math.min(start, starts.get(item.step_index) ?? start));
  }
  for (const step of steps) {
    const at = timestamp(step.ended_at ?? turn.ended_at);
    if (at !== undefined) yield makeSample(turn.turn_id, step.index, at, stepMetrics(undefined, step, starts.get(step.index)),
      requests.get(step.index));
  }
}

export function createTpsMeter(onChange) {
  const samples = new Map();
  // Live turn summaries can omit items, so retain the request ID from the streamed item.
  const observedSteps = new Map();

  function record(sessionId, sample) {
    if (!sample) return;
    const history = samples.get(sessionId) ?? [];
    const index = history.findIndex((known) => known.turnId === sample.turnId && known.stepIndex === sample.stepIndex);
    if (index !== -1) {
      const previous = history[index];
      if (sample.requestId && previous.requestId && sample.requestId !== previous.requestId) {
        if (sample.at < previous.at) return;
        history[index] = sample;
      } else {
        const preferred = sample.tps !== undefined || previous.tps === undefined ? sample : previous;
        const other = preferred === previous ? sample : previous;
        const first = other.first && (!preferred.first || (preferred.first.estimated && !other.first.estimated))
          ? other.first : preferred.first;
        const sentFirst = preferred.sentFirst ?? other.sentFirst;
        const response = firstResponse({ first, sentFirst });
        const merged = { ...preferred, at: Math.max(previous.at, sample.at),
          requestId: preferred.requestId ?? other.requestId, tokens: preferred.tokens ?? other.tokens,
          first, sentFirst, firstTokenMs: response?.value, firstTokenEstimated: response?.estimated,
          firstKind: response?.kind, cacheHitRate: preferred.cacheHitRate ?? other.cacheHitRate };
        if (JSON.stringify(merged) === JSON.stringify(previous)) return;
        history[index] = merged;
      }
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

  function noteItem(sessionId, turnId, item) {
    const at = contentTime(item);
    const requestId = requestItemId.exec(item?.item_id)?.[1];
    if (!Number.isInteger(item?.step_index) || (!requestId && !Number.isFinite(at))) return;
    const key = `${sessionId}\0${turnId}\0${item.step_index}`;
    const previous = observedSteps.get(key);
    const sameRequest = !requestId || !previous?.requestId || previous.requestId === requestId;
    const first = sameRequest ? previous?.first : undefined;
    observedSteps.set(key, {
      requestId: requestId ?? previous?.requestId,
      first: Number.isFinite(at) ? Math.min(at, first ?? at) : first,
    });
    if (observedSteps.size > maxTrackedSteps) observedSteps.delete(observedSteps.keys().next().value);
  }

  return {
    clear() { samples.clear(); observedSteps.clear(); },
    sample: (sessionId) => samples.get(sessionId)?.at(-1),
    history: (sessionId) => [...(samples.get(sessionId) ?? [])].reverse(),
    applyTiming(sessionId, requestId, debug) {
      const sample = samples.get(sessionId)?.at(-1);
      if (!requestId || sample?.requestId !== requestId || sample.tps !== undefined) return;
      const metrics = stepMetrics(debug);
      if (!metrics.stream || (sample.tokens !== undefined && sample.tokens !== metrics.stream.output)) return;
      record(sessionId, makeSample(sample.turnId, sample.stepIndex, sample.at, metrics, requestId));
    },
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
        noteItem(sessionId, event.turn_id, event.item);
        if (event.type === 'item.ended' && event.item?.debug) record(sessionId, itemSample(event.item, event.turn_id, event.event_created_at));
      } else if (event.type === 'turn.updated' && event.step) {
        const at = timestamp(event.step.ended_at);
        if (at === undefined) return;
        const key = `${sessionId}\0${event.turn_id}\0${event.step.index}`;
        const step = observedSteps.get(key);
        record(sessionId, makeSample(event.turn_id, event.step.index, at,
          stepMetrics(undefined, event.step, step?.first), step?.requestId));
        observedSteps.delete(key);
      } else if (event.type === 'turn.ended' && event.turn) {
        for (const sample of samplesInTurn(event.turn)) record(sessionId, sample);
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
