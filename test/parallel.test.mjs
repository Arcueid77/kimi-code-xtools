import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { link, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { featurePreset, normalizeFeatures, setFeatureMode } from '../src/feature-config.mjs';
import { createParallel } from '../scripts/parallel.mjs';
import { attempt, runner } from '../scripts/parallel-runner.mjs';
import { parallelIdentity, parallelKap } from '../scripts/parallel-kap.mjs';
import { validateCode, configuration, decision } from '../scripts/parallel-review.mjs';
import { applyFinal, capture, changes, digest, manifest, prepareCopy, selection, verifyTree } from '../scripts/parallel-files.mjs';
import { setSafeMode } from '../scripts/feature-settings.mjs';
import { startControlHost } from '../scripts/control-host.mjs';
import { readJson, writeJson } from '../scripts/update-state.mjs';

const baseConfig = {
  mode: 'patch', merge: 'auto', task: 'Return 42', context: 'Keep notes.txt intact', acceptance: 'A passing test',
  candidates: [{ model: 'alpha-1', strategy: 'same' }, { model: 'alpha-1', strategy: 'small' }],
  judge: 'bravo-2', minutes: 1, calls: 8, tokens: 0, concurrency: 2, test: 'node', confirm: true,
};
const catalog = [{ id: 'alpha-1', label: 'Alpha', provider: 'VendorA' }, { id: 'bravo-2', label: 'Bravo', provider: 'VendorB' }];
const result = winner => JSON.stringify({ winner, reason: 'Tested correctness', borrow: 'Keep tests',
  scores: { A: [9, 9, 9, 9, 9, 9], B: [8, 8, 8, 8, 8, 8] } });
async function temporary(t) {
  const folder = await realpath(await mkdtemp(join(tmpdir(), 'xt-parallel-')));
  t.after(() => rm(folder, { recursive: true, force: true }));
  return folder;
}
const fakeTest = async () => ({ passed: true, command: 'node --test', log: 'one pass', ms: 4 });

async function fixture(t, settings = {}) {
  const folder = await temporary(t);
  const root = join(folder, 'project'), base = join(folder, 'profile');
  await mkdir(root);
  await writeFile(join(root, 'notes.txt'), 'user edits\r\n');
  await writeFile(join(root, 'answer.cjs'), 'module.exports = 0;\n');
  await writeFile(join(root, 'answer.test.cjs'), "require('node:assert').equal(require('./answer.cjs'), 42);\n");
  const parent = 'session_parent';
  const identity = { parent, port: 3210, scope: 'account1' };
  const run = randomUUID();
  const sends = [], stopped = [], sessions = new Map(), records = new Map();
  let enabled = true, owner = 'same', live = 0, peak = 0;
  const kap = {
    identity: async () => owner,
    models: async () => catalog,
    parent: async id => { assert.equal(id, parent); return { root, workspace: 'repo', idle: true }; },
    async create(job, row) {
      const id = 'session_' + row.id;
      const s = { id, cwd: row.root, activity: 'idle' };
      sessions.set(id, s);
      return s;
    },
    async session(id) { return sessions.get(id); },
    async submit(row, prompt, signal) {
      assert.notEqual(row.session, parent);
      sends.push({ row, prompt });
      live++;
      peak = Math.max(peak, live);
      const { label } = row;
      const answer = label === 'Review' ? result(settings.winner === undefined ? 'A' : settings.winner) : 'Alpha VendorA alpha-1 explanation';
      try {
        if (settings.wait === label) {
          settings.onWaiting?.();
          await delay(10000, undefined, { signal });
        }
        await delay(15);
        if (label !== 'Review') {
          const path = join(row.root, 'answer.cjs');
          assert.equal(await readFile(join(row.root, 'notes.txt'), 'utf8'), 'user edits\r\n');
          if (label === 'Final') assert.match(await readFile(path, 'utf8'), /\/\/ A/);
          else assert.match(await readFile(path, 'utf8'), /= 0/);
          await writeFile(path, 'module.exports = 42; // ' + label + '\n');
          await writeFile(join(row.root, 'extra.txt'), 'new ' + label);
        }
        records.set(row.session, { status: 'ended', outcome: settings.fail?.includes(label) ? 'failed' : 'completed',
          usage: { input_other: 10, input_cache_read: 0, input_cache_creation: 0, output: 5 },
          items: [{ type: 'user_message', prompt_ids: [row.prompt] },
            { type: 'tool_call', name: 'WriteFile', outcome: 'completed', input: 'raw tool input' },
            { type: 'assistant_message', text: answer }] });
        if (settings.lost === label) throw new Error('disconnect');
        return { submitted: true, accepted_as: 'turn', prompt_id: row.prompt };
      } finally { live--; }
    },
    async turns(row) {
      if (settings.hidden === row.label) return { turns: [] };
      return { turns: [records.get(row.session)].filter(Boolean) };
    },
    async stop(row) { stopped.push(row.label); },
  };
  const service = () => createParallel(base, { enabled: () => enabled, connect: async () => kap,
    scratch: join(folder, 'copies'), validate: settings.validate ?? fakeTest, timeout: settings.timeout,
    delay: (_, value, opts) => delay(2, value, opts) });
  let client = service();
  t.after(async () => client.close());
  const request = (action, body = {}) => client.request({ action, ...identity, run, ...body });
  const wait = async (condition = j => !j.active) => {
    for (let i = 0; i < 2000; i++) {
      const { job } = await request('status');
      if (condition(job)) return job;
      await delay(10);
    }
    assert.fail('parallel timeout');
  };
  return { root, base, sends, stopped, sessions, records, run, peak: () => peak, request, wait,
    disable: () => { enabled = false; }, changeOwner: () => { owner = 'different'; },
    restart: async () => { await client.close(); client = service(); },
    start: (overrides = {}) => request('start', { config: { ...baseConfig, ...overrides }, previous: null }),
    act: (action, job, row) => request(action, { epoch: job.epoch, confirm: true, digest: job.final?.digest, id: row?.id }),
  };
}

test('same task, physical copies, anonymous review, real node tests and a separate final validation before explicit apply', async t => {
  const f = await fixture(t, { validate: validateCode, lost: 'A' });
  await Promise.all([f.start(), f.start()]);
  const job = await f.wait();
  assert.equal(job.phase, 'ready', JSON.stringify(job));
  assert.equal(f.peak(), 2);
  assert.equal(f.sends.length, 4);
  assert.equal(new Set(f.sends.map(s => s.row.prompt)).size, 4);
  assert.equal(new Set(f.sends.map(s => s.row.root)).size, 4);
  for (const row of [...job.candidates, job.final]) assert.ok(row.validation.passed);
  for (const s of f.sends) assert.match(s.prompt, /Return 42/);
  const review = f.sends.find(s => s.row.label === 'Review').prompt;
  assert.doesNotMatch(review, /alpha-1|VendorA|Alpha|bravo-2/);
  assert.match(review, /WriteFile/);
  assert.doesNotMatch(review, /raw tool input/);
  assert.match(review, /extra.txt/);
  assert.match(review, /--test-concurrency/);
  assert.equal(job.total, 60);
  assert.match(job.final.diff, /\/\/ Final/);
  assert.equal(await readFile(join(f.root, 'answer.cjs'), 'utf8'), 'module.exports = 0;\n');
  await f.restart();
  assert.equal((await f.request('status')).job.phase, 'ready');
  assert.equal((await f.request('status', { parent: 'session_second' })).job, null);
  assert.equal((await f.request('status', { scope: 'account2' })).job, null);
  await assert.rejects(f.request('apply', { epoch: job.epoch, confirm: true, digest: 'different' }), /stale/);
  await f.act('apply', job);
  const done = await f.wait();
  assert.equal(done.phase, 'applied');
  assert.equal(await readFile(join(f.root, 'extra.txt'), 'utf8'), 'new Final');
  assert.equal(await readFile(join(f.root, 'notes.txt'), 'utf8'), 'user edits\r\n');
  assert.equal(f.sends.length, 4);
  await assert.rejects(f.act('apply', job), /stale/);
  await writeFile(join(done.candidates[0].root, 'keep.txt'), 'afterwards');
  await f.act('clean', done);
  assert.equal((await f.wait()).error, 'conflict');
  assert.equal(await readFile(join(done.candidates[0].root, 'keep.txt'), 'utf8'), 'afterwards');
});

test('P4 physical copies, different models, one-at-a-time and manual selection revalidate only the chosen snapshot', async t => {
  const f = await fixture(t);
  await f.start({ mode: 'p4', merge: 'manual', concurrency: 1, candidates: [baseConfig.candidates[0], { model: 'bravo-2', strategy: 'speed' }] });
  const job = await f.wait();
  assert.equal(job.phase, 'choose');
  assert.equal(f.peak(), 1);
  assert.equal(f.sends.length, 3);
  assert.equal(job.candidates[1].model, 'bravo-2');
  await f.act('choose', job, job.candidates[1]);
  const manual = await f.wait();
  assert.equal(manual.phase, 'ready');
  assert.match(manual.final.diff, /\/\/ B/);
  assert.notEqual(manual.final.root, job.candidates[1].root);
  assert.equal(f.sends.length, 3);
  await writeFile(join(f.root, 'extra.txt'), 'untracked edit');
  await f.act('apply', manual);
  assert.equal((await f.wait()).error, 'conflict');
  assert.equal(await readFile(join(f.root, 'extra.txt'), 'utf8'), 'untracked edit');
  assert.match(await readFile(join(f.root, 'answer.cjs'), 'utf8'), /= 0/);
});

test('unknown receipt survives helper interruption and can only reconcile the original prompt', async t => {
  const settings = { lost: 'B', hidden: 'B' };
  const f = await fixture(t, settings);
  await f.start({ merge: 'best' });
  const job = await f.wait();
  assert.equal(job.error, 'unknown');
  assert.equal(f.sends.length, 2);
  await assert.rejects(f.act('retry', job, job.candidates[1]), /unknown/);
  const path = join(f.base, 'parallel', f.run, 'run.json');
  const disk = await readJson(path);
  disk.phase = 'implementing';
  disk.candidates[1].state = 'sending';
  await writeJson(path, disk);
  await f.restart();
  const restored = (await f.request('status')).job;
  assert.equal(restored.phase, 'interrupted');
  delete settings.hidden;
  await f.act('recover', restored);
  const checked = await f.wait();
  assert.equal(checked.candidates[1].state, 'passed');
  assert.equal(f.sends.length, 2);
  await f.act('review', checked);
  assert.equal((await f.wait()).phase, 'ready');
  assert.deepEqual(f.sends.map(s => s.row.label).sort(), ['A', 'B', 'Review']);
});

test('all failed, retry one attempt, budget and explicit no-winner outcomes', async t => {
  const settings = { fail: ['A', 'B'] };
  const f = await fixture(t, settings);
  await f.start({ merge: 'best', calls: 4 });
  const failed = await f.wait();
  assert.equal(failed.error, 'no-winner');
  assert.equal(f.sends.length, 2);
  settings.fail = [];
  settings.winner = null;
  await f.act('retry', failed, failed.candidates[0]);
  const reviewed = await f.wait();
  assert.equal(reviewed.error, 'no-winner');
  assert.equal(reviewed.final, undefined);
  assert.notEqual(reviewed.candidates[0].session, failed.candidates[0].session);
  assert.equal(reviewed.history.length, 1);
  await assert.rejects(f.act('review', reviewed), /budget/);
});

test('stop remaining candidates or cancel an individual without aborting the parent', async t => {
  for (const action of ['cancel', 'finish']) {
    const f = await fixture(t, { wait: 'B' });
    await f.start({ merge: 'best' });
    const active = await f.wait(j => j.candidates[0].state === 'passed');
    await f.act(action, active, active.candidates[1]);
    const final = await f.wait();
    assert.equal(final.phase, 'ready');
    assert.equal(final.candidates[1].state, 'stopped');
    assert.deepEqual(f.stopped, ['B']);
  }
});

test('validation cannot be replaced with a model claim and a failing final cannot be applied', async t => {
  let n = 0;
  const f = await fixture(t, { validate: async () => ({ passed: ++n !== 3, log: 'test failed' }) });
  await f.start();
  const job = await f.wait();
  assert.equal(job.final.error, 'tests');
  assert.equal(job.phase, 'failed');
  await assert.rejects(f.act('apply', job), /stale/);
  f.changeOwner();
  await assert.rejects(f.act('choose', job, job.candidates[0]), /stale/);
});

test('Parallel entry defaults on for fresh and pre-Parallel profiles and respects saved modes', () => {
  const id = 'chat.parallel';
  for (const profile of ['standard', 'compatible', 'full', 'custom']) {
    const previous = featurePreset(profile);
    assert.equal(previous.features[id], 'on');
    delete previous.features[id];
    assert.equal(normalizeFeatures(previous).features[id], 'on');
    for (const mode of ['off', 'auto']) {
      const saved = setFeatureMode(featurePreset(profile), id, mode);
      assert.equal(normalizeFeatures(saved).features[id], mode);
      assert.equal(normalizeFeatures(previous, saved).features[id], mode);
    }
  }
});

test('no dispatch on invalid consent, unsafe paths, disabled or safe mode', async t => {
  for (const input of ['../parent', 'X:\\file', '.git/config', 'a/.env', 'nested/../file', '//server']) assert.throws(() => selection(input));
  assert.throws(() => configuration({ ...baseConfig, mode: 'git' }, catalog), /branches/);
  assert.throws(() => configuration({ ...baseConfig, test: 'echo other' }, catalog), /invalid/);
  assert.throws(() => decision(result('B'), [{ label: 'A' }]), /verdict/);
  const f = await fixture(t);
  assert.deepEqual(await f.request('status'), { job: null });
  await assert.rejects(f.start({ confirm: false }), /invalid/);
  await assert.rejects(f.start({ mode: 'git', branches: false }), /branches/);
  assert.equal(f.sessions.size, 0);
  await setSafeMode(f.base, true);
  await assert.rejects(f.start(), /disabled/);
  await setSafeMode(f.base, false);
  f.disable();
  await assert.rejects(f.start(), /disabled/);
  assert.equal(f.sends.length, 0);
});

test('native KAP contract binds root, model, prompt ID, exact abort and never uses Fork', async t => {
  const root = await temporary(t);
  const requests = [];
  const api = parallelKap(async (path, body, method) => {
    requests.push({ path, body, method });
    if (path === '/workspaces') return { items: [{ id: 'local', root, additional_dirs: [] }] };
    if (path === '/sessions/session_parent') return { id: 'session_parent', cwd: root, workspace_root: root, workspace_id: 'local', activity: 'idle' };
    if (path.endsWith(':abort')) return { aborted: true };
    return { id: 'session_candidate' };
  });
  assert.equal((await api.parent('session_parent')).idle, true);
  await assert.rejects(api.session('xrc_remote'), /session/);
  const row = { native: true, label: 'A', model: 'm', session: 'session_candidate', prompt: randomUUID() };
  await api.create({ workspace: 'local', git: { branch: 'main' }, id: randomUUID() }, row);
  const created = requests.at(-1).body;
  assert.deepEqual(created.worktree, { source_branch: 'main', include_local_changes: true, use_remote: false });
  assert.equal(created.agent_config.permission_mode, 'manual');
  await api.submit(row, 'task');
  assert.equal(requests.at(-1).method, 'PUT');
  assert.equal(requests.at(-1).path, '/sessions/session_candidate/prompts/' + row.prompt);
  await api.stop(row);
  assert.ok(requests.at(-1).path.endsWith(row.prompt + ':abort'));
  assert.ok(requests.every(r => !r.path.includes(':fork')));
});

test('worktree setup never submits against the initial cwd, a stopped tree or a ready tree pointing back to the source', async t => {
  const root = await temporary(t);
  const job = { root, owner: 'local', parent: 'session_parent', workspace: 'project', baseline: 'captured',
    config: baseConfig, git: { branch: 'source' }, previous: [], used: 0,
    candidates: ['A', 'B'].map(label => attempt(label, 'alpha-1', 'same')) };
  const setup = (id, status) => ({ id, cwd: root, activity: 'idle', workspace_id: 'project', worktree: { setup: { status } } });
  const polls = [];
  const engine = runner(job, {
    identity: async () => job.owner, parent: async () => job,
    create: async (_, row) => setup('session_' + row.label, 'running'),
    session: async id => { polls.push(id); return setup(id, id === 'session_A' ? 'stopped' : 'ready'); },
    submit: () => assert.fail('no verified worktree'),
  }, { persist: async () => {}, enabled: () => true, delay: async () => {} });
  await assert.rejects(engine.start(), /no-winner/);
  assert.deepEqual(polls.sort(), ['session_A', 'session_B']);
  assert.deepEqual(job.candidates.map(r => r.error), ['worktree', 'overlap']);
  assert.equal(job.used, 0);
});

test('real detached Git fixture verifies commit, tracked edits, untracked files, native setup and index preservation', async t => {
  const folder = await temporary(t);
  const repo = join(folder, 'repo.git');
  const root = join(folder, 'source'), candidate = join(folder, 'candidate');
  // No branch or checkout in the developer's repository. All commits are
  // unreachable fixture objects and both temporary Git worktrees are detached.
  const command = (cwd, args, input) => execFileSync('git', ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'core.autocrlf=false', ...args],
    { cwd, input, windowsHide: true, encoding: 'utf8', stdio: 'pipe' }).trim();
  command(folder, ['init', '--bare', repo]);
  const blob = command(repo, ['hash-object', '-w', '--stdin'], 'original\n');
  const tree = command(repo, ['mktree'], '100644 blob ' + blob + '\tfile.txt\n');
  const commit = command(repo, ['commit-tree', tree, '-m', 'fixture']);
  for (const path of [root, candidate]) command(repo, ['worktree', 'add', '--detach', path, commit]);
  const edit = async root => {
    await writeFile(join(root, 'file.txt'), 'dirty\n');
    await writeFile(join(root, 'local.txt'), 'untracked\n');
  };
  await edit(root);
  const index = command(root, ['ls-files', '--stage']);
  const base = join(folder, 'base');
  await mkdir(base);
  const job = { root, base, git: { common: repo, commit, branch: 'source-fixture' }, config: { paths: [] } };
  job.files = await manifest(root, job, base);
  job.baseline = digest(job.files);
  await assert.rejects(verifyTree(job, candidate), /baseline/);
  await assert.rejects(verifyTree(job, root), /overlap/);
  await edit(candidate);
  await verifyTree(job, candidate);
  await writeFile(join(candidate, 'file.txt'), 'dirty\nimplemented\n');
  const seal = join(folder, 'seal');
  job.final = { native: true, seal, ...await changes(job, candidate, { seal }) };
  await assert.rejects(applyFinal(job), /conflict/);
  job.git.branch = ''; // both fixtures are detached
  await applyFinal(job);
  assert.equal(await readFile(join(root, 'file.txt'), 'utf8'), 'dirty\nimplemented\n');
  assert.equal(await readFile(join(root, 'local.txt'), 'utf8'), 'untracked\n');
  assert.equal(command(root, ['ls-files', '--stage']), index);
  assert.equal(command(repo, ['for-each-ref', 'refs/heads']), '');
});

