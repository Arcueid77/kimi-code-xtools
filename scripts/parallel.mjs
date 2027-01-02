import { mkdir, readdir } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, join } from 'node:path';
import { readJson, writeJson } from './update-state.mjs';
import { isSafeMode } from './feature-settings.mjs';
import { applyFinal, check, checkedRoot, cleanCopy, disjoint, hash, same } from './parallel-files.mjs';
import { connectDesktop, localId } from './parallel-kap.mjs';
import { configuration, mergeGuidance } from './parallel-review.mjs';
import { projectKind } from './parallel-source.mjs';
import { discoverValidation, selectedChecks } from './parallel-validation.mjs';
import { attempt, available, participants, reviewBatches, runner, usage } from './parallel-runner.mjs';
import { remoteHostOrigin, remoteId, remoteIdOrigin } from '../src/remote-identity.mjs';
import { redactSecrets } from '../src/secret-redaction.mjs';

const uuid = v => typeof v === 'string' && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(v);
const moving = ['preparing', 'implementing', 'reviewing', 'integrating', 'recovering', 'applying', 'cleaning'];
const remembered = config => ({
  candidates: config.candidates, judge: config.judge, mode: config.mode, merge: config.merge,
  test: config.test, command: config.command, script: config.script, cwd: config.cwd,
  concurrency: config.concurrency, minutes: config.minutes, calls: config.calls, tokens: config.tokens,
});

// Keep the sidebar independent of the full status payload (patches, replies,
// commands and absolute paths). Only emit session IDs in their owning scope.
function sidebarRun(job, active) {
  const scoped = id => job.host ? remoteId(job.host, id) : id;
  const seen = new Set();
  const children = [...participants(job), ...(job.previous ?? [])].filter(row => {
    // Adopting a remote winner can reuse its session for the final result.
    if (!row.session) return true;
    if (seen.has(row.session)) return false;
    seen.add(row.session);
    return true;
  }).map(row => ({
    id: row.id, label: row.label, state: row.state, model: row.model?.split('/').pop(),
    session: localId(row.session) && row.session !== job.parent ? scoped(row.session) : undefined,
    copy: !row.native && Boolean(row.root) && uuid(row.id),
    previous: job.previous?.includes(row) || undefined,
  }));
  return {
    id: job.id, parent: scoped(job.parent), workspace: scoped(job.workspace), host: job.host,
    created: job.created, active, phase: !active && moving.includes(job.phase) ? 'interrupted' : job.phase,
    error: job.error, used: job.used, task: redactSecrets(job.config.task).slice(0, 160),
    count: job.candidates.length, children,
  };
}

// A new synthesis is a billable action. It may reuse a completed verdict,
// never a partial review, a stale receipt or an in-progress attempt.
function canSynthesize(job) {
  const rows = job.candidates.filter(available);
  return ['failed', 'choose', 'ready'].includes(job.phase) && job.judge?.state === 'passed' &&
    rows.length > 1 && rows.some(r => r.label === job.verdict?.winner) &&
    !participants(job).some(r => r.state === 'unknown');
}

// With no executable checks, integrate() must also request an independent
// final review. Additional sections depend on the as-yet unknown final diff.
function minSynthesisCalls(job) {
  return job.config.test === 'diff' || job.config.test === 'static' ||
    (Array.isArray(job.plan) && !job.plan.length) ? 2 : 1;
}

function present(job, active) {
  if (!job) return null;
  const phase = !active && moving.includes(job.phase) ? 'interrupted' : job.phase;
  const reviewable = !active && ['failed', 'awaiting-review'].includes(phase) && job.candidates.filter(available);
  const show = row => row && {
    id: row.id, label: row.label, model: row.model, state: row.state, started: row.started, finished: row.finished,
    session: job.host && row.session ? remoteId(job.host, row.session) : row.session,
    steps: row.steps, tools: row.tools, error: row.error, usage: row.usage,
    answer: row.answer, validation: row.validation, diff: row.diff, digest: row.digest, root: row.root,
  };
  return {
    id: job.id, epoch: job.epoch, phase, active, error: job.error, created: job.created, root: job.root,
    ...(job.host && { host: job.host, workspace: remoteId(job.host, job.workspace) }),
    task: job.config.task, acceptance: job.config.acceptance, mode: job.config.mode, merge: job.config.merge,
    kind: job.kind, partial: job.partial, finalCheck: show(job.finalCheck), sections: job.sections?.map(show),
    ...(reviewable?.length && { reviewParts: reviewBatches(reviewable).flat().length }),
    ...(!active && phase === 'failed' && !job.used && { retryOptions: {
      ...remembered(job.config), context: job.config.context, paths: job.config.paths.join('\n'),
    } }),
    canSynthesize: !active && canSynthesize(job), minSynthesisCalls: minSynthesisCalls(job), minutes: job.config.minutes,
    calls: job.config.calls, used: job.used, tokens: job.config.tokens, total: usage(job),
    candidates: job.candidates.map(show), judge: show(job.judge), final: show(job.final),
    selected: job.selected, verdict: job.verdict, cleaned: job.cleaned, history: job.previous.map(show),
  };
}

