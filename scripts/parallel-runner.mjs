import { randomUUID } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { advisorDelivery, matchesPrompt, reviewAnswer, reviewerUsage } from '../src/advisor-kap.mjs';
import { redactSecrets } from '../src/secret-redaction.mjs';
import { applyFinal, capture, changes, check, checkedRoot, digest, disjoint, file, manifest, prepareCopy, same, verifyTree } from './parallel-files.mjs';
import { captureSource, sourceBroker, sourceHelp } from './parallel-source.mjs';
import { idle } from './parallel-kap.mjs';
import { decision, evaluation, implementation, reviewSections, sectionPrompt, synthesis, validateCode } from './parallel-review.mjs';

export function attempt(label, model, strategy) {
  return { id: randomUUID(), label, model, strategy, state: 'waiting' };
}
export const participants = job => [...job.candidates, ...(job.sections ?? []), job.judge, job.final, job.finalCheck].filter(Boolean);
export const available = row => row?.state === 'passed' || row?.state === 'unverified';
const eligible = job => job.candidates.filter(available);
const reviewing = (job, row) => row === job.judge || row.reviewer;
const uncertain = job => participants(job).some(row => row.state === 'unknown');
const reason = error => error?.parallel ?? (error?.reviewCode ? 'answer' : 'operation');

// A large report can consume the entire prompt budget when split at 32k.
// Keep short patches granular and group larger changes without dropping text.
export function reviewBatches(rows) {
  if (rows.reduce((n, row) => n + row.diff.length, 0) <= 48000) return [];
  return rows.map(row => reviewSections(row.diff, row.diff.length > 48000 ? 96000 : 32000));
}

// Require a single original user prompt. Only follow KAP's explicit turn
// continuation to a notification for a tool task already seen in this run.
export function participantTurn(page, prompt) {
  const turns = page?.turns;
  check(Array.isArray(turns) && !page.has_more && turns.length <= 32, 'session');
  if (!turns.length) return;
  const first = turns[0];
  const messages = first.items?.filter(item => item.type === 'user_message');
  check(matchesPrompt(first, prompt) && messages.length === 1 && messages[0].prompt_ids.length === 1 &&
    (first.ordinal == null || first.ordinal === 0), 'session');
  if (turns.length === 1) return first;
  const tasks = new Set();
  for (const [index, turn] of turns.entries()) {
    check(turn.ordinal === index && Array.isArray(turn.items), 'session');
    if (index) {
      const previous = turns[index - 1];
      const event = turn.items[0];
      check(previous.status === 'ended' && previous.outcome === 'completed' && !previous.error && !previous.end_reason &&
        previous.continuation === 'turn' && event?.type === 'notification' &&
        !turn.items.some(item => item.type === 'user_message'), 'session');
      for (const item of turn.items.filter(i => i.type === 'notification')) {
        check(item.source?.kind === 'background_task' && item.source.id === item.task_id &&
          tasks.has(item.task_id) && item.notification_type?.startsWith('task.'), 'session');
      }
    }
    for (const item of turn.items) {
      if (item.type === 'tool_call' && typeof item.task_id === 'string' && item.task_id) tasks.add(item.task_id);
    }
  }
  // Keep the last turn's completion/error, but validate its answer and tool
  // evidence in the context of the original prompt and count all LLM steps.
  const last = turns.at(-1);
  return { ...last, items: turns.flatMap(t => t === last ? t.items :
    t.items.filter(i => i.type !== 'assistant_message')), steps: turns.flatMap(t => t.steps ?? []) };
}

