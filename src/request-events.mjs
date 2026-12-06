import { remoteHostOrigin, remoteId, remoteIdOrigin } from './remote-identity.mjs';

const relevant = /"type"\s*:\s*"(?:turns(?:\.removed)?|turn\.(?:started|updated|ended)|item\.(?:started|ended))"/;
const outcomes = new Set(['running', 'completed', 'failed', 'interrupted']);
const usageFields = ['input_other', 'input_cache_creation', 'input_cache_read', 'output'];
const number = (value) => Number.isFinite(value) && value >= 0 ? value : undefined;
const date = (value) => number(Date.parse(value));

function metrics(item, step, firstOutput) {
  const debug = item?.debug;
  const timing = debug?.timing;
  const start = date(step?.started_at);
  const end = date(step?.ended_at);
  const exactFirst = number(timing?.first_token_ms ?? timing?.server_first_token_ms);
  const exactStream = number(timing?.stream_ms);
  const first = exactFirst ?? number(firstOutput - start);
  const stream = exactStream ?? number(end - firstOutput);
  return {
    first: first === undefined ? undefined : { value: first, estimated: exactFirst === undefined },
    stream: stream === undefined ? undefined : { value: stream, estimated: exactStream === undefined },
    usage: Object.fromEntries(usageFields.flatMap((key) => {
      const value = number(debug?.usage?.[key]) ?? number(step?.usage?.[key]);
      return value === undefined ? [] : [[key, value]];
    })),
  };
}

function outputAt(item) {
  return item?.type === 'assistant_message' || item?.type === 'reasoning' ? date(item.created_at) : undefined;
}

function problem(error) {
  if (!error) return undefined;
  return { code: error.provider_error_code ?? error.code, http: error.status_code };
}

export function createRequestObserver(emit, describe) {
  const firstByStep = new Map();

  function descriptor(sessionId, agent) {
    const scoped = remoteIdOrigin(sessionId);
    const host = scoped && remoteHostOrigin(scoped.host);
    const context = describe(sessionId);
    if (!context) return null;
    return {
      account: host?.account ?? context.account, space: context.space, device: host?.device ?? null,
      session: scoped?.id ?? sessionId, agent, deviceName: context.deviceName,
      project: context.project, model: context.model,
    };
  }

  function writeTurn(source, turn, replay = false) {
    if (typeof turn?.turn_id !== 'string') return;
    const root = { ...source, turn: turn.turn_id, replay };
    const outcome = outcomes.has(turn.outcome) ? turn.outcome : turn.status === 'ended' ? 'unknown' : 'running';
    const steps = Array.isArray(turn.steps) ? turn.steps : [];
    if (!steps.length || !replay) emit({ ...root, kind: 'turn', at: date(turn.started_at), end: date(turn.ended_at),
      outcome, reason: turn.end_reason, error: problem(turn.error) });
    const content = new Map();
    const debug = new Map();
    for (const item of Array.isArray(turn.items) ? turn.items : []) {
      if (item?.debug) debug.set(item.step_index, item);
      const at = outputAt(item);
      if (at !== undefined) content.set(item.step_index, Math.min(at, content.get(item.step_index) ?? at));
    }
    for (const step of steps) {
      if (!Number.isInteger(step?.index)) continue;
      const final = step === steps.at(-1) && (outcome === 'failed' || outcome === 'interrupted');
      emit({ ...root, kind: 'step', step: step.index, at: date(step.started_at), end: date(step.ended_at),
        outcome: final ? outcome : outcomes.has(step.outcome) ? step.outcome : outcome,
        reason: final ? turn.end_reason : step.finish_reason, error: final ? problem(turn.error) : undefined,
        model: typeof step.model === 'string' ? step.model : source.model,
        ...metrics(debug.get(step.index), step, content.get(step.index)),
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
        writeTurn(source, event.turn);
        return;
      }
      if (event.type === 'turns.removed' && Array.isArray(event.turn_ids)) {
        for (const turn of event.turn_ids) emit({ ...source, turn, kind: 'revert' });
        return;
      }
      const step = event.step?.index ?? event.item?.step_index;
      if (typeof event.turn_id !== 'string' || !Number.isInteger(step)) return;
      const key = JSON.stringify([source.account, source.space, source.device, source.session, agent, event.turn_id, step]);
      const at = outputAt(event.item);
      if (at !== undefined) firstByStep.set(key, Math.min(at, firstByStep.get(key) ?? at));
      if (firstByStep.size > 256) firstByStep.delete(firstByStep.keys().next().value);
      if (event.type === 'turn.updated' && event.step) {
        emit({ ...source, turn: event.turn_id, kind: 'step', step, at: date(event.step.started_at),
          end: date(event.step.ended_at), outcome: outcomes.has(event.step.outcome) ? event.step.outcome : 'running',
          reason: event.step.finish_reason, ...metrics(undefined, event.step, firstByStep.get(key)) });
      } else if (event.type === 'item.ended' && event.item?.debug) {
        emit({ ...source, turn: event.turn_id, kind: 'step', step, ...metrics(event.item) });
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
      if (url.origin !== origin() || (options?.method ?? input?.method ?? 'GET').toUpperCase() !== 'POST') return;
      const match = url.pathname.match(/^\/api\/v1\/(?:hosts\/([^/]+)\/proxy\/api\/v1\/)?sessions\/([^/]+)\/(?:prompts|steer)$/);
      if (!match) return;
      const session = decodeURIComponent(match[2]);
      const host = match[1] && decodeURIComponent(match[1]);
      return host && remoteHostOrigin(host) && !remoteIdOrigin(session) ? remoteId(host, session) : session;
    } catch { return; }
  }

  return patches.registerFetch({ feature: 'metrics.requests', name: 'prompt-delivery', priority: 100,
    match: (input, options) => Boolean(target(input, options)),
    handle(next, input, options) {
      const response = next();
      const session = target(input, options);
      async function report(detail) {
        const id = typeof options?.body === 'string' ? JSON.parse(options.body).prompt_id : await input?.clone?.().json().then((data) => data?.prompt_id);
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
