import { constants } from 'node:fs';
import { createHash } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { lstat, mkdtemp, open, readdir, realpath, rm } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, sep } from 'node:path';
import { pipeline } from 'node:stream/promises';
import * as zlib from 'node:zlib';
export { CliImportError } from './cli-handoff.mjs';
import { CliImportError, clean, short, messages, handoff } from './cli-handoff.mjs';
import { asList, decodeLine, sessionIdPattern, maxLineBytes, createAdapters } from './cli-adapters.mjs';
import { cliSources } from '../src/cli-sources.mjs';
import { branchIndex, geminiLog, kimiWireIndex, transcriptFormats } from './cli-import-formats.mjs';

const adapters = createAdapters({ coworkDirectories, harnessDocument, clineDirectories, clineDocument, geminiDocument, kimiDirectories });

export const cliImportFeature = 'chat.cli-import';
const modes = ['auto', 'draft', 'attachment'];
const sampleBytes = 128 * 1024;
const maxScanBytes = 64 * 1024 * 1024;
const maxFiles = 2_000;
function invalid() { return new CliImportError('invalid-cli-import', 400); }

function intOption(value, fallback, min, max) {
  const number = typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : value;
  if (number === undefined || number === null) return fallback;
  if (!Number.isInteger(number) || number < min || number > max) throw invalid();
  return number;
}

function filterText(value, max) {
  if (value == null) return '';
  if (typeof value !== 'string' || value.length > max) throw invalid();
  return value.trim();
}

function contained(root, path) {
  const rel = relative(root, path);
  return rel !== '..' && !rel.startsWith('..' + sep) && !isAbsolute(rel);
}

async function trustedDirectory(path, root = path) {
  const info = await lstat(path).catch(() => null);
  if (!info?.isDirectory() || info.isSymbolicLink()) return false;
  const actual = await realpath(path).catch(() => null);
  return actual !== null && relative(path, actual) === '' && contained(root, actual);
}

async function filesWithin(root, source, maxDepth, matches, signal, fixedFile) {
  const files = [];
  let visits = 0;
  async function walk(path, depth) {
    signal?.throwIfAborted();
    if (visits++ >= maxFiles * 2 || files.length >= maxFiles || !await trustedDirectory(path, root)) return;
    if (depth === maxDepth && fixedFile) {
      const child = join(path, fixedFile);
      if (!await trustedDirectory(dirname(child), root)) return;
      const info = await lstat(child).catch(() => null);
      if (info?.isFile()) files.push({ path: child, root, source, updatedAt: info.mtimeMs });
      return;
    }
    const entries = await readdir(path, { withFileTypes: true }).catch(() => []);
    for (const entry of entries.sort((a, b) => b.name.localeCompare(a.name))) {
      signal?.throwIfAborted();
      if (files.length >= maxFiles) break;
      if (entry.isSymbolicLink() || entry.name.startsWith('.')) continue;
      const child = join(path, entry.name);
      if (entry.isDirectory() && depth < maxDepth) await walk(child, depth + 1);
      if (!entry.isFile() || !matches?.(entry.name, depth, path)) continue;
      const info = await lstat(child).catch(() => null);
      if (info?.isFile()) files.push({ path: child, root, source, updatedAt: info.mtimeMs });
    }
  }
  await walk(root, 0);
  return files;
}

async function openTranscript({ root, path }) {
  const before = await lstat(path, { bigint: true }).catch(() => null);
  const resolved = await realpath(path).catch(() => null);
  if (!before?.isFile() || before.nlink !== 1n || !resolved || relative(path, resolved) !== '' || !contained(root, resolved)) return;
  const handle = await open(resolved, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0)).catch(() => null);
  if (!handle) return;
  try {
    const after = await handle.stat({ bigint: true });
    const current = await realpath(path).catch(() => null);
    if (after.isFile() && after.dev === before.dev && after.ino === before.ino && after.nlink === 1n &&
        current && relative(current, resolved) === '' && contained(root, current)) {
      return { handle, size: Number(after.size) };
    }
  } catch {}
  await handle.close();
}

async function readDocument({ handle, size }, limit, signal) {
  if (size < 1 || size > limit) return;
  const buffer = Buffer.alloc(size);
  for (let offset = 0; offset < size;) {
    signal?.throwIfAborted();
    const { bytesRead } = await handle.read(buffer, offset, size - offset, offset);
    if (!bytesRead) return;
    offset += bytesRead;
  }
  signal?.throwIfAborted();
  return decodeLine(buffer.toString('utf8'));
}

async function readMetadata(root, path, signal) {
  const opened = await openTranscript({ root, path });
  if (!opened) return;
  try { return await readDocument(opened, maxLineBytes, signal); }
  finally { await opened.handle.close(); }
}

async function sample(handle, start, length, completeEnd) {
  const buffer = Buffer.alloc(length);
  const { bytesRead } = await handle.read(buffer, 0, length, start);
  const lines = buffer.subarray(0, bytesRead).toString('utf8').split('\n');
  if (start > 0) lines.shift();
  if (!completeEnd) lines.pop();
  return lines.map(decodeLine).filter(Boolean);
}

async function* streamRows(handle, start, size, signal) {
  if (size <= start) return;
  const input = handle.createReadStream({ start, end: size - 1, autoClose: false, signal });
  yield* jsonLines(input, start > 0);
}

