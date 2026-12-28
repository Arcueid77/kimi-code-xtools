import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { selectReleases, stageFeeds, verifyManifest } from '../scripts/update-pages.mjs';
import { pagesManifestUrl } from '../scripts/release-updater.mjs';
import { desktopPolicy } from '../src/compatibility.mjs';

const repository = 'Example/kimi-code-xtools';
const commit = 'a'.repeat(40);
const hash = bytes => createHash('sha256').update(bytes).digest('hex');

function fixture(tag, id) {
  const asset = platform => {
    const name = 'kimi-code-xtools-' + tag + '-' + platform;
    return { name, url: 'https://github.com/' + repository + '/releases/download/' + tag + '/' + name,
      size: 192, sha256: hash(name) };
  };
  const manifest = { schema: 1, repository, tag, releaseId: String(id), commit, compatibility: desktopPolicy,
    assets: ['windows-x64.zip', 'macos-arm64.zip', 'macos-x64.zip', 'linux-x64.tar.gz', 'linux-arm64.tar.gz'].map(asset),
    windowsPortable: asset('windows-x64-portable.zip') };
  const bytes = Buffer.from(JSON.stringify(manifest, null, 2) + '\n');
  const record = { tag_name: tag, id, published_at: '2026-01-01T00:00:00Z', draft: false, prerelease: tag.includes('-'),
    assets: [...manifest.assets, manifest.windowsPortable].map(item => ({
      name: item.name, browser_download_url: item.url, size: item.size, digest: 'sha256:' + item.sha256, state: 'uploaded',
    })) };
  record.assets.push({ name: 'update.json', id: id + 900, size: bytes.length, state: 'uploaded', digest: 'sha256:' + hash(bytes) });
  return { record, bytes };
}

const release = fixture('v1.2.3', 1);
const beta2 = fixture('v1.3.0-beta.2', 2);
const beta10 = fixture('v1.3.0-beta.10', 3);
const stable = fixture('v1.3.0', 4);

function build(items, previous = new Map(), expectedTag) {
  return stageFeeds(repository, items.map(item => item.record), {
    current: async (_, channel) => previous.get(channel),
    expectedTag, readAsset: async id => items.find(item => item.record.id + 900 === id).bytes,
    tagCommit: async () => commit,
  });
}

test('fixed Pages URLs share the existing project site and restrict the channel', () => {
  for (const name of ['stable', 'beta', 'canary']) {
    assert.equal(pagesManifestUrl(repository, name), 'https://example.github.io/kimi-code-xtools/updates/' + name + '/update.json');
  }
  assert.throws(() => pagesManifestUrl('owner/../other', 'stable'));
  assert.throws(() => pagesManifestUrl(repository, '../other'));
});

test('an older finishing job rebuilds both current manifests byte-for-byte without demoting either channel', async () => {
  const previous = await build([release, beta2]);
  const all = [beta2, stable, beta10, release];
  const newest = await build(all, previous, stable.record.tag_name);
  assert.deepEqual(newest.get('stable'), stable.bytes);
  assert.deepEqual(newest.get('beta'), beta10.bytes);
  assert.deepEqual(await build(all.reverse(), newest, beta2.record.tag_name), newest);
  assert.deepEqual(await build([release]), new Map([['stable', release.bytes]]));
  await assert.rejects(build([release, beta10], newest), /regress the stable/);
  await assert.rejects(build([stable, beta2], newest), /regress the beta/);
  await assert.rejects(build([stable], newest), /regress the beta/);
  await assert.rejects(build([release], previous, 'v1.4.0-beta.3'), /missing/);
});

test('Canary publishes independently and never promotes or erases either existing channel', async () => {
  const older = fixture('v1.3.1-canary.2', 5);
  const newest = fixture('v1.3.1-canary.10', 6);
  const previous = await build([stable, beta10]);
  const feeds = await build([newest, stable, beta10, older], previous, newest.record.tag_name);
  assert.deepEqual(feeds, new Map([...previous, ['canary', newest.bytes]]));
  assert.throws(() => verifyManifest(repository, { ...newest.record, prerelease: false }, commit, newest.bytes), /channel/);
  await assert.rejects(build([older, stable, beta10], feeds), /regress the canary/);
  await assert.rejects(build([stable, beta10], feeds), /regress the canary/);
});

test('drafts, unpublished releases, unrelated tags and incorrectly marked releases cannot enter any feed', () => {
  const { record } = stable;
  const candidates = [
    { ...record, draft: true }, { ...record, published_at: null }, { ...record, prerelease: true },
    { ...beta10.record, prerelease: false }, { ...record, tag_name: 'v2.0.0-rc.1' },
  ];
  assert.equal(selectReleases(candidates).size, 0);
  assert.throws(() => selectReleases(candidates, record.tag_name), /missing/);
});

test('a damaged Canary candidate cannot block Stable, replace prior bytes or pass its own deployment', async () => {
  const older = fixture('v1.3.1-canary.1', 5);
  const broken = fixture('v1.3.1-canary.2', 6);
  broken.record.assets[0].digest = 'sha256:' + '0'.repeat(64);
  const previous = await build([release, beta10, older]);
  const records = [stable, beta10, older, broken];
  const warnings = [];
  const feeds = await stageFeeds(repository, records.map(item => item.record), {
    expectedTag: stable.record.tag_name, current: async (_, channel) => previous.get(channel),
    readAsset: async id => records.find(item => item.record.id + 900 === id).bytes,
    tagCommit: async () => commit, warn: message => warnings.push(message),
  });
  assert.equal(warnings.length, 1);
  assert.deepEqual(feeds.get('stable'), stable.bytes);
  assert.deepEqual(feeds.get('beta'), beta10.bytes);
  assert.deepEqual(feeds.get('canary'), older.bytes);
  await assert.rejects(build(records, previous, broken.record.tag_name), /asset mismatch/);
  await assert.rejects(build([stable, broken], new Map(), stable.record.tag_name), /asset mismatch/);
  older.record.assets[2].size++;
  await assert.rejects(build(records, previous, stable.record.tag_name), /asset mismatch/);
});

test('Pages publication checks the resolved tag commit, release ID and all six GitHub asset digests and URLs', async () => {
  const { record, bytes } = beta10;
  const check = (change) => {
    const copy = structuredClone(record);
    change(copy);
    assert.throws(() => verifyManifest(repository, copy, commit, bytes));
  };
  check(value => value.id++);
  check(value => value.prerelease = false);
  check(value => value.assets.at(-1).digest = 'sha256:' + '0'.repeat(64));
  check(value => value.assets[0].size++);
  check(value => value.assets[1].state = 'new');
  check(value => value.assets[2].browser_download_url = 'https://example.com/other');
  check(value => value.assets.splice(3, 1));
  check(value => value.assets.push(value.assets[0]));
  for (let i = 0; i < 6; i++) check(value => value.assets[i].digest = 'sha256:' + '0'.repeat(64));
  assert.throws(() => verifyManifest(repository, record, 'b'.repeat(40), bytes), /identity/);
  assert.throws(() => verifyManifest(repository, record, commit, Buffer.concat([bytes, Buffer.from(' ')])), /digest/);
  const previous = await build([stable, beta10]);
  await assert.rejects(build([stable, fixture('v1.3.0-beta.10', 9)], previous), /tag changed/);
});
