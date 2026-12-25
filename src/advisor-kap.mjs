// Advisor calls use independent KAP side chats. No provider key, prompt log or
// main-agent model change is needed. Keep every request on the captured host.
import { remoteIdOrigin } from './remote-identity.mjs';

const validId = value => typeof value === 'string' && /^[a-zA-Z0-9_-][a-zA-Z0-9_.-]{0,1023}$/.test(value);
const positive = value => Number.isSafeInteger(value) && value >= 0;
export const reviewError = code => Object.assign(new Error(code), { reviewCode: code });

// The requested delivery mode is only a preference. A steer can start a new
// turn, and 1.8 may omit status entirely or include it on an aborted request.
export function advisorDelivery(data, prompt) {
  if (!prompt || data?.prompt_id !== prompt) return;
  if (data.aborted === true || data.submitted === false ||
      ['failed', 'rejected', 'cancelled'].includes(data.status)) return 'rejected';
  if (data.status === 'running' || data.status === 'queued') return data.status;
  if (data.status !== undefined || data.submitted !== true) return;
  if (data.accepted_as === 'queue') return 'queued';
  if (data.accepted_as === 'turn' || data.accepted_as === 'steer') return 'running';
}

export function modelCatalog(data) {
  if (!Array.isArray(data?.items)) throw reviewError('catalog');
  const models = new Map();
  for (const row of data.items) {
    if (typeof row?.model !== 'string' || !row.model.trim() || typeof row.provider !== 'string' || !row.provider) continue;
    const id = row.model;
    // An ambiguous alias must not silently select another provider.
    models.set(id, models.has(id) ? null : {
      id, provider: row.provider, label: row.display_name || id,
      efforts: Array.isArray(row.support_efforts) ? row.support_efforts.filter(e => typeof e === 'string' && e) : [],
    });
  }
  return Array.from(models.values()).filter(Boolean);
}

export function reviewerUsage(turn) {
  const rows = turn.usage ? [turn.usage] : turn.steps?.map(step => step.usage);
  if (!rows?.length || !rows.every(row => row &&
      [row.input_other, row.input_cache_read, row.input_cache_creation, row.output].every(positive))) return undefined;
  const input = rows.reduce((n, row) => n + row.input_other + row.input_cache_read + row.input_cache_creation, 0);
  const output = rows.reduce((n, row) => n + row.output, 0);
  return { input, output, total: input + output };
}

function hasPrompt(item, id) {
  return item?.type === 'user_message' && Array.isArray(item.prompt_ids) && item.prompt_ids.includes(id);
}

export function matchesPrompt(turn, id) {
  return Array.isArray(turn?.items) && turn.items.some(item => hasPrompt(item, id));
}

const maxAdvice = 12000;
function answerBody(text, partial = false) {
  const raw = text.trim();
  if (partial && ('XTOOLS_OK'.startsWith(raw) || 'XTOOLS_REVISE'.startsWith(raw))) return { text: '' };
  const verdict = raw.match(/^(XTOOLS_OK|XTOOLS_REVISE)[ \t]*(?:\r?\n|$)/)?.[1];
  const content = raw.slice(verdict?.length ?? 0).trim();
  return {
    verdict: verdict === 'XTOOLS_OK' ? 'ok' : verdict === 'XTOOLS_REVISE' ? 'revise' : 'unknown',
    text: content.slice(0, maxAdvice), truncated: content.length > maxAdvice,
  };
}

export function reviewAnswer(page, promptId, preview) {
  if (!Array.isArray(page?.turns)) throw reviewError('unsupported');
  // A fork can include many completed turns, even when this prompt hasn't started.
  const turn = page.turns.findLast(entry => matchesPrompt(entry, promptId));
  if (!turn) return;
  const start = turn.items.findLastIndex(item => item.type === 'user_message');
  if (!hasPrompt(turn.items[start], promptId)) throw reviewError('stale');
  const reply = turn.items.findLast((item, i) => i > start && item.type === 'assistant_message' && typeof item.text === 'string');
  if (turn.status !== 'ended') {
    if (turn.status === 'running') preview?.(turn.turn_id, reply);
    return;
  }
  if (turn.outcome !== 'completed' || turn.error || turn.end_reason || reply?.error) throw reviewError('failed');
  const answer = answerBody(reply?.text ?? '');
  if (!answer.text) throw reviewError('empty');
  return { ...answer, usage: reviewerUsage(turn) };
}

