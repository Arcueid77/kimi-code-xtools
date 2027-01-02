import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { chmod, link, mkdir, mkdtemp, readFile, realpath, rm, truncate, writeFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { featurePreset, normalizeFeatures, setFeatureMode } from '../src/feature-config.mjs';
import { createParallel } from '../scripts/parallel.mjs';
import { attempt, participantTurn, reviewBatches, runner } from '../scripts/parallel-runner.mjs';
import { isLegacyCopy } from '../src/parallel-panel.mjs';
import { parallelIdentity, parallelKap } from '../scripts/parallel-kap.mjs';
import { validateCode, configuration, decision } from '../scripts/parallel-review.mjs';
import { discoverValidation, parseCommand, selectedChecks } from '../scripts/parallel-validation.mjs';
import { hunk, originalFormat } from '../scripts/parallel-files.mjs';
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
  if (settings.setup) await settings.setup(root);
  else {
    await writeFile(join(root, 'notes.txt'), 'user edits\r\n');
    await writeFile(join(root, 'answer.cjs'), 'module.exports = 0;\n');
    await writeFile(join(root, 'answer.test.cjs'), "require('node:assert').equal(require('./answer.cjs'), 42);\n");
  }
  const parent = 'session_parent';
  const identity = { parent, port: 3210, scope: JSON.stringify(['account1', null, null, parent]) };
  const run = randomUUID();
  const sends = [], stopped = [], sessions = new Map(), records = new Map();
  let enabled = true, owner = 'same', live = 0, peak = 0, implementationError;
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
      const answer = label !== 'Review' ? 'Alpha VendorA alpha-1 explanation' :
        prompt.includes('"candidate":"Final"') ? JSON.stringify({ winner: 'Final', reason: 'Static review', scores: { Final: [9, 8, 9, 8, 9, 9] } }) :
        result(settings.winner === undefined ? 'A' : settings.winner);
      try {
        if (settings.wait === label) {
          settings.onWaiting?.();
          await delay(10000, undefined, { signal });
        }
        if (settings.expectOverlap && sends.length === 1) {
          // The second workspace can take longer than a 15 ms mock response
          // to prepare. Keep the first request in flight until it starts.
          const deadline = Date.now() + 3000;
          while (sends.length === 1 && Date.now() < deadline) await delay(10, undefined, { signal });
        } else await delay(15);
        if (label !== 'Review' && settings.implement) {
          try { await settings.implement(row, prompt); }
          catch (error) { implementationError = error; throw error; }
        }
        else if (label !== 'Review') {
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
      if (settings.notifications && records.has(row.session) && ['A', 'B'].includes(row.label)) {
        if (settings.incomplete && records.size < 2) return { turns: [] };
        const turns = withNotifications(records.get(row.session), row.label === 'A' ? 1 : 3);
        return settings.incomplete ? { has_more: true, turns: turns.slice(-1) } : { turns };
      }
      return { turns: [records.get(row.session)].filter(Boolean) };
    },
    async stop(row) { stopped.push(row.label); },
  };
  const service = () => createParallel(base, { enabled: () => enabled, connect: async () => kap,
    historyIdentity: async () => ({ account: 'account1', space: settings.space }),
    scratch: join(folder, 'copies'), validate: settings.validate ?? fakeTest, timeout: settings.timeout,
    delay: (_, value, opts) => delay(2, value, opts) });
  let client = service();
  t.after(async () => client.close());
  const request = (action, body = {}) => client.request({ action, ...identity, run, ...body });
  const wait = async (condition = j => !j.active) => {
    for (let i = 0; i < 2000; i++) {
      const { job } = await request('status');
      if (implementationError) throw implementationError;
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

const automatic = { mode: 'auto', test: 'auto', calls: 12, acceptance: '', context: '' };
const read = (root, name) => readFile(join(root, name), 'utf8');
const checkPhase = (job, expected) => assert.equal(job.phase, expected, JSON.stringify(
  [job.error, ...job.candidates.map(c => [c.error, c.validation]), job.final?.error, job.finalCheck?.error]).slice(0, 1500));

test('task alone completes an unknown-language project with independent static review and opt-in preferences', async t => {
  const f = await fixture(t, { validate: validateCode,
    setup: root => writeFile(join(root, 'rules.anything'), 'start\r\n'),
    async implement({ root, label }) {
      assert.equal(await read(root, 'rules.anything'), label === 'Final' ? 'A\r\n' : 'start\r\n');
      await writeFile(join(root, 'rules.anything'), label + '\n');
    } });
  const info = await f.request('catalog');
  assert.equal(info.kind, 'directory');
  assert.deepEqual(info.checks, []);
  await f.request('start', { previous: null, config: { task: 'Implement the rule', confirm: true, remember: true } });
  const job = await f.wait();
  checkPhase(job, 'ready');
  assert.deepEqual(job.candidates.map(r => r.state), ['unverified', 'unverified']);
  assert.equal(job.final.state, 'unverified');
  assert.equal(job.final.validation.passed, false);
  assert.equal(job.finalCheck.state, 'passed');
  assert.equal(await read(f.root, 'rules.anything'), 'start\r\n');
  assert.equal(f.sends.length, 5);
  assert.match(f.sends.at(-1).prompt, /\+Final/);
  await f.restart();
  const { options } = await f.request('catalog');
  assert.equal(options.candidates.length, 2);
  for (const key of ['task','context','confirm','branches','paths']) assert.equal(options[key], undefined);
  await f.act('apply', job);
  checkPhase(await f.wait(), 'applied');
  assert.equal(await read(f.root, 'rules.anything'), 'Final\r\n');
  f.changeOwner();
  assert.equal((await f.request('catalog')).options, null);
});

test('TypeScript web and Python subprojects run their own checks on each copy and the final, without promoting build output', async t => {
  const f = await fixture(t, { validate: validateCode,
    async setup(root) {
      const web = join(root, 'apps', 'web'), server = join(root, 'server');
      await mkdir(web, { recursive: true });
      await mkdir(server);
      await writeFile(join(web, 'package.json'), JSON.stringify({ type: 'module', scripts: {
        test: 'node --test page.test.mjs', 'docs:check': 'node --check page.test.mjs',
      } }));
      await writeFile(join(web, 'page.ts'), 'export const title: string = "before";');
      await writeFile(join(web, 'page.test.mjs'), 'import {title} from "./page.ts"; import fs from "node:fs"; ' +
        'if (title !== "after") throw Error("title"); fs.writeFileSync("report.tmp","ok");');
      await writeFile(join(server, 'api.py'), 'answer = 0\n');
      await writeFile(join(server, 'test_api.py'), 'from api import answer\nimport unittest\nclass API(unittest.TestCase):\n def test_answer(self): self.assertEqual(answer,42)\n');
    },
    async implement({ root }) {
      await writeFile(join(root, 'apps/web/page.ts'), 'export const title: string = "after";');
      await writeFile(join(root, 'server/api.py'), 'answer = 42\n');
    } });
  const { checks } = await f.request('catalog');
  const plan = checks.filter(c => c.auto);
  assert.deepEqual(plan.map(c => c.at).sort(), ['apps/web','server']);
  assert.ok(checks.some(c => c.script && !c.auto && c.command.includes('docs:check')));
  await assert.rejects(f.start({ ...automatic, checkIds: [] }), /stale/);
  await f.start({ ...automatic, checkIds: plan.map(c => c.id) });
  const job = await f.wait();
  checkPhase(job, 'ready');
  for (const row of [...job.candidates, job.final]) {
    assert.equal(row.validation.checks.length, 2);
    for (const [index, step] of row.validation.checks.entries()) {
      assert.equal(step.passed, !plan[index].missing, row.validation.log);
      if (plan[index].missing) assert.equal(step.reason, 'missing-tool');
    }
  }
  await f.act('apply', job);
  checkPhase(await f.wait(), 'applied');
  assert.match(await read(f.root, 'apps/web/page.ts'), /after/);
  assert.match(await read(f.root, 'server/api.py'), /42/);
  await assert.rejects(read(f.root, 'apps/web/report.tmp'), { code: 'ENOENT' });
});

async function source(root, id, request) {
  const dir = join(root, '.xtools-source');
  await writeFile(join(dir, 'request.json'), JSON.stringify({ id, ...request }));
  for (let i = 0; i < 300; i++) {
    const result = await readJson(join(dir, id + '.json'));
    if (result) return result;
    await delay(20);
  }
  throw Error('source request timed out');
}

test('large mixed P4 tree uses a text broker, independent baselines, checkout and explicit two-file apply', async t => {
  const f = await fixture(t, { validate: validateCode,
    async setup(root) {
      await mkdir(join(root, 'source'));
      await writeFile(join(root, '.p4config'), 'P4CLIENT=sample');
      await writeFile(join(root, '.env'), 'do-not-share');
      await writeFile(join(root, 'asset'), Buffer.from([0, 1]));
      await truncate(join(root, 'asset'), 200 * 1024 * 1024);
      await writeFile(join(root, 'source/core.cpp'), 'int v=0;\n');
      await writeFile(join(root, 'source/config.lua'), 'return 0\n');
      await chmod(join(root, 'source/config.lua'), 0o444);
      for (let i = 0; i < 260; i++) await writeFile(join(root, 'source/other' + i), 'irrelevant');
    },
    async implement({ root, label }, prompt) {
      assert.match(prompt, /request\.json/);
      const files = ['source/core.cpp', 'source/config.lua'];
      if (label !== 'Final') {
        await assert.rejects(read(root, files[0]), { code: 'ENOENT' });
        assert.ok((await source(root, 1, { op: 'list', path: '' })).items.some(i => i.name === 'source'));
        assert.equal((await source(root, 2, { op: 'search', query: 'int v=', path: 'source' })).items[0].line, 1);
        assert.equal((await source(root, 3, { op: 'read', paths: ['../outside'] })).error, 'unsafe-path');
        assert.equal((await source(root, 4, { op: 'read', paths: ['.env'] })).error, 'unsafe-path');
        assert.equal((await source(root, 5, { op: 'read', paths: ['asset'] })).error, 'limit');
        assert.deepEqual((await source(root, 6, { op: 'read', paths: files })).ready, files);
        assert.equal(await read(root, files[0]), 'int v=0;\n');
      }
      await writeFile(join(root, files[0]), 'int v=42; // ' + label + '\n');
      await writeFile(join(root, files[1]), 'return 42\n');
    } });
  await f.start({ ...automatic, concurrency: 1, test: 'static' });
  const job = await f.wait();
  checkPhase(job, 'ready');
  assert.equal(job.kind, 'p4');
  assert.equal(job.partial, true);
  assert.equal(job.candidates[1].state, 'unverified');
  assert.doesNotMatch(job.final.diff, /asset|.xtools-source|other200/);
  await f.act('apply', job);
  const blocked = await f.wait();
  checkPhase(blocked, 'ready');
  assert.equal(blocked.error, 'readonly');
  assert.equal(await read(f.root, 'source/core.cpp'), 'int v=0;\n');
  await chmod(join(f.root, 'source/config.lua'), 0o644);
  await f.act('apply', blocked);
  checkPhase(await f.wait(), 'applied');
  assert.equal(await read(f.root, 'source/core.cpp'), 'int v=42; // Final\n');
  assert.equal(await read(f.root, 'source/config.lua'), 'return 42\n');
});

test('independent checks distinguish unavailable tools, no tests and real failures without guessing languages', async t => {
  const root = await temporary(t), signal = new AbortController().signal;
  const run = command => validateCode(root, selectedChecks({ test: 'custom', command }), signal);
  assert.equal((await run('xtools-test-tool-does-not-exist')).reason, 'missing-tool');
  assert.equal((await run('node --test')).reason, 'no-tests');
  assert.equal((await run('node -e "process.exit(9)"')).unverified, false);
  assert.equal((await run('node -e "process.exit(0)"')).passed, true);
  assert.throws(() => parseCommand('node a && node b'), /command/);
  const f = await fixture(t, { validate: validateCode });
  await f.start({ ...automatic, test: 'custom', command: 'node -e "process.exit(4)"' });
  const job = await f.wait();
  assert.equal(job.error, 'no-winner');
  assert.deepEqual(job.candidates.map(r => r.error), ['tests','tests']);
  assert.equal(f.sends.length, 2);
});

test('package manager and pinned script follow project declarations, stale or altered plans cannot silently pass', async t => {
  const root = await temporary(t);
  await writeFile(join(root, 'pnpm-lock.yaml'), '');
  await mkdir(join(root, 'child'));
  const pkg = join(root, 'child', 'package.json');
  await writeFile(pkg, JSON.stringify({ scripts: { 'validate:extra': 'node tests.mjs' } }));
  const info = await discoverValidation(root, { resolve: async () => true });
  const [step] = info.checks;
  assert.equal(step.command, 'pnpm run validate:extra');
  const plan = selectedChecks({ test: 'script', script: step.id }, info);
  assert.equal(plan[0].at, 'child');
  await writeFile(pkg, JSON.stringify({ scripts: { 'validate:extra': 'echo ok' } }));
  assert.throws(() => selectedChecks({ test: 'script', script: step.id }, { checks: [] }), /stale/);
  await assert.rejects(validateCode(root, plan, new AbortController().signal), /check-changed/);
});

test('the sparse baseline detects subsequent edits to unchanged inputs and new untracked files', async t => {
  for (const target of ['notes.txt', 'extra.txt']) {
    const f = await fixture(t);
    await f.start({ ...automatic, merge: 'best' });
    const job = await f.wait();
    checkPhase(job, 'ready');
    await writeFile(join(f.root, target), 'new local work');
    await f.act('apply', job);
    assert.equal((await f.wait()).error, 'conflict');
    assert.equal(await read(f.root, target), 'new local work');
    assert.equal(await read(f.root, 'answer.cjs'), 'module.exports = 0;\n');
  }
});

test('automatic mixed project discovery recommends optional checks and exposes build presets without running them', async t => {
  const root = await temporary(t);
  for (const [file, text] of Object.entries({
    'game.lua': 'return 42', 'main.cpp': 'int main() {}', 'go.mod': 'module example', 'Cargo.toml': '',
    'Makefile': 'check:\n\tfalse\n', 'CMakePresets.json': JSON.stringify({ buildPresets: [{ name: 'release' }] }),
    'pyproject.toml': '[tool.pytest.ini_options]', 'tsconfig.json': '{}',
  })) await writeFile(join(root, file), text);
  const info = await discoverValidation(root, { resolve: async () => null });
  const plans = selectedChecks({ test: 'auto' }, info);
  assert.deepEqual(plans.map(p => p.argv[0]).sort(), ['cargo','go','luac','make','python','tsc']);
  assert.ok(plans.every(p => p.missing));
  assert.ok(info.checks.some(p => p.script && !p.auto && p.command === 'cmake --build --preset release'));
  const result = await validateCode(root, plans, new AbortController().signal);
  assert.equal(result.passed, false);
  assert.equal(result.unverified, true);
  assert.equal(result.reason, 'missing-tool');
});

test('unified multi-hunk text patches preserve BOM, UTF-16 and mixed EOLs, reject binary edits', () => {
  const lines = Array.from({ length: 18000 }, (_, i) => 'original line of a sufficiently large document ' + i);
  const before = lines.join('\r\n'), after = before.replace('line of', 'line1 of').replace('document 17999', 'document end');
  const patch = hunk('path/to/file', { data: Buffer.from(before) }, { data: Buffer.from(after) });
  assert.equal(patch.match(/^@@ /gm).length, 2);
  assert.ok(patch.length < 1500);
  assert.match(hunk('empty', undefined, { data: Buffer.alloc(0) }), /new file mode 100644/);
  assert.match(hunk('empty', { data: Buffer.alloc(0) }, undefined), /deleted file mode 100644/);
  for (const [bom, encoding] of [['efbbbf','utf8'], ['fffe','utf16le'], ['feff','utf16be']]) {
    const encode = text => Buffer.concat([Buffer.from(bom, 'hex'), encoding === 'utf16be' ?
      Buffer.from(text, 'utf16le').swap16() : Buffer.from(text, encoding)]);
    assert.deepEqual(originalFormat(encode('A\r\nB\nC\r\n'), Buffer.from('A\nnew\nC\n')), encode('A\r\nnew\nC\r\n'));
  }
  assert.throws(() => hunk('asset', undefined, { data: Buffer.from([0,1]) }), /binary/);
});

test('long diffs receive independent section reviews before selection, within the prompt budget', async t => {
  const f = await fixture(t, { validate: validateCode,
    setup: root => writeFile(join(root, 'freeform'), 'old\n'),
    implement: ({ root, label }) => writeFile(join(root, 'freeform'), Array.from({ length: 1200 },
      (_, i) => label + ' implementation detail line ' + i).join('\n')) });
  await f.start({ ...automatic, merge: 'best' });
  const job = await f.wait();
  checkPhase(job, 'ready');
  assert.equal(job.sections.length, 4);
  assert.ok(f.sends.some(s => s.prompt.includes('implementation detail line 1199')));
  assert.match(f.sends.at(-1).prompt, /reviewedSections/);
  assert.doesNotMatch(f.sends.at(-1).prompt, /implementation detail line 1199/);
  assert.equal(job.final.state, 'unverified');
});

test('same task, physical copies, anonymous review, real node tests and a separate final validation before explicit apply', async t => {
  const f = await fixture(t, { validate: validateCode, lost: 'A', expectOverlap: true });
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

function withNotifications(initial, count) {
  const turns = [{ ...initial, ordinal: 0, steps: [{}], items: [...initial.items] }];
  for (let i = 1; i <= count; i++) {
    const task_id = 'task-' + i;
    const previous = turns.at(-1);
    previous.continuation = 'turn';
    previous.items.push({ type: 'tool_call', task_id, name: 'Bash', outcome: 'completed' });
    turns.push({ ordinal: i, status: 'ended', outcome: 'completed', continuation: 'none', usage: initial.usage, steps: [{}],
      items: [{ type: 'notification', task_id, source: { id: task_id, kind: 'background_task' }, notification_type: 'task.killed' },
        { type: 'assistant_message', text: 'Report complete ' + i }] });
  }
  return turns;
}

test('KAP continuation chains require complete history, tool provenance and exactly one original prompt', async () => {
  const prompt = randomUUID();
  const fresh = () => withNotifications({ status: 'ended', outcome: 'completed', items: [
    { type: 'user_message', prompt_ids: [prompt] }, { type: 'assistant_message', text: 'progress' },
  ] }, 3);
  const calls = [];
  const api = parallelKap(async path => {
    calls.push(path);
    return path.endsWith('=2') ? { turns: fresh().slice(-2), has_more: true } : { turns: fresh(), has_more: false };
  });
  const page = await api.turns({ session: 'session_fixture' });
  const complete = participantTurn(page, prompt);
  assert.equal(complete.items.at(-1).text, 'Report complete 3');
  assert.deepEqual(calls.map(s => s.split('=').at(-1)), ['2', '32']);
  assert.throws(() => participantTurn({ ...page, has_more: true }, prompt), /session/);
  assert.throws(() => participantTurn(page, randomUUID()), /session/);
  for (const alter of [
    rows => { rows[0].continuation = 'none'; },
    rows => { rows[1].ordinal = 7; },
    rows => { rows[1].outcome = 'failed'; },
    rows => { rows[2].items[0].source.kind = 'user'; },
    rows => { rows[2].items[0].source.id = rows[2].items[0].task_id = 'unrelated'; },
    rows => { rows[3].items.push({ type: 'user_message', prompt_ids: [prompt] }); },
    rows => { rows[0].items[0].prompt_ids.push(randomUUID()); },
  ]) {
    const turns = fresh();
    alter(turns);
    assert.throws(() => participantTurn({ turns }, prompt), /session/);
  }
});

test('background task follow-ups reach the judge exactly once and include the final answer and cumulative usage', async t => {
  const f = await fixture(t, { notifications: true });
  await f.start();
  const job = await f.wait();
  checkPhase(job, 'ready');
  assert.deepEqual(job.candidates.map(c => [c.steps, c.usage.total, c.answer]),
    [[2, 30, 'Report complete 1'], [4, 60, 'Report complete 3']]);
  assert.deepEqual(f.sends.map(s => s.row.label).sort(), ['A', 'B', 'Final', 'Review']);
  assert.match(f.sends.find(s => s.row.label === 'Review').prompt, /Report complete 3/);
});

test('existing uncertain reports reconcile without new prompts and complete static synthesis under the saved cap', async t => {
  const settings = { notifications: true, incomplete: true, validate: validateCode,
    setup: root => writeFile(join(root, 'report.md'), 'initial'),
    implement: async ({ root, label }) => writeFile(join(root, 'report.md'),
      label === 'B' ? 'Report B with examples and results.\n'.repeat(5894) : 'Report A with examples and results.\n'.repeat(2374)) };
  const f = await fixture(t, settings);
  // Simulate a restart after both original submissions, without asking a model to retry either one.
  await f.start(automatic);
  const initial = await f.wait();
  assert.equal(initial.error, 'unknown');
  assert.equal(initial.used, 2);
  settings.incomplete = false;
  await f.restart();
  const before = f.sends.length;
  await f.act('recover', initial);
  const checked = await f.wait();
  checkPhase(checked, 'awaiting-review');
  assert.equal(f.sends.length, before);
  assert.equal(checked.reviewParts, 4, JSON.stringify(checked.candidates.map(c => [c.state, c.error, c.diff?.length])));
  assert.deepEqual(reviewBatches(checked.candidates).map(parts => parts.join('')), checked.candidates.map(row => row.diff));
  await assert.rejects(f.request('review', { epoch: checked.epoch, confirm: true, calls: 17 }), /budget/);
  await f.act('review', checked);
  const ready = await f.wait();
  checkPhase(ready, 'ready');
  assert.ok(ready.used <= 12);
  assert.ok(ready.final.validation.unverified);
  assert.equal(f.sends.filter(s => s.row.label === 'A' || s.row.label === 'B').length, 2);
  assert.equal(await read(f.root, 'report.md'), 'initial');
});

test('a timed-out synthesis can reuse the four section reviews and start once from B after reload', async t => {
  let deadline;
  const settings = { wait: 'Final', timeout() { deadline = new AbortController(); return deadline.signal; },
    onWaiting: () => deadline.abort(), validate: validateCode,
    setup: root => writeFile(join(root, 'report.md'), 'initial'),
    async implement({ root, label }) {
      if (label === 'Final') assert.match(await read(root, 'report.md'), /^Report B/);
      await writeFile(join(root, 'report.md'), label === 'Final' ? 'Combined' :
        label === 'B' ? 'Report B with examples and results.\n'.repeat(5894) : 'Report A with examples and results.\n'.repeat(2374));
    } };
  const f = await fixture(t, settings);
  await f.start(automatic);
  const failed = await f.wait();
  checkPhase(failed, 'failed');
  assert.equal(failed.final.error, 'timeout');
  assert.deepEqual(f.stopped, ['Final']);
  assert.equal(failed.used, 8);
  assert.equal(failed.calls, 12);
  assert.equal(failed.verdict.winner, 'A');
  assert.equal(failed.sections.length, 4);
  await f.restart();
  const saved = await f.wait();
  assert.equal(saved.canSynthesize, true);
  assert.equal(saved.minSynthesisCalls, 2);
  settings.wait = null;
  const resume = overrides => f.request('synthesize', { id: saved.candidates[1].id, epoch: saved.epoch,
    confirm: true, guidance: 'Keep both data tables.', minutes: 45, calls: 12, ...overrides });
  await assert.rejects(resume({ confirm: false }), /stale/);
  await assert.rejects(resume({ id: saved.final.id }), /verdict/);
  await assert.rejects(resume({ minutes: 121 }), /invalid/);
  await assert.rejects(resume({ calls: 17 }), /budget/);
  await assert.rejects(resume({ guidance: 'Bearer abcdef1234567890' }), /sensitive/);
  assert.equal(f.sends.length, 8);
  const attempts = await Promise.allSettled([resume(), resume()]);
  assert.deepEqual(attempts.map(a => a.status), ['fulfilled', 'rejected']);
  const ready = await f.wait();
  checkPhase(ready, 'ready');
  assert.equal(ready.minutes, 45);
  assert.equal(ready.selected, 'B');
  assert.equal(ready.judge.id, saved.judge.id);
  assert.deepEqual(ready.sections, saved.sections);
  assert.deepEqual(ready.candidates, saved.candidates);
  assert.equal(ready.history.at(-1).id, saved.final.id);
  assert.notEqual(ready.final.root, saved.final.root);
  assert.equal(ready.finalCheck.state, 'passed');
  assert.deepEqual(f.sends.slice(8).map(s => s.row.label), ['Final', 'Review']);
  assert.match(f.sends[8].prompt, /Keep both data tables/);
  assert.match(f.sends[8].prompt, /"selectedBase":"B"/);
  await assert.rejects(resume(), /stale/);
  assert.equal(await read(f.root, 'report.md'), 'initial');
});

test('resynthesis reserves the final static review before making a paid request', async t => {
  const f = await fixture(t, { validate: validateCode });
  await f.start({ test: 'static', merge: 'manual', calls: 4 });
  const saved = await f.wait();
  checkPhase(saved, 'choose');
  assert.equal(saved.calls - saved.used, 1);
  assert.equal(saved.minSynthesisCalls, 2);
  await assert.rejects(f.act('synthesize', saved, saved.candidates[0]), /budget/);
  assert.equal(f.sends.length, 3);
  await f.request('synthesize', { id: saved.candidates[0].id, epoch: saved.epoch, confirm: true, calls: 5 });
  checkPhase(await f.wait(), 'ready');
  assert.deepEqual(f.sends.slice(3).map(s => s.row.label), ['Final', 'Review']);
});

test('direct adoption after timeout works even with no paid calls left, unknown receipts block new synthesis', async t => {
  let timer;
  const f = await fixture(t, { wait: 'Final', timeout() { timer = new AbortController(); return timer.signal; },
    onWaiting: () => timer.abort() });
  await f.start({ calls: 4 });
  const stopped = await f.wait();
  assert.equal(stopped.error, 'timeout');
  await assert.rejects(f.act('synthesize', stopped, stopped.candidates[1]), /budget/);
  await f.act('choose', stopped, stopped.candidates[1]);
  const ready = await f.wait();
  checkPhase(ready, 'ready');
  assert.match(ready.final.diff, /\/\/ B/);
  assert.equal(f.sends.length, 4);
  const other = await fixture(t, { lost: 'Final', hidden: 'Final' });
  await other.start();
  const unknown = await other.wait();
  assert.equal(unknown.canSynthesize, false);
  await assert.rejects(other.act('synthesize', unknown, unknown.candidates[0]), /unknown/);
  assert.equal(other.sends.length, 4);
});

test('a run with an empty parent is discoverable by account and space after reload without submitting', async t => {
  const settings = { lost: 'B', hidden: 'B' };
  const f = await fixture(t, settings);
  await f.start({ merge: 'best' });
  const original = await f.wait();
  await f.restart();
  const recent = (space = null) => f.request('recent', { parent: undefined, scope: undefined,
    profile: JSON.stringify(['account1', space, null, null]), hosts: [] });
  const { runs } = await recent();
  assert.equal(runs.length, 1);
  assert.equal(runs[0].id, original.id);
  assert.equal(runs[0].parent, 'session_parent');
  assert.equal(runs[0].error, 'unknown');
  assert.ok(!('config' in runs[0] || 'candidates' in runs[0]));
  assert.equal(runs[0].workspace, 'repo');
  assert.equal(runs[0].count, 2);
  assert.deepEqual(runs[0].children.map(c => c.session), original.candidates.map(c => c.session));
  assert.ok(runs[0].children.every(c => c.copy && !('root' in c || 'answer' in c || 'diff' in c)));
  assert.deepEqual((await f.request('status')).sidebar, runs[0]);
  settings.space = 'other';
  await assert.rejects(recent(), /account/);
  assert.deepEqual((await recent('other')).runs, []);
  assert.equal(f.sends.length, 2);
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
  const busy = f.sessions.get(restored.candidates[1].session);
  busy.activity = 'running';
  await f.act('recover', restored);
  const pending = await f.wait();
  assert.equal(pending.candidates[1].state, 'unknown');
  assert.equal(f.sends.length, 2);
  busy.activity = 'idle';
  await f.act('recover', pending);
  const checked = await f.wait();
  assert.equal(checked.phase, 'awaiting-review');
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

test('Parallel defaults off for fresh and pre-Parallel profiles and respects saved modes', () => {
  const id = 'chat.parallel';
  for (const profile of ['standard', 'compatible', 'full', 'custom']) {
    const previous = featurePreset(profile);
    assert.equal(previous.features[id], 'off');
    delete previous.features[id];
    assert.equal(normalizeFeatures(previous).features[id], 'off');
    for (const mode of ['off', 'auto', 'on']) {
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
  await api.create({ id: randomUUID() }, { ...row, root, native: false });
  assert.equal(requests.at(-1).body.hidden, true);
  assert.equal(requests.at(-1).body.workspace_root, root);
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

test('only old implicit scratch projects with a matching participant are suppressed', () => {
  const id = randomUUID(), run = randomUUID();
  const workspace = { id: 'local', kind: 'implicit', name: id, root: 'C:\\Home\\.kimi-xtools-parallel\\' + run + '\\' + id };
  const sessions = [{ id: 'session_1', title: 'Parallel · A · ' + run.slice(0, 8) }];
  assert.ok(isLegacyCopy({ workspace, sessions }));
  assert.ok(!isLegacyCopy({ workspace, sessions: [...sessions, ...sessions] }));
  for (const override of [{ kind: 'explicit' }, { name: 'renamed' }, { root: '/users/project/' + id },
    { hostId: 'SSH' }, { sessionCount: 2 }, { additionalDirs: ['extra'] }]) {
    assert.ok(!isLegacyCopy({ workspace: { ...workspace, ...override }, sessions }));
  }
  assert.ok(!isLegacyCopy({ workspace, sessions: [{ title: 'User session' }] }));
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

test('Parallel requires opt-in and authentication, disabling revokes access immediately', async t => {
  const base = await temporary(t);
  const host = await startControlHost({ stateDir: base, monitorUpdates: false });
  t.after(() => host.close());
  const origin = 'http://127.0.0.1:' + host.endpoint.port;
  const post = (path, body, override) => fetch(origin + path, { method: 'POST',
    headers: { origin: 'app://renderer', authorization: 'Bearer ' + host.endpoint.secret,
      'content-type': 'application/json', ...override }, body: JSON.stringify(body) });
  const input = { action: 'status', parent: 'session_local', scope: 'profile' };
  assert.equal((await post('/parallel', input)).status, 403);
  assert.equal((await post('/parallel', { ...input, action: 'start' })).status, 403);
  assert.equal((await post('/features', setFeatureMode(featurePreset(), 'chat.parallel', 'on'))).status, 200);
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
