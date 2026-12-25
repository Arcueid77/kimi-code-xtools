import { advisorDelivery, matchesPrompt, reviewError } from './advisor-kap.mjs';
import { adviceMessage, advisorQuestion, checkpoint, clientMessage, reviewPrompt, reviewTargets, trigger } from './advisor.mjs';

function failure(error, signal) {
  if (error?.reviewCode === 'cleanup') return 'cleanup';
  if (signal?.aborted) return signal.reason?.name === 'TimeoutError' ? 'timeout' : 'cancelled';
  if (error?.reviewCode === 'stale') return 'invalidated';
  return error?.reviewCode ?? 'unavailable';
}

function lastPrompt(turn) {
  const ids = turn?.items?.findLast(clientMessage)?.prompt_ids;
  return Array.isArray(ids) ? ids.at(-1) : undefined;
}
const compacted = item => item.type === 'system' && item.kind === 'compaction' && !item.error &&
  (!item.outcome || item.outcome === 'completed') && (!item.status || ['completed', 'ended'].includes(item.status));
// A task notification can be a complete turn on its own. Never use a model
// question on a background turn as proof that a user submitted a prompt.
function background(turn) {
  const items = turn?.items;
  return Array.isArray(items) && !turn.prompt_ids?.length && !items.some(clientMessage) && !items.some(compacted) &&
    (turn.kind === 'system' || items.some(item => ['notification', 'tool_call', 'user_message'].includes(item.type)));
}
function verifiedTurn(turn) {
  if (!turn?.turn_id || !Array.isArray(turn.items) || !['running', 'ended'].includes(turn.status)) return;
  // Partial snapshots (including a steer before KAP assigns prompt IDs) are
  // not evidence of either a continued request or a replacement.
  if (lastPrompt(turn) || turn.items.some(compacted) || (turn.prompt_ids?.length && turn.status === 'ended')) return turn;
}
const latestRequest = turns => verifiedTurn(turns.findLast(turn => !background(turn)));
const usable = row => row.state === 'ready' && Boolean(row.text) && !row.sent && !row.sending &&
  !row.uncertain && !row.truncated && !row.expired;
export const watchLifetime = 24 * 60 * 60 * 1000;