test('scoped copies reject path escapes, hardlinks, out-of-scope changes and seal tampering', async t => {
  const folder = await temporary(t);
  const root = join(folder, 'source'), base = join(folder, 'baseline'), copy = join(folder, 'copy');
  await mkdir(root);
  await writeFile(join(root, 'a.txt'), 'alpha');
  await writeFile(join(root, 'b.txt'), 'beta');
  const job = { root, base, config: { mode: 'patch', paths: ['a.txt'] } };
  await capture(job);
  await prepareCopy(job, copy);
  await assert.rejects(readFile(join(copy, 'b.txt')), { code: 'ENOENT' });
  await writeFile(join(copy, 'b.txt'), 'override');
  await assert.rejects(changes(job, copy), /scope/);
  await rm(join(copy, 'b.txt'));
  await writeFile(join(copy, 'a.txt'), 'one');
  const seal = join(folder, 'sealed');
  job.final = { seal, ...await changes(job, copy, { seal }) };
  await assert.rejects(applyFinal(job, { beforeWrite: () => { throw new Error('disabled'); } }), /disabled/);
  assert.equal(await readFile(join(root, 'a.txt'), 'utf8'), 'alpha');
  await writeFile(join(seal, 'a.txt'), 'substitute');
  await assert.rejects(applyFinal(job), /conflict/);
  assert.equal(await readFile(join(root, 'a.txt'), 'utf8'), 'alpha');
  await link(join(root, 'b.txt'), join(copy, 'hardlink'));
  await assert.rejects(manifest(copy), /unsafe-path/);
});

