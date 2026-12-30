import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { greenPush, publish, restore } from '../scripts/branch-automation.mjs';
import { repository, makeBundle, syncCanary } from '../scripts/branch-candidate.mjs';
import { contractDelta, preflightRenderer } from '../scripts/compatibility-check.mjs';

const rows = JSON.parse(readFileSync(new URL('../scripts/desktop-builds.json', import.meta.url)));
test('Canary browser preflight caches only passes per renderer and probe revision, without changing approval', async t => {
  const cache = mkdtempSync(join(tmpdir(), 'xtools-preflight-'));
  t.after(() => rmSync(cache, { recursive: true }));
  const feed = { name: 'canary', support: 'unverified', contract: { hash: 'c'.repeat(64) } };
  let attempts = 0;
  const run = async () => { attempts++; };
  await assert.rejects(preflightRenderer(cache, 'v1', feed, async () => { throw Error('missing control'); }));
  assert.deepEqual(await preflightRenderer(cache, 'v1', feed, run), { passed: true, cached: false });
  assert.equal((await preflightRenderer(cache, 'v1', feed, run)).cached, true);
  await preflightRenderer(cache, 'v2', feed, run);
  feed.contract.hash = 'a'.repeat(64);
  await preflightRenderer(cache, 'v2', feed, run);
  assert.equal(feed.support, 'unverified');
  await preflightRenderer(cache, 'v3', { ...feed, name: 'latest' }, run);
  await preflightRenderer(cache, 'v3', { ...feed, support: 'matched' }, run);
  assert.equal(attempts, 3);
});

test('interface reports distinguish missing capabilities from renderer-only changes', () => {
  const previous = rows.at(-1);
  const contract = { ...previous, version: '9.9.9', hash: 'c'.repeat(64) };
  assert.deepEqual(contractDelta(previous, contract), { baseline: previous.version, changes: [], missing: [] });
  const changed = { ...contract, folderDrop: false, accepted: [], refresh: 'different' };
  const delta = contractDelta(previous, changed);
  assert.deepEqual(delta.missing, ['folderDrop', 'accepted']);
  assert.deepEqual(delta.changes.map(c => c.key), ['refresh', 'folderDrop', 'accepted']);
  assert.deepEqual(delta.changes.find(c => c.key === 'accepted'), { key: 'accepted', from: previous.accepted, to: [] });
});

function successful(sha) {
  return { head_sha: sha, head_branch: 'main', event: 'push', status: 'completed', conclusion: 'success' };
}

test('both push workflows must succeed at the same main tip', () => {
  const sha = 'a'.repeat(40);
  const checks = [];
  assert.equal(greenPush(path => {
    checks.push(path.split('/')[2]);
    return { workflow_runs: [successful(sha)] };
  }, sha), true);
  assert.deepEqual(checks, ['windows.yml', 'runtime.yml']);
  for (const run of [null, { head_sha: 'old' }, { event: 'pull_request' }, { head_branch: 'canary' },
    { status: 'in_progress' }, { conclusion: 'skipped' }, { conclusion: 'failure' }]) {
    assert.equal(greenPush(path => ({ workflow_runs: path.includes('windows.yml') ? [successful(sha)] :
      run ? [{ ...successful(sha), ...run }] : [] }), sha), false);
  }
});

// No remote, local branch or daemon. All test commits live on a detached HEAD.
function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'xtools-track-'));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 4 }));
  const repo = repository(dir);
  const { git, run } = repo;
  git('init', '-q');
  git('config', 'core.autocrlf', 'false');
  const empty = run(['mktree'], '').stdout.trim();
  git('update-ref', '--no-deref', 'HEAD', git('commit-tree', empty, '-m', 'seed'));
  for (const name of ['src', 'scripts', 'docs']) mkdirSync(join(dir, name));
  const write = (file, data) => writeFileSync(join(dir, file), typeof data === 'string' ? data : JSON.stringify(data, null, 2) + '\n');
  const read = file => readFileSync(join(dir, file), 'utf8');
  function commit(message) {
    git('add', '-A');
    git('commit', '-m', message);
    return git('rev-parse', 'HEAD');
  }
  function manifest(version, dep) {
    const pkg = { name: 'fixture', version, dependencies: { example: dep } };
    write('package.json', pkg);
    write('package-lock.json', { version, packages: { '': pkg } });
  }
  function policy(tested, canary, common) {
    write('src/compatibility.mjs', 'export const desktopPolicy = {\n  tested: [' + tested +
      '],\n  canary: [' + canary + '],\n};\nexport const shared = ' + common + ';\n');
  }
  manifest('1.0.0', '1');
  policy('1', '', 1);
  write('docs/compatibility.md', 'original\n');
  write('src/feature.mjs', 'original\n');
  write('scripts/desktop-contract.mjs', 'original\n');
  const base = commit('common');
  return { repo, git, commit, write, read, manifest, policy, base };
}

