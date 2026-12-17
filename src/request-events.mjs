import { promptSubmission, remoteHostOrigin, remoteId, remoteIdOrigin } from './remote-identity.mjs';
import { stepMetrics, timestamp as date } from './request-metrics.mjs';

const relevant = /"type"\s*:\s*"(?:turns(?:\.removed)?|turn\.(?:started|updated|ended)|item\.(?:started|ended))"/;
const outcomes = new Set(['running', 'completed', 'failed', 'interrupted']);

function outputAt(item) {
  return item?.type === 'assistant_message' || item?.type === 'reasoning' ? date(item.created_at) : undefined;
}

function problem(error) {
  if (!error) return undefined;
  return { code: error.provider_error_code ?? error.code, http: error.status_code };
}

// A workspace selection or a single step.model may be an alias. Compare only
// an explicit pair reported together, never halves from separate attempts.
function modelPair(source) {
  const requestedModel = source?.requested_model ?? source?.requestedModel;
  const returnedModel = source?.returned_model ?? source?.returnedModel ?? source?.response_model ?? source?.responseModel;
  if (typeof requestedModel === 'string' && requestedModel.trim() &&
      typeof returnedModel === 'string' && returnedModel.trim()) return { requestedModel, returnedModel };
}

export function createRequestObserver(emit, describe, { lateAttach = false } = {}) {
  const firstByStep = new Map();

  function descriptor(sessionId, agent) {
    const scoped = remoteIdOrigin(sessionId);
    const host = scoped && remoteHostOrigin(scoped.host);
    const context = describe(sessionId);
    if (!context) return null;
    return {
      account: host?.account ?? context.account, space: context.space, device: host?.device ?? null,
      session: scoped?.id ?? sessionId, agent, deviceName: context.deviceName,
      project: context.project, lateAttach,
    };
  }

  function receipts(source, item, replay) {
    if (source.agent !== 'main' || item?.type !== 'user_message' || !Array.isArray(item.prompt_ids)) return;
    for (const promptId of item.prompt_ids) {
      if (typeof promptId === 'string') emit({ ...source, kind: 'receipt', turn: promptId, at: date(item.created_at), replay });
    }
  }

  function writeTurn(source, turn, replay = false, observedStart = false) {
    if (typeof turn?.turn_id !== 'string') return;
    const root = { ...source, turn: turn.turn_id, replay, observedStart };
    const outcome = outcomes.has(turn.outcome) ? turn.outcome : turn.status === 'ended' ? 'unknown' : 'running';
    const steps = Array.isArray(turn.steps) ? turn.steps : [];
    const content = new Map();
    const debug = new Map();
    const compactions = new Set();
    const compactedSteps = new Set();
    for (const item of Array.isArray(turn.items) ? turn.items : []) {
      receipts(source, item, replay);
      if (item?.debug) {
        const paired = stepMetrics(item.debug).stream !== undefined;
        const previous = debug.get(item.step_index);
        const metrics = paired || !previous?.paired ? { payload: item.debug, paired } : previous;
        debug.set(item.step_index, { ...metrics, models: modelPair(item.debug) ?? previous?.models });
      }
      if (item?.type === 'system' && item.kind === 'compaction') {
        if (typeof item.item_id === 'string') compactions.add(item.item_id);
        if (Number.isSafeInteger(item.step_index)) compactedSteps.add(item.step_index);
      }
      const at = outputAt(item);
      if (at !== undefined) content.set(item.step_index, Math.min(at, content.get(item.step_index) ?? at));
    }
    const compactionCount = compactions.size || undefined;
    if (!steps.length || !replay || compactionCount) emit({ ...root, kind: 'turn', at: date(turn.started_at), end: date(turn.ended_at),
      outcome, reason: turn.end_reason, error: problem(turn.error), compactionCount });
    for (const step of steps) {
      if (!Number.isInteger(step?.index)) continue;
      const final = step === steps.at(-1) && (outcome === 'failed' || outcome === 'interrupted');
      emit({ ...root, kind: 'step', step: step.index, at: date(step.started_at), end: date(step.ended_at),
        outcome: final ? outcome : outcomes.has(step.outcome) ? step.outcome : outcome,
        reason: final ? turn.end_reason : step.finish_reason, error: final ? problem(turn.error) : undefined,
        model: typeof step.model === 'string' ? step.model : undefined, compacted: compactedSteps.has(step.index) || undefined,
        ...(modelPair(step) ?? debug.get(step.index)?.models),
        ...stepMetrics(debug.get(step.index)?.payload, step, content.get(step.index)),
      });
    }
  }

  return {
    observe(message) {
      if (typeof message !== 'string' || !relevant.test(message)) return;
      let frame;
      try { frame = JSON.parse(message); } catch { return; }
      const event = frame?.payload?.type ? frame.payload : frame;
      const sessionId = event?.session_id ?? frame?.session_id;
      const agent = event?.agent_id ?? frame?.agent_id;
      if (typeof sessionId !== 'string' || typeof agent !== 'string') return;
      const source = descriptor(sessionId, agent);
      if (!source) return;
      if (event.type === 'turns' && Array.isArray(event.turns)) {
        for (const turn of event.turns.slice(-50)) writeTurn(source, turn, true);
        return;
      }
      if (event.type === 'turn.started' || event.type === 'turn.ended') {
        writeTurn(source, event.turn, false, event.type === 'turn.started');
        return;
      }
      if (event.type === 'turns.removed' && Array.isArray(event.turn_ids)) {
        for (const turn of event.turn_ids) emit({ ...source, turn, kind: 'revert' });
        return;
      }
      receipts(source, event.item, false);
      const step = event.step?.index ?? event.item?.step_index;
      if (typeof event.turn_id !== 'string' || !Number.isInteger(step)) return;
      const key = JSON.stringify([source.account, source.space, source.device, source.session, agent, event.turn_id, step]);
      const at = outputAt(event.item);
      if (at !== undefined) firstByStep.set(key, Math.min(at, firstByStep.get(key) ?? at));
      if (firstByStep.size > 256) firstByStep.delete(firstByStep.keys().next().value);
      if (event.type === 'turn.updated' && event.step) {
        emit({ ...source, turn: event.turn_id, kind: 'step', step, at: date(event.step.started_at),
          end: date(event.step.ended_at), outcome: outcomes.has(event.step.outcome) ? event.step.outcome : 'running',
          reason: event.step.finish_reason, model: event.step.model, ...modelPair(event.step),
          ...stepMetrics(undefined, event.step, firstByStep.get(key)) });
      } else if (event.type === 'item.ended' && event.item?.debug) {
        emit({ ...source, turn: event.turn_id, kind: 'step', step, ...modelPair(event.item.debug), ...stepMetrics(event.item.debug) });
      }
    },
    delivery(sessionId, id, detail) {
      const source = descriptor(sessionId, 'main');
      if (source) emit({ ...source, kind: 'delivery', turn: id, at: Date.now(), outcome: detail.uncertain ? 'unknown' : 'failed',
        error: { code: detail.code, http: detail.http } });
    },
  };
}

