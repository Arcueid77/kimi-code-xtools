// Entry points for the trusted main workflow. The write job must never check
// out, import or execute the candidate it publishes.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { appendFileSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { makeBundle, repository, syncCanary } from './branch-candidate.mjs';

const env = process.env;
const output = (name, value) => {
  assert.match(value, /^[\w./-]+$/);
  appendFileSync(env.GITHUB_OUTPUT, name + '=' + value + '\n');
};
const summary = text => {
  console.log(text);
  if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, text + '\n');
};
const api = path => JSON.parse(execFileSync('gh',
  ['api', 'repos/' + env.GITHUB_REPOSITORY + '/' + path], { encoding: 'utf8', windowsHide: true }));

export function greenPush(request, sha) {
  return ['windows.yml', 'runtime.yml'].every(workflow => {
    const path = 'actions/workflows/' + workflow + '/runs?event=push&branch=main&head_sha=' + sha + '&per_page=1';
    const [run] = request(path).workflow_runs;
    return run?.head_sha === sha && run.head_branch === 'main' && run.event === 'push' &&
      run.status === 'completed' && run.conclusion === 'success';
  });
}

function prepare(repo, main, canary, dir) {
  if (repo.git('rev-parse', 'origin/main') !== main) return summary('Superseded main commit.');
  if (repo.ancestor(main, canary)) return summary('Canary already includes this main commit.');
  if (!greenPush(api, main)) return summary('Waiting for successful Windows and launcher push checks at ' + main);
  const head = syncCanary(repo, main, canary);
  mkdirSync(dir, { recursive: true });
  makeBundle(repo, canary, main, dir);
  summary('### Canary\n\n' + repo.git('diff', '--stat', canary, head));
  output('head', head);
  output('canary', canary);
}

// Restore only the exact commit built by prepare. The Windows and launcher
// jobs consume the same immutable artifact as the publish job.
export function restore(repo, dir, head, checkout) {
  assert.match(head, /^[0-9a-f]{40}$/);
  const file = join(dir, 'candidate.bundle');
  const { git } = repo;
  git('bundle', 'verify', file);
  assert.equal(git('bundle', 'list-heads', file), head + ' HEAD');
  git('fetch', '--no-tags', file, 'HEAD');
  assert.equal(git('rev-parse', 'FETCH_HEAD^{commit}'), head);
  if (checkout) git('checkout', '--detach', head);
}

export function publish(repo, { main, canary, head }, request = api) {
  const { git } = repo;
  const remote = name => request('git/ref/heads/' + name).object.sha;
  if (remote('main') !== main || remote('canary') !== canary) throw new Error('Branch moved during validation. Retry on the new tip.');
  assert.equal(git('show', '-s', '--format=%P', head), canary + ' ' + main);
  assert.ok(greenPush(request, main), 'Main checks changed during validation');
  git('push', 'origin', head + ':refs/heads/canary');
  assert.equal(remote('canary'), head);
  return 'Updated Canary to ' + head;
}

function run() {
  const repo = repository(process.cwd());
  const dir = join(env.RUNNER_TEMP, 'candidate');
  const action = process.argv[2];
  const { MAIN_SHA: main, CANARY_SHA: canary, CANDIDATE_SHA: head } = env;
  if (action === 'restore') return restore(repo, dir, head, true);
  assert.equal(env.GITHUB_REF, 'refs/heads/main');
  assert.equal(repo.git('rev-parse', 'HEAD'), main);
  if (action === 'prepare') return prepare(repo, main, repo.git('rev-parse', 'origin/canary'), dir);
  assert.equal(action, 'publish');
  restore(repo, dir, head, false);
  summary(publish(repo, { main, canary, head }));
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try { run(); } catch (error) {
    summary('**Branch automation stopped** · ' + error.message);
    throw error;
  }
}
