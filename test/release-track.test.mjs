import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { checkSource, checkTrack } from '../scripts/release-track.mjs';
import { monitorFeeds, verifyMatrix } from '../scripts/compatibility-check.mjs';
import { canaryBuild, desktopPolicy, desktopSupport } from '../src/compatibility.mjs';

const read = async file => JSON.parse(await readFile(new URL('../' + file, import.meta.url)));
const rows = await read('scripts/desktop-builds.json');
const stable = { schema: 1, blocked: [], tested: rows.map(({ version, hash }) => ({ version, hash })) };
const preview = { version: '9.9.9-canary.20260101000000-1234567', hash: 'a'.repeat(64) };
const canary = { schema: 1, tested: [], blocked: [], canary: [preview] };

test('the branch package, installer policy and pinned Desktop fixtures have one target', async () => {
  const { version } = await read('package.json');
  const branch = canaryBuild ? 'canary' : 'main';
  checkTrack({ version, policy: desktopPolicy, branch });
  const current = canaryBuild ? await read('scripts/canary-builds.json') : rows;
  const pinned = verifyMatrix(current);
  assert.ok(pinned.length);
  assert.ok(pinned.every(row => row.version.includes('-canary.') === canaryBuild));
  const other = canaryBuild ? rows[0] : preview;
  assert.equal(desktopSupport({ desktopVersion: other.version, bundleHash: other.hash }), 'unverified');
  assert.throws(() => verifyMatrix([...current, { ...rows[0], ...other }]), /family/);
  assert.throws(() => verifyMatrix(current.filter(row => row !== pinned[0])));
  assert.deepEqual(monitorFeeds(false), ['latest', 'latest-mac', 'latest-linux']);
  assert.deepEqual(monitorFeeds(true), ['canary', 'canary-mac', 'canary-linux']);
});

test('release tags must match the package, branch, first-parent history and approval list', () => {
  for (const [version, branch, policy, expected] of [
    ['2.0.0', 'main', stable, 'stable'],
    ['2.0.0-beta.2', 'main', stable, 'beta'],
    ['2.0.0-canary.3', 'canary', canary, 'canary'],
  ]) {
    const head = 'a'.repeat(40), alien = 'b'.repeat(40);
    const ref = 'refs/tags/v' + version;
    const git = (action, ...args) => {
      if (action === 'rev-parse') return head;
      assert.equal(action, 'rev-list');
      assert.deepEqual(args, ['--first-parent', 'refs/remotes/origin/' + branch]);
      return alien + '\n' + head;
    };
    const request = { version, policy, ref, git };
    assert.equal(checkSource(request), expected);
    assert.equal(checkSource({ ...request, ref: 'refs/heads/' + branch }), expected);
    assert.equal(checkSource({ ...request, ref: 'refs/pull/42/merge', base: branch }), expected);
    assert.throws(() => checkSource({ ...request, ref: 'refs/tags/v2.0.9' }), /version/);
    assert.throws(() => checkSource({ ...request, git: action => action === 'rev-list' ? alien : head }), /first-parent/);
    assert.throws(() => checkSource({ ...request, git: (_, arg) => arg === 'HEAD' ? head : alien }), /first-parent/);
    assert.throws(() => checkSource({ ...request, ref: branch === 'main' ? 'refs/heads/canary' : 'refs/heads/main' }), /built from/);
    assert.throws(() => checkSource({ ...request, policy: { ...stable, canary: [preview] } }), /approval/);
    assert.throws(() => checkSource({ ...request, policy: { ...stable, tested: [] } }), /approval/);
  }
});
