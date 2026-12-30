// The source stays outside the agent's workspace. Only the helper resolves source paths.
// A participant can request more text with its native file tools, even without a shell.
import { randomUUID } from 'node:crypto';
import { link, lstat, mkdir, opendir, readdir, realpath, rmdir, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { containsSecrets } from '../src/secret-redaction.mjs';
import { check, checkedRoot, cleanPart, digest, disjoint, file, gitState, location, manifest,
  put, safeName, same, sourceText } from './parallel-files.mjs';

const allowed = name => cleanPart(name) && !/^\.xtools-backup-/i.test(name) && !containsSecrets(name);
const pathOf = name => {
  check(safeName(name).split('/').every(allowed));
  return name;
};

export async function children(root, path = '', limit = 4096) {
  const dir = path ? await location(root, pathOf(path)) : root;
  const stat = await lstat(dir);
  check(stat.isDirectory() && !stat.isSymbolicLink() && same(await realpath(dir), dir));
  const items = [];
  for await (const item of await opendir(dir)) {
    if (!allowed(item.name) || item.isSymbolicLink() || !(item.isDirectory() || item.isFile())) continue;
    items.push({ name: (path ? path + '/' : '') + item.name, directory: item.isDirectory() });
    if (items.length >= limit) break;
  }
  return items.sort((a, b) => a.name.localeCompare(b.name));
}

export async function projectKind(root) {
  await checkedRoot(root);
  const marker = async name => lstat(join(root, name)).then(s => !s.isSymbolicLink(), () => false);
  const p4 = await marker('.p4config') || await marker('p4config.txt') ||
    (process.env.P4CONFIG && cleanPart(process.env.P4CONFIG) && await marker(process.env.P4CONFIG));
  const git = await marker('.git') && await gitState(root).catch(() => undefined);
  return { kind: git ? 'git' : p4 ? 'p4' : 'directory', git: Boolean(git?.branch), state: git || undefined };
}

const canSkip = error => ['binary', 'unsafe-path', 'sensitive', 'limit', 'source-required'].includes(error.parallel) ||
  ['EPERM', 'ENOENT', 'EACCES'].includes(error.code);
async function readable(root, name, max) {
  const value = await file(root, pathOf(name), max);
  check(value, 'source-required');
  return { value, text: sourceText(value.data) };
}

// Bound the initial walk and seed. Full copies of small text projects can run their own
// tests. The same immutable seed is used for every attempt, including retries.
export async function captureSource(job) {
  const { root, base } = job;
  await checkedRoot(root);
  disjoint(root, base);
  const { kind, state } = await projectKind(root);
  job.sourceGit = state;
  job.kind = job.config.mode === 'p4' ? 'p4' : kind;
  await mkdir(base, { mode: 0o700 });
  const terms = job.config.task.toLowerCase().match(/[\p{L}\d_-]{3,}/gu)?.slice(0, 32) ?? [];
  const scores = name => {
    const path = name.toLowerCase();
    return Number(!name.includes('/')) + 5 * Number(/(^|\/)(?:agents\.md|readme(?:\.md)?|package\.json|makefile|pyproject\.toml|go\.mod|cargo\.toml|cmakelists\.txt)$/i.test(name)) +
      terms.reduce((n, t) => n + (path.includes(t) ? 3 : 0), 0);
  };
  const queue = [''], files = [];
  let partial = false;
  for (let i = 0; i < queue.length; i++) {
    if (i >= 256 || files.length >= 4096) { partial = true; break; }
    const entries = await children(root, queue[i]).catch(e => { if (!canSkip(e)) throw e; partial = true; return []; });
    if (entries.length === 4096) partial = true;
    for (const item of entries) {
      if (item.directory) queue.push(item.name);
      else files.push({ name: item.name, score: scores(item.name) });
    }
  }
  const large = partial || files.length > 256;
  let bytes = 0, copied = 0;
  for (const { name, score } of files.sort((a, b) => b.score - a.score)) {
    if (large && (score === 0 || copied >= 48)) { partial = true; break; }
    const max = Math.min(4 * 1024 * 1024 - bytes, large ? 256 * 1024 : 1024 * 1024);
    if (!max) { partial = true; break; }
    let value;
    try { ({ value } = await readable(root, name, max)); }
    catch (error) { if (!canSkip(error)) throw error; partial = true; continue; }
    await put(base, name, { ...value, mode: value.mode | 0o200 });
    copied++;
    bytes += value.data.length;
  }
  job.files = await manifest(base);
  job.sparse = true;
  job.partial = partial;
  job.baseline = digest(job.files);
}

export const sourceHelp = 'You have an isolated text copy, possibly sparse. The original is read-only through the following broker. ' +
  'Use your native file tools. Write ONE JSON request to .xtools-source/request.json, then wait for and read .xtools-source/<id>.json. ' +
  'Use a fresh integer id from 1 to 128 for each request. Examples: {"id":1,"op":"list","path":""}, ' +
  '{"id":2,"op":"search","query":"handler","path":"src"}, {"id":3,"op":"read","paths":["src/file","test/helper"]}. ' +
  'List/search return relative names and a next offset for pagination. Search matches paths and literal text. ' +
  'Read materializes up to 16 files at their original relative paths inside YOUR copy without overwriting edits. ' +
  'Find related files, tests and dependencies yourself. Materialize the inputs needed by the listed checks. Fetch an existing source file before modifying or deleting it. ' +
  'Edit only ordinary text. Never change the broker or its replies. Do not copy credentials or binary files.';

async function search(job, input, signal) {
  const { path = '', query, offset = 0 } = input;
  const listing = input.op === 'list';
  check(path === '' || pathOf(path), 'unsafe-path');
  check(Number.isSafeInteger(offset) && offset >= 0 && offset < 250000, 'limit');
  if (!listing) check(typeof query === 'string' && query.trim() && query.length <= 180 && !containsSecrets(query), 'invalid');
  const needle = query?.toLowerCase();
  const items = [], queue = [path];
  let index = 0, bytes = 0;
  for (let i = 0; i < queue.length; i++) {
    signal.throwIfAborted();
    check(i < 8192, 'limit');
    const entries = await children(job.root, queue[i], 250000);
    for (const entry of entries) {
      const { name, directory } = entry;
      if (directory && !listing) queue.push(name);
      if (index++ < offset) continue;
      signal.throwIfAborted();
      if (listing || name.toLowerCase().includes(needle)) items.push(entry);
      else if (!directory) {
        try {
          const { text, value } = await readable(job.root, name);
          bytes += value.data.length;
          const position = text.toLowerCase().indexOf(needle);
          if (position >= 0) items.push({ name, line: text.slice(0, position).split('\n').length });
        } catch (error) { if (!canSkip(error)) throw error; }
      }
      if (items.length >= 64 || bytes >= 32 * 1024 * 1024 || index >= offset + 4000) return { items, next: index };
    }
  }
  return { items };
}

// Serialize first reads across participants. A changed origin is never substituted
// for a previously observed version. New files cannot silently shadow source files.
const queues = new WeakMap();
async function materialize(job, row, name) {
  pathOf(name);
  if (Object.hasOwn(row.inputs, name)) return;
  const next = (queues.get(job) ?? Promise.resolve()).then(async () => {
    await checkedRoot(job.root);
    await checkedRoot(job.base);
    const { value } = await readable(job.root, name);
    const previous = await file(job.base, name);
    if (previous) check(previous.stamp === value.stamp, 'conflict');
    else {
      check(value.modified <= job.created + 1, 'conflict');
      job.extraBytes = (job.extraBytes ?? 0) + value.data.length;
      check(job.extraBytes <= 160 * 1024 * 1024, 'limit');
      await put(job.base, name, { ...value, mode: value.mode | 0o200 });
    }
    await checkedRoot(row.root);
    check(!await file(row.root, name), 'conflict');
    await put(row.root, name, { ...value, mode: value.mode | 0o200 });
    row.inputs[name] = value.stamp;
  });
  queues.set(job, next.catch(() => {}));
  await next;
}

export async function sourceBroker(job, row, { signal, guard, persist }) {
  const dir = join(row.root, '.xtools-source');
  await mkdir(dir, { mode: 0o700 });
  const replies = new Map();
  let last, pending, closed, failure;
  async function poll() {
    await checkedRoot(dir);
    // The client's editor may truncate or replace the request while we sample it.
    const request = await file(dir, 'request.json', 16384).catch(error => {
      if (!['conflict', 'unsafe-path'].includes(error.parallel) && error.code !== 'ENOENT') throw error;
    });
    if (!request || request.stamp === last) return;
    let input;
    try { input = JSON.parse(request.data.toString()); } catch { return; }
    last = request.stamp;
    const id = input?.id;
    if (!Number.isSafeInteger(id) || id < 1 || id > 128 || replies.has(id + '.json')) return;
    await guard(signal);
    let response;
    try {
      if (input.op === 'list' || input.op === 'search') response = await search(job, input, signal);
      else {
        check(input.op === 'read' && Array.isArray(input.paths) && input.paths.length > 0 && input.paths.length <= 16, 'invalid');
        input.paths.forEach(pathOf);
        for (const name of input.paths) {
          signal.throwIfAborted();
          await materialize(job, row, name);
          await persist();
        }
        response = { ready: input.paths };
      }
    } catch (e) { response = { error: e.parallel ?? 'unavailable' }; }
    signal.throwIfAborted();
    await checkedRoot(dir);
    const target = id + '.json';
    // Publish the complete JSON at once, without overwriting a pre-existing reply.
    const temp = randomUUID() + '.tmp';
    const data = Buffer.from(JSON.stringify(response));
    await put(dir, temp, { data, mode: 0o600 });
    try {
      await link(join(dir, temp), join(dir, target));
    } catch (error) {
      if (!['EPERM', 'ENOTSUP', 'ENOSYS'].includes(error.code)) throw error;
      await put(dir, target, { data, mode: 0o600 });
    } finally {
      await checkedRoot(dir);
      await unlink(join(dir, temp));
    }
    replies.set(target, (await file(dir, target)).stamp);
  }
  const timer = setInterval(() => {
    if (!closed && !pending && !failure && !signal.aborted) {
      pending = poll().catch(e => { failure = e; }).finally(() => { pending = undefined; });
    }
  }, 150);
  return async () => {
    closed = true;
    clearInterval(timer);
    await pending;
    await checkedRoot(dir);
    for (const name of await readdir(dir)) {
      const stamp = name === 'request.json' ? last : replies.get(name);
      check(stamp && (await file(dir, name)).stamp === stamp, 'conflict');
      await unlink(join(dir, name));
    }
    await rmdir(dir);
    if (failure) throw failure;
  };
}
