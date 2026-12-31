import { advisorDelivery } from './advisor-kap.mjs';
import { kapOrigin } from './local-control.mjs';
import { promptSubmission, remoteId, remoteIdOrigin } from './remote-identity.mjs';

function destination(input, init, origin, id) {
  try {
    const url = new URL(input?.url ?? input);
    if (url.origin !== origin) return;
    const path = url.pathname.match(/^\/api\/v1(?:\/hosts\/([^/]+)\/proxy\/api\/v1)?(\/sessions\/.*)$/);
    const route = path && promptSubmission((init?.method ?? input?.method ?? 'GET').toUpperCase(), path[2]);
    if (!route) return;
    const host = path[1] && decodeURIComponent(path[1]);
    if (host && host !== remoteIdOrigin(id)?.host) return;
    const session = decodeURIComponent(route.sessionId);
    if (session === id || (host && remoteId(host, session) === id)) return route;
  } catch { /* Ignore requests outside the native transport. */ }
}

// Arm before the click. Observe the original JSON before advisor enrichment or
// remote unscoping, and let Desktop consume its own response without delay.
export function observeHandoffDelivery(window, patches, { id, feature, matches, signal }) {
  const origin = kapOrigin(window);
  if (!origin || !patches?.available('fetch') || signal?.aborted) return;
  let finish;
  const result = new Promise(resolve => { finish = resolve; });
  let pending = false;
  const abort = () => finish('aborted');
  const remove = patches.registerFetch({
    feature, name: 'handoff-delivery', priority: 120,
    match: (input, init) => !pending && Boolean(destination(input, init, origin, id)),
    handle(next, input, init) {
      pending = true;
      const route = destination(input, init, origin, id);
      let prompt;
      try {
        const body = JSON.parse(init?.body);
        const key = route.promptId ?? body.prompt_id;
        if (typeof key === 'string' && key && (!body.agent_id || body.agent_id === 'main') &&
            (!body.prompt_id || key === body.prompt_id) && matches(body)) prompt = key;
      } catch { /* Unknown request shape. Never infer acceptance from a click. */ }
      const response = next();
      if (!prompt) finish('request-mismatch');
      else Promise.resolve(response).then(async value => {
        const payload = await value.clone().json();
        if (!value.ok || payload?.code !== 0) return finish('request-error');
        const session = payload.data?.session_id;
        const remote = remoteIdOrigin(id);
        if (session !== undefined && session !== id && (!remote || session !== remote.id)) return finish('receipt-mismatch');
        const state = advisorDelivery(payload.data, prompt);
        finish(state === 'queued' || state === 'running' ? 'accepted' :
          state === 'rejected' ? 'rejected' : 'receipt-mismatch');
      }).catch(() => finish('response-unavailable'));
      return response;
    },
  });
  signal?.addEventListener('abort', abort, { once: true });
  const timer = setTimeout(() => finish(pending ? 'receipt-timeout' : 'no-request'), 6_000);
  return {
    result,
    dispose() {
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
      remove();
    },
  };
}