async function* jsonLines(input, skipped = false) {
  let parts = [];
  let bytes = 0;
  for await (const chunk of input) {
    for (let from = 0; from < chunk.length;) {
      const newline = chunk.indexOf(10, from);
      const end = newline === -1 ? chunk.length : newline;
      if (!skipped) {
        bytes += end - from;
        if (bytes > maxLineBytes) { parts = []; skipped = true; }
        else parts.push(chunk.subarray(from, end));
      }
      if (newline !== -1) {
        if (skipped || bytes) yield !skipped ? decodeLine(Buffer.concat(parts, bytes).toString('utf8')) : undefined;
        parts = []; bytes = 0; skipped = false;
      }
      from = end + 1;
    }
  }
  if (!skipped && bytes) yield decodeLine(Buffer.concat(parts, bytes).toString('utf8'));
}

function describeRecords(file, meta, rows, { estimated = false, scale = 1 } = {}) {
  if (typeof meta?.id !== 'string' || !sessionIdPattern.test(meta.id)) return;
  const adapter = adapters[file.source];
  const conversation = rows.map((row) => messages(row, adapter)).filter(Boolean);
  const canonicalUsers = conversation.filter((message) => message.role === 'user' && !message.fallback);
  const users = canonicalUsers.length ? canonicalUsers : conversation.filter((message) => message.role === 'user');
  const time = typeof meta.timestamp === 'number' ? meta.timestamp : Date.parse(meta.timestamp);
  const updatedAt = Math.max(file.updatedAt || 0, Number.isFinite(time) && Math.abs(time) <= 8.64e15 ? time : 0);
  return {
    source: file.source, sessionId: meta.id, cwd: clean(meta.cwd, 2048),
    title: short(meta.title || users[0]?.text, 160),
    fullTitle: meta.title ? short(meta.title, 2048) : undefined,
    summary: short(conversation.at(-1)?.text, 200),
    updatedAt: new Date(updatedAt).toISOString(),
    turns: meta.turns ?? Math.round(users.length * scale),
    estimated,
  };
}

async function describeTranscript(file, opened, signal, context, sessionId) {
  const adapter = adapters[file.source];
  if (file.source === 'kimi' && basename(file.path) === 'wire.jsonl') return kimiWire(file, opened, signal, sessionId);
  if (adapter.document) return adapter.document(file, opened, signal, context, sessionId);
  const { handle, size } = opened;
  const headLength = Math.min(size, sampleBytes);
  const mergedSample = size <= sampleBytes * 2;
  const head = await sample(handle, 0, mergedSample ? size : headLength, mergedSample);
  const tail = mergedSample ? [] : await sample(handle, size - sampleBytes, sampleBytes, true);
  let rows = [...head, ...tail];
  const meta = await adapter.metadata({ head, rows, file, context,
    readSibling: (name) => readMetadata(file.root, join(dirname(file.path), name), signal) });
  if (!meta || (sessionId && meta.id !== sessionId)) return;
  const start = Math.max(0, size - maxScanBytes);
  const stream = () => streamRows(handle, start, size, signal);
  let branch;
  // Antigravity appends revisions of a step, including partial drafts.
  if (file.source === 'agy') {
    const last = new Map();
    let index = 0;
    for await (const row of sessionId && !mergedSample ? stream() : rows) {
      if (Number.isInteger(row?.step_index)) last.set(row.step_index, index);
      if (last.size > 100_000) return;
      index++;
    }
    branch = { accepts: (row, i) => !Number.isInteger(row?.step_index) || last.get(row.step_index) === i };
    if (!sessionId || mergedSample) rows = rows.filter(branch.accepts);
  }
  if (adapter.branch) {
    const index = branchIndex(adapter.branch);
    // Listing stays bounded to the two samples. Only the chosen session needs
    // a complete parent index, including branches outside those samples.
    if (sessionId && !mergedSample) {
      for await (const row of stream()) index.add(row);
    } else for (const row of rows) index.add(row);
    branch = index.resolve();
    if (!branch) return;
    rows = rows.filter(branch.accepts);
  }
  const session = describeRecords(file, meta, rows, { estimated: !mergedSample, scale: mergedSample ? 1 : size / (headLength + sampleBytes) });
  if (!session || (mergedSample && !session.turns && !session.summary && Object.hasOwn(transcriptFormats, file.source))) return;
  return { session, cwd: meta.cwd, truncated: start > 0 || Boolean(branch?.truncated),
    async *read() {
      let index = 0;
      for await (const row of stream()) if (!branch || branch.accepts(row, index++)) yield row;
    } };
}

