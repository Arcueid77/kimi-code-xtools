const meterEvents = new Set(['turns', 'item.started', 'item.ended', 'turn.updated', 'turns.removed']);
const typeHint = /"type"\s*:\s*"(?:turns|item\.(?:started|ended)|turn\.updated|turns\.removed)"/;
const minStreamMs = 50;
const maxSessions = 64;
const maxTrackedSteps = 128;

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

function lastInTurn(turn) {
  const items = Array.isArray(turn.items) ? turn.items : [];
  if (Array.isArray(turn.steps)) {
    for (const step of [...turn.steps].reverse()) {
      const requestItems = items.filter((item) => item.step_index === step.index);
      for (const item of [...requestItems].reverse()) {
        const exact = exactSample(item, turn.turn_id, step.ended_at);
        if (exact) return exact;
      }
      const starts = requestItems.map(contentTime).filter(Number.isFinite);
      const estimate = estimateSample(turn.turn_id, step, Math.min(...starts));
      if (estimate) return estimate;
    }
  }
  for (const item of [...items].reverse()) {
    const sample = exactSample(item, turn.turn_id, item.created_at ?? turn.ended_at);
    if (sample) return sample;
  }
  return null;
}

export function createTpsMeter(onChange) {
  const samples = new Map();
  const starts = new Map();

  function record(sessionId, sample) {
    if (!sample) return;
    const previous = samples.get(sessionId);
    const sameRequest = previous !== undefined && previous.turnId === sample.turnId && previous.stepIndex === sample.stepIndex;
    if (sameRequest) {
      const preferred = previous.estimated && !sample.estimated ? sample : previous;
      const other = preferred === previous ? sample : previous;
      const first = other.firstTokenMs !== undefined &&
        (preferred.firstTokenMs === undefined || (preferred.firstTokenEstimated && !other.firstTokenEstimated))
        ? other : preferred;
      const rate = preferred.cacheHitRate ?? other.cacheHitRate;
      if (preferred === previous && first === previous && rate === previous.cacheHitRate) return;
      sample = { ...preferred, firstTokenMs: first.firstTokenMs, firstTokenEstimated: first.firstTokenEstimated, cacheHitRate: rate };
    } else if (previous?.at > sample.at) {
      return;
    }
    samples.delete(sessionId);
    samples.set(sessionId, sample);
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
    sample: (sessionId) => samples.get(sessionId),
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
        for (const turn of [...event.turns].reverse()) {
          const sample = lastInTurn(turn);
          if (sample) {
            record(sessionId, sample);
            return;
          }
        }
      } else if (event.type === 'turns.removed' && event.turn_ids?.includes(samples.get(sessionId)?.turnId)) {
        samples.delete(sessionId);
        onChange();
      }
    },
  };
}

export function observeKapSocket(window, meter) {
  const NativeWebSocket = window.WebSocket;
  if (!NativeWebSocket) return;
  window.WebSocket = new Proxy(NativeWebSocket, {
    construct(target, args, newTarget) {
      const socket = Reflect.construct(target, args, newTarget);
      const url = new URL(socket.url);
      const local = ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
      if (local && url.pathname === '/api/v1/ws') {
        socket.addEventListener('message', (event) => meter.observe(event.data));
      }
      return socket;
    },
  });
}
