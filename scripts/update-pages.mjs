import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import { manifestRelease, pagesManifestUrl, readManifestBytes, releaseChannel, updateChannels, versionAtLeast } from './release-updater.mjs';

const execute = promisify(execFile);
const digest = bytes => createHash('sha256').update(bytes).digest('hex');

// Rebuild all feeds from the public catalog after acquiring the Pages lock.
// Tag jobs may complete out of order, and GitHub can coalesce pending jobs.
export function selectReleases(releases, expectedTag) {
  const selected = new Map();
  let found = !expectedTag;
  for (const record of releases) {
    const tag = record.tag_name;
    const channel = releaseChannel(tag);
    if (!channel || record.draft !== false || record.prerelease !== (channel !== 'stable') ||
        !Number.isFinite(Date.parse(record.published_at))) continue;
    if (tag === expectedTag) found = true;
    const previous = selected.get(channel);
    if (!previous || !versionAtLeast(previous.tag_name, tag)) selected.set(channel, record);
  }
  if (!found) throw new Error('Published tag missing from the Release catalog: ' + expectedTag);
  return selected;
}

function assetFor(record, name) {
  const assets = record.assets.filter(item => item.name === name);
  if (assets.length !== 1 || assets[0].state !== 'uploaded') throw new Error('Missing verified Release asset: ' + name);
  return assets[0];
}

export function verifyManifest(repository, record, commit, bytes) {
  const asset = assetFor(record, 'update.json');
  if (!bytes.length || bytes.length > 16384 || bytes.length !== asset.size || asset.digest !== 'sha256:' + digest(bytes)) {
    throw new Error('Release manifest size or digest mismatch');
  }
  const manifest = JSON.parse(bytes.toString('utf8'));
  const channel = releaseChannel(record.tag_name);
  if (!channel || record.prerelease !== (channel !== 'stable')) throw new Error('Release channel mismatch');
  const release = manifestRelease(manifest, repository, channel);
  if (record.draft !== false || !record.published_at || record.tag_name !== release.tag ||
      String(record.id) !== release.id || release.commit !== commit) throw new Error('Release manifest identity mismatch');
  const portable = manifest.windowsPortable;
  if (portable?.name !== 'kimi-code-xtools-' + release.tag + '-windows-x64-portable.zip') {
    throw new Error('Missing Windows portable manifest entry');
  }
  for (const item of [...manifest.assets, portable]) {
    const published = assetFor(record, item.name);
    if (item.url !== 'https://github.com/' + repository + '/releases/download/' + release.tag + '/' + item.name ||
        item.url !== published.browser_download_url || !Number.isSafeInteger(item.size) || item.size <= 0 ||
        item.size !== published.size || !/^[a-f0-9]{64}$/.test(item.sha256) || published.digest !== 'sha256:' + item.sha256) {
      throw new Error('Release asset mismatch: ' + item.name);
    }
  }
  return release;
}

async function readPublished(repository, channel) {
  const response = await fetch(pagesManifestUrl(repository, channel) + '?verify=' + Date.now(), {
    redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(12_000),
  });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error('Could not check published ' + channel + ' feed: ' + response.status);
  return readManifestBytes(response);
}

export async function stageFeeds(repository, releases, { expectedTag, readAsset, tagCommit, current = readPublished,
  warn = message => console.warn('::warning::' + message) }) {
  const selected = selectReleases(releases, expectedTag);
  const feeds = new Map();
  for (const channel of updateChannels) {
    const previous = await current(repository, channel);
    const record = selected.get(channel);
    if (!record && !previous) continue; // No release in this channel yet.
    const prior = previous && manifestRelease(JSON.parse(previous.toString('utf8')), repository, channel);
    if (!record || (prior && !versionAtLeast(record.tag_name, prior.tag))) {
      throw new Error('Refusing to regress the ' + channel + ' feed');
    }
    try {
      const manifest = assetFor(record, 'update.json');
      const bytes = await readAsset(manifest.id);
      const release = verifyManifest(repository, record, await tagCommit(record.tag_name), bytes);
      if (prior?.tag === release.tag && digest(previous) !== digest(bytes)) throw new Error('Published tag changed: ' + release.tag);
      feeds.set(channel, bytes);
    } catch (error) {
      // Pages deploys the entire site. A broken candidate in another channel
      // can only keep its existing bytes after independently revalidating them.
      if (!prior || prior.tag === record.tag_name || releaseChannel(expectedTag) === channel) throw error;
      const old = releases.find(r => r.tag_name === prior.tag && String(r.id) === prior.id);
      if (!old) throw error;
      verifyManifest(repository, old, await tagCommit(prior.tag), previous);
      warn('Could not verify ' + record.tag_name + '. Retaining verified ' + prior.tag + '.');
      feeds.set(channel, previous);
    }
  }
  if (!feeds.size) throw new Error('No published releases');
  return feeds;
}

async function verifyDeployment(repository, output) {
  for (const channel of updateChannels) {
    const expected = await readFile(join(output, 'updates', channel, 'update.json')).catch(error => {
      if (error.code !== 'ENOENT') throw error;
    });
    if (!expected) continue;
    for (let attempt = 1; ; attempt++) {
      const bytes = await readPublished(repository, channel).catch(() => null);
      if (bytes?.equals(expected)) break;
      if (attempt === 12) throw new Error('Pages did not serve the verified ' + channel + ' manifest');
      await delay(10_000);
    }
  }
}

async function main(output, mode) {
  const repository = process.env.GITHUB_REPOSITORY;
  pagesManifestUrl(repository, 'stable'); // Validate the repository before using it in API paths.
  if (mode === '--verify') return verifyDeployment(repository, output);
  const api = async (path, ...args) => (await execute('gh', ['api', '--hostname', 'github.com',
    'repos/' + repository + '/releases' + path, ...args], { encoding: 'buffer', maxBuffer: 64 * 1024 * 1024 })).stdout;
  const releases = JSON.parse(await api('?per_page=100', '--paginate', '--slurp')).flat();
  const feeds = await stageFeeds(repository, releases, {
    expectedTag: process.env.EXPECTED_RELEASE_TAG,
    readAsset: id => api('/assets/' + id, '-H', 'Accept: application/octet-stream'),
    tagCommit: async tag => (await execute('git', ['rev-parse', '--verify', 'refs/tags/' + tag + '^{commit}'])).stdout.trim(),
  });
  for (const [channel, bytes] of feeds) {
    const directory = join(output, 'updates', channel);
    await mkdir(directory, { recursive: true });
    await writeFile(join(directory, 'update.json'), bytes);
    console.log(channel, JSON.parse(bytes).tag, digest(bytes));
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  await main(process.argv[2], process.argv[3]);
}
