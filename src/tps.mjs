import { createPatchManager } from './patch-manager.mjs';
import { firstResponse, formatTps, inputTokens, outputSpeed, stepMetrics, timestamp, unsuccessfulRequest } from './request-metrics.mjs';

const meterEvents = new Set(['turns', 'item.started', 'item.ended', 'item.delta', 'item.removed',
  'turn.started', 'turn.updated', 'turn.ended', 'turns.removed']);
const typeHint = /"type"\s*:\s*"(?:turns(?:\.removed)?|item\.(?:started|ended|delta|removed)|turn\.(?:started|updated|ended))"/;
const maxSessions = 64;
const maxTrackedSteps = 128;
const maxRequests = 24;
const maxStreamItems = 128;
const requestItemId = /^([a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}):/i;
const streamedText = new Set(['assistant_message', 'reasoning']);
const eastAsianText = /[\p{Ideographic}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
const minMeasuredOutput = 100;
const minMeasuredDurationMs = 100;
const maxMeasuredTps = 10_000;
const minStreamSample = 750;
const minStreamPoints = 3;
const streamPointSpacing = 100;
const liveQuietTime = 3_000;
const liveRefreshInterval = 250;

function estimateTokens(text) {
  let count = 0;
  for (const character of text) count += eastAsianText.test(character) ? 1 : 0.25;
  return count;
}

export function generationSpeedUnavailable(locale) {
  return locale === 'zh' ? '生成速度不可测' : 'Generation speed unavailable';
}

export function formatMeasuredTps(tps) {
  return tps >= 1 ? String(Math.round(tps)) : tps.toFixed(1);
}

// Keep the displayed fallback separate from measured TPS and API timing trends.
export function generationRate(sample) {
  if (!sample || sample.unsuccessful) return;
  if (sample.tps !== undefined) return {
    kind: sample.recorded ? 'recorded' : 'measured', tps: sample.tps, ms: sample.streamMs,
  };
  if (!Number.isSafeInteger(sample.tokens)) return;
  const ms = sample.estimatedMs ?? sample.stepMs ?? sample.attemptMs;
  const tps = outputSpeed(sample.tokens, ms);
  if (tps !== undefined && tps <= maxMeasuredTps) return { kind: sample.estimatedMs ? 'stream' : 'average', tps, ms };
}

export function formatGenerationRate(rate, locale, unit = 'TPS') {
  if (!rate) return generationSpeedUnavailable(locale);
  if (rate.kind === 'measured' || rate.kind === 'recorded') return formatMeasuredTps(rate.tps) + ' ' + unit;
  const suffix = rate.kind === 'average' ? (locale === 'zh' ? ' · 均速' : ' · Avg') : '';
  return '≈ ' + formatTps(rate.tps, locale) + ' ' + unit + suffix;
}

function recordChunkTime(series, at, receivedAt) {
  if (at === undefined || at < series.lastAt || receivedAt < series.receivedAt) return false;
  if (series.firstAt === undefined) {
    series.firstAt = at;
    series.firstReceivedAt = receivedAt;
  }
  // Several frames unpacked in one burst are one observation of delivery.
  if (series.points === undefined || (at - series.pointAt >= streamPointSpacing && receivedAt - series.pointReceivedAt >= streamPointSpacing)) {
    series.pointAt = at;
    series.pointReceivedAt = receivedAt;
    series.points = (series.points ?? 0) + 1;
  }
  series.lastAt = at;
  series.receivedAt = receivedAt;
  return true;
}

function streamSpan(series) {
  const emitted = series.lastAt - series.firstAt;
  const received = series.receivedAt - series.firstReceivedAt;
  if (series.points >= minStreamPoints && Math.min(emitted, received) >= minStreamSample) return { emitted, received };
}

function completeSpan(observation) {
  if (!observation || observation.invalid || !observation.items.size ||
      [...observation.items.values()].some((item) => !item.ended) ||
      observation.largestChunk * 2 > observation.textLength) return;
  return streamSpan(observation);
}

function agreesWithDuration(span, duration) {
  // The duration also includes the final response frame. Allow delivery jitter.
  const tolerance = Math.max(100, Math.min(750, duration * 0.2));
  return Math.abs(span - duration) <= tolerance;
}

function corroboratesInterval(span, duration) {
  return span && agreesWithDuration(span.emitted, duration) && agreesWithDuration(span.received, duration);
}

function makeSample(turnId, stepIndex, at, metrics, requestId, unsuccessful = false, step) {
  if (typeof turnId !== 'string' || !Number.isInteger(stepIndex)) return null;
  const { usage, stream, first, sentFirst } = metrics;
  const tokens = stream?.output ?? usage.output;
  const response = firstResponse(metrics);
  const input = inputTokens(usage);
  const cache = input > 0 ? usage.input_cache_read * 100 / input : undefined;
  if (tokens === undefined && !response && cache === undefined && !unsuccessful) return null;
  // Take both endpoints and the count from one step. A turn can include many
  // requests and tool executions, so its timestamps are never a substitute.
  const duration = timestamp(step?.ended_at) - timestamp(step?.started_at);
  return {
    turnId, stepIndex, at, requestId, tokens, receivedStreamMs: stream?.value, unsuccessful,
    stepMs: duration > 0 && tokens > 0 ? duration : undefined, attemptMs: metrics.attempt?.value,
    first, sentFirst, firstTokenMs: response?.value, firstTokenEstimated: response?.estimated, firstKind: response?.kind,
    inputTokens: input, cacheHitRate: cache,
    cacheRead: usage.input_cache_read, cacheWrite: usage.input_cache_creation,
  };
}

function itemSample(item, turnId, time, step) {
  return makeSample(turnId, item.step_index, timestamp(time ?? item.created_at) ?? 0, stepMetrics(item.debug),
    requestItemId.exec(item.item_id)?.[1], unsuccessfulRequest(item) || unsuccessfulRequest(item.debug) || unsuccessfulRequest(step));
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
    const step = byIndex.get(item?.step_index);
    if (item?.debug) yield itemSample(item, turn.turn_id, step?.ended_at ?? turn.ended_at, step);
    const requestId = requestItemId.exec(item?.item_id)?.[1];
    if (requestId) requests.set(item.step_index, requestId);
    const start = contentTime(item);
    if (Number.isFinite(start)) starts.set(item.step_index, Math.min(start, starts.get(item.step_index) ?? start));
  }
  for (const step of steps) {
    const at = timestamp(step.ended_at ?? turn.ended_at);
    if (at !== undefined) yield makeSample(turn.turn_id, step.index, at, stepMetrics(undefined, step, starts.get(step.index)),
      requests.get(step.index), unsuccessfulRequest(step) || (step === steps.at(-1) && unsuccessfulRequest(turn)), step);
  }
}