test('real validation rejects a green process with no tests, failing tests and a changed implementation', async t => {
  const root = await temporary(t);
  const signal = new AbortController().signal;
  assert.equal((await validateCode(root, 'node', signal)).passed, false);
  await writeFile(join(root, 'bad.test.cjs'), 'throw Error("no")');
  assert.equal((await validateCode(root, 'node', signal)).passed, false);
  const f = await fixture(t, { validate: async root => {
    await writeFile(join(root, 'answer.cjs'), 'different');
    return { passed: true };
  } });
  await f.start();
  const job = await f.wait();
  assert.equal(job.error, 'no-winner');
  assert.ok(job.candidates.every(c => c.error === 'conflict'));
});

test('reported token budget, account guard and backend generation prevent extra prompts', async t => {
  const f = await fixture(t);
  await f.start({ tokens: 8, concurrency: 1 });
  const job = await f.wait();
  assert.equal(f.sends.length, 1);
  assert.equal(job.candidates[1].error, 'budget');
  assert.equal(job.phase, 'failed');
  assert.equal(job.final, undefined);
});

test('candidate deadline aborts the exact prompt and never retries it', async t => {
  const timer = new AbortController();
  let first = true;
  const f = await fixture(t, { wait: 'A', onWaiting: () => timer.abort(), winner: 'B',
    timeout: () => {
      if (!first) return AbortSignal.timeout(60000);
      first = false;
      return timer.signal;
    } });
  await f.start({ concurrency: 1, merge: 'best' });
  const job = await f.wait();
  assert.equal(job.candidates[0].error, 'timeout');
  assert.deepEqual(f.stopped, ['A']);
  assert.deepEqual(f.sends.map(r => r.row.label), ['A', 'B', 'Review']);
  assert.equal(job.phase, 'ready');
});