async function* fileSessions(context, adapter) {
  const { source, signal, sessionId } = context;
  let files = [];
  for (const { base, folder, depth, matches, fixedFile } of adapter.locations(context)) {
    if (context.orphans && !fixedFile) continue;
    if (!isAbsolute(base) || /^[\\/]{2}/.test(base) || !await trustedDirectory(base)) continue;
    files.push(...await filesWithin(join(base, folder), source, depth, matches, signal, fixedFile));
  }
  if (source === 'gemini') {
    const paths = new Set(files.map((file) => file.path));
    files = files.filter((file) => !paths.has(file.path + 'l'));
  }
  if (source === 'dsh') {
    const newest = new Map();
    for (const file of files) {
      const key = dirname(file.path);
      const version = Number(basename(file.path).split('.')[1].slice(1));
      if (!newest.has(key) || newest.get(key).version < version) newest.set(key, { ...file, version });
    }
    files = [...newest.values()];
  }
  const byName = (file) => sessionId && (basename(file.path).toLowerCase().includes(sessionId.toLowerCase()) ||
    basename(dirname(file.path)).toLowerCase() === sessionId.toLowerCase());
  files.sort((a, b) => Number(Boolean(byName(b))) - Number(Boolean(byName(a))) || b.updatedAt - a.updatedAt);
  const metadata = !context.orphans && adapter.context && await adapter.context(context, files);
  for (const file of files) {
    signal?.throwIfAborted();
    if (context.orphans) {
      // Only the trusted directory walk supplies paths. An ID is never a filename argument.
      const directory = dirname(dirname(dirname(file.path)));
      const workspace = basename(dirname(directory));
      if (relative(file.root, directory).split(sep).length !== 2 || context.orphans.visible.has(workspace) ||
          (sessionId && (workspace !== context.orphans.workspace || sessionId !== basename(directory)))) continue;
      file.orphanWorkspace = workspace;
    }
    if (source === 'cowork' && !basename(dirname(file.path)).startsWith('local_') && !metadata.get(dirname(file.path))) continue;
    const opened = await openTranscript(file);
    if (!opened) continue;
    try {
      const entry = await describeTranscript(file, opened, signal, metadata, sessionId);
      if (entry?.session && file.orphanWorkspace) entry.session.orphanWorkspace = file.orphanWorkspace;
      if (entry && (!sessionId || entry.session.sessionId === sessionId)) yield entry;
    } finally { await opened.handle.close(); }
  }
}

async function kimiDirectories({ home, signal }) {
  const root = join(home, '.kimi');
  const data = await readMetadata(root, join(root, 'kimi.json'), signal);
  const local = asList(data?.work_dirs).filter((entry) =>
    typeof entry?.path === 'string' && entry.path && (!entry.kaos || entry.kaos === 'local'));
  return new Map(local.map(({ path }) => [createHash('md5').update(path).digest('hex'), path]));
}

async function kimiWire(file, { handle, size }, signal, sessionId) {
  const directory = dirname(dirname(dirname(file.path)));
  const id = basename(directory);
  if (!sessionIdPattern.test(id) || (sessionId && sessionId !== id)) return;
  const state = await readMetadata(file.root, join(directory, 'state.json'), signal) ??
    await readMetadata(file.root, join(directory, 'session-meta', 'state.json'), signal);
  if (!state || state.archived || state.custom?.session_kind === 'child') return;
  if (file.orphanWorkspace && state.id != null && state.id !== id) return;
  const meta = { id, cwd: state.cwd ?? state.workDir, title: state.title || state.lastPrompt, timestamp: state.updatedAt };
  // A branch can point anywhere in the file. Never replay an arbitrary suffix.
  if (size > maxScanBytes) return;
  if (!sessionId && size > sampleBytes * 2) {
    const session = describeRecords(file, meta, [], { estimated: true });
    return { session: { ...session, turns: null, summary: short(state.lastPrompt, 200) } };
  }
  const index = kimiWireIndex();
  for await (const row of streamRows(handle, 0, size, signal)) if (!index.add(row)) return;
  async function* read() {
    const project = index.reader();
    for await (const row of streamRows(handle, 0, size, signal)) {
      const message = project(row);
      if (message) yield message;
    }
  }
  const sample = [];
  if (!sessionId || size <= sampleBytes * 2) {
    for await (const row of read()) sample.push(row);
  }
  const session = describeRecords(file, meta, sample, { estimated: size > sampleBytes * 2 });
  if (session && (sessionId || session.turns || session.summary)) return { session, cwd: meta.cwd, read, truncated: false };
}

// Node's Zstd decoder can stop after just one frame. A Harness transcript
// appends frames, so advance by the input bytes actually consumed.
async function* zstdFrames(handle, length, signal) {
  const bytes = Buffer.alloc(length);
  for (let offset = 0; offset < length;) {
    signal?.throwIfAborted();
    const result = await handle.read(bytes, offset, length - offset, offset);
    if (!result.bytesRead) throw new Error('short read');
    offset += result.bytesRead;
  }
  let frames = 0;
  for (let offset = 0; offset < length;) {
    signal?.throwIfAborted();
    if (++frames > 100_000) throw new Error('too many frames');
    const decoder = zlib.createZstdDecompress({ params: { [zlib.constants.ZSTD_d_windowLogMax]: 26 } });
    decoder.end(bytes.subarray(offset));
    for await (const chunk of decoder) yield chunk;
    if (!decoder.bytesWritten) throw new Error('invalid frame');
    offset += decoder.bytesWritten;
  }
}

