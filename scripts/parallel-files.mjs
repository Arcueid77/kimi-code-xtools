// Only paths rooted in a KAP workspace or in a freshly allocated job are used.
// A manifest covers bytes and executable bits, including untracked files.
import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { chmod, lstat, mkdir, open, readdir, realpath, rename, rmdir, unlink, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative } from 'node:path';
import { promisify } from 'node:util';
import { containsSecrets } from '../src/secret-redaction.mjs';

const execute = promisify(execFile);
export const hash = bytes => createHash('sha256').update(bytes).digest('hex');
export function check(condition, code = 'unsafe-path') {
  if (!condition) throw Object.assign(new Error(code), { parallel: code });
}
export const same = (a, b) => typeof a === 'string' && typeof b === 'string' && isAbsolute(a) && isAbsolute(b) && !relative(a, b);
function inside(a, b) {
  const path = relative(a, b);
  return !isAbsolute(path) && !/^\.\.(?:[\\/]|$)/.test(path);
}
export function disjoint(a, b) {
  check(!inside(a, b) && !inside(b, a), 'overlap');
}

const excluded = /^(?:\.git|\.hg|\.svn|\.p4config|\.p4tickets|\.p4enviro|\.env(?:\..*)?|\.npmrc|\.netrc|\.ssh|node_modules|\.venv|__pycache__|\.kimi-code-xtools)$/i;
function cleanPart(part) {
  return part && !Object.hasOwn(Object.prototype, part) && !excluded.test(part) && !/[\\/:*?"<>|\x00-\x1f]|[. ]$/.test(part) &&
    !/^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i.test(part);
}
function safeName(name) {
  check(typeof name === 'string' && name.length <= 1024 && name.split('/').every(cleanPart));
  return name;
}
export function selection(text) {
  check(typeof text === 'string' && text.length <= 4096, 'invalid');
  const paths = text.split(/\r?\n/).map(s => s.trim().replaceAll('\\', '/')).filter(Boolean).map(safeName);
  check(paths.length <= 128, 'limit');
  return [...new Set(paths)].sort();
}

const info = path => lstat(path).catch(error => {
  if (error.code !== 'ENOENT') throw error;
});
export async function checkedRoot(path) {
  check(typeof path === 'string' && isAbsolute(path) && dirname(path) !== path && !/^[\\/]{2}/.test(path));
  const root = await realpath(path);
  check(same(root, path) && (await lstat(root)).isDirectory());
  return root;
}

async function location(root, name, make = false) {
  const parts = safeName(name).split('/');
  let folder = root;
  for (const part of parts.slice(0, -1)) {
    folder = join(folder, part);
    const existing = await info(folder);
    if (existing) check(existing.isDirectory() && !existing.isSymbolicLink());
    else if (make) await mkdir(folder, { mode: 0o700 });
  }
  return join(folder, parts.at(-1));
}

async function file(root, name) {
  const path = await location(root, name);
  const stat = await info(path);
  if (!stat) return;
  check(stat.isFile() && stat.nlink === 1 && same(path, await realpath(path)));
  check(stat.size <= 16 * 1024 * 1024, 'limit');
  const handle = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const before = await handle.stat();
    check(before.ino === stat.ino && before.dev === stat.dev && before.nlink === 1 && before.size === stat.size);
    const data = await handle.readFile();
    check(data.length === stat.size && (await handle.stat()).mtimeMs === before.mtimeMs, 'conflict');
    return { data, mode: stat.mode & 0o777, stamp: hash(data) + ':' + (stat.mode & 0o111) };
  } finally { await handle.close(); }
}

async function put(root, name, value) {
  const path = await location(root, name, true);
  await writeFile(path, value.data, { flag: 'wx', mode: value.mode });
  if (process.platform !== 'win32') await chmod(path, value.mode);
}