test('Parallel status is local and authenticated by default, disabling revokes access immediately', async t => {
  const base = await temporary(t);
  const host = await startControlHost({ stateDir: base, monitorUpdates: false });
  t.after(() => host.close());
  const origin = 'http://127.0.0.1:' + host.endpoint.port;
  const post = (path, body, override) => fetch(origin + path, { method: 'POST',
    headers: { origin: 'app://renderer', authorization: 'Bearer ' + host.endpoint.secret,
      'content-type': 'application/json', ...override }, body: JSON.stringify(body) });
  const input = { action: 'status', parent: 'session_local', scope: 'profile' };
  assert.equal((await post('/parallel', input, { origin: 'https://example.org' })).ok, false);
  assert.equal((await post('/parallel', input, { authorization: '' })).ok, false);
  assert.deepEqual(await (await post('/parallel', input)).json(), { job: null });
  assert.equal((await post('/parallel', { ...input, parent: 'xrc_remote' })).ok, false);
  const off = setFeatureMode(featurePreset(), 'chat.parallel', 'off');
  assert.equal((await post('/features', off)).status, 200);
  assert.equal((await post('/parallel', input)).status, 403);
  const old = { ...off, features: { ...off.features } };
  delete old.features['chat.parallel'];
  assert.equal((await post('/features', old)).status, 200);
  assert.equal((await post('/parallel', input)).status, 403);
  assert.equal((await post('/features', setFeatureMode(off, 'chat.parallel', 'on'))).status, 200);
  assert.deepEqual(await (await post('/parallel', input)).json(), { job: null });
});

