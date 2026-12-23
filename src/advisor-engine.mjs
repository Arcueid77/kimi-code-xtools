import { advisorDelivery, matchesPrompt, reviewError } from './advisor-kap.mjs';
import { adviceMessage, advisorQuestion, checkpoint, reviewPrompt, reviewTargets, trigger } from './advisor.mjs';

function failure(error, signal) {
  if (error?.reviewCode === 'cleanup') return 'cleanup';
  if (signal?.aborted) return signal.reason?.name === 'TimeoutError' ? 'timeout' : 'cancelled';
  return error?.reviewCode ?? 'unavailable';
}

// One live coordinator per active chat. All work, including approval to send
// feedback, is bound to the original session and the last user prompt.
export function createAdvisorEngine({ kap, active, preferences, language, changed, instructionsActive = () => true,
  now = Date.now, history = [], ledger = {} }) {
  let job;
  let watcher;
  let notice;
  let disposed = false;
  let previousPrompt;
  const seenPrompts = ledger.seen ??= new Set();

  function valid() { return !disposed && active(); }
  function check(signal) {
    signal.throwIfAborted();
    if (!valid()) throw reviewError('stale');
  }
  function notify(value) { notice = value; if (valid()) changed(); }

  function endWatch() {
    if (watcher) {
      watcher.controller.abort();
      clearTimeout(watcher.timer);
      watcher = undefined;
      if (valid()) changed();
    }
  }
  function cancel() {
    const pending = watcher || job;
    previousPrompt = undefined;
    endWatch();
    job?.controller.abort();
    if (pending) notify('cancelled');
  }

  function spentFor(point) {
    // A steering message changes the snapshot, but not the turn budget.
    if (ledger.budget?.turn !== point.id) ledger.budget = { turn: point.id, calls: 0, tokens: 0, unknown: false };
    return ledger.budget;
  }

  async function deliver(entries, signal) {
    const turn = await kap.latest(signal);
    check(signal);
    const current = checkpoint(turn);
    if (current.anchor !== entries[0].anchor || (!current.finished && !current.running) ||
        (entries[0].request && entries[0].request !== current.request) ||
        entries.some(row => row.state !== 'ready' || !row.text || row.sent || row.sending ||
          row.uncertain || row.truncated || row.skipped)) throw reviewError('stale');
    for (const row of entries) row.sending = true;
    endWatch(); // Never review our own follow-up even if it starts a fresh turn.
    try {
      const receipt = await kap.forward(adviceMessage(entries, language()), signal);
      for (const row of entries) row.sent = receipt.accepted_as ?? receipt.status ?? 'sent';
    } catch {
      // A lost response may hide an accepted write. Do not offer a blind retry.
      for (const row of entries) row.uncertain = true;
      throw reviewError('unconfirmed');
    } finally { for (const row of entries) row.sending = false; }
  }

  function run(action) {
    if (job || !valid()) return Promise.resolve();
    const token = { controller: new AbortController(), started: now() };
    const signal = token.controller.signal;
    job = token;
    notify('running');
    token.done = (async () => {
      try {
        await action(signal);
        check(signal);
        notify();
      } catch (error) {
        notify(failure(error, signal));
      } finally {
        if (job === token) job = undefined;
        if (valid()) changed();
      }
    })();
    return token.done;
  }

  function consult(reason = 'manual', question = '', expected) {
    const settings = preferences();
    if (reason !== 'manual' && (settings.mode === 'smart' ? reason !== 'request' : reason !== settings.mode)) return;
    if (reason === 'request' && (!expected?.request || !expected.question || !instructionsActive())) return;
    return run(async signal => {
      const [catalog, latest] = await Promise.all([kap.catalog(signal), kap.latest(signal)]);
      check(signal);
      const point = checkpoint(latest);
      if (!point.id) throw reviewError('emptyChat');
      if (!point.running && !point.finished) throw reviewError('stale');
      if (expected && point.anchor !== expected.anchor) throw reviewError('stale');
      if (reason === 'request') {
        if (!instructionsActive()) return;
        // The last message may have settled between item.ended and turn.ended.
        // Only the exact same question may survive that transition.
        if (point.request !== expected.request || point.question !== expected.question) throw reviewError('stale');
        question = point.question;
      } else if (expected && point.running !== expected.running) throw reviewError('stale');
      const spent = spentFor(point);
      const targets = reviewTargets(settings, catalog, reason, spent, point);
      const batch = (history[0]?.batch ?? 0) + 1;
      const started = now();
      const rows = targets.map(t => ({
        batch, started, anchor: point.anchor, request: reason === 'request' ? point.request : undefined,
        model: t.id, role: t.role, reason, state: 'running',
      }));
      history.unshift(...rows);
      history.splice(20);
      spent.calls += rows.length;
      notify('running');
      await Promise.all(rows.map(async (row, i) => {
        const stop = AbortSignal.any([signal, AbortSignal.timeout(settings.timeout * 1000)]);
        try {
          const prompt = reviewPrompt({ role: row.role, question, reason, language: language() });
          const answer = await kap.review(targets[i], prompt, stop);
          check(stop);
          Object.assign(row, answer, { state: 'ready' });
          if (answer.usage) spent.tokens += answer.usage.total;
          else spent.unknown = true;
        } catch (error) {
          spent.unknown = true;
          row.state = failure(error, stop);
        } finally {
          row.duration = now() - row.started;
          if (valid()) changed();
        }
      }));
      check(signal);
      const corrections = rows.filter(row => !row.skipped && (row.verdict === 'revise' || reason === 'request'));
      if (reason !== 'manual' && settings.forward && corrections.length &&
          rows.every(row => row.state === 'ready' && row.verdict !== 'unknown' && !row.truncated)) {
        await deliver(corrections, signal);
      }
    });
  }

  function schedule(watch, delay) {
    if (!watch || watcher !== watch || !valid()) return;
    clearTimeout(watch.timer);
    watch.timer = setTimeout(() => void poll(watch), delay);
  }

  async function poll(watch) {
    if (!valid() || watch !== watcher) return;
    if (job || watch.reading) { schedule(watch, 800); return; }
    const signal = watch.controller.signal;
    watch.reading = true;
    try {
      const turn = await kap.latest(signal);
      check(signal);
      if (!turn || !matchesPrompt(turn, watch.prompt)) {
        if (watch.turn || now() - watch.started > 60000) { endWatch(); return; }
        schedule(watch, 1500);
        return;
      }
      const point = checkpoint(turn);
      if (!point.id || (watch.turn && watch.turn !== point.id) || (!point.running && !point.finished)) {
        endWatch(); return;
      }
      watch.turn = point.id;
      const settings = preferences();
      if (settings.mode === 'manual' || job) { endWatch(); return; }
      if (settings.mode === 'smart' && (!instructionsActive(turn) ||
          !turn.items.findLast(item => item.type === 'user_message')?.prompt_ids?.includes(watch.prompt))) {
        endWatch(); return;
      }
      const reason = trigger(settings, point, watch, now());
      if (point.finished) endWatch();
      if (reason) {
        Object.assign(watch, { steps: point.steps, request: point.request, last: now() });
        await consult(reason, '', point);
        if (watch !== watcher) return;
        if (notice || ledger.budget?.calls >= settings.calls ||
            history.some(row => row.batch === history[0].batch && row.state !== 'ready')) { endWatch(); return; }
      }
      // Events are the fast path. This covers dropped frames and sessions
      // mounted before XTools acquired the WebSocket observer.
      schedule(watch, settings.mode === 'timer' ? Math.max(800, Math.min(12000, watch.last + settings.seconds * 1000 - now())) : 12000);
    } catch (error) {
      if (!signal.aborted && watcher === watch) { endWatch(); notify(failure(error)); }
    } finally { watch.reading = false; }
  }

  return {
    history, consult, cancel,
    get latestBatch() { return history.filter(row => row.batch === history[0].batch); },
    get notice() { return notice; },
    get busy() { return Boolean(job); },
    get watching() { return Boolean(watcher); },
    get watchingSince() { return watcher?.started; },
    get started() { return job?.started; },
    get spent() { return ledger.budget; },
    forward(row) {
      if (!history.includes(row)) return;
      return run(signal => deliver([row], signal));
    },
    forwardBatch() {
      const entries = this.latestBatch;
      if (entries.length > 1) return run(signal => deliver(entries, signal));
    },
    async submitted(prompt, response) {
      if (!valid() || !prompt || seenPrompts.has(prompt)) return;
      if (previousPrompt?.id !== prompt) {
        cancel();
        previousPrompt = { id: prompt };
      }
      const submission = previousPrompt;
      if (preferences().mode === 'manual' || !preferences().primary) return;
      try {
        const result = await response;
        if (!result?.ok) return;
        const { code, data } = await result.json();
        const delivery = advisorDelivery(data, prompt);
        if (!valid() || previousPrompt !== submission || seenPrompts.has(prompt) || code !== 0 ||
            !['running', 'queued'].includes(delivery)) return;
        // Failed attempts must leave an idempotent retry eligible. Concurrent
        // successes and late receipts after cancellation get only one watcher.
        seenPrompts.add(prompt);
        if (seenPrompts.size > 128) seenPrompts.delete(seenPrompts.values().next().value);
        if (preferences().mode === 'smart' && delivery !== 'queued' && !instructionsActive()) return;
        const started = now();
        watcher = { prompt, started, last: started, steps: 0, controller: new AbortController() };
        notify();
        schedule(watcher, 320);
      } catch { /* Never charge for an unconfirmed prompt. */ }
    },
    observe(raw, session) {
      if ((!job && !watcher) || typeof raw !== 'string' || !/turn\.(?:ended|updated)|turns\.removed|item\.ended/.test(raw)) return;
      let frame;
      try { frame = JSON.parse(raw); } catch { return; }
      const event = frame?.payload?.type ? frame.payload : frame;
      if (!event) return;
      if ((event?.agent_id ?? frame?.agent_id) !== 'main' || (event.session_id ?? frame.session_id) !== session) return;
      if (event.type === 'turns.removed' || (event.type === 'turn.ended' && event.turn?.outcome !== 'completed')) {
        cancel();
        return;
      }
      const mode = preferences().mode;
      if (event.type === 'turn.ended' ||
          (mode === 'steps' && event.type === 'turn.updated' && event.step?.ended_at) ||
          (mode === 'smart' && event.type === 'item.ended' && advisorQuestion(event.item))) schedule(watcher, 140);
    },
    dispose() {
      disposed = true;
      previousPrompt = undefined;
      cancel();
      return job?.done;
    },
  };
}