// A side chat may already have a native event subscription. Use it when available,
// otherwise show the running snapshots from the existing reads. Neither can
// authorize a handoff. Only reviewAnswer's completed result can do that.
function reviewPreview(id, publish) {
  const limit = maxAdvice + 32; // Allow room for the leading verdict.
  let turn, item, stream = '', last = '';
  function display(raw) {
    const { text } = answerBody(raw.slice(0, limit), true);
    if (text !== last) { last = text; publish(text); }
  }
  function snapshot(turnId, reply) {
    if (turn && turn !== turnId) return;
    turn = turnId;
    if (!reply || reply.error) return;
    // Never append deltas to a polled snapshot: the two may overlap.
    if (item && item === reply.item_id && stream.startsWith(reply.text)) return;
    // A snapshot may be ahead of the socket. Stop appending until a fresh
    // item starts rather than duplicating its already displayed prefix.
    item = undefined;
    display(reply.text);
  }
  function observe(event) {
    if (event.type === 'turn.started') {
      const items = event.turn?.items;
      if (Array.isArray(items) && hasPrompt(items.findLast(x => x.type === 'user_message'), id)) turn = event.turn.turn_id;
      return;
    }
    if ((event.type === 'item.started' || event.type === 'item.ended') && event.item?.type === 'user_message') {
      if (hasPrompt(event.item, id)) turn = event.turn_id;
      else if (event.turn_id === turn) { turn = item = undefined; display(''); }
      return;
    }
    if (!turn || turn !== event.turn_id) return;
    if (event.type === 'item.started' || event.type === 'item.ended') {
      const value = event.item;
      if (value?.type !== 'assistant_message' || !value.item_id || value.error) return;
      item = event.type === 'item.started' ? value.item_id : undefined;
      stream = typeof value.text === 'string' ? value.text.slice(0, limit) : '';
      display(stream);
    } else if (item && event.item_id === item) {
      if (event.type === 'item.removed') { item = undefined; display(''); }
      else if (event.type === 'item.delta' && event.field === 'text' && typeof event.delta === 'string' && stream.length < limit) {
        stream += event.delta.slice(0, limit - stream.length);
        display(stream);
      }
    }
  }
  return { snapshot, observe };
}

function sleep(ms, signal) {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    function abort() { clearTimeout(timer); reject(signal.reason); }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', abort);
      resolve();
    }, ms);
    signal.addEventListener('abort', abort, { once: true });
  });
}