export function runner(job, kap, { persist, enabled, validate = validateCode, delay = pause, timeout = ms => AbortSignal.timeout(ms) }) {
  const { config } = job;
  const { remote } = kap;
  const equal = remote?.equal ?? same;
  check(Boolean(remote) === Boolean(job.host), 'session');
  const controllers = new Map();
  let interrupted = false;
  function cancel(id, closing = false) {
    interrupted ||= closing;
    for (const row of participants(job)) {
      if (id && row.id !== id) continue;
      if (row.state === 'waiting') row.state = 'stopped';
      controllers.get(row.id)?.abort();
    }
  }
  async function guard(signal) {
    signal?.throwIfAborted();
    check(!interrupted && await enabled(), 'disabled');
    check(await kap.identity() === job.owner, 'account');
    const parent = await kap.parent(job.parent);
    check(parent.workspace === job.workspace && equal(parent.root, job.root), 'session');
    signal?.throwIfAborted();
  }
  function checkBudget() {
    check(!uncertain(job), 'unknown');
    check(job.used < config.calls && (!config.tokens || usage(job) < config.tokens &&
      ![...participants(job), ...job.previous].some(r => r.ended && !r.usage)), 'budget');
  }
  async function create(row, signal, winner) {
    row.native = Boolean(job.git && (remote || !reviewing(job, row)));
    if (remote) {
      await guard(signal);
      await remote.prepare(job, row);
    } else if (!row.native) {
      row.root = join(job.work, row.id);
      if (reviewing(job, row)) await mkdir(row.root, { mode: 0o700 });
      else {
        await prepareCopy(job, row.root, winner?.seal, winner?.digest);
        if (job.sparse) row.inputs = { ...(winner?.inputs ?? job.files) };
      }
    }
    await guard(signal);
    const created = await kap.create(job, row);
    check(![...participants(job), ...job.previous].some(r => r.session === created.id), 'session');
    row.session = created.id;
    row.setup = row.native;
    await persist();
    let current = created;
    if (row.native) {
      while (current.worktree?.setup?.status === 'running') {
        await delay(700, undefined, { signal });
        current = await kap.session(row.session);
      }
      row.setup = false;
      check(current.worktree?.setup?.status === 'ready' && current.workspace_id === job.workspace, 'worktree');
      if (remote) {
        await remote.bindTree(job, row, current);
        check(idle(current), 'session');
        return;
      }
      const root = await checkedRoot(current.cwd);
      for (const other of [...participants(job), ...job.previous]) if (other.root) disjoint(other.root, root);
      await verifyTree(job, root);
      row.root = root;
      if (winner) await applyFinal({ ...job, final: winner }, { seedRoot: root, beforeWrite: () => guard(signal) });
    }
    check(equal(current.cwd, row.root) && idle(current), 'session');
  }

  async function observe(row, signal, recovery) {
    const page = await kap.turns(row);
    const turn = participantTurn(page, row.prompt);
    if (!turn) {
      check(!recovery, 'unknown');
      return;
    }
    const usage = page.turns.map(reviewerUsage);
    row.usage = usage.every(Boolean) ? usage.reduce((sum, u) => ({
      input: sum.input + u.input, output: sum.output + u.output, total: sum.total + u.total,
    })) : undefined;
    row.steps = turn.steps?.length;
    // Retain the execution timeline, never the raw tool input, output or reasoning.
    row.tools = turn.items.filter(item => item.type === 'tool_call').slice(-40).map(item => ({
      step: item.step_index, name: redactSecrets(String(item.name ?? '')).slice(0, 100),
      status: String(item.outcome ?? item.status ?? '').slice(0, 32),
    }));
    const continuing = turn.status === 'ended' && turn.outcome === 'completed' && turn.continuation === 'turn';
    // The last turn can settle before the session does. Keep the original
    // request recoverable until its workspace and idle state also agree.
    row.ended = false;
    let result;
    try { result = !continuing && reviewAnswer({ turns: [turn] }, row.prompt); }
    catch (error) {
      row.ended = turn.status === 'ended';
      throw error;
    }
    const current = await kap.session(row.session);
    check(equal(current.cwd, row.root), 'session');
    row.pending = current.pending_interaction !== 'none' && !!current.pending_interaction;
    signal.throwIfAborted();
    if (result && idle(current)) {
      row.ended = true;
      row.answer = redactSecrets(result.text);
      if (remote && !reviewing(job, row)) row.validation = remote.validation(turn, config.test, config.command);
      return true;
    }
    row.state = row.pending ? 'approval' : 'running';
  }

  async function send(row, prompt, signal) {
    await guard(signal);
    const current = await kap.session(row.session);
    check(idle(current) && equal(current.cwd, row.root) && !current.last_turn_outcome, 'session');
    check((await kap.turns(row)).turns?.length === 0, 'session');
    if (remote) {
      prompt = await remote.preparePrompt(job, row, prompt);
      await guard(signal);
      // Collecting selected files can take time. Do not append to a chat the
      // user has started using while the remote snapshot was loading.
      check((await kap.turns(row)).turns?.length === 0, 'session');
    } else if (!reviewing(job, row)) {
      const target = row === job.final ? job.selectedDigest : job.baseline;
      check(digest(await manifest(row.root, row.native ? job : {})) === target, 'baseline');
    }
    checkBudget();
    signal.throwIfAborted();
    row.prompt = randomUUID();
    row.state = 'sending';
    job.used++;
    // The intent must survive a crash BEFORE the sole billable PUT.
    await persist();
    signal.throwIfAborted();
    if (!remote && job.sparse && job.partial && !reviewing(job, row)) {
      const close = await sourceBroker(job, row, { signal, guard, persist });
      try { return await dispatch(row, prompt + '\n' + sourceHelp, signal); }
      finally { await close(); }
    }
    return dispatch(row, prompt, signal);
  }

  async function dispatch(row, prompt, signal) {
    signal.throwIfAborted();
    let ack;
    try { ack = advisorDelivery(await kap.submit(row, prompt, signal), row.prompt); }
    catch { signal.throwIfAborted(); }
    if (ack === 'rejected') { row.ended = true; check(false, 'rejected'); }
    row.state = ack ?? 'sending';
    await persist();
    let failures = 0;
    for (let polls = 0; ; polls++) {
      await delay(1500, undefined, { signal });
      check(await enabled(), 'disabled');
      try {
        if (await observe(row, signal, false)) return;
        failures = 0;
      } catch (error) {
        if (error.parallel === 'session' || error.reviewCode || ++failures >= 4) throw error;
      }
      if (!ack && row.state === 'sending' && polls >= 4) check(false, 'unknown');
      if (config.tokens && usage(job) > config.tokens) check(false, 'budget');
    }
  }

  async function verify(row, signal) {
    row.state = 'checking';
    await persist();
    await guard(signal);
    if (remote) {
      Object.assign(row, await remote.inspect(job, row));
      check(row.validation?.passed || row.validation?.unverified, 'tests');
      return;
    }
    const before = await changes(job, row.root, { inputs: row.inputs });
    row.diff = before.diff;
    signal.throwIfAborted();
    const plan = job.plan ?? config.test;
    if (Array.isArray(plan)) for (const { requires } of plan) {
      if (requires && Object.hasOwn(row.inputs ?? job.files, requires)) check(await file(row.root, requires), 'check-changed');
    }
    if (validate === validateCode && Array.isArray(plan) && plan.some(step => !step.missing)) {
      // Builds may create outputs. Never promote generated files from a validation
      // run, or let a command change the already reviewed implementation.
      const copy = row.validationRoot = join(job.work, randomUUID());
      await mkdir(copy, { mode: 0o700 });
      const snapshot = await manifest(row.root, row.native ? job : {}, copy);
      check(digest(snapshot) === before.digest, 'conflict');
      await guard(signal);
      row.validation = await validate(copy, plan, signal);
      for (const [name, stamp] of Object.entries(snapshot)) check((await file(copy, name))?.stamp === stamp, 'conflict');
      row.validationDigest = await manifest(copy).then(digest, () => undefined);
    } else row.validation = await validate(row.root, plan, signal);
    check(row.validation.passed || row.validation.unverified, 'tests');
    signal.throwIfAborted();
    // Snapshot *after* running tests, and reject tests that changed the implementation.
    const seal = join(job.home, randomUUID());
    Object.assign(row, await changes(job, row.root, { seal, expected: before.digest, inputs: row.inputs }), { seal });
  }

  async function perform(row, prompt, winner, recovery = false) {
    if (!recovery && row.state !== 'waiting') return;
    const controller = new AbortController();
    controllers.set(row.id, controller);
    const timer = timeout(config.minutes * 60000);
    const signal = AbortSignal.any([controller.signal, timer]);
    try {
      if (recovery) {
        // Explicit recovery only observes an already submitted prompt. No PUT,
        // branch creation, new session, or implicit continuation.
        check(row.prompt && await observe(row, signal, true), 'unknown');
      } else {
        if (prompt) checkBudget();
        row.started = Date.now();
        row.state = 'creating';
        await persist();
        await create(row, signal, winner);
        if (prompt) await send(row, prompt, signal);
      }
      if (!reviewing(job, row)) await verify(row, signal);
      signal.throwIfAborted();
      row.state = row.validation?.unverified ? 'unverified' : 'passed';
      delete row.error;
    } catch (error) {
      const code = timer.aborted ? 'timeout' : controller.signal.aborted ? 'cancelled' : reason(error);
      row.error = code;
      row.state = controller.signal.aborted ? 'stopped' : 'failed';
      if (!row.ended && (row.prompt || row.setup)) {
        if (recovery || !signal.aborted && code !== 'budget') row.state = 'unknown';
        else {
          try { await kap.stop(row); }
          catch { row.state = 'unknown'; }
        }
        if (row.state === 'unknown') row.error = 'unknown';
      }
    } finally {
      controllers.delete(row.id);
      row.finished = Date.now();
      await persist();
    }
  }

  async function sections(rows) {
    const batches = reviewBatches(rows);
    if (!batches.length) return;
    const required = batches.reduce((n, chunks) => n + chunks.length, 1) +
      Number(rows[0] !== job.final && config.merge === 'auto');
    check(job.used + required <= config.calls, 'budget');
    for (const [i, row] of rows.entries()) {
      row.notes = [];
      for (const [j, patch] of batches[i].entries()) {
        const reviewer = { ...attempt('Review', config.judge), reviewer: true };
        (job.sections ??= []).push(reviewer);
        await perform(reviewer, sectionPrompt(job, row, patch, j + 1, batches[i].length));
        check(reviewer.state === 'passed', reviewer.error ?? 'answer');
        row.notes.push(reviewer.answer.slice(0, 1800));
      }
    }
  }

  async function integrate(label, guidance) {
    const winner = eligible(job).find(row => row.label === label);
    check(winner && !uncertain(job), 'verdict');
    job.selected = label;
    job.selectedDigest = winner.digest;
    job.phase = 'integrating';
    if (job.final) job.previous.push(job.final);
    if (job.finalCheck) job.previous.push(job.finalCheck);
    delete job.finalCheck;
    if (remote && config.merge !== 'auto') {
      await guard();
      await remote.confirm(job, winner);
      // Adopt the exact, reread remote copy. Never dispatch a second prompt to
      // reconstruct a manually selected implementation or count it twice.
      job.final = { ...attempt('Final', winner.model), state: winner.state, root: winner.root, session: winner.session,
        diff: winner.diff, digest: winner.digest, validation: winner.validation, native: winner.native, branch: winner.branch };
      job.phase = 'ready';
      return;
    }
    job.final = attempt('Final', config.judge);
    await perform(job.final, config.merge === 'auto' ? synthesis(job, winner, eligible(job), guidance) : null, winner);
    check(available(job.final), job.final.error ?? 'failed');
    if (job.final.validation.unverified && config.merge === 'auto') {
      await sections([job.final]);
      const reviewer = job.finalCheck = { ...attempt('Review', config.judge), reviewer: true };
      await perform(reviewer, evaluation(job, [job.final]));
      check(reviewer.state === 'passed', reviewer.error ?? 'answer');
      check(decision(reviewer.answer, [job.final]).winner, 'no-winner');
    }
    job.phase = 'ready';
  }

  async function review() {
    check(!uncertain(job), 'unknown');
    const rows = eligible(job);
    check(rows.length, 'no-winner');
    job.phase = 'reviewing';
    if (job.judge) job.previous.push(job.judge);
    await sections(rows);
    job.judge = attempt('Review', config.judge);
    await perform(job.judge, evaluation(job, rows));
    check(job.judge.state === 'passed', job.judge.error ?? 'failed');
    job.verdict = decision(job.judge.answer, rows);
    check(job.verdict.winner, 'no-winner');
    if (config.merge === 'manual') job.phase = 'choose';
    else await integrate(job.verdict.winner);
  }

  async function start() {
    if (!job.baseline) {
      await guard();
      if (remote) await remote.capture(job);
      else if (config.sparse) await captureSource(job);
      else await capture(job);
    }
    job.phase = 'implementing';
    const queue = job.candidates.filter(r => r.state === 'waiting');
    const worker = async () => {
      while (queue.length && !interrupted) {
        const row = queue.shift();
        if (uncertain(job)) { row.state = 'stopped'; continue; }
        await perform(row, implementation(job, row));
      }
    };
    const workers = await Promise.allSettled(Array.from({ length: config.concurrency }, worker));
    check(workers.every(w => w.status === 'fulfilled'), 'interrupted');
    check(!interrupted, 'disabled');
    await review();
  }

  async function recover() {
    await guard();
    for (const row of participants(job)) {
      if (available(row) || ['failed', 'stopped'].includes(row.state)) continue;
      if (row.prompt) await perform(row, null, null, true);
      else { row.state = 'stopped'; row.error = 'interrupted'; }
    }
    check(!uncertain(job), 'unknown');
    if (available(job.final)) {
      if (job.final.validation?.unverified && config.merge === 'auto') {
        check(job.finalCheck?.state === 'passed' && decision(job.finalCheck.answer, [job.final]).winner, 'verdict');
      }
      job.phase = 'ready';
    }
    else if (job.judge?.state === 'passed') {
      job.verdict = decision(job.judge.answer, eligible(job));
      check(job.verdict.winner, 'no-winner');
      job.phase = 'choose';
    } else if (eligible(job).length) {
      // A receipt check must never dispatch a billable review. Offer it as
      // the next explicit action, even after restarting the control host.
      job.phase = 'awaiting-review';
    } else check(false, 'no-winner');
  }

  return { cancel, guard, start, review, integrate, recover };
}

export function usage(job) {
  return [...job.previous, ...participants(job)].reduce((sum, r) => sum + (r.usage?.total ?? 0), 0);
}