async function harnessDocument(file, { handle, size }, signal, _context, sessionId) {
  if (!size || size > maxScanBytes) return;
  const compressed = file.path.endsWith('.zstd');
  if (compressed && !zlib.createZstdDecompress) return;
  const rows = [], seen = new Set();
  const limit = sessionId ? maxScanBytes : sampleBytes;
  let total = 0, estimated = size > limit, meta;
  async function* bounded() {
    const input = compressed ? zstdFrames(handle, Math.min(size, limit), signal)
      : handle.createReadStream({ start: 0, end: size - 1, autoClose: false, signal });
    for await (const chunk of input) {
      total += chunk.length;
      if (total > limit) {
        if (sessionId) throw new Error('oversized session');
        estimated = true;
        yield chunk.subarray(0, chunk.length - (total - limit));
        return;
      }
      yield chunk;
    }
  }
  try {
    for await (const row of jsonLines(bounded())) {
      if (!row) continue;
      if (!meta) {
        meta = adapters.dsh.metadata({ head: [row] });
        if (!meta || (sessionId && sessionId !== meta.id)) return;
        continue;
      }
      if (!adapters.dsh.message(row)) continue;
      const id = row.data?.message?.id ?? row.data?.id;
      if (id && seen.has(id)) continue;
      if (id) seen.add(id);
      if (rows.length >= 100_000) return;
      rows.push(row);
    }
  } catch {
    signal?.throwIfAborted();
    return;
  }
  const session = describeRecords(file, meta, rows, { estimated });
  if (session && (session.turns || session.summary)) return { session, cwd: meta.cwd, read: () => rows, truncated: false };
}

async function clineDirectories({ home, signal }) {
  const root = join(home, '.cline', 'data');
  const history = await readMetadata(root, join(root, 'state', 'taskHistory.json'), signal);
  return new Map(asList(history).filter((task) => typeof task?.id === 'string')
    .map((task) => [task.id, task.cwdOnTaskInitialization]));
}

async function coworkDirectories({ signal }, files) {
  // For short-named session folders require a matching sibling manifest.
  // Never use a guest path or arbitrary manifest value to locate a transcript.
  const result = new Map();
  const parents = new Set(files.filter((file) => !basename(dirname(file.path)).startsWith('local_'))
    .map((file) => dirname(dirname(file.path))));
  for (const parent of parents) {
    const manifests = await filesWithin(parent, 'cowork', 0, (name) => /^local_[\w-]{1,122}\.json$/.test(name), signal);
    for (const file of manifests) {
      const id = basename(file.path, '.json');
      const data = await readMetadata(parent, file.path, signal);
      if (data?.sessionId !== id || typeof data.processName !== 'string' || !sessionIdPattern.test(data.processName)) continue;
      const key = join(parent, data.processName);
      result.set(key, result.has(key) ? null : id);
    }
  }
  return result;
}

async function clineDocument(file, opened, signal, directories) {
  const id = basename(dirname(file.path));
  const cwd = directories.get(id);
  const data = await readDocument(opened, maxScanBytes, signal);
  if (!Array.isArray(data)) return;
  const rows = data.filter((row) => row?.type === 'say' && !row.partial && typeof row.text === 'string' &&
    ['task', 'user_feedback', 'text', 'completion_result'].includes(row.say));
  const session = describeRecords(file, { id, cwd, timestamp: rows.at(-1)?.ts }, rows);
  if (session?.turns) return { session, cwd, truncated: false, read: () => rows };
}

async function geminiDocument(file, opened, signal, _context, sessionId) {
  if (opened.size > maxScanBytes) return;
  const jsonl = file.path.endsWith('.jsonl');
  const estimated = jsonl && !sessionId && opened.size > sampleBytes * 2;
  let data;
  if (jsonl) {
    const head = await sample(opened.handle, 0, Math.min(sampleBytes, opened.size), opened.size <= sampleBytes);
    const first = head[0]?.$set ?? head[0];
    if (sessionId && first?.sessionId && first.sessionId !== sessionId) return;
    data = await geminiLog(estimated
      ? [...head, ...await sample(opened.handle, opened.size - sampleBytes, sampleBytes, true)]
      : streamRows(opened.handle, 0, opened.size, signal));
  } else data = await readDocument(opened, maxScanBytes, signal);
  if (typeof data?.sessionId !== 'string' || data.kind === 'subagent' || !Array.isArray(data.messages)) return;
  let cwd = '';
  const project = await openTranscript({ root: file.root, path: join(dirname(dirname(file.path)), '.project_root') });
  if (project) {
    try {
      if (project.size <= 8192) {
        const buffer = Buffer.alloc(project.size);
        const { bytesRead } = await project.handle.read(buffer, 0, buffer.length, 0);
        const value = buffer.toString('utf8', 0, bytesRead).trim();
        if (isAbsolute(value) && !/[\r\n\x00]/.test(value)) cwd = value;
      }
    } finally { await project.handle.close(); }
  }
  const session = describeRecords(file, { id: data.sessionId, cwd, timestamp: data.lastUpdated ?? data.startTime, title: data.summary },
    data.messages, { estimated });
  return session && { session, cwd, truncated: false, read: () => data.messages };
}

const maxDatabaseBytes = 256 * 1024 * 1024;
const maxDatabaseMessages = 720;
const validMessageRoles = "'user', 'assistant'";

async function copySnapshot(opened, destination, signal) {
  const { handle, size } = opened;
  const before = await handle.stat({ bigint: true });
  if (Number(before.size) !== size) return false;
  if (size) await pipeline(handle.createReadStream({ start: 0, end: size - 1, autoClose: false }),
    createWriteStream(destination, { flags: 'wx', mode: 0o600 }), { signal });
  const after = await handle.stat({ bigint: true });
  return before.size === after.size && before.mtimeNs === after.mtimeNs;
}

