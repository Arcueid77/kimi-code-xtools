import { nativeInstances } from './native-ui.mjs';

const forkRoute = /^\/api\/v1\/(?:hosts\/[^/]+\/proxy\/api\/v1\/)?sessions\/[^/]+:fork$/;

async function forkPoint(input, options) {
  try {
    const body = typeof options?.body === 'string' ? JSON.parse(options.body) :
      options?.body === undefined ? await input?.clone?.().json() : undefined;
    const index = body?.turn_index;
    if (Number.isSafeInteger(index) && index >= 0) return index;
  } catch { /* An unreadable body can still be handled by Desktop. */ }
}

function transcriptHost(pane) {
  const providers = pane?.provides;
  if (!providers) return;
  const key = Object.getOwnPropertySymbols(providers).find((symbol) => symbol.description === 'transcript-scroll');
  return key && providers[key];
}

function placeFork(app, { session, index }) {
  const chat = [...nativeInstances(app, 'ChatPane')].find((view) => view.props.sessionId === session);
  if (!chat || chat.props.sessionLoading) return false;
  // The selection can change before the inherited transcript replaces the
  // source's rows. Wait for the selected reply to be the branch's last one.
  const reply = chat.props.turns?.findLast((turn) => turn.role === 'assistant' && Number.isSafeInteger(turn.forkTurnIndex));
  if (reply?.forkTurnIndex !== index) return false;

  const pane = [...nativeInstances(app, 'ConversationPane')].find((view) => view.props.sessionId === session);
  const host = transcriptHost(pane);
  if (!host?.controller?.value || typeof host.navigate !== 'function') return false;

  const path = { row: reply.id };
  if (!host.resolveAnchor?.(path) && host.model?.indexOf?.(reply.id) === undefined) return false;

  // The same controller handles clicks in the conversation outline. Navigating
  // anchors this viewport until the native composer asks it to follow again.
  void Promise.resolve(host.navigate(path, { align: 'start', smooth: false })).catch(() => {});
  return true;
}

export function installForkPosition(window, app, { patches, scope, origin, activeSession }) {
  let pending;
  let frame;
  let expiry;
  let revision = 0;

  function clear() {
    pending = undefined;
    window.cancelAnimationFrame(frame);
    window.clearTimeout(expiry);
    frame = expiry = undefined;
  }

  function cancel() {
    revision++;
    if (pending) clear();
  }

  function place() {
    if (!pending || scope.signal.aborted) return;
    const active = activeSession();
    if (active === pending.session) {
      pending.opened = true;
      if (placeFork(app, pending)) { clear(); return; }
    } else if (pending.opened || (active && active !== pending.source)) {
      clear();
      return;
    }
    frame = window.requestAnimationFrame(advance);
  }

  const advance = scope.guard(place);
  scope.listen(app, 'pointerdown', cancel, true);
  scope.listen(app, 'keydown', cancel, true);
  scope.listen(app, 'wheel', cancel, { capture: true, passive: true });
  scope.own(clear);
  scope.own(patches.registerFetch({
    name: 'fork-position',
    feature: 'chat.session-tools',
    priority: 100,
    match(input, options) {
      if ((options?.method ?? input?.method ?? 'GET').toUpperCase() !== 'POST') return false;
      const url = new URL(input?.url ?? input, window.location.href);
      return url.origin === origin() && forkRoute.test(url.pathname);
    },
    async handle(next, input, options) {
      const source = activeSession();
      const current = revision;
      // Read the copy before the host-specific handler forwards the request.
      const point = forkPoint(input, options);
      const response = await next();
      const index = await point;
      if (index === undefined || !source || !response.ok || scope.signal.aborted ||
          revision !== current || activeSession() !== source) return response;
      const result = await response.clone().json().catch(() => undefined);
      const session = result?.data?.id;
      if (result?.code === 0 && typeof session === 'string' && session && session !== source &&
          !scope.signal.aborted && revision === current && activeSession() === source) {
        clear();
        pending = { index, source, session, opened: false };
        frame = window.requestAnimationFrame(advance);
        expiry = window.setTimeout(clear, 45_000);
      }
      return response;
    },
  }));
}