export function createTpsMeter(onChange, { clock = () => performance.now() } = {}) {
  const samples = new Map();
  // Live turn summaries can omit items, so retain the request ID from the streamed item.
  const observedSteps = new Map();
  const liveSteps = new Map();
  const runningTurns = new Map();
  const stepKey = (sessionId, turnId, stepIndex) => `${sessionId}\0${turnId}\0${stepIndex}`;

  function setRunningTurn(sessionId, turnId) {
    if (runningTurns.get(sessionId) === turnId) return;
    runningTurns.delete(sessionId);
    if (turnId) runningTurns.set(sessionId, turnId);
    if (runningTurns.size > maxSessions) runningTurns.delete(runningTurns.keys().next().value);
    onChange();
  }

  function endLive(sessionId, turnId, stepIndex) {
    const live = liveSteps.get(sessionId);
    if (!live || (turnId !== undefined && live.turnId !== turnId) ||
        (stepIndex !== undefined && live.stepIndex !== stepIndex)) return;
    liveSteps.delete(sessionId);
    if (live.items.size) onChange();
  }

  function openLiveItem(sessionId, turnId, item, step, replay = false) {
    if (!streamedText.has(item?.type) || typeof item.item_id !== 'string' ||
        typeof turnId !== 'string' || !Number.isInteger(item.step_index) || item.status === 'ended') return;
    const requestId = requestItemId.exec(item.item_id)?.[1];
    let live = liveSteps.get(sessionId);
    if (live?.turnId !== turnId || live.stepIndex !== item.step_index ||
        (live.requestId && requestId && live.requestId !== requestId)) {
      live = { turnId, stepIndex: item.step_index, requestId, items: new Set(), window: {}, tokens: 0 };
      liveSteps.delete(sessionId);
      liveSteps.set(sessionId, live);
      if (liveSteps.size > maxSessions) liveSteps.delete(liveSteps.keys().next().value);
    }
    const firstItem = !live.items.size;
    live.items.add(item.item_id);
    if (step && requestId) {
      const stream = step.stream ??= { items: new Map(), invalid: Boolean(step.hasTool), textLength: 0, largestChunk: 0 };
      if (replay || stream.items.size >= maxStreamItems || stream.items.has(item.item_id)) stream.invalid = true;
      else stream.items.set(item.item_id, { length: 0, ended: false });
    }
    if (!replay && typeof item.text === 'string') noteChunk(live, step, item.item_id, item.text, timestamp(item.created_at));
    if (firstItem) onChange();
  }

  function closeLiveItem(sessionId, turnId, itemId) {
    const live = liveSteps.get(sessionId);
    if (live && live.turnId === turnId && live.items.delete(itemId) && !live.items.size) onChange();
  }

  function noteChunk(live, step, itemId, text, at) {
    if (!text) return;
    const now = clock();
    const stream = step?.stream;
    const item = stream?.items.get(itemId);
    if (stream && !stream.invalid) {
      if (!item || item.ended || !recordChunkTime(stream, at, now)) stream.invalid = true;
      else {
        item.length += text.length;
        stream.textLength += text.length;
        stream.largestChunk = Math.max(stream.largestChunk, text.length);
      }
    }
    const window = live.window;
    if (at === undefined || at < window.lastAt) return;
    if (window.lastAt === undefined || at - window.lastAt >= liveQuietTime || now - window.receivedAt >= liveQuietTime) {
      const hadSpeed = live.tps !== undefined;
      live.window = {};
      recordChunkTime(live.window, at, now);
      Object.assign(live, { displayedAt: undefined, tokens: 0, tps: undefined });
      if (hadSpeed) onChange();
      return;
    }
    if (!recordChunkTime(window, at, now)) return;
    live.tokens += estimateTokens(text);
    const span = streamSpan(window);
    if (!span || now - (live.displayedAt ?? -Infinity) < liveRefreshInterval) return;
    live.displayedAt = now;
    live.tps = outputSpeed(live.tokens, Math.max(span.emitted, span.received));
    onChange();
  }

  function observeDelta(sessionId, event) {
    const live = liveSteps.get(sessionId);
    if (!live || live.turnId !== event.turn_id || !live.items.has(event.item_id) ||
        event.field !== 'text' || typeof event.delta !== 'string' || !event.delta.length) return;
    noteChunk(live, observedSteps.get(stepKey(sessionId, live.turnId, live.stepIndex)),
      event.item_id, event.delta, timestamp(event.event_created_at));
  }

  function record(sessionId, sample, replay = false, contentSpanMs) {
    if (!sample) return;
    const { receivedStreamMs, ...values } = sample;
    const step = observedSteps.get(stepKey(sessionId, sample.turnId, sample.stepIndex));
    const observation = sample.requestId && step?.requestId === sample.requestId ? step.stream : undefined;
    const span = completeSpan(observation);
    const recorded = !observation && !step?.hasTool && Number.isFinite(contentSpanMs) && contentSpanMs >= minStreamSample &&
      receivedStreamMs >= minStreamSample && agreesWithDuration(contentSpanMs, receivedStreamMs);
    // KAP already measures from first output to response end (total latency minus TTFT).
    const speed = outputSpeed(values.tokens, receivedStreamMs);
    const measured = !replay && !values.unsuccessful && values.firstTokenEstimated === false &&
      Number.isSafeInteger(values.tokens) && values.tokens >= minMeasuredOutput &&
      receivedStreamMs >= minMeasuredDurationMs && speed <= maxMeasuredTps &&
      (recorded || corroboratesInterval(span, receivedStreamMs));
    // Ordinary remote KAP frames omit debug timing. Keep a distinct estimate
    // only when both clocks saw the complete stream for this request.
    const elapsed = sample.at - observation?.firstAt;
    const estimatedMs = !replay && !values.unsuccessful && values.stepMs >= elapsed &&
      corroboratesInterval(span, elapsed) && outputSpeed(values.tokens, elapsed) <= maxMeasuredTps ? elapsed : undefined;
    sample = { ...values, streamMs: measured ? receivedStreamMs : undefined, tps: measured ? speed : undefined,
      recorded: measured && recorded, estimatedMs };
    const history = samples.get(sessionId) ?? [];
    const index = history.findIndex((known) => known.turnId === sample.turnId && known.stepIndex === sample.stepIndex);
    if (index !== -1) {
      const previous = history[index];
      if (sample.requestId && previous.requestId && sample.requestId !== previous.requestId) {
        if (sample.at < previous.at) return;
        history[index] = sample;
      } else {
        const conflictingOutput = sample.tokens !== undefined && previous.tokens !== undefined && sample.tokens !== previous.tokens;
        const invalidated = conflictingOutput || observation?.invalid;
        const preferred = sample.tps !== undefined || previous.tps === undefined || invalidated ? sample : previous;
        const other = preferred === previous ? sample : previous;
        const first = other.first && (!preferred.first || (preferred.first.estimated && !other.first.estimated))
          ? other.first : preferred.first;
        const sentFirst = preferred.sentFirst ?? other.sentFirst;
        const response = firstResponse({ first, sentFirst });
        const unsuccessful = previous.unsuccessful || sample.unsuccessful;
        const merged = { ...preferred, at: Math.max(previous.at, sample.at),
          requestId: preferred.requestId ?? other.requestId, tokens: preferred.tokens ?? other.tokens,
          inputTokens: preferred.inputTokens ?? other.inputTokens,
          cacheRead: preferred.cacheRead ?? other.cacheRead, cacheWrite: preferred.cacheWrite ?? other.cacheWrite,
          first, sentFirst, firstTokenMs: response?.value, firstTokenEstimated: response?.estimated,
          firstKind: response?.kind, cacheHitRate: preferred.cacheHitRate ?? other.cacheHitRate, unsuccessful,
          stepMs: sample.stepMs ?? (conflictingOutput ? undefined : previous.stepMs),
          attemptMs: sample.attemptMs ?? (conflictingOutput ? undefined : previous.attemptMs),
          estimatedMs: unsuccessful ? undefined : sample.estimatedMs ?? (invalidated ? undefined : previous.estimatedMs),
          ...(unsuccessful ? { streamMs: undefined, tps: undefined, recorded: false } : {}) };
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
    if (!Number.isInteger(item?.step_index) || (!requestId && !Number.isFinite(at) && item?.type !== 'tool_call')) return;
    const key = stepKey(sessionId, turnId, item.step_index);
    const previous = observedSteps.get(key);
    const sameRequest = !requestId || !previous?.requestId || previous.requestId === requestId;
    const step = sameRequest && previous ? previous : {};
    step.requestId ??= requestId;
    if (Number.isFinite(at)) step.first = Math.min(at, step.first ?? at);
    if (item.type === 'tool_call') {
      step.hasTool = true;
      if (step.stream) step.stream.invalid = true;
    }
    observedSteps.set(key, step);
    if (observedSteps.size > maxTrackedSteps) observedSteps.delete(observedSteps.keys().next().value);
    return step;
  }

  return {
    clear() { samples.clear(); observedSteps.clear(); liveSteps.clear(); runningTurns.clear(); },
    sample: (sessionId) => samples.get(sessionId)?.at(-1),
    history: (sessionId) => [...(samples.get(sessionId) ?? [])].reverse(),
    live(sessionId) {
      const live = liveSteps.get(sessionId);
      if (live?.items.size) return { tps: live.tps };
    },
    running: (sessionId) => runningTurns.has(sessionId),
    expireLive() {
      const now = clock();
      let changed = false;
      for (const live of liveSteps.values()) {
        if (live.tps === undefined || now - live.window.receivedAt < liveQuietTime) continue;
        live.tps = undefined;
        changed ||= Boolean(live.items.size);
      }
      if (changed) onChange();
    },
    applyTiming(sessionId, requestId, debug) {
      const sample = samples.get(sessionId)?.at(-1);
      if (!requestId || sample?.requestId !== requestId) return;
      // Accept both the candidate field and the older helper payload through the same gate.
      const metrics = stepMetrics({ usage: debug?.usage,
        timing: { ...debug?.timing, stream_ms: debug?.receivedStreamMs ?? debug?.timing?.stream_ms } });
      if (sample.tokens !== undefined && metrics.usage.output !== undefined && sample.tokens !== metrics.usage.output) return;
      record(sessionId, makeSample(sample.turnId, sample.stepIndex, sample.at, metrics, requestId,
        debug?.unsuccessful === true || unsuccessfulRequest(debug)), false, debug?.contentSpanMs);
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
      if (!sessionId || agentId !== 'main' || !meterEvents.has(event?.type)) return;

      if (event.type === 'item.delta') {
        observeDelta(sessionId, event);
      } else if (event.type === 'item.removed') {
        const live = liveSteps.get(sessionId);
        if (live?.turnId === event.turn_id && live.items.has(event.item_id)) {
          const stream = observedSteps.get(stepKey(sessionId, live.turnId, live.stepIndex))?.stream;
          if (stream) stream.invalid = true;
        }
        closeLiveItem(sessionId, event.turn_id, event.item_id);
      } else if (event.type === 'item.started' || event.type === 'item.ended') {
        const step = noteItem(sessionId, event.turn_id, event.item);
        if (event.type === 'item.started') openLiveItem(sessionId, event.turn_id, event.item, step);
        else {
          const stream = step?.stream;
          if (stream && streamedText.has(event.item?.type)) {
            const item = stream.items.get(event.item.item_id);
            if (!item || item.length !== event.item.text?.length) stream.invalid = true;
            else item.ended = true;
          }
          closeLiveItem(sessionId, event.turn_id, event.item?.item_id);
          if (event.item?.debug) record(sessionId, itemSample(event.item, event.turn_id, event.event_created_at));
        }
      } else if (event.type === 'turn.started' && event.turn) {
        if (liveSteps.get(sessionId)?.turnId !== event.turn.turn_id) endLive(sessionId);
        if (event.turn.status !== 'ended') setRunningTurn(sessionId, event.turn.turn_id);
      } else if (event.type === 'turn.updated') {
        if (event.retry) {
          const live = liveSteps.get(sessionId);
          if (live?.turnId === event.turn_id) observedSteps.delete(stepKey(sessionId, live.turnId, live.stepIndex));
          endLive(sessionId, event.turn_id);
        }
        const at = timestamp(event.step?.ended_at);
        if (at === undefined || !Number.isInteger(event.step.index)) return;
        endLive(sessionId, event.turn_id, event.step.index);
        const key = stepKey(sessionId, event.turn_id, event.step.index);
        const step = observedSteps.get(key);
        record(sessionId, makeSample(event.turn_id, event.step.index, at,
          stepMetrics(undefined, event.step, step?.first), step?.requestId, unsuccessfulRequest(event.step), event.step));
      } else if (event.type === 'turn.ended' && event.turn) {
        endLive(sessionId, event.turn.turn_id);
        for (const sample of samplesInTurn(event.turn)) record(sessionId, sample);
        if (runningTurns.get(sessionId) === event.turn.turn_id) setRunningTurn(sessionId);
      } else if (event.type === 'turns' && Array.isArray(event.turns)) {
        for (const turn of event.turns.slice(-maxRequests)) for (const sample of samplesInTurn(turn)) record(sessionId, sample, true);
        const active = event.turns.findLast((turn) => turn.status === 'running');
        endLive(sessionId);
        setRunningTurn(sessionId, active?.turn_id);
        for (const item of active?.items ?? []) if (item.status === 'running') {
          openLiveItem(sessionId, active.turn_id, item, noteItem(sessionId, active.turn_id, item), true);
        }
      } else if (event.type === 'turns.removed') {
        if (!Array.isArray(event.turn_ids)) return;
        if (event.turn_ids.includes(liveSteps.get(sessionId)?.turnId)) endLive(sessionId);
        if (event.turn_ids.includes(runningTurns.get(sessionId))) setRunningTurn(sessionId);
        const history = samples.get(sessionId);
        if (!history) return;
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