function opencodeProjection(db, tables, id, zcode) {
  function partReader(statement) {
    return (key) => {
      const content = [];
      let size = 0;
      for (const { data, type } of statement.iterate(key.id, id, maxLineBytes)) {
        size += Buffer.byteLength(data);
        if (size > maxLineBytes) break;
        const part = decodeLine(data);
        if (part) content.push(type ? { ...part, type } : part);
      }
      return content;
    };
  }
  if (!zcode && tables.has('session_message')) {
    const filter = 'session_id = ? AND type IN (' + validMessageRoles + ')';
    const select = db.prepare('SELECT id, type AS role FROM session_message WHERE ' + filter + ' ORDER BY seq DESC, id DESC LIMIT ?');
    const keys = select.all(id, maxDatabaseMessages + 1);
    if (keys.length) {
      const data = db.prepare('SELECT data FROM session_message WHERE id = ? AND session_id = ? AND length(CAST(data AS BLOB)) <= ?');
      const parts = tables.has('session_part') && partReader(db.prepare('SELECT data, type FROM session_part' +
        ' WHERE message_id = ? AND session_id = ? AND length(CAST(data AS BLOB)) <= ? ORDER BY ordinal LIMIT 80'));
      return { keys, userCount: db.prepare("SELECT count(*) AS count FROM session_message WHERE session_id = ? AND type = 'user'").get(id).count,
        load(key) {
          const message = decodeLine(data.get(key.id, id, maxLineBytes)?.data ?? '') ?? {};
          return { ...message, content: message.content?.length ? message.content : parts ? parts(key) : [], role: key.role };
        } };
    }
  }
  if (!tables.has('message') || !tables.has('part')) return;
  const role = "CASE WHEN json_valid(data) THEN json_extract(data,'$.role') END";
  const keys = db.prepare('SELECT id, ' + role + ' AS role FROM message WHERE session_id = ? AND ' + role + ' IN (' +
    validMessageRoles + ') ORDER BY ' + (zcode ? 'sequence' : 'time_created') + ' DESC, id DESC LIMIT ?').all(id, maxDatabaseMessages + 1);
  const userCount = db.prepare("SELECT count(*) AS count FROM message WHERE session_id = ? AND " + role + " = 'user'").get(id).count;
  const parts = partReader(db.prepare('SELECT data FROM part WHERE message_id = ? AND session_id = ? AND length(CAST(data AS BLOB)) <= ?' +
    ' ORDER BY ' + (zcode ? 'sequence, ' : '') + 'id LIMIT 80'));
  return { keys, userCount, load: (key) => ({ role: key.role, content: parts(key) }) };
}

// OpenCode installations can retain pre-SQLite sessions. Resolve only IDs
// matching the actual filename. No path from a JSON field is opened.
async function* opencodeFiles({ source, signal, sessionId }, base) {
  const storage = join(base, 'storage');
  const json = (name) => name.endsWith('.json') && sessionIdPattern.test(basename(name, '.json'));
  const sessions = await filesWithin(join(storage, 'session'), source, 1, json, signal);
  for (const file of sessions.sort((a, b) => b.updatedAt - a.updatedAt)) {
    const id = basename(file.path, '.json');
    if (sessionId && id !== sessionId) continue;
    const info = await readMetadata(file.root, file.path, signal);
    if (info?.id !== id || info.parentID || info.time?.archived) continue;
    const files = await filesWithin(join(storage, 'message', id), source, 0, json, signal);
    if (!files.length) continue;
    let budget = maxScanBytes;
    const read = async (entry) => {
      const opened = await openTranscript(entry);
      if (!opened) return;
      try {
        if (opened.size > maxLineBytes) return;
        budget -= opened.size;
        if (budget >= 0) return await readDocument(opened, maxLineBytes, signal);
      } finally { await opened.handle.close(); }
    };
    async function load(entry) {
      const msg = await read(entry);
      const mid = basename(entry.path, '.json');
      if (msg?.id !== mid || (msg.sessionID && msg.sessionID !== id) || !['user', 'assistant'].includes(msg.role)) return;
      const parts = await filesWithin(join(storage, 'part', mid), source, 0, json, signal);
      const content = [];
      for (const part of parts.sort((a, b) => a.path.localeCompare(b.path)).slice(0, 80)) {
        const value = await read(part);
        if (value && !value.ignored && !value.synthetic && (!value.sessionID || value.sessionID === id) &&
            (!value.messageID || value.messageID === mid)) content.push(value);
      }
      const created = msg.time?.created;
      return { role: msg.role, content, timestamp: typeof created === 'number' ? created : Date.parse(created) || 0 };
    }
    const estimated = !sessionId && files.length > 2;
    const selected = estimated ? [files.at(-1), files[0]] : files.slice(0, maxDatabaseMessages).reverse();
    const rows = [];
    for (const entry of selected) {
      const row = await load(entry);
      if (budget < 0) break;
      if (row) rows.push(row);
    }
    if (budget < 0 || !rows.length) continue;
    rows.sort((a, b) => a.timestamp - b.timestamp);
    const session = describeRecords(file, { id, cwd: info.directory, title: info.title, timestamp: info.time?.updated,
      turns: estimated ? Math.ceil(files.length / 2) : undefined }, rows, { estimated });
    if (session) yield { session, cwd: info.directory, truncated: files.length > maxDatabaseMessages, read: () => rows };
  }
}