async function git(root, ...args) {
  try {
    const { stdout } = await execute('git', ['-c', 'core.fsmonitor=false', '-C', root, ...args], {
      windowsHide: true, timeout: 30000, maxBuffer: 8 * 1024 * 1024, env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' },
    });
    return stdout;
  } catch { check(false, 'git'); }
}
async function gitState(root) {
  const top = (await git(root, 'rev-parse', '--show-toplevel')).trim();
  check(same(top, root), 'git');
  return {
    commit: (await git(root, 'rev-parse', '--verify', 'HEAD')).trim(),
    common: await realpath((await git(root, 'rev-parse', '--path-format=absolute', '--git-common-dir')).trim()),
    branch: (await git(root, 'branch', '--show-current')).trim(),
  };
}
export async function manifest(root, { git: repo, paths = [] } = {}, copyTo) {
  await checkedRoot(root);
  const names = new Set();
  let count = 0;
  function add(name) {
    check(++count <= 20000, 'limit');
    names.add(safeName(name));
  }
  async function walk(name) {
    check(++count <= 40000 && name.split('/').length < 64, 'limit');
    const path = name ? await location(root, name) : root;
    const stat = await info(path);
    if (!stat) return;
    if (stat.isFile()) return add(name);
    check(stat.isDirectory() && !stat.isSymbolicLink());
    for (const part of await readdir(path)) {
      if (!excluded.test(part)) await walk(name ? name + '/' + part : part);
    }
  }
  if (repo) {
    const state = await gitState(root);
    check(state.commit === repo.commit && same(state.common, repo.common), 'baseline');
    const files = await git(root, 'ls-files', '--cached', '--others', '--exclude-standard', '-z');
    for (const name of files.split('\0')) if (name) add(name);
  } else {
    for (const name of paths.length ? paths : ['']) await walk(name);
  }
  let size = 0;
  const entries = [];
  for (const name of [...names].sort()) {
    const item = await file(root, name);
    if (!item) continue; // tracked deletion
    size += item.data.length;
    check(size <= 192 * 1024 * 1024, 'limit');
    entries.push([name, item.stamp]);
    if (copyTo) await put(copyTo, name, { ...item, mode: item.mode | 0o200 });
  }
  return Object.fromEntries(entries);
}
export const digest = map => hash(JSON.stringify(map));

export async function capture(job) {
  const { root, base, config } = job;
  await checkedRoot(root);
  disjoint(root, base);
  if (config.mode === 'git') {
    job.git = await gitState(root);
    check(job.git.branch, 'git');
  }
  await mkdir(base, { mode: 0o700 });
  job.files = await manifest(root, { git: job.git, paths: config.paths }, base);
  check(Object.keys(job.files).length, 'empty');
  for (const path of config.paths) check(Object.keys(job.files).some(n => n === path || n.startsWith(path + '/')), 'empty');
  job.baseline = digest(job.files);
  check(digest(await manifest(base)) === job.baseline, 'baseline');
}

export async function prepareCopy(job, root, source = job.base, expected = job.baseline) {
  disjoint(job.root, root);
  await mkdir(root, { mode: 0o700 });
  await checkedRoot(root);
  const map = await manifest(source, {}, root);
  check(digest(map) === expected && digest(await manifest(root)) === expected, 'baseline');
}

export async function verifyTree(job, root) {
  await checkedRoot(root);
  disjoint(job.root, root);
  disjoint(job.base, root);
  if (job.git) {
    const state = await gitState(root);
    check(state.branch !== job.git.branch && same(state.common, job.git.common) && state.commit === job.git.commit, 'baseline');
  }
  check(digest(await manifest(root, job)) === job.baseline, 'baseline');
}

function lines(item) {
  if (!item) return [];
  check(item.data.length <= 512 * 1024 && !item.data.includes(0) && isUtf8Text(item.data), 'binary');
  const text = item.data.toString();
  check(!containsSecrets(text), 'sensitive');
  return text.match(/[^\n]*\n|[^\n]+$/g) ?? [];
}
const isUtf8Text = data => Buffer.from(data.toString()).equals(data);

// Single hunk with exact common prefix and suffix. Preserve line endings and
// missing final newline. Never pass model-provided patches to git or a shell.
export function hunk(name, before, after) {
  const a = lines(before), b = lines(after);
  let i = 0, j = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  while (j < Math.min(a.length, b.length) - i && a.at(-j - 1) === b.at(-j - 1)) j++;
  const mark = (sign, row) => sign + row + (row.endsWith('\n') ? '' : '\n\\ No newline at end of file\n');
  const header = '--- ' + (before ? 'a/' + name : '/dev/null') + '\n+++ ' + (after ? 'b/' + name : '/dev/null') + '\n';
  const start = Math.max(0, i - 3), tail = Math.max(0, j - 3);
  const range = array => (array.length ? start + 1 : 0) + ',' + (array.length - start - tail);
  return header + '@@ -' + range(a) + ' +' + range(b) + ' @@\n' +
    a.slice(start, i).map(row => mark(' ', row)).join('') +
    a.slice(i, a.length - j).map(row => mark('-', row)).join('') +
    b.slice(i, b.length - j).map(row => mark('+', row)).join('') +
    a.slice(a.length - j, a.length - tail).map(row => mark(' ', row)).join('');
}