// One control-host owns this queue (control.pid). No renderer race may reserve
// two runs, two retries or two applies for the same revision.
export function createParallel(base, { enabled, connect = connectDesktop, connectRemote, historyIdentity, validate, delay, timeout,
  scratch = join(homedir(), '.kimi-xtools-parallel') }) {
  const directory = join(base, 'parallel');
  let active, queue = Promise.resolve();
  const allowed = async () => enabled() && !await isSafeMode(base);
  const state = id => join(directory, id, 'run.json');
  async function read(key) {
    if (active?.job.key === key) return active.job;
    const index = await readJson(join(directory, key + '.json'));
    if (!index) return;
    check(uuid(index.id), 'interrupted');
    const job = await readJson(state(index.id));
    check(job && job.key === key && job.id === index.id && same(job.home, join(directory, job.id)) &&
      same(job.work, join(scratch, job.id)), 'interrupted');
    return job;
  }
  // Only an indexed run can be reopened. The parent may be empty, renamed
  // or absent from the current sidebar page. Never look it up by title.
  async function recent({ profile, hosts }) {
    check(typeof historyIdentity === 'function' && Array.isArray(hosts), 'account');
    const identity = await historyIdentity().catch(() => null);
    const account = identity?.account ?? 'local', space = identity?.space;
    check(profile === JSON.stringify([account, space, null, null]), 'account');
    const selected = new Set(hosts.filter(host => identity?.account && remoteHostOrigin(host)?.account === account));
    const entries = await readdir(directory, { withFileTypes: true }).catch(error => {
      if (error.code === 'ENOENT') return [];
      throw error;
    });
    const runs = [];
    for (const entry of entries) {
      if (!entry.isFile() || !/^[a-f0-9]{64}\.json$/.test(entry.name)) continue;
      const key = entry.name.slice(0, 64);
      const job = await read(key).catch(() => null);
      if (!job || !localId(job.parent) || (job.host && !selected.has(job.host)) ||
          !Number.isSafeInteger(job.created) || typeof job.config?.task !== 'string') continue;
      const parent = job.host ? remoteId(job.host, job.parent) : job.parent;
      const scope = JSON.stringify([account, space, job.host, parent]);
      if (hash(JSON.stringify([scope, job.parent])) !== key) continue;
      runs.push(sidebarRun(job, active?.job === job));
    }
    check(await allowed(), 'disabled');
    return { runs: runs.sort((a, b) => b.created - a.created) };
  }
  function launch(job, kap, work) {
    let writes = Promise.resolve();
    function persist() {
      const data = structuredClone(job);
      writes = writes.then(() => writeJson(state(job.id), data));
      return writes;
    }
    const engine = runner(job, kap, { persist, enabled: allowed, validate, delay, timeout });
    const slot = active = { job, engine };
    slot.done = (async () => {
      try {
        await persist();
        await work(engine);
      } catch (error) {
        job.phase = job.phase === 'applying' && error.parallel === 'readonly' ? 'ready' : 'failed';
        job.error = error.parallel ?? 'operation';
      } finally {
        try { await persist(); }
        finally { if (active === slot) active = undefined; }
      }
    })().catch(() => { job.error = 'interrupted'; });
  }

  async function execute(input) {
    check(await allowed(), 'disabled');
    const { action, port, scope, run, epoch, id } = input;
    if (action === 'recent') return recent(input);
    const origin = remoteIdOrigin(input.parent);
    const host = origin?.host;
    const parent = origin ? origin.id : input.parent;
    check(localId(parent) && typeof scope === 'string' && scope.length < 1024 && scope.length > 0, 'session');
    const device = host && remoteHostOrigin(host);
    let partition = scope;
    if (host) {
      let parts;
      try { parts = JSON.parse(scope); } catch {}
      check(device && connectRemote && input.host === host && Array.isArray(parts) && parts.length === 4 &&
        parts[0] === device.account && parts[2] === host && parts[3] === input.parent, 'account');
      // Legacy dotted URLs and safe reload URLs must share one reservation.
      partition = JSON.stringify([device.account, parts[1], host, remoteId(host, parent)]);
    } else check(!input.host, 'session');
    const key = hash(JSON.stringify([partition, parent]));
    let job = await read(key);
    check(!job || job.host === host && job.parent === parent, 'session');
    const result = () => ({ job: present(job, !!active && active.job === job),
      ...(job && { sidebar: sidebarRun(job, active?.job === job) }) });
    if (action === 'status') return result();
    if (action === 'cancel' || action === 'finish') {
      check(active && active.job === job && job.id === run && job.phase === 'implementing', 'stale');
      if (action === 'cancel') check(job.candidates.some(r => r.id === id), 'stale');
      else check(job.candidates.some(available), 'no-winner');
      active.engine.cancel(action === 'cancel' ? id : undefined);
      return result();
    }
    if (action === 'start' && job && run === job.id) return result();
    check(!active, 'busy');
    const kap = host ? await connectRemote(device, scope) : await connect(base, port, scope, parent);
    check(Boolean(kap.remote) === Boolean(host), 'session');
    const owner = await kap.identity();
    const target = await kap.parent(parent);
    if (!host) for (const path of [base, scratch]) disjoint(target.root, path);
    const preferences = join(directory, 'options-' + hash(JSON.stringify([owner, host, target.workspace, target.root])) + '.json');
    if (action === 'catalog') {
      const options = await readJson(preferences);
      const models = await kap.models();
      const common = { models, root: target.root, workspace: target.workspace, idle: target.idle, options };
      if (host) return { ...common, host, git: await kap.remote.canUseGit(parent), workspace: remoteId(host, target.workspace) };
      const { kind, git } = await projectKind(target.root);
      const { checks, truncated } = await discoverValidation(target.root);
      return { ...common, kind, git, truncated, checks: checks.map(({ id, command, at, auto, script, missing }) =>
        ({ id, command, at, auto, script, missing: Boolean(missing) })) };
    }
    check(await allowed(), 'disabled');
    if (action === 'start') {
      check(uuid(run) && target.idle && input.previous === (job?.id ?? null) &&
        (!job || ['applied', 'failed', 'archived'].includes(job.phase) && !participants(job).some(r => r.state === 'unknown')), 'stale');
      const models = await kap.models();
      if (host) check(input.config?.remote === true && input.config.workspace === remoteId(host, target.workspace) &&
        kap.remote.equal(input.config.root, target.root), 'stale');
      const config = configuration(input.config, models, Boolean(host));
      if (!host && input.config.root !== undefined) check(same(target.root, input.config.root) &&
        target.workspace === input.config.workspace, 'stale');
      const plan = host ? undefined : selectedChecks(config,
        ['auto','script'].includes(config.test) ? await discoverValidation(target.root) : undefined);
      check(await allowed() && await kap.identity() === owner, 'stale');
      const home = join(directory, run), work = join(scratch, run);
      await mkdir(directory, { recursive: true, mode: 0o700 });
      await checkedRoot(directory);
      if (!host) {
        await mkdir(scratch, { recursive: true, mode: 0o700 });
        await checkedRoot(scratch);
      }
      await mkdir(home, { mode: 0o700 });
      if (!host) await mkdir(work, { mode: 0o700 });
      if (input.config.remember === true) await writeJson(preferences, remembered(config));
      if (input.config.remember === false && await readJson(preferences)) await writeJson(preferences, null);
      job = { id: run, created: Date.now(), key, owner, parent, host, workspace: target.workspace, root: target.root, plan,
        work, home, base: join(home, 'base'), phase: 'preparing', config, used: 0, epoch: 1, previous: [],
        candidates: config.candidates.map(({ model, strategy }, i) => attempt('ABCD'[i], model, strategy)),
        aliases: models.flatMap(m => [m.id, m.label, m.provider]).filter(v => typeof v === 'string') };
      await writeJson(state(run), job);
      await writeJson(join(directory, key + '.json'), { id: run });
      launch(job, kap, engine => engine.start());
      return result();
    }
    check(job && run === job.id && job.epoch === epoch && job.parent === parent && job.owner === owner &&
      job.workspace === target.workspace && (kap.remote?.equal ?? same)(job.root, target.root) && input.confirm === true, 'stale');
    const phase = present(job, false).phase;
    const passed = job.candidates.filter(available);
    const unknown = participants(job).some(r => r.state === 'unknown');
    const row = job.candidates.find(r => r.id === id);
    const begin = (phase, task) => {
      job.phase = phase;
      job.epoch++;
      delete job.error;
      launch(job, kap, task);
      return result();
    };
    if (action === 'recover') {
      check((phase === 'interrupted' || unknown) && !['applying', 'cleaning'].includes(job.phase), 'stale');
      return begin('recovering', engine => engine.recover());
    }
    check(!unknown, 'unknown');
    if (host && action === 'handoff') {
      check(phase === 'ready' && target.idle && available(job.final) && input.digest === job.final.digest, 'stale');
      await kap.remote.confirm(job, job.final);
      check(await allowed() && await kap.identity() === job.owner, 'stale');
      return { ...result(), verified: true };
    }
    check(!host || !['apply', 'clean'].includes(action), 'remote-write');
    if (action === 'archive') {
      check(['ready', 'choose', 'awaiting-review'].includes(phase), 'stale');
      job.phase = 'archived';
      job.epoch++;
      await writeJson(state(run), job);
      return result();
    }
    if (action === 'apply') {
      check(phase === 'ready' && target.idle && available(job.final) && input.digest === job.final.digest, 'stale');
      return begin('applying', async engine => {
        await engine.guard();
        await applyFinal(job, { beforeWrite: () => engine.guard() });
        job.phase = 'applied';
      });
    }
    if (action === 'clean') {
      check(phase === 'applied' && !job.cleaned, 'stale');
      return begin('cleaning', async engine => {
        try {
          for (const item of [...participants(job), ...job.previous]) {
            if (item.validationRoot && item.validationDigest && !item.validationCleaned) {
              const name = basename(item.validationRoot);
              check(uuid(name) && same(item.validationRoot, join(job.work, name)), 'unsafe-path');
              await engine.guard();
              await cleanCopy(item.validationRoot, item.validationDigest);
              item.validationCleaned = true;
            }
            if (!item.root || item.native || !item.digest || item.cleaned) continue;
            check(uuid(item.id) && same(item.root, join(job.work, item.id)), 'unsafe-path');
            await engine.guard();
            const session = await kap.session(item.session);
            check(session.activity === 'idle' && same(session.cwd, item.root), 'busy');
            await cleanCopy(item.root, item.digest);
            item.cleaned = true;
          }
          job.cleaned = true;
        } catch (error) { job.error = error.parallel ?? 'operation'; }
        job.phase = 'applied';
      });
    }
    check(['failed', 'choose', 'ready', 'awaiting-review'].includes(phase) && target.idle, 'stale');
    if (job.git) check(input.branches === true, 'branches');
    if (action === 'choose') {
      check(passed.includes(row) && job.verdict?.winner, 'verdict');
      job.config.merge = 'manual';
      return begin('integrating', engine => engine.integrate(row.label));
    }
    if (['review', 'synthesize'].includes(action) && passed.length && input.calls != null) {
      check(Number.isSafeInteger(input.calls) && input.calls >= job.config.calls && input.calls <= 16, 'budget');
      job.config.calls = input.calls;
    }
    check(job.used < job.config.calls, 'budget');
    if (action === 'synthesize') {
      check(canSynthesize(job) && passed.includes(row), 'verdict');
      check(job.used + minSynthesisCalls(job) <= job.config.calls, 'budget');
      const guidance = mergeGuidance(input.guidance);
      if (input.minutes != null) {
        check(Number.isSafeInteger(input.minutes) && input.minutes >= 1 && input.minutes <= 120, 'invalid');
        job.config.minutes = input.minutes;
      }
      job.config.merge = 'auto';
      return begin('integrating', async engine => {
        if (host) for (const candidate of passed) {
          await engine.guard();
          await kap.remote.confirm(job, candidate);
        }
        await engine.integrate(row.label, guidance);
      });
    }
    if (action === 'retry') {
      check(row && job.baseline && ['failed', 'stopped'].includes(row.state), 'stale');
      job.previous.push(row);
      job.candidates[job.candidates.indexOf(row)] = attempt(row.label, row.model, row.strategy);
    } else check(action === 'review' && passed.length, 'stale');
    job.previous.push(...[job.final, job.judge, job.finalCheck, ...(job.sections ?? [])].filter(Boolean));
    delete job.finalCheck;
    delete job.sections;
    for (const candidate of job.candidates) delete candidate.notes;
    delete job.final;
    delete job.judge;
    delete job.selected;
    delete job.verdict;
    return begin('preparing', engine => action === 'retry' ? engine.start() : engine.review());
  }
  return {
    request(input) {
      const next = queue.then(() => execute(input));
      queue = next.catch(() => {});
      return next;
    },
    stop(remoteOnly = false) { if (!remoteOnly || active?.job.host) active?.engine.cancel(undefined, true); },
    async close() { await queue; active?.engine.cancel(undefined, true); await active?.done; },
  };
}