export function createAdvisorKap({ session, host, local, remote, version, guard, uuid = () => crypto.randomUUID(), pause = sleep }) {
  const scoped = remoteIdOrigin(session);
  if ((session && !validId(session)) || (scoped && (host !== scoped.host || !validId(scoped.id))) ||
      (!scoped && session && host) || (!scoped && /^xrc[_.]/.test(session))) throw reviewError('host');
  const prefix = session ? '/sessions/' + encodeURIComponent(session) : undefined;
  const previews = new Map();
  function request(path, options = {}) {
    if (!path || (!prefix && !['/models', '/meta'].includes(path))) throw reviewError('session');
    guard?.(path.endsWith(':close'));
    return host ? remote(host, path, options) : local(path, options);
  }
  async function readAnswer(agent, id, signal, recover = false) {
    if (!validId(agent) || agent === 'main' || !validId(id)) throw reviewError('unconfirmed');
    const path = prefix + '/agents/' + encodeURIComponent(agent) + '/turns?page_size=4';
    let failures = 0, missing = 0;
    for (let delay = 220; ; delay = Math.min(1800, delay * 1.45)) {
      await pause(delay, signal);
      signal.throwIfAborted();
      let page;
      try {
        page = await request(path, { signal });
        failures = 0;
      } catch (error) {
        // Retry reads only. A failed PUT/POST may already have been charged.
        if (signal.aborted || error?.code === 40401 || error?.reviewCode === 'stale' || ++failures >= 5) throw error;
        continue;
      }
      signal.throwIfAborted();
      const answer = reviewAnswer(page, id, previews.get(agent)?.snapshot);
      if (answer) return answer;
      if (recover && !page.turns.some(turn => matchesPrompt(turn, id)) && ++missing >= 4) throw reviewError('unconfirmed');
    }
  }
  const build = /^(?:kimi-code-desktop\/)?1\.(\d+)\.(\d+)(?:$|[-+])/.exec(version ?? '');
  const modern = build && (Number(build[1]) > 7 || (Number(build[1]) === 7 && Number(build[2]) >= 1));
  async function submit(text, fields, signal, promptId, steer) {
    const content = [{ type: 'text', text }];
    const path = prefix + (modern ? '/prompts/' + promptId : steer ? '/steer' : '/prompts');
    const body = { ...fields, content, ...(modern ? { delivery: steer ? 'steer' : 'queue' } : { prompt_id: promptId }) };
    const data = await request(path, { method: modern ? 'PUT' : 'POST', body, signal });
    if (!['running', 'queued'].includes(advisorDelivery(data, promptId))) throw reviewError('unconfirmed');
    return data;
  }
  return {
    observe(agent, event) { previews.get(agent)?.observe(event); },
    async catalog(signal) {
      // Older servers can fork a side chat but have no route for removing it.
      // Revalidate before each batch, including after a host update or reconnect.
      const meta = await request('/meta', { signal });
      if (meta?.capabilities?.agent_close !== true) throw reviewError('unsupported');
      return modelCatalog(await request('/models', { signal }));
    },
    async latest(signal) {
      const data = await request(prefix + '/agents/main/turns?page_size=1', { signal });
      if (!Array.isArray(data?.turns)) throw reviewError('unsupported');
      return data.turns.at(-1);
    },
    async recent(signal) {
      // One bounded main-chat page when resuming, never traverse older pages or side agents.
      const data = await request(prefix + '/agents/main/turns?page_size=12', { signal });
      return data?.turns;
    },
    // Recovery is read-only. Never use a persisted ID to create, submit to,
    // or close a side agent. Only the original creator owns its cleanup.
    async recover({ agent, prompt }, signal, onPreview) {
      if (onPreview) previews.set(agent, reviewPreview(prompt, onPreview));
      try { return await readAnswer(agent, prompt, signal, true); }
      finally { previews.delete(agent); }
    },
    async review(target, prompt, signal, onSide, onPreview) {
      signal.throwIfAborted();
      // Let a short, bounded create finish even if cancelled so a late agent ID
      // can still be closed. Never touch the main agent or a user's other tabs.
      const created = await request(prefix + ':btw', { body: {}, signal: AbortSignal.timeout(8000) });
      const agent = created?.agent_id;
      if (!validId(agent) || agent === 'main') throw reviewError('unsupported');
      const base = prefix + '/agents/' + encodeURIComponent(agent);
      try {
        signal.throwIfAborted();
        const id = uuid();
        onSide?.({ agent, prompt: id });
        if (onPreview) previews.set(agent, reviewPreview(id, onPreview));
        await submit(prompt, { model: target.id, agent_id: agent, ...(target.effort ? { thinking: target.effort } : {}) }, signal, id, false);
        return await readAnswer(agent, id, signal);
      } finally {
        previews.delete(agent);
        // A vanished agent is already closed. Surface all other cleanup
        // failures to the user and never auto-forward an uncertain result.
        try {
          const result = await request(base + ':close', { body: {}, signal: AbortSignal.timeout(4000) });
          if (result?.closed !== true) throw reviewError('cleanup');
        } catch (error) { if (error?.code !== 40401) throw reviewError('cleanup'); }
      }
    },
    forward(text, signal) {
      return submit(text, { metadata: { 'xtools.advisor': true } }, signal, uuid(), true);
    },
  };
}