function databaseDirectories({ source, home, xdgDataHome, appData, hermesHome, env }) {
  const local = (path) => path && isAbsolute(path) && !/^[\\/]{2}/.test(path);
  const data = local(xdgDataHome) ? xdgDataHome : join(home, '.local', 'share');
  if (source === 'opencode') return [join(data, 'opencode')];
  if (source === 'zcode') return [join(home, '.zcode', 'cli', 'db')];
  if (source === 'mcode') {
    const base = env.MINIMAX_DATA_DIR || env.MAVIS_DATA_DIR;
    return [join(local(base) ? base : join(home, '.minimax'), 'v2', 'sqlite')];
  }
  if (source === 'hermes') return [local(hermesHome) ? hermesHome : join(home, '.hermes')];
  return [
    join(data, 'goose', 'sessions'),
    join(local(appData) ? appData : join(home, 'AppData', 'Roaming'), 'Block', 'goose', 'data', 'sessions'),
    join(home, 'Library', 'Application Support', 'Block', 'goose', 'sessions'),
  ];
}

// MiniMax keeps both generations after migration. Only the display projection
// is user-visible. Never fall back to execution records or follow manifest paths.
function* minimaxSessions(db, tables, { source, signal, sessionId }) {
  if (!tables.has('local_runtime_sessions')) return;
  const select = db.prepare('SELECT session_id AS id, title, workspace_dir AS cwd, updated_at_ms AS timestamp' +
    " FROM local_runtime_sessions WHERE archived = 0 AND visibility <> 'hidden' AND parent_session_id IS NULL" +
    " AND session_kind NOT IN ('cron','channel','peek')" + (sessionId ? ' AND session_id = ?' : '') +
    ' ORDER BY updated_at_ms DESC LIMIT ' + maxFiles);
  const migrated = tables.has('local_runtime_message_row_migrations') &&
    db.prepare('SELECT 1 FROM local_runtime_message_row_migrations WHERE session_id = ?');
  const recent = tables.has('local_runtime_message_rows') && db.prepare(
    "SELECT role, id, count(*) FILTER (WHERE role = 'user') OVER () AS turns FROM local_runtime_message_rows" +
    ' WHERE session_id = ? AND role IN (' + validMessageRoles + ') ORDER BY id DESC LIMIT ?');
  const value = recent && db.prepare('SELECT data_json FROM local_runtime_message_rows' +
    ' WHERE session_id = ? AND id = ? AND length(CAST(data_json AS BLOB)) <= ?');
  const legacy = tables.has('local_runtime_messages') && db.prepare('SELECT display_messages_json AS body' +
    ' FROM local_runtime_messages WHERE session_id = ? AND length(CAST(display_messages_json AS BLOB)) <= ?');
  for (const meta of select.iterate(...(sessionId ? [sessionId] : []))) {
    signal?.throwIfAborted();
    if (!sessionIdPattern.test(meta.id ?? '')) continue;
    let keys, turns, truncated;
    if (migrated ? migrated.get(meta.id) : recent && !legacy) {
      if (!recent) continue;
      keys = recent.all(meta.id, maxDatabaseMessages + 1);
      turns = keys[0]?.turns;
      truncated = keys.length > maxDatabaseMessages;
      if (truncated) keys.pop();
    } else {
      if (!legacy) continue;
      const rows = asList(decodeLine(legacy.get(meta.id, maxScanBytes)?.body))
        .filter((row) => row?.role === 'user' || row?.role === 'assistant');
      turns = rows.filter((row) => row.role === 'user').length;
      truncated = rows.length > maxDatabaseMessages;
      keys = rows.slice(-maxDatabaseMessages).reverse().map((row) => ({ role: row.role, row }));
    }
    if (!keys.length) continue;
    function load(key) {
      const row = key.row ?? decodeLine(value.get(meta.id, key.id, maxLineBytes)?.data_json);
      return { role: key.role, content: row?.msg_content };
    }
    const sample = [...new Set([keys.findLast((key) => key.role === 'user'), keys[0]].filter(Boolean))].map(load);
    const session = describeRecords({ source }, { ...meta, turns }, sample);
    if (session) yield { session, cwd: meta.cwd, truncated,
      *read() { for (const key of keys.reverse()) yield load(key); } };
  }
}

