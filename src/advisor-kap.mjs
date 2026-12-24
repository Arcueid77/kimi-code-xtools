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

export function matchesPrompt(turn, id) {
  return turn.items?.some(item => item.type === 'user_message' && Array.isArray(item.prompt_ids) && item.prompt_ids.includes(id));
}

export function reviewAnswer(page, promptId) {
  if (!Array.isArray(page?.turns)) throw reviewError('unsupported');
  // A fork can include many completed turns, even when this prompt hasn't started.
  const turn = page.turns.findLast(entry => matchesPrompt(entry, promptId));
  if (!turn || turn.status !== 'ended') return;
  if (turn.outcome !== 'completed' || turn.error || turn.end_reason) throw reviewError('failed');
  const text = turn.items.filter(item => item.type === 'assistant_message' && typeof item.text === 'string')
    .at(-1)?.text.trim();
  if (!text) throw reviewError('empty');
  const verdict = text.match(/^(XTOOLS_OK|XTOOLS_REVISE)[ \t]*(?:\r?\n|$)/)?.[1];
  const content = text.slice(verdict?.length ?? 0).trim();
  if (!content) throw reviewError('empty');
  return {
    verdict: verdict === 'XTOOLS_OK' ? 'ok' : verdict === 'XTOOLS_REVISE' ? 'revise' : 'unknown',
    text: content.slice(0, 12000), truncated: content.length > 12000, usage: reviewerUsage(turn),
  };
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
      const answer = reviewAnswer(page, id);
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
    recover({ agent, prompt }, signal) { return readAnswer(agent, prompt, signal, true); },
    async review(target, prompt, signal, onSide) {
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
        await submit(prompt, { model: target.id, agent_id: agent, ...(target.effort ? { thinking: target.effort } : {}) }, signal, id, false);
        return await readAnswer(agent, id, signal);
      } finally {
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