test('only an explicit local provider scope accepts the Desktop no-login 401', async () => {
  const meta = { product: 'kimi-code-desktop', server_id: 'server', capabilities: { prompt_submit_ack: true } };
  const session = 'session_a';
  const scope = JSON.stringify(['local', null, null, session]);
  let status = 401;
  const api = async path => path === '/meta' ? meta : { kind: 'error', status };
  assert.ok(await parallelIdentity(api, 'server', scope, session));
  await assert.rejects(parallelIdentity(api, 'other', scope, session), /desktop/);
  await assert.rejects(parallelIdentity(api, 'server', scope, 'session_b'), /account/);
  await assert.rejects(parallelIdentity(api, 'server', 'managed', session), /account/);
  status = 503;
  await assert.rejects(parallelIdentity(api, 'server', scope, session), /account/);
});

test('finishing without applying keeps both copies and invalidates an older confirmation', async t => {
  const f = await fixture(t);
  await f.start({ merge: 'best' });
  const ready = await f.wait();
  const { job } = await f.act('archive', ready);
  assert.equal(job.phase, 'archived');
  await assert.rejects(f.act('apply', ready), /stale/);
  assert.match(await readFile(join(f.root, 'answer.cjs'), 'utf8'), /= 0/);
  assert.match(await readFile(join(ready.final.root, 'answer.cjs'), 'utf8'), /= 42/);
});