// One coordinator per owning chat. Its lifetime is independent of the composer.
export function createAdvisorEngine({ kap, active, preferences, language, changed, instructionsActive = () => true,
  now = Date.now, history = [], ledger = {}, persist = () => {} }) {
  let job;
  let watcher;
  let notice;
  let noticeId = 0;
  let priorBatch;
  let disposed = false;
  let previousPrompt;
  let record;
  const seenPrompts = ledger.seen ??= new Set();

  function valid() { return !disposed && active(); }
  function check(signal) {
    signal.throwIfAborted();
    if (!valid()) throw reviewError('stale');
  }
  function notify(value) {
    if (value !== notice) noticeId++;
    notice = value;
    if (valid()) changed();
  }

  async function readMain(signal) {
    const latest = await kap.latest(signal);
    check(signal);
    if (!background(latest)) return verifiedTurn(latest);
    // On the uncommon background path only, use a single bounded page. A
    // missing or lagging page cannot authorize a new charge or a handoff.
    const page = await kap.recent?.(signal);
    check(signal);
    if (!Array.isArray(page) || !page.some(t => t?.turn_id === latest.turn_id)) return;
    return latestRequest(page);
  }

  function remember(prompt) {
    seenPrompts.add(prompt);
    if (seenPrompts.size > 128) seenPrompts.delete(seenPrompts.values().next().value);
  }
  // Never serialize a turn, instruction, question or review body. Commit the
  // intent *before* either billable write. A reload can only read it back.
  function mark(stage, fields) {
    if (!record || !valid()) return;
    Object.assign(record, fields, { stage });
    const { prompt, turn, request, started, sides } = record;
    persist({ prompt, turn, request, started, stage, sides, budget: ledger.budget });
  }
  function pendingRow() {
    if (record?.stage === 'waiting') return history.find(row => row.request === record.request &&
      row.turn === record.turn && usable(row) && !row.skipped);
  }
  const pending = () => Boolean(pendingRow());
  function retryKind() {
    if (job) return;
    if (watcher && ['reconnecting', 'delayed'].includes(notice)) return 'poll';
    if (record?.stage === 'failed' && record.request && !pending()) return 'review';
  }
  function endWatch() {
    if (watcher) {
      watcher.controller.abort();
      clearTimeout(watcher.timer);
      watcher = undefined;
      if (valid()) changed();
    }
  }
  function cancel(replaced = false) {
    const pending = watcher || job;
    clearTimeout(previousPrompt?.timer);
    previousPrompt = undefined;
    endWatch();
    if (job) {
      job.replaced = replaced;
      job.controller.abort();
    }
    if (record && record.stage !== 'done') mark('done');
    if (pending) notify(replaced ? undefined : 'cancelled');
  }

  function spentFor(point) {
    // A steering message changes the snapshot, but not the turn budget.
    if (ledger.budget?.turn !== point.id) ledger.budget = { turn: point.id, calls: 0, tokens: 0, unknown: false };
    return ledger.budget;
  }

  function obsolete(row, turn, point) {
    return row.anchor !== point.anchor || (!point.finished && !point.running) ||
      (row.request && (row.request !== point.request || row.question !== point.question || !instructionsActive(turn)));
  }
  function expire(row) {
    for (const other of history) if (other.batch === row.batch && usable(other)) other.expired = true;
    if (row.request && record?.request === row.request && row.turn === record.turn) mark('done');
  }
  async function deliver(entries, signal) {
    const turn = await readMain(signal);
    check(signal);
    if (!turn?.turn_id) throw reviewError('unverified');
    if (entries.some(row => !usable(row) || row.skipped)) return;
    if (obsolete(entries[0], turn, checkpoint(turn))) {
      expire(entries[0]);
      return 'stale';
    }
    const feedback = adviceMessage(entries, language());
    for (const row of entries) {
      row.sending = true;
      row.feedback = feedback;
    }
    changed();
    endWatch(); // Never review our own follow-up even if it starts a fresh turn.
    const original = entries[0].request && entries[0].request === record?.request && record;
    if (original) mark('forwarding');
    try {
      const receipt = await kap.forward(feedback, signal);
      for (const row of entries) row.sent = receipt.accepted_as ?? receipt.status ?? 'sent';
      if (original && original === record) mark('done');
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
        const result = await action(signal);
        check(signal);
        notify(result);
      } catch (error) {
        if (!signal.aborted) notify(failure(error, signal));
      } finally {
        if (job === token) job = undefined;
        if (valid()) changed();
      }
    })();
    return token.done;
  }

  function consult(reason = 'manual', question = '', expected, recovery) {
    const settings = preferences();
    if (reason !== 'manual' && (settings.mode === 'smart' ? reason !== 'request' : reason !== settings.mode)) return;
    if (reason === 'request' && (!expected?.request || !expected.question || !instructionsActive())) return;
    return run(async signal => {
      const read = AbortSignal.any([signal, AbortSignal.timeout(15000)]);
      const [catalog, latest] = await Promise.all([recovery ? [] : kap.catalog(read), readMain(read)]);
      read.throwIfAborted();
      check(signal);
      const point = checkpoint(latest);
      if (!point.id) throw reviewError(expected ? 'unverified' : 'emptyChat');
      job.turn = point.id;
      if (!point.running && !point.finished) throw reviewError('invalidated');
      if (expected && point.anchor !== expected.anchor) throw reviewError('invalidated');
      if (reason === 'request') {
        if (!instructionsActive(latest)) throw reviewError('invalidated');
        // The last message may have settled between item.ended and turn.ended.
        // Only the exact same question may survive that transition.
        if (point.request !== expected.request || point.question !== expected.question ||
            lastPrompt(latest) !== record?.prompt) throw reviewError('invalidated');
        question = point.question;
      } else if (expected && point.running !== expected.running) throw reviewError('invalidated');
      const spent = spentFor(point);
      const targets = recovery ? recovery.map(side =>
        [settings.primary, settings.second].find(target => target && target.id === side?.model)) :
        reviewTargets(settings, catalog, reason, spent, point);
      if (!targets.length || targets.some(target => !target)) throw reviewError('interrupted');
      const batch = (history[0]?.batch ?? 0) + 1;
      const started = now();
      // These texts stay in this window's bounded history, never in mark().
      // A resumed request may have been sent in a different language.
      const rows = targets.map(t => ({
        batch, started, turn: point.id, anchor: point.anchor, request: reason === 'request' ? point.request : undefined,
        model: t.id, role: t.role, reason, state: 'running',
        question: question.slice(0, 2000),
        prompt: recovery ? undefined : reviewPrompt({ role: t.role, question, reason, language: language() }),
      }));
      history.unshift(...rows);
      history.splice(20);
      if (!recovery) spent.calls += rows.length;
      const claim = reason === 'request' && record;
      if (claim && !recovery) mark('review', { sides: targets.map(t => ({ model: t.id })) });
      notify('running');
      await Promise.all(rows.map(async (row, i) => {
        const stop = AbortSignal.any([signal, AbortSignal.timeout(settings.timeout * 1000)]);
        const preview = text => {
          if (valid() && !stop.aborted && row.state === 'running') row.preview = text;
        };
        try {
          const answer = recovery ? await kap.recover(recovery[i], stop, preview) :
            await kap.review(targets[i], row.prompt, stop, side => {
              check(stop);
              if (claim && claim === record) {
                Object.assign(claim.sides[i], side);
                mark('review');
              }
            }, preview);
          check(stop);
          delete row.preview;
          Object.assign(row, answer, { state: 'ready' });
          if (answer.usage) spent.tokens += answer.usage.total;
          else spent.unknown = true;
        } catch (error) {
          spent.unknown = true;
          row.state = job?.replaced ? 'invalidated' : recovery && !stop.aborted ? 'interrupted' : failure(error, stop);
        } finally {
          row.duration = now() - row.started;
          if (valid()) changed();
        }
      }));
      check(signal);
      if (claim && claim === record) {
        const ready = rows.some(usable);
        mark(ready ? 'waiting' : rows.every(row => row.state === 'invalidated') ? 'done' : 'failed');
        if (!ready) return rows[0].truncated ? 'truncated' : rows[0].state;
      }
      const corrections = rows.filter(row => !row.skipped && (row.verdict === 'revise' || reason === 'request'));
      if (reason !== 'manual' && settings.forward && corrections.length &&
          rows.every(row => row.state === 'ready' && row.verdict !== 'unknown' && !row.truncated)) {
        return deliver(corrections, signal);
      }
    });
  }

  function schedule(watch, delay) {
    if (!watch || watcher !== watch || !valid()) return;
    clearTimeout(watch.timer);
    watch.timer = setTimeout(() => void poll(watch), delay);
  }

  function startWatch(prompt, started, resume) {
    priorBatch = history[0]?.batch;
    watcher = { prompt, started, last: started, steps: 0, controller: new AbortController(),
      turn: resume?.turn, failures: 0, recovery: resume?.stage === 'review' ? resume.sides : undefined };
    notify(resume ? 'resuming' : undefined);
    schedule(watcher, 320);
  }
  function finishWatch(status) {
    endWatch();
    mark('done');
    notify(status);
  }
  function superseded() {
    // A listener is not a consultation. Only an existing request can lapse,
    // and only a verified answer can be marked as expired.
    finishWatch(record?.request ? 'invalidated' : undefined);
  }
  function reconnect(watch) {
    watch.failures++;
    notify('reconnecting');
    schedule(watch, Math.min(30000, 1000 * 2 ** Math.min(5, watch.failures - 1)));
  }
  async function askModel(watch, point) {
    const original = record;
    if (original.request && original.request !== point.request) return superseded();
    mark(original.stage, { turn: point.id, request: point.request });
    await consult('request', '', point, watch.recovery);
    if (!valid() || watcher !== watch || record !== original) return;
    // A failed read before the charge boundary can be retried automatically.
    if (['unavailable', 'unverified'].includes(notice) && original.stage === 'watch') return reconnect(watch);
    endWatch();
    if (['watch', 'review'].includes(original.stage)) mark(notice === 'invalidated' ? 'done' : 'failed');
  }

  async function poll(watch) {
    if (!valid() || watch !== watcher) return;
    if (job || watch.reading) { schedule(watch, 800); return; }
    if (now() - watch.started >= watchLifetime) return finishWatch('expired');
    const signal = AbortSignal.any([watch.controller.signal, AbortSignal.timeout(15000)]);
    watch.reading = true;
    try {
      const turn = await readMain(signal);
      check(signal);
      if (watcher !== watch) return;
      if (job) return schedule(watch, 800);
      if (!turn || !matchesPrompt(turn, watch.prompt)) {
        if (watch.turn && turn) return superseded();
        const delayed = now() - watch.started > 60000;
        if (delayed) notify('delayed');
        schedule(watch, delayed ? 15000 : 1500);
        return;
      }
      const point = checkpoint(turn);
      if (!point.id || (watch.turn && watch.turn !== point.id) || (!point.running && !point.finished) ||
          lastPrompt(turn) !== watch.prompt) {
        return superseded();
      }
      watch.turn = point.id;
      const settings = preferences();
      if (settings.mode === 'manual') return finishWatch();
      if (settings.mode === 'smart' && !instructionsActive(turn)) return superseded();
      if (record?.stage === 'receipt') {
        // Reload raced the PUT receipt. The matching last main prompt is now
        // confirmed by KAP itself, not by a model string or a WebSocket frame.
        remember(watch.prompt);
        mark('watch', { turn: point.id });
      } else if (record && !record.turn) mark(record.stage, { turn: point.id });
      const reason = trigger(settings, point, watch, now());
      if (reason === 'request') return await askModel(watch, point);
      if (record?.request) return superseded();
      watch.failures = 0;
      if (notice) notify();
      if (point.finished && !reason) return finishWatch();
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
      if (!valid() || watcher !== watch || watch.controller.signal.aborted) return;
      if (error?.code === 40401 || error?.reviewCode === 'stale') return superseded();
      if (error?.reviewCode === 'unsupported') return finishWatch('unsupported');
      reconnect(watch);
    } finally { watch.reading = false; }
  }

  return {
    history, consult, cancel,
    restore(saved) {
      if (!saved || record || preferences().mode !== 'smart' || !valid()) return;
      const { prompt, started, turn, request, stage, budget, sides } = saved;
      if (typeof prompt !== 'string' || !prompt || !Number.isFinite(started) || now() - started >= watchLifetime) return;
      record = { prompt, started, turn, request, stage, sides };
      if (budget?.turn && Number.isSafeInteger(budget.calls) && budget.calls >= 0 &&
          Number.isSafeInteger(budget.tokens) && budget.tokens >= 0) ledger.budget = { ...budget };
      if (stage !== 'receipt') remember(prompt);
      if (stage === 'forwarding') return notify('unconfirmed');
      if (stage === 'done') return;
      if (stage === 'waiting' || stage === 'failed' || (stage === 'review' &&
          (!turn || !request || !Array.isArray(sides) || !sides.length || sides.length > 2 ||
            sides.some(side => !side?.agent || !side.prompt) || typeof kap.recover !== 'function'))) {
        if (ledger.budget && stage === 'review') ledger.budget.unknown = true;
        mark('failed');
        return notify(stage === 'waiting' ? 'lostAdvice' : 'interrupted');
      }
      if (['watch', 'review', 'receipt'].includes(stage)) startWatch(prompt, started, record);
    },
    // Before this version a detached engine left no receipt. Surface only the
    // latest matching question, and require confirmation before any new charge.
    inspect(turns) {
      if (!valid() || watcher || job || preferences().mode !== 'smart') return;
      const turn = latestRequest(Array.isArray(turns) ? turns : [turns]);
      if (!turn?.turn_id) return;
      const point = checkpoint(turn);
      const row = pendingRow();
      if (row) {
        if (obsolete(row, turn, point)) { expire(row); notify('stale'); }
        return;
      }
      if (previousPrompt || !instructionsActive()) return;
      const prompt = lastPrompt(turn);
      if (!point.id || !point.request || !point.finished || !prompt || record?.prompt === prompt || seenPrompts.has(prompt)) return;
      remember(prompt);
      record = { prompt, started: now(), turn: point.id, request: point.request };
      mark('failed');
      notify('untracked');
    },
    wake() { if (watcher && !watcher.reading && !job) schedule(watcher, 0); },
    retry() {
      if (!valid() || !retryKind()) return;
      if (watcher) return this.wake();
      mark('watch', { started: now(), sides: undefined });
      startWatch(record.prompt, record.started, record);
    },
    get retryKind() { return retryKind(); },
    get pending() { return pending(); },
    get receiving() { return Boolean(previousPrompt?.receiving && !seenPrompts.has(previousPrompt.id)); },
    get retained() { return Boolean(job || watcher || this.receiving || pending() || retryKind()); },
    get latestBatch() { return history.filter(row => row.batch === history[0].batch); },
    get hasCurrentBatch() { return Boolean(history.length && history[0].batch !== priorBatch); },
    get notice() { return notice; },
    get noticeId() { return noticeId; },
    get busy() { return Boolean(job); },
    get watching() { return Boolean(watcher); },
    get started() { return job?.started; },
    get spent() { return ledger.budget; },
    forward(row) {
      if (!history.includes(row) || !usable(row) || row.skipped) return;
      return run(signal => deliver([row], signal));
    },
    forwardBatch() {
      const entries = this.latestBatch;
      if (entries.length > 1 && entries.every(row => usable(row) && !row.skipped)) return run(signal => deliver(entries, signal));
    },
    async submitted(prompt, response) {
      if (!valid() || !prompt || seenPrompts.has(prompt)) return;
      if (previousPrompt?.id !== prompt) {
        cancel(true);
        previousPrompt = { id: prompt };
      }
      const submission = previousPrompt;
      if (preferences().mode === 'manual' || !preferences().primary) return;
      submission.receiving = (submission.receiving ?? 0) + 1;
      if (preferences().mode === 'smart' && record?.prompt !== prompt) {
        record = { prompt, started: now() };
        mark('receipt');
        // A hung transport must not hold the window busy indefinitely. Switch
        // to the same read-only proof used when a reload races the receipt.
        submission.timer = setTimeout(() => {
          if (!valid() || previousPrompt !== submission || record?.stage !== 'receipt') return;
          previousPrompt = undefined;
          startWatch(prompt, record.started, record);
          notify('delayed');
        }, 15000);
      }
      try {
        const result = await response;
        if (!result?.ok) return;
        const { code, data } = await result.json();
        const delivery = advisorDelivery(data, prompt);
        if (!valid() || previousPrompt !== submission || seenPrompts.has(prompt) || code !== 0 ||
            !['running', 'queued'].includes(delivery)) return;
        // Failed attempts must leave an idempotent retry eligible. Concurrent
        // successes and late receipts after cancellation get only one watcher.
        remember(prompt);
        if (delivery !== 'queued') {
          for (const row of history) if (usable(row)) row.expired = true;
        }
        if (preferences().mode === 'smart') {
          if (delivery !== 'queued' && !instructionsActive()) return mark('done');
          mark('watch');
        }
        const started = now();
        startWatch(prompt, started);
      } catch { /* Never charge for an unconfirmed prompt. */ }
      finally {
        submission.receiving--;
        if (!submission.receiving || seenPrompts.has(prompt)) clearTimeout(submission.timer);
        if (valid() && submission === previousPrompt && !submission.receiving && record?.stage === 'receipt') {
          record = undefined;
          persist();
          previousPrompt = undefined;
        }
      }
    },
    observe(raw, session) {
      if (!job && !watcher) return;
      let frame;
      try { frame = typeof raw === 'string' ? JSON.parse(raw) : raw; } catch { return; }
      const event = frame?.payload?.type ? frame.payload : frame;
      if (!event) return;
      const agent = event.agent_id ?? frame.agent_id;
      if (!agent || (event.session_id ?? frame.session_id) !== session ||
          (frame.session_id && frame.session_id !== session) || (frame.agent_id && frame.agent_id !== agent)) return;
      if (agent !== 'main') {
        if (job && valid()) kap.observe?.(agent, event);
        return;
      }
      const turn = event.turn?.turn_id ?? event.turn_id;
      const ownerTurn = watcher?.turn ?? job?.turn;
      if (ownerTurn && turn && ownerTurn !== turn) return;
      if (event.type === 'turns.removed' && ownerTurn && Array.isArray(event.turn_ids) &&
          !event.turn_ids.includes(ownerTurn)) return;
      if (event.type === 'turn.ended' && event.turn?.outcome && event.turn.outcome !== 'completed' &&
          watcher && !watcher.turn && !matchesPrompt(event.turn, watcher.prompt)) {
        // A queued prompt can receive the end event of the previous turn.
        schedule(watcher, 140);
        return;
      }
      if (event.type === 'turns.removed' || (event.type === 'turn.ended' && event.turn?.outcome && event.turn.outcome !== 'completed')) {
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
      cancel();
      return job?.done;
    },
  };
}
