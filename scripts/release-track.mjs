import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { validDesktopPolicy, desktopPolicy } from '../src/compatibility.mjs';
import { releaseChannel } from './release-updater.mjs';

// The tag, checkout and automatic-install allowlist must all target the same client.
export function checkTrack({ version, policy, branch, tag }) {
  const channel = releaseChannel('v' + version);
  if (!channel || (tag !== undefined && tag !== 'v' + version)) throw new Error('Release tag and package version disagree');
  const canary = channel === 'canary';
  const expected = canary ? 'canary' : 'main';
  if (branch !== expected) throw new Error(channel + ' must be built from ' + expected);
  const stableOnly = policy?.tested?.length && !policy?.canary?.length;
  const canaryOnly = policy?.canary?.length && !policy?.tested?.length;
  if (!validDesktopPolicy(policy) || !(canary ? canaryOnly : stableOnly)) {
    throw new Error('Wrong Desktop approval list for ' + branch);
  }
  return channel;
}

export function checkSource({ version, policy, ref, base, git }) {
  const tag = ref.startsWith('refs/tags/') ? ref.slice('refs/tags/'.length) : undefined;
  const branch = tag === undefined ? base || ref.replace(/^refs\/heads\//, '') :
    releaseChannel(tag) === 'canary' ? 'canary' : 'main';
  const channel = checkTrack({ version, policy, branch, tag });
  if (tag !== undefined) {
    // A merge can make commits from the other branch reachable. Only the
    // publishing branch's own first-parent line is valid, even on reruns.
    const head = git('rev-parse', 'HEAD');
    if (git('rev-parse', ref + '^{commit}') !== head ||
        !git('rev-list', '--first-parent', 'refs/remotes/origin/' + branch).split(/\r?\n/).includes(head)) {
      throw new Error('Tag must point to a first-parent commit on origin/' + branch);
    }
  }
  return channel;
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const git = (...args) => execFileSync('git', args, { encoding: 'utf8', windowsHide: true }).trim();
  const read = name => JSON.parse(readFileSync(new URL('../' + name, import.meta.url), 'utf8'));
  const { version } = read('package.json');
  const lock = read('package-lock.json');
  if (lock.version !== version || lock.packages[''].version !== version) throw new Error('Package lock version mismatch');
  const ref = process.env.GITHUB_REF || git('symbolic-ref', 'HEAD');
  const channel = checkSource({ version, policy: desktopPolicy, ref, base: process.env.GITHUB_BASE_REF, git });
  console.log(ref, 'v' + version, channel);
}
