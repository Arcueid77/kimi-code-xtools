// Only paths rooted in a KAP workspace or in a freshly allocated job are used.
// A manifest covers bytes and executable bits, including untracked files.
import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { chmod, lstat, mkdir, open, readdir, realpath, rename, rmdir, unlink, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative } from 'node:path';
import { promisify } from 'node:util';
import { createTwoFilesPatch, diffLines } from 'diff';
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

const excluded = /^(?:\.git|\.hg|\.svn|\.p4config|p4config\.txt|\.p4tickets|\.p4enviro|\.env(?:\..*)?|\.npmrc|\.netrc|\.ssh|node_modules|\.venv|__pycache__|\.kimi-code-xtools|\.aws|\.gnupg|\.kube|\.docker|\.config|\.credentials|\.git-credentials|\.pypirc|\.yarnrc(?:\.yml)?|\.xtools-source)$/i;
export function cleanPart(part) {
  return part && !Object.hasOwn(Object.prototype, part) && !excluded.test(part) && !/[\\/:*?"<>|\x00-\x1f]|[. ]$/.test(part) &&
    !/^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i.test(part);
}
export function safeName(name) {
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

export async function location(root, name, make = false) {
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

export async function file(root, name, maxBytes = 16 * 1024 * 1024) {
  const path = await location(root, name);
  const stat = await info(path);
  if (!stat) return;
  check(stat.isFile() && stat.nlink === 1 && same(path, await realpath(path)));
  check(stat.size <= maxBytes, 'limit');
  const handle = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const before = await handle.stat();
    check(before.ino === stat.ino && before.dev === stat.dev && before.nlink === 1 && before.size === stat.size);
    const data = await handle.readFile();
    check(data.length === stat.size && (await handle.stat()).mtimeMs === before.mtimeMs, 'conflict');
    return { data, mode: stat.mode & 0o777, modified: Math.max(stat.ctimeMs, stat.mtimeMs),
      stamp: hash(data) + ':' + (stat.mode & 0o111) };
  } finally { await handle.close(); }
}

export async function put(root, name, value) {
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
export async function gitState(root) {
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
  // Late reads populate a shared immutable cache. They must never change the seed
  // for a queued candidate or a retry, even when the original seed was empty.
  const seed = job.sparse && source === job.base;
  const paths = seed ? Object.keys(job.files) : undefined;
  const map = seed && !paths.length ? {} : await manifest(source, { paths }, root);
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

// Only decode unambiguous text. Never silently transcode invalid input to replacement characters.
function decode(data) {
  let encoding = 'utf8', offset = 0;
  if (data[0] === 0xef && data[1] === 0xbb && data[2] === 0xbf) offset = 3;
  if (data[0] === 0xff && data[1] === 0xfe) { encoding = 'utf16le'; offset = 2; }
  if (data[0] === 0xfe && data[1] === 0xff) { encoding = 'utf16be'; offset = 2; }
  const payload = data.subarray(offset);
  const swap = encoding === 'utf16be';
  check(encoding === 'utf8' || payload.length % 2 === 0, 'binary');
  const codec = encoding === 'utf8' ? 'utf8' : 'utf16le';
  const bytes = swap ? Buffer.from(payload).swap16() : payload;
  const text = bytes.toString(codec);
  check(!/[\x00-\x08\x0e-\x1a\x1c-\x1f]/.test(text) && Buffer.from(text, codec).equals(bytes), 'binary');
  return { text, encode(value) {
    const result = Buffer.from(value, codec);
    return Buffer.concat([data.subarray(0, offset), swap ? result.swap16() : result]);
  } };
}

export function sourceText(data) {
  const { text } = decode(data);
  check(!containsSecrets(text), 'sensitive');
  return text;
}

const options = { timeout: 3000, maxEditLength: 12000, context: 3 };
export const maxDiff = 1024 * 1024;
const lf = value => value.replace(/\r\n?/g, '\n');
export function originalFormat(data, edited) {
  const original = decode(data);
  const value = lf(decode(edited).text);
  const endings = original.text.match(/\r\n|[\n\r]/g) ?? [];
  const first = endings[0] ?? '\n';
  if (endings.every(e => e === first)) return original.encode(value.replaceAll('\n', first));
  // Mixed files retain the exact endings of unchanged rows, even after inserted lines.
  const parts = diffLines(lf(original.text), value, options);
  check(parts, 'limit');
  let at = 0, replacement;
  const lines = [];
  for (const part of parts) {
    if (part.removed) { replacement = at; at += part.count; continue; }
    let pos = part.added && replacement != null ? replacement : at;
    lines.push(part.value.replace(/\n/g, () => endings[pos++] ?? endings.at(-1)));
    if (!part.added) at += part.count;
    replacement = undefined;
  }
  return original.encode(lines.join(''));
}

export function hunk(name, before, after) {
  // With no lines, unified headers alone do not describe an addition or deletion.
  if ((!before || !after) && !(before ?? after).data.length) {
    const mode = (before ?? after).mode & 0o111 ? '100755' : '100644';
    return 'diff --git a/' + name + ' b/' + name + '\n' + (after ? 'new' : 'deleted') + ' file mode ' + mode + '\n';
  }
  const patch = createTwoFilesPatch(before ? 'a/' + name : '/dev/null', after ? 'b/' + name : '/dev/null',
    before ? sourceText(before.data) : '', after ? sourceText(after.data) : '', '', '', options);
  check(patch, 'limit');
  return patch.replace(/^=+\n/, '');
}

// Restore the original encoding and newlines inside the isolated copy before testing.
// Only replace the bytes we just inspected. Never normalize the user's source in place.
async function restoreFormat(job, root, inputs) {
  disjoint(job.root, root);
  const map = await manifest(root, { git: job.git });
  for (const [name, stamp] of Object.entries(inputs)) {
    if (!map[name] || map[name] === stamp) continue;
    const a = await file(job.base, name), b = await file(root, name);
    check(a?.stamp === stamp && b?.stamp === map[name], 'conflict');
    const data = originalFormat(a.data, b.data);
    if (b.data.equals(data)) continue;
    const target = await location(root, name);
    const temp = target + '.xtools-' + randomUUID();
    await writeFile(temp, data, { flag: 'wx', mode: b.mode });
    check((await file(root, name))?.stamp === b.stamp, 'conflict');
    await rename(temp, target);
  }
}

export async function changes(job, root, { seal, expected, inputs = job.files } = {}) {
  if (!expected) await restoreFormat(job, root, inputs);
  if (seal) await mkdir(seal, { mode: 0o700 });
  const map = await manifest(root, { git: root === job.final?.root && !job.final.native ? null : job.git }, seal);
  if (expected) check(digest(map) === expected, 'conflict');
  const changed = [...new Set([...Object.keys(inputs), ...Object.keys(map)])].filter(n => inputs[n] !== map[n]);
  check(changed.length, 'no-changes');
  check(changed.length <= 256, 'limit');
  if (job.config.paths.length) check(changed.every(name => job.config.paths.some(path =>
    path === name || name.startsWith(path + '/'))), 'scope');
  let diff = '';
  for (const name of changed) {
    if (job.sparse && !Object.hasOwn(inputs, name)) check(!await info(await location(job.root, name)), 'source-required');
    const a = inputs[name] ? await file(job.base, name) : undefined, b = await file(seal ?? root, name);
    check(a?.stamp === inputs[name] && b?.stamp === map[name], 'conflict');
    check(!a || !b || (a.mode & 0o111) === (b.mode & 0o111), 'binary');
    diff += hunk(name, a, b);
    check(diff.length <= maxDiff, 'limit');
  }
  return { diff, changed, digest: digest(map) };
}

export async function applyFinal(job, { seedRoot, beforeWrite } = {}) {
  const { final } = job;
  const files = final.inputs ?? job.files;
  const root = seedRoot ?? job.root;
  if (seedRoot) disjoint(job.root, seedRoot);
  await checkedRoot(root);
  await checkedRoot(final.seal);
  disjoint(root, final.seal);
  const sealed = await manifest(final.seal);
  check(digest(sealed) === final.digest, 'conflict');
  if (job.git && !seedRoot) check((await gitState(root)).branch === job.git.branch, 'conflict');
  if (job.sparse) {
    if (job.sourceGit) {
      const state = await gitState(root);
      check(state.branch === job.sourceGit.branch && state.commit === job.sourceGit.commit &&
        same(state.common, job.sourceGit.common), 'conflict');
    }
    for (const [name, stamp] of Object.entries(files)) check((await file(root, name))?.stamp === stamp, 'conflict');
  } else check(digest(await manifest(root, { git: job.git, paths: job.config.paths })) === job.baseline, 'conflict');
  const edits = [];
  for (const name of final.changed) {
    const old = await file(root, name), value = await file(final.seal, name);
    check(old?.stamp === files[name] && value?.stamp === sealed[name], 'conflict');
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
