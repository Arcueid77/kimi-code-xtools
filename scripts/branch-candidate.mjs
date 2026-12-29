// Only operates on disposable detached checkouts. Never pushes or creates a branch.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export function repository(cwd) {
  const run = (args, input, allowed = [0]) => {
    const result = spawnSync('git', ['-c', 'user.name=github-actions[bot]',
      '-c', 'user.email=41898282+github-actions[bot]@users.noreply.github.com', ...args], {
      cwd, input, encoding: 'utf8', windowsHide: true, maxBuffer: 8 * 1024 * 1024,
    });
    if (result.error) throw result.error;
    if (!allowed.includes(result.status)) throw new Error('git ' + args[0] + ': ' + (result.stderr || result.stdout));
    return result;
  };
  const git = (...args) => run(args).stdout.trimEnd();
  const ancestor = (a, b) => run(['merge-base', '--is-ancestor', a, b], null, [0, 1]).status === 0;
  const checkout = sha => {
    assert.equal(git('rev-parse', '--abbrev-ref', 'HEAD'), 'HEAD', 'Require a detached checkout');
    assert.equal(git('status', '--porcelain'), '', 'Require a clean checkout');
    git('checkout', '--detach', sha);
  };
  return { cwd, run, git, ancestor, checkout };
}

// A normal three-way merge after substituting ONLY the channel-owned fields.
// In particular a release version bump must not discard dependency changes.
function normalize(path, content, target) {
  if (path === 'src/compatibility.mjs') {
    const pattern = /^  tested: \[[\s\S]*?\],\n  canary: \[[\s\S]*?\],$/gm;
    const fields = text => {
      const matches = text.match(pattern);
      assert.equal(matches?.length, 1, 'Review changed Desktop policy format');
      return matches[0];
    };
    return content.replace(fields(content), fields(target));
  }
  const candidate = JSON.parse(content);
  const current = JSON.parse(target);
  candidate.version = current.version;
  if (path === 'package-lock.json') candidate.packages[''].version = current.packages[''].version;
  return JSON.stringify(candidate, null, 2) + '\n';
}

function mergeSharedFile(repo, file, revisions) {
  const temp = mkdtempSync(join(tmpdir(), 'xtools-merge-'));
  try {
    const blobs = revisions.map(rev => repo.run(['show', rev + ':' + file]).stdout);
    const paths = blobs.map((content, index) => {
      const path = join(temp, String(index));
      writeFileSync(path, normalize(file, content, blobs[0]));
      return path;
    });
    const result = repo.run(['merge-file', '-p', ...paths], null, [0, 1]);
    if (result.status) throw new Error('Conflicting shared fields: ' + file);
    writeFileSync(join(repo.cwd, file), result.stdout);
    repo.git('add', '--', file);
  } finally { rmSync(temp, { recursive: true, force: true }); }
}

export function syncCanary(repo, main, canary) {
  const { git, run, ancestor, checkout } = repo;
  if (ancestor(main, canary)) return;
  const base = git('merge-base', '--all', canary, main);
  assert.match(base, /^[a-f0-9]{40}$/, 'Ambiguous merge base');
  checkout(canary);
  const merge = run(['merge', '--no-ff', '--no-commit', main], null, [0, 1]);
  const conflicts = () => git('diff', '--name-only', '--diff-filter=U');
  if (merge.status && !conflicts()) throw new Error(merge.stderr || 'Merge failed');
  assert.equal(git('rev-parse', 'MERGE_HEAD'), main);
  git('restore', '--staged', '--worktree', '--source=' + canary, '--',
    'docs/compatibility.md', 'scripts/canary-builds.json');
  for (const path of ['package.json', 'package-lock.json', 'src/compatibility.mjs']) {
    mergeSharedFile(repo, path, [canary, base, main]);
  }
  if (conflicts()) throw new Error('Resolve Canary conflicts manually: ' + conflicts().split('\n').join(', '));
  git('diff', '--cached', '--check');
  git('commit', '-m', 'Sync main ' + main.slice(0, 12) + ' into Canary');
  assert.equal(git('show', '-s', '--format=%P', 'HEAD'), canary + ' ' + main);
  return git('rev-parse', 'HEAD');
}

export function makeBundle(repo, canary, main, destination) {
  repo.git('bundle', 'create', join(destination, 'candidate.bundle'), 'HEAD', '^' + canary, '^' + main);
}
