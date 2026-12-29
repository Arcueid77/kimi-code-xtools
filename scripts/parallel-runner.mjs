import { randomUUID } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { advisorDelivery, matchesPrompt, reviewAnswer, reviewerUsage } from '../src/advisor-kap.mjs';
import { redactSecrets } from '../src/secret-redaction.mjs';
import { applyFinal, capture, changes, check, checkedRoot, digest, disjoint, manifest, prepareCopy, same, verifyTree } from './parallel-files.mjs';
import { idle } from './parallel-kap.mjs';
import { decision, evaluation, implementation, synthesis, validateCode } from './parallel-review.mjs';

export function attempt(label, model, strategy) {
  return { id: randomUUID(), label, model, strategy, state: 'waiting' };
}
export const participants = job => [...job.candidates, job.judge, job.final].filter(Boolean);
const eligible = job => job.candidates.filter(r => r.state === 'passed');
const uncertain = job => participants(job).some(row => row.state === 'unknown');
const reason = error => error?.parallel ?? (error?.reviewCode ? 'answer' : 'operation');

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
    row.native = Boolean(job.git && (remote || row !== job.judge));
    if (remote) {
      await guard(signal);
      await remote.prepare(job, row);
    } else if (!row.native) {
      row.root = join(job.work, row.id);
      if (row === job.judge) await mkdir(row.root, { mode: 0o700 });
      else await prepareCopy(job, row.root, winner?.seal, winner?.digest);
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
    const turn = page.turns?.find(t => matchesPrompt(t, row.prompt));
    // These are fresh full sessions. Never attribute another turn to this run.
    check(!page.turns?.some(t => t !== turn) && (!turn || turn.items.filter(i => i.type === 'user_message').length === 1 &&
      turn.items.find(i => i.type === 'user_message').prompt_ids.length === 1), 'session');
    if (!turn) {
      check(!recovery, 'unknown');
      return;
    }
    row.usage = reviewerUsage(turn);
    row.steps = turn.steps?.length;
    // Retain the execution timeline, never the raw tool input, output or reasoning.
    row.tools = turn.items.filter(item => item.type === 'tool_call').slice(-40).map(item => ({
      step: item.step_index, name: redactSecrets(String(item.name ?? '')).slice(0, 100),
      status: String(item.outcome ?? item.status ?? '').slice(0, 32),
    }));
    row.ended = turn.status === 'ended';
    const result = reviewAnswer(page, row.prompt);
    const current = await kap.session(row.session);
    check(equal(current.cwd, row.root), 'session');
    row.pending = current.pending_interaction !== 'none' && !!current.pending_interaction;
    signal.throwIfAborted();
    if (result && idle(current)) {
      row.answer = redactSecrets(result.text);
      if (remote && row !== job.judge) row.validation = remote.validation(turn, config.test);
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
    } else if (row !== job.judge) {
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
      check(row.validation?.passed, 'tests');
      return;
    }
    const before = await changes(job, row.root);
    row.diff = before.diff;
    signal.throwIfAborted();
    row.validation = await validate(row.root, config.test, signal);
    check(row.validation.passed, 'tests');
    signal.throwIfAborted();
    // Snapshot *after* running tests, and reject tests that changed the implementation.
    const seal = join(job.home, randomUUID());
    Object.assign(row, await changes(job, row.root, { seal, expected: before.digest }), { seal });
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
      if (row !== job.judge) await verify(row, signal);
      signal.throwIfAborted();
      row.state = 'passed';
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

  async function integrate(label) {
    const winner = eligible(job).find(row => row.label === label);
    check(winner && !uncertain(job), 'verdict');
    job.selected = label;
    job.selectedDigest = winner.digest;
    job.phase = 'integrating';
    if (job.final) job.previous.push(job.final);
    if (remote && config.merge !== 'auto') {
      await guard();
      await remote.confirm(job, winner);
      // Adopt the exact, reread remote copy. Never dispatch a second prompt to
      // reconstruct a manually selected implementation or count it twice.
      job.final = { ...attempt('Final', winner.model), state: 'passed', root: winner.root, session: winner.session,
        diff: winner.diff, digest: winner.digest, validation: winner.validation, native: winner.native, branch: winner.branch };
      job.phase = 'ready';
      return;
    }
    job.final = attempt('Final', config.judge);
    await perform(job.final, config.merge === 'auto' ? synthesis(job, winner, eligible(job)) : null, winner);
    check(job.final.state === 'passed', job.final.error ?? 'failed');
    job.phase = 'ready';
  }

  async function review() {
    check(!uncertain(job), 'unknown');
    const rows = eligible(job);
    check(rows.length, 'no-winner');
    job.phase = 'reviewing';
    if (job.judge) job.previous.push(job.judge);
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
      if (['passed', 'failed', 'stopped'].includes(row.state)) continue;
      if (row.prompt) await perform(row, null, null, true);
      else { row.state = 'stopped'; row.error = 'interrupted'; }
    }
    check(!uncertain(job), 'unknown');
    if (job.final?.state === 'passed') job.phase = 'ready';
    else if (job.judge?.state === 'passed') {
      job.verdict = decision(job.judge.answer, eligible(job));
      check(job.verdict.winner, 'no-winner');
      job.phase = 'choose';
    } else check(false, 'interrupted');
  }

  return { cancel, guard, start, review, integrate, recover };
}

export function usage(job) {
  return [...job.previous, ...participants(job)].reduce((sum, r) => sum + (r.usage?.total ?? 0), 0);
}