export async function changes(job, root, { seal, expected } = {}) {
  if (seal) await mkdir(seal, { mode: 0o700 });
  const map = await manifest(root, { git: root === job.final?.root && !job.final.native ? null : job.git }, seal);
  if (expected) check(digest(map) === expected, 'conflict');
  const changed = [...new Set([...Object.keys(job.files), ...Object.keys(map)])].filter(n => job.files[n] !== map[n]);
  check(changed.length, 'no-changes');
  check(changed.length <= 100, 'limit');
  if (job.config.paths.length) check(changed.every(name => job.config.paths.some(path =>
    path === name || name.startsWith(path + '/'))), 'scope');
  let diff = '';
  for (const name of changed) {
    const a = await file(job.base, name), b = await file(seal ?? root, name);
    check(a?.stamp === job.files[name] && b?.stamp === map[name], 'conflict');
    check(!a || !b || (a.mode & 0o111) === (b.mode & 0o111), 'binary');
    diff += hunk(name, a, b);
    check(diff.length <= 48000, 'limit');
  }
  return { diff, changed, digest: digest(map) };
}

export async function applyFinal(job, { seedRoot, beforeWrite } = {}) {
  const { final, files } = job;
  const root = seedRoot ?? job.root;
  if (seedRoot) disjoint(job.root, seedRoot);
  await checkedRoot(root);
  await checkedRoot(final.seal);
  disjoint(root, final.seal);
  check(digest(await manifest(final.seal)) === final.digest, 'conflict');
  if (job.git && !seedRoot) check((await gitState(root)).branch === job.git.branch, 'conflict');
  check(digest(await manifest(root, { git: job.git, paths: job.config.paths })) === job.baseline, 'conflict');
  const edits = [];
  for (const name of final.changed) {
    const old = await file(root, name), value = await file(final.seal, name);
    check(old?.stamp === files[name], 'conflict');
    if (old) check(old.mode & 0o200, 'readonly');
    edits.push({ name, old, value });
  }
  await beforeWrite?.();
  const pending = [];
  try {
    for (const edit of edits) {
      const { name, old, value } = edit;
      const target = await location(root, name, true);
      check((await file(root, name))?.stamp === old?.stamp, 'conflict');
      const action = { ...edit, target };
      pending.push(action);
      if (old) {
        const backup = join(dirname(target), '.xtools-backup-' + randomUUID());
        await rename(target, backup);
        action.backup = backup;
      }
      if (value) {
        await put(root, name, { ...value, mode: old?.mode ?? value.mode });
        action.written = true;
      }
    }
  } catch (error) {
    for (const item of pending.reverse()) {
      if (item.written) {
        check((await file(root, item.name))?.stamp === item.value.stamp, 'rollback');
        await unlink(item.target);
      }
      if (item.backup) {
        check(!await info(item.target), 'rollback');
        await rename(item.backup, item.target);
      }
    }
    throw error;
  }
  for (const item of pending) if (item.backup) {
    const backup = relative(root, item.backup).replaceAll('\\', '/');
    check((await file(root, backup))?.stamp === item.old.stamp, 'rollback');
    await unlink(item.backup);
  }
}

// Explicit cleanup only. Refuse even one extra file (including ignored files)
// or a link. Never recurse into a native Git worktree owned by Desktop.
export async function cleanCopy(root, expected) {
  const map = await manifest(root);
  check(digest(map) === expected, 'conflict');
  const folders = [], files = [];
  async function visit(path) {
    folders.unshift(path);
    for (const part of await readdir(path, { withFileTypes: true })) {
      check(cleanPart(part.name) && !part.isSymbolicLink(), 'conflict');
      const target = join(path, part.name);
      if (part.isDirectory()) await visit(target);
      else {
        const name = relative(root, target).replaceAll('\\', '/');
        check(Object.hasOwn(map, name), 'conflict');
        files.push(name);
      }
    }
  }
  await visit(root);
  for (const name of files) {
    check((await file(root, name))?.stamp === map[name], 'conflict');
    await unlink(await location(root, name));
  }
  for (const path of folders) await rmdir(path);
}