export function observePromptDelivery(patches, origin, recorder) {
  function target(input, options) {
    try {
      const url = new URL(input?.url ?? input);
      const method = (options?.method ?? input?.method ?? 'GET').toUpperCase();
      if (url.origin !== origin() || (method !== 'POST' && method !== 'PUT')) return;
      const match = url.pathname.match(/^\/api\/v1(?:\/hosts\/([^/]+)\/proxy\/api\/v1)?(\/sessions\/.*)$/);
      const route = match && promptSubmission(method, match[2]);
      if (!route) return;
      const session = decodeURIComponent(route.sessionId);
      const host = match[1] && decodeURIComponent(match[1]);
      return { session: host && remoteHostOrigin(host) && !remoteIdOrigin(session) ? remoteId(host, session) : session,
        promptId: route.promptId };
    } catch { return; }
  }

  return patches.registerFetch({ feature: 'metrics.requests', name: 'prompt-delivery', priority: 100,
    match: (input, options) => Boolean(target(input, options)),
    handle(next, input, options) {
      const response = next();
      const { session, promptId } = target(input, options);
      async function report(detail) {
        const id = promptId ?? (typeof options?.body === 'string' ? JSON.parse(options.body).prompt_id
          : await input?.clone?.().json().then((data) => data?.prompt_id));
        if (typeof id === 'string') recorder.delivery(session, id, detail);
      }
      Promise.resolve(response).then(async (value) => {
        const data = await value.clone().json().catch(() => null);
        if (value.ok && (!data || data.code === 0)) return;
        await report({ code: data?.error ?? (typeof data?.code === 'number' ? `KAP-${data.code}` : undefined),
          http: value.ok ? undefined : value.status, uncertain: /send result is uncertain/i.test(data?.msg ?? '') });
      }, (error) => error?.name !== 'AbortError' && report({ code: 'connection-lost', uncertain: true })).catch(() => {});
      return response;
    },
  });
}