test('sync preserves first parent and approvals, merges shared deps and logic, verifies the bundle and skips repeats', t => {
  const { repo, git, commit, write, read, manifest, policy, base } = fixture(t);
  manifest('1.1.0-beta.1', '2');
  policy('1,2', '', 2);
  write('docs/compatibility.md', 'stable\n');
  write('src/feature.mjs', 'feature\n');
  const main = commit('public change');
  repo.checkout(base);
  manifest('1.1.0-canary.1', '1');
  policy('', '3', 1);
  write('docs/compatibility.md', 'preview\n');
  write('scripts/desktop-contract.mjs', 'preview fix\n');
  write('scripts/canary-builds.json', [3]);
  const canary = commit('canary channel');
  const head = syncCanary(repo, main, canary);
  assert.equal(git('show', '-s', '--format=%P', head), canary + ' ' + main);
  assert.equal(read('docs/compatibility.md'), 'preview\n');
  assert.equal(read('src/feature.mjs'), 'feature\n');
  assert.equal(read('scripts/desktop-contract.mjs'), 'preview fix\n');
  assert.match(read('src/compatibility.mjs'), /tested: \[\],\n  canary: \[3\],[\s\S]+shared = 2/);
  const lock = JSON.parse(read('package-lock.json'));
  for (const pkg of [JSON.parse(read('package.json')), lock, lock.packages['']]) {
    assert.equal(pkg.version, '1.1.0-canary.1');
    if (pkg !== lock) assert.equal(pkg.dependencies.example, '2');
  }
  assert.equal(syncCanary(repo, main, head), undefined);
  const dir = join(repo.cwd, '.git');
  makeBundle(repo, canary, main, dir);
  repo.checkout(main);
  assert.throws(() => restore(repo, dir, main, true));
  restore(repo, dir, head, true);
  assert.equal(git('rev-parse', 'HEAD'), head);
  const state = { main, canary, head };
  assert.throws(() => publish(repo, state, () => ({ object: { sha: 'moved' } })), /moved/);
  let remote = canary;
  const request = path => path.includes('workflows') ? { workflow_runs: [successful(main)] } :
    { object: { sha: path.endsWith('main') ? main : remote } };
  publish({ ...repo, git: (...args) => {
    if (args[0] !== 'push') return git(...args);
    assert.deepEqual(args, ['push', 'origin', head + ':refs/heads/canary']);
    remote = head;
  } }, state, request);
  assert.equal(remote, head);
});

test('shared conflicts stop before any merge commit and dirty checkouts are untouched', t => {
  const { repo, git, commit, write, base } = fixture(t);
  write('src/feature.mjs', 'new public code\n');
  const main = commit('main');
  repo.checkout(base);
  write('scripts/canary-builds.json', [3]);
  write('src/feature.mjs', 'incompatible adapter\n');
  const canary = commit('preview');
  write('src/feature.mjs', 'user work\n');
  assert.throws(() => syncCanary(repo, main, canary), /clean checkout/);
  git('restore', 'src/feature.mjs');
  assert.throws(() => syncCanary(repo, main, canary), /conflicts manually: src\/feature/);
  assert.equal(git('rev-parse', 'HEAD'), canary);
});

test('the sync workflow has no PR permissions and only follows main push checks', () => {
  const workflow = readFileSync(new URL('../.github/workflows/branch-automation.yml', import.meta.url), 'utf8');
  assert.match(workflow, /branches: \[main\]/);
  assert.match(workflow, /workflow_run\.event == 'push'/);
  assert.doesNotMatch(workflow, /pull-requests:|Monitor Desktop compatibility|TARGET_BRANCH|backport/i);
  assert.equal(workflow.match(/contents: write/g)?.length, 1);
});