function* terminalDatabaseSessions(db, tables, { source, signal, sessionId }) {
  if (!tables.has('sessions') || !tables.has('messages')) return;
  const columns = (table) => new Set(db.prepare('SELECT name FROM pragma_table_info(?)').all(table).map(({ name }) => name));
  const sessions = columns('sessions'), messages = columns('messages');
  const hermes = source === 'hermes';
  // Do not surface gateway, scheduled, background or delegated chats in local CLI search.
  const sessionFilters = [hermes ? "source IN ('cli','tui')" : "session_type = 'user'"];
  if (sessions.has('hidden')) sessionFilters.push('hidden = 0');
  if (sessions.has('schedule_id')) sessionFilters.push('schedule_id IS NULL');
  if (sessionId) sessionFilters.push('id = ?');
  const fields = hermes
    ? (sessions.has('cwd') ? 'cwd' : 'NULL AS cwd') + ', ' + (sessions.has('title') ? 'title' : 'NULL AS title') +
      ', 1000 * coalesce(' + (sessions.has('last_activity_at') ? 'last_activity_at, ' : '') +
      (sessions.has('ended_at') ? 'ended_at, ' : '') + 'started_at, 0) AS updated'
    : "working_dir AS cwd, name AS title, unixepoch(updated_at) * 1000 AS updated";
  const select = db.prepare('SELECT id, ' + fields + ' FROM sessions WHERE ' + sessionFilters.join(' AND ') +
    ' ORDER BY updated DESC LIMIT ' + maxFiles);
  const filters = ['session_id = ?', 'role IN (' + validMessageRoles + ')'];
  if (hermes) {
    if (messages.has('active')) filters.push('active = 1');
    if (messages.has('_compressed_summary')) filters.push('_compressed_summary = 0');
  } else {
    if (messages.has('metadata_json')) filters.push("CASE WHEN json_valid(metadata_json) THEN coalesce(json_extract(metadata_json,'$.userVisible'),1) ELSE 1 END");
    // Goose also labels tool responses as user messages.
    filters.push("CASE WHEN json_valid(content_json) THEN EXISTS (SELECT 1 FROM json_each(content_json)" +
      " WHERE type = 'object' AND json_extract(value,'$.type') IN ('text','toolRequest')) END");
  }
  const content = hermes ? 'content' : 'content_json';
  filters.push('coalesce(length(CAST(' + content + ' AS BLOB)), 0) <= ' + maxLineBytes);
  const where = ' FROM messages WHERE ' + filters.join(' AND ');
  const keysFor = db.prepare('SELECT id, role' + where + ' ORDER BY id DESC LIMIT ?');
  const turns = db.prepare('SELECT count(*) AS n' + where + " AND role = 'user'");
  const extra = ['tool_calls', 'reasoning_content'].filter((key) => hermes && messages.has(key))
    .map((key) => ', CASE WHEN length(CAST(' + key + ' AS BLOB)) <= ' + maxLineBytes + ' THEN ' + key + ' END AS ' + key).join('');
  const value = db.prepare('SELECT ' + content + ' AS body' + extra + ' FROM messages WHERE session_id = ? AND id = ?');
  for (const meta of select.iterate(...(sessionId ? [sessionId] : []))) {
    signal?.throwIfAborted();
    if (typeof meta.id !== 'string' || !sessionIdPattern.test(meta.id)) continue;
    const keys = keysFor.all(meta.id, maxDatabaseMessages + 1);
    if (!keys.length) continue;
    const truncated = keys.length > maxDatabaseMessages;
    if (truncated) keys.pop();
    function load({ id, role }) {
      const row = value.get(meta.id, id);
      if (!hermes) return { role, content: asList(decodeLine(row.body)) };
      return { role, content: row.body, tool_calls: decodeLine(row.tool_calls), reasoning: row.reasoning_content };
    }
    const sample = [...new Set([keys.findLast((key) => key.role === 'user'), keys[0]].filter(Boolean))].map(load);
    const session = describeRecords({ source }, { ...meta, timestamp: meta.updated, turns: turns.get(meta.id).n }, sample);
    if (session) yield { session, cwd: meta.cwd, truncated,
      *read() { for (const key of keys.reverse()) yield load(key); } };
  }
}

async function* databaseSessions(context, root, filename) {
  const { source, signal, sessionId } = context;
  if (!await trustedDirectory(root)) return;
  const sqlite = await import('node:sqlite').catch(() => null);
  if (!sqlite) return;
  const path = join(root, filename);
  const opened = await openTranscript({ root, path });
  if (!opened) return;
  let wal, snapshot, db;
  const parent = await realpath(tmpdir());
  try {
    const walPath = path + '-wal';
    const hasWal = Boolean(await lstat(walPath).catch(() => null));
    if (hasWal) {
      wal = await openTranscript({ root, path: walPath });
      if (!wal) return;
    }
    if (opened.size + (wal?.size ?? 0) > maxDatabaseBytes) return;
    signal?.throwIfAborted();
    snapshot = await mkdtemp(join(parent, 'xtools-' + source + '-'));
    const copy = join(snapshot, filename);
    const before = await opened.handle.stat({ bigint: true });
    // SQLite only opens the private snapshot, so it cannot lock or create sidecar files in the source.
    if (!await copySnapshot(opened, copy, signal) || (wal && !await copySnapshot(wal, copy + '-wal', signal))) return;
    const after = await opened.handle.stat({ bigint: true });
    if (before.size !== after.size || before.mtimeNs !== after.mtimeNs ||
        (!hasWal && await lstat(walPath).catch(() => null))) return;
    db = new sqlite.DatabaseSync(copy);
    db.exec('PRAGMA query_only = ON; PRAGMA trusted_schema = OFF;');
    const tables = new Set(db.prepare("SELECT name FROM sqlite_schema WHERE type = 'table'").all().map(({ name }) => name));
    if (source === 'mcode') {
      yield* minimaxSessions(db, tables, context);
      return;
    }
    const zcode = source === 'zcode';
    if (source !== 'opencode' && !zcode) {
      yield* terminalDatabaseSessions(db, tables, context);
      return;
    }
    for (const table of (zcode ? ['session'] : ['session_v2', 'session']).filter((name) => tables.has(name))) {
      const columns = new Set(db.prepare('SELECT name FROM pragma_table_info(?)').all(table).map(({ name }) => name));
      if (!['id', 'directory', 'title', 'time_updated'].every((name) => columns.has(name))) continue;
      const filters = sessionId ? ['id = ?'] : [];
      if (zcode) filters.push("time_deleted IS NULL AND ((parent_id IS NULL AND task_type = 'interactive')" +
        " OR task_type IN ('fork', 'workflow_parent'))");
      const sql = 'SELECT id, directory, title, time_updated FROM ' + table +
        (filters.length ? ' WHERE ' + filters.join(' AND ') : '') + ' ORDER BY time_updated DESC LIMIT ' + maxFiles;
      for (const meta of db.prepare(sql).iterate(...(sessionId ? [sessionId] : []))) {
        signal?.throwIfAborted();
        if (!sessionIdPattern.test(meta.id ?? '')) continue;
        const messages = opencodeProjection(db, tables, meta.id, zcode);
        if (!messages?.keys.length) continue;
        const keys = messages.keys.slice(0, maxDatabaseMessages);
        const sample = [...new Set([keys.findLast((key) => key.role === 'user'), keys[0]].filter(Boolean))]
          .map(messages.load);
        const session = describeRecords({ source }, { id: meta.id, cwd: meta.directory, title: meta.title,
          timestamp: meta.time_updated, turns: messages.userCount }, sample);
        if (session) yield { session, cwd: meta.directory, truncated: keys.length !== messages.keys.length,
          *read() { for (const key of [...keys].reverse()) yield messages.load(key); } };
      }
    }
  } catch { signal?.throwIfAborted(); /* Invalid, unsupported, or changing database. */ }
  finally {
    db?.close();
    await wal?.handle.close();
    await opened.handle.close();
    if (snapshot && await realpath(snapshot).catch(() => null) === snapshot && dirname(snapshot) === parent) {
      await rm(snapshot, { recursive: true, force: true });
    }
  }
}

export function createCliImport({ home = homedir(), codexHome = home === homedir() ? process.env.CODEX_HOME : undefined,
  xdgDataHome = home === homedir() ? process.env.XDG_DATA_HOME : undefined,
  appData = home === homedir() ? process.env.APPDATA : undefined,
  hermesHome = home === homedir() ? process.env.HERMES_HOME : undefined } = {}) {
  async function* entries(source, signal, sessionId, orphans) {
    if (/^[\\/]{2}/.test(home)) return;
    const root = await realpath(home).catch(() => null);
    if (!root || /^[\\/]{2}/.test(root)) return;
    const adapter = adapters[source];
    const context = { home: root, source, codexHome, xdgDataHome, appData, hermesHome, signal, sessionId, orphans,
      env: home === homedir() ? process.env : {} };
    if (adapter.database) {
      for (const directory of databaseDirectories(context)) {
        yield* databaseSessions(context, directory, adapter.database);
        if (source === 'opencode') yield* opencodeFiles(context, directory);
      }
    } else yield* fileSessions(context, adapter);
  }

  return {
    async orphans(input, signal) {
      const { visibleIds, orphanWorkspace, sessionId } = input ?? {};
      if (!Array.isArray(visibleIds) || visibleIds.some(id => typeof id !== 'string' || !id)) throw invalid();
      const scope = { visible: new Set(visibleIds), workspace: orphanWorkspace };
      if (sessionId === undefined && orphanWorkspace === undefined) return this.list({ ...input, source: 'kimi' }, signal, scope);
      if (typeof orphanWorkspace !== 'string' || !orphanWorkspace || !sessionId) throw invalid();
      return this.prepare({ ...input, source: 'kimi' }, signal, scope);
    },
    async list({ source = 'all', query, cwd, limit } = {}, signal, orphans) {
      if (typeof source !== 'string' || (source !== 'all' && !Object.hasOwn(cliSources, source))) throw invalid();
      const needle = filterText(query, 240).toLowerCase();
      const directory = filterText(cwd, 2048).replaceAll('\\', '/').toLowerCase();
      const count = intOption(limit, 24, 1, 80);
      const sessions = [];
      for (const type of source === 'all' ? Object.keys(cliSources) : [source]) {
        const seen = new Set();
        let matched = 0;
        for await (const { session: entry } of entries(type, signal, undefined, orphans)) {
          const key = orphans ? JSON.stringify([entry.orphanWorkspace, entry.sessionId]) : entry.sessionId;
          if (seen.has(key)) continue;
          seen.add(key);
          if ((directory && !entry.cwd.replaceAll('\\', '/').toLowerCase().includes(directory)) ||
              (needle && ![entry.fullTitle ?? entry.title, entry.summary, entry.cwd, entry.sessionId]
                .some((value) => value.toLowerCase().includes(needle)))) continue;
          sessions.push(entry);
          if (++matched >= count) break;
        }
      }
      return { sessions: sessions.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, count) };
    },
    async prepare(input, signal, orphans) {
      const { source, sessionId, includeToolsSummary = true, includeFilePaths = true, includeThinking = false, mode = 'auto', language = 'zh' } = input ?? {};
      if (typeof source !== 'string' || !Object.hasOwn(cliSources, source) || typeof sessionId !== 'string' || !sessionIdPattern.test(sessionId) ||
          typeof includeToolsSummary !== 'boolean' || typeof includeFilePaths !== 'boolean' || typeof includeThinking !== 'boolean' ||
          !modes.includes(mode) || !['zh', 'en'].includes(language)) throw invalid();
      const maxRecentTurns = intOption(input?.maxRecentTurns, 12, 1, 60);
      for await (const entry of entries(source, signal, sessionId, orphans)) {
        return await handoff(entry, adapters[source], { includeToolsSummary, includeFilePaths, includeThinking, maxRecentTurns, mode, language, signal });
      }
      throw new CliImportError('cli-session-not-found', 404);
    },
  };
}
