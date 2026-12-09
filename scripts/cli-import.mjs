import { constants } from 'node:fs';
import { createHash } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { lstat, mkdtemp, open, readdir, realpath, rm } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, sep } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { redactSecrets } from '../src/secret-redaction.mjs';

export const cliImportFeature = 'chat.cli-import';
const names = { claude: 'Claude Code', codex: 'Codex CLI', gemini: 'Gemini CLI', opencode: 'OpenCode', kimi: 'Kimi CLI' };
const modes = ['auto', 'draft', 'attachment'];
const sampleBytes = 128 * 1024;
const maxLineBytes = 2 * 1024 * 1024;
const maxScanBytes = 64 * 1024 * 1024;
const maxDraftChars = 10_000;
const maxHandoffChars = 80_000;
const maxFiles = 2_000;
const sessionIdPattern = /^[a-z0-9_-]{1,128}$/i;

export class CliImportError extends Error {
  constructor(code, status) {
    super(code);
    this.status = status;
  }
}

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

async function filesWithin(root, source, maxDepth, matches, signal) {
  const files = [];
  let visits = 0;
  async function walk(path, depth) {
    signal?.throwIfAborted();
    if (visits++ >= maxFiles * 2 || files.length >= maxFiles || !await trustedDirectory(path, root)) return;
    const entries = await readdir(path, { withFileTypes: true }).catch(() => []);
    for (const entry of entries.sort((a, b) => b.name.localeCompare(a.name))) {
      signal?.throwIfAborted();
      if (files.length >= maxFiles) break;
      if (entry.isSymbolicLink() || entry.name.startsWith('.')) continue;
      const child = join(path, entry.name);
      if (entry.isDirectory() && depth < maxDepth) await walk(child, depth + 1);
      if (!entry.isFile() || !matches(entry.name, depth, path)) continue;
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

function decodeLine(line) {
  try { return JSON.parse(line.replace(/^\uFEFF/, '')); } catch { return undefined; }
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
  let parts = [];
  let bytes = 0;
  let skipped = start > 0;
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
        if (!skipped && bytes) yield decodeLine(Buffer.concat(parts, bytes).toString('utf8'));
        parts = []; bytes = 0; skipped = false;
      }
      from = end + 1;
    }
  }
  if (!skipped && bytes) yield decodeLine(Buffer.concat(parts, bytes).toString('utf8'));
}

function clean(value, max = 8_000, tally) {
  if (typeof value !== 'string') return '';
  const result = redactSecrets(value.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '')
    .replace(/<system-reminder\b[^>]*>[\s\S]*?(?:<\/system-reminder>|$)/gi, ''), tally).trim();
  return result.length > max ? result.slice(0, max - 1).trimEnd() + '…' : result;
}

function short(value, max, tally) {
  return clean(value, max, tally).replace(/\s+/g, ' ');
}

function codexMessage(row) {
  const payload = row.payload ?? {};
  if (row.type === 'response_item' && payload.type === 'message') return payload;
  if (row.type === 'event_msg' && ['user_message', 'agent_message'].includes(payload.type)) {
    return { role: payload.type === 'user_message' ? 'user' : 'assistant', content: payload.message, fallback: true };
  }
  if (row.type === 'response_item' && payload.type === 'reasoning') {
    return { role: 'reasoning', reasoning: textParts(payload.summary) };
  }
}

const asList = (value) => Array.isArray(value) ? value : [];
const textParts = (value) => asList(value).map((item) => typeof item?.text === 'string' ? item.text : '').filter(Boolean).join('\n');

function messages(row, adapter, thinking = false, tally) {
  if (!row || row.isSidechain || row.isMeta) return;
  const { role, content, reasoning, fallback = false } = adapter.message(row) ?? {};
  if (!['user', 'assistant', 'reasoning'].includes(role)) return undefined;
  const raw = typeof content === 'string' ? content : textParts(asList(content)
    .filter((item) => ['text', 'input_text', 'output_text'].includes(item?.type)));
  if (role === 'user' && /^\s*<(?:local-command-|command-name|environment_context|user_instructions|user-notice|subagent_notification)/i.test(raw)) return undefined;
  const text = clean(raw, 8_000, tally);
  const thought = thinking ? clean(reasoning, 2_000, tally) : '';
  return text || thought ? { role, text, reasoning: thought, fallback } : undefined;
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

async function describeTranscript(file, opened, signal, context) {
  const adapter = adapters[file.source];
  if (adapter.document) return adapter.document(file, opened, signal);
  const { handle, size } = opened;
  const headLength = Math.min(size, sampleBytes);
  const mergedSample = size <= sampleBytes * 2;
  const head = await sample(handle, 0, mergedSample ? size : headLength, mergedSample);
  const tail = mergedSample ? [] : await sample(handle, size - sampleBytes, sampleBytes, true);
  const rows = [...head, ...tail];
  const meta = adapter.metadata({ head, rows, file, context });
  const session = describeRecords(file, meta, rows, { estimated: !mergedSample, scale: mergedSample ? 1 : size / (headLength + sampleBytes) });
  const start = Math.max(0, size - maxScanBytes);
  return session && { session, cwd: meta.cwd, truncated: start > 0, read: () => streamRows(handle, start, size, signal) };
}

function inputObject(value) {
  if (value && typeof value === 'object' && !Array.isArray(value)) return value;
  if (typeof value !== 'string' || value.length > maxLineBytes) return {};
  const decoded = decodeLine(value);
  return decoded && typeof decoded === 'object' && !Array.isArray(decoded) ? decoded : {};
}

function collectTools(row, adapter, activity, tally) {
  const calls = adapter.calls(row);
  for (const call of calls) {
    const name = short(call.name, 72, tally);
    if (!name) continue;
    if (activity.tools.size < 40 || activity.tools.has(name)) activity.tools.set(name, (activity.tools.get(name) ?? 0) + 1);
    const input = inputObject(call.arguments ?? call.input);
    const candidates = [input.file_path, input.notebook_path, input.path, input.file];
    const write = /(?:^|[_-])(?:write|edit|replace|delete|move|rename|patch)(?:$|[_-])|apply_patch|notebookedit|multiedit/i.test(name);
    const read = /(?:^|[_-])(?:read|view)(?:$|[_-])/i.test(name);
    if (write || read) {
      const paths = write ? activity.modified : activity.read;
      for (const path of candidates.map((item) => short(item, 400, tally)).filter(Boolean)) if (paths.size < 60) paths.add(path);
    }
    if (name === 'exec_command' && typeof input.cmd === 'string') {
      const command = input.cmd.match(/^\s*(?:get-content|cat|type|head|tail)\s+(?:(?:-literalpath|-path|-n\s+\d+)\s+)?(?:"([^"\n]+)"|'([^'\n]+)'|([^\s|;&]+))\s*$/i);
      if (command && activity.read.size < 60) activity.read.add(short(command[1] ?? command[2] ?? command[3], 400, tally));
    }
    if (name === 'apply_patch') {
      const patch = typeof call.input === 'string' ? call.input : input.patch;
      if (typeof patch === 'string') for (const match of patch.matchAll(/^\*\*\* (?:(?:Add|Update|Delete) File|Move to): (.+)$/gm)) {
        if (activity.modified.size < 60) activity.modified.add(short(match[1], 400, tally));
      }
    }
  }
}

const labels = {
  zh: { title: '会话交接', source: '来源', dir: '原目录', id: '源会话', recent: '最近对话', user: '用户', assistant: '助手',
    thinking: '已记录的推理', files: '文件路径摘要', read: '读取', modified: '修改', tools: '工具动作摘要', skipped: '已按轮次与长度范围截取。' },
  en: { title: 'Session handoff', source: 'Source', dir: 'Original directory', id: 'Source session', recent: 'Recent conversation',
    user: 'User', assistant: 'Assistant', thinking: 'Recorded reasoning', files: 'File paths', read: 'Read', modified: 'Modified', tools: 'Tool actions',
    skipped: 'Excerpt limited by turn count or size.' },
};

async function handoff(entry, { includeToolsSummary, includeThinking, maxRecentTurns, mode, language, signal }) {
  const { session } = entry;
  const adapter = adapters[session.source];
  const copy = labels[language];
  const activity = { tools: new Map(), read: new Set(), modified: new Set() };
  const redactions = new Map();
  const turns = [];
  let turn, previous, seen = 0;
  for await (const row of entry.read()) {
    signal?.throwIfAborted();
    if (!row || row.isMeta || row.isSidechain) continue;
    collectTools(row, adapter, activity, redactions);
    const message = messages(row, adapter, includeThinking, redactions);
    if (!message) continue;
    if (previous?.role === message.role && previous.text === message.text && previous.fallback !== message.fallback) continue;
    previous = message;
    if (!turn || message.role === 'user') {
      turn = [];
      turns.push(turn);
      seen++;
      if (turns.length > maxRecentTurns) turns.shift();
    }
    if (message.text) turn.push('### ' + copy[message.role] + '\n\n' + message.text);
    if (message.reasoning) turn.push('### ' + copy.thinking + '\n\n' + message.reasoning);
    if (turn.length > 14) turn.splice(1, 1);
  }
  if (!turns.length) throw new CliImportError('empty-cli-session', 422);
  const directory = clean(entry.cwd, 2048, redactions);
  const summary = ['# ' + copy.title, '- ' + copy.source + ' ' + names[session.source],
    ...(directory ? ['- ' + copy.dir + ' ' + directory] : []), '- ' + copy.id + ' ' + session.sessionId];
  if (activity.read.size || activity.modified.size) {
    summary.push('', '## ' + copy.files, ...[...activity.read].filter(Boolean).map((path) => '- ' + copy.read + ' ' + path),
      ...[...activity.modified].filter(Boolean).map((path) => '- ' + copy.modified + ' ' + path));
  }
  if (includeToolsSummary && activity.tools.size) {
    summary.push('', '## ' + copy.tools, ...[...activity.tools].map(([name, count]) => '- ' + name + ' × ' + count));
  }
  summary.push('', '## ' + copy.recent);
  let truncated = entry.truncated || seen > turns.length;
  const textBlocks = turns.map((items) => items.join('\n\n'));
  let budget = maxHandoffChars - summary.join('\n').length - 100;
  const selected = [];
  for (const block of textBlocks.reverse()) {
    if (block.length + 2 > budget) {
      truncated = true;
      if (!selected.length && budget > 0) selected.push(block.slice(-budget));
      break;
    }
    selected.push(block);
    budget -= block.length + 2;
  }
  if (truncated) summary.push('', copy.skipped);
  const text = summary.join('\n') + '\n\n' + selected.reverse().join('\n\n');
  const recommendedMode = text.length > maxDraftChars ? 'attachment' : 'draft';
  return { ...session, text, chars: text.length, bytes: Buffer.byteLength(text), includedTurns: selected.length,
    truncated, recommendedMode, mode: mode === 'auto' ? recommendedMode : mode,
    redactedCount: [...redactions.values()].reduce((total, count) => total + count, 0), redactedKinds: [...redactions.keys()].sort() };
}

async function* fileSessions(context, adapter) {
  const { source, signal, sessionId } = context;
  const files = [];
  for (const { base, folder, depth, matches } of adapter.locations(context)) {
    if (!isAbsolute(base) || /^[\\/]{2}/.test(base) || !await trustedDirectory(base)) continue;
    files.push(...await filesWithin(join(base, folder), source, depth, matches, signal));
  }
  const byName = (file) => sessionId && (basename(file.path).toLowerCase().includes(sessionId.toLowerCase()) ||
    basename(dirname(file.path)).toLowerCase() === sessionId.toLowerCase());
  files.sort((a, b) => Number(Boolean(byName(b))) - Number(Boolean(byName(a))) || b.updatedAt - a.updatedAt);
  const metadata = adapter.context && await adapter.context(context);
  for (const file of files) {
    signal?.throwIfAborted();
    const opened = await openTranscript(file);
    if (!opened) continue;
    try {
      const entry = await describeTranscript(file, opened, signal, metadata);
      if (entry && (!sessionId || entry.session.sessionId === sessionId)) yield entry;
    } finally { await opened.handle.close(); }
  }
}

async function kimiDirectories({ home, signal }) {
  const root = join(home, '.kimi');
  const opened = await openTranscript({ root, path: join(root, 'kimi.json') });
  if (!opened) return new Map();
  try {
    const data = await readDocument(opened, maxLineBytes, signal);
    const local = asList(data?.work_dirs).filter((entry) =>
      typeof entry?.path === 'string' && entry.path && (!entry.kaos || entry.kaos === 'local'));
    return new Map(local.map(({ path }) => [createHash('md5').update(path).digest('hex'), path]));
  } finally { await opened.handle.close(); }
}

async function geminiDocument(file, opened, signal) {
  const data = await readDocument(opened, maxScanBytes, signal);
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
    data.messages);
  return session && { session, cwd, truncated: false, read: () => data.messages };
}

function opencodeMessage(row) {
  if (!['user', 'assistant'].includes(row.role)) return;
  const parts = asList(row.content);
  return { role: row.role, content: typeof row.text === 'string' ? row.text : parts,
    reasoning: textParts(parts.filter((part) => part?.type === 'reasoning')) };
}

const noCalls = () => [];
const rolloutFile = (name) => /^rollout-.+\.jsonl$/i.test(name);
const adapters = {
  claude: {
    locations: ({ home }) => [{ base: join(home, '.claude'), folder: 'projects', depth: 1,
      matches: (name, depth) => depth === 1 && /^(?!agent-).+\.jsonl$/i.test(name) }],
    metadata({ rows }) {
      const row = rows.find((value) => typeof value.cwd === 'string' && value.cwd && sessionIdPattern.test(value.sessionId ?? '') && !value.isSidechain);
      return row && { id: row.sessionId, cwd: row.cwd, timestamp: row.timestamp,
        title: rows.findLast((value) => value.type === 'custom-title')?.customTitle || row.title };
    },
    message: (row) => ({ role: row.type, content: row.message?.content,
      reasoning: row.type === 'assistant' ? asList(row.message?.content).filter((item) => item?.type === 'thinking')
        .map((item) => item.thinking).join('\n') : undefined }),
    calls: (row) => row.type === 'assistant' ? asList(row.message?.content).filter((item) => item?.type === 'tool_use') : [],
  },
  codex: {
    locations: ({ home, codexHome }) => [['sessions', 5], ['archived_sessions', 2]].map(([folder, depth]) =>
      ({ base: codexHome || join(home, '.codex'), folder, depth, matches: rolloutFile })),
    metadata({ head, rows }) {
      const value = head.find((row) => row.type === 'session_meta')?.payload;
      return typeof value?.cwd === 'string' && value.cwd ? { ...value,
        title: rows.findLast((row) => row.type === 'custom-title')?.customTitle || value.title } : undefined;
    },
    message: codexMessage,
    calls: (row) => row.type === 'response_item' && ['function_call', 'custom_tool_call'].includes(row.payload?.type) ? [row.payload] : [],
  },
  gemini: {
    locations: ({ home }) => [{ base: join(home, '.gemini'), folder: 'tmp', depth: 2,
      matches: (name, depth, directory) => depth === 2 && basename(directory) === 'chats' && /^session-.+\.json$/i.test(name) }],
    document: geminiDocument,
    message: (row) => ({
      role: row.type === 'gemini' ? 'assistant' : row.type === 'user' ? 'user' : undefined,
      content: typeof row.content === 'string' ? row.content : textParts(row.content),
      reasoning: asList(row.thoughts).map((item) => item?.description || item?.subject || '').filter(Boolean).join('\n'),
    }),
    calls: (row) => row.type === 'gemini' ? asList(row.toolCalls).filter(Boolean)
      .map(({ name, args }) => ({ name, input: args })) : [],
  },
  kimi: {
    locations: ({ home }) => [{ base: join(home, '.kimi'), folder: 'sessions', depth: 2,
      matches: (name, depth, directory) => depth === 2 && name === 'context.jsonl' && sessionIdPattern.test(basename(directory)) }],
    context: kimiDirectories,
    metadata: ({ file, context }) => ({ id: basename(dirname(file.path)), cwd: context.get(basename(dirname(dirname(file.path)))) }),
    message: (row) => ({ role: row.role, content: row.content,
      reasoning: asList(row.content).filter((item) => item?.type === 'think').map((item) => item.think).join('\n') }),
    calls: (row) => row.role === 'assistant' ? asList(row.tool_calls).flatMap((call) => call?.function ? [call.function] : []) : [],
  },
  opencode: {
    sessions: opencodeSessions,
    message: opencodeMessage,
    calls: (row) => row.role === 'assistant' ? asList(row.content).filter((part) => part?.type === 'tool')
      .map((part) => ({ name: part.tool ?? part.name, input: part.state?.input ?? part.input })) : [],
  },
};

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

function opencodeProjection(db, tables, id) {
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
  if (tables.has('session_message')) {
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
    validMessageRoles + ') ORDER BY time_created DESC, id DESC LIMIT ?').all(id, maxDatabaseMessages + 1);
  const userCount = db.prepare("SELECT count(*) AS count FROM message WHERE session_id = ? AND " + role + " = 'user'").get(id).count;
  const parts = partReader(db.prepare('SELECT data FROM part WHERE message_id = ? AND session_id = ? AND length(CAST(data AS BLOB)) <= ?' +
    ' ORDER BY id LIMIT 80'));
  return { keys, userCount, load: (key) => ({ role: key.role, content: parts(key) }) };
}

async function* opencodeSessions({ home, xdgDataHome, signal, sessionId }) {
  const sqlite = await import('node:sqlite').catch(() => null);
  if (!sqlite) return;
  const data = xdgDataHome && isAbsolute(xdgDataHome) && !/^[\\/]{2}/.test(xdgDataHome) ? xdgDataHome : join(home, '.local', 'share');
  const root = join(data, 'opencode');
  if (!await trustedDirectory(root)) return;
  const path = join(root, 'opencode.db');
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
    snapshot = await mkdtemp(join(parent, 'xtools-opencode-'));
    const copy = join(snapshot, 'opencode.db');
    const before = await opened.handle.stat({ bigint: true });
    // SQLite only opens the private snapshot, so it cannot lock or create sidecar files in the source.
    if (!await copySnapshot(opened, copy, signal) || (wal && !await copySnapshot(wal, copy + '-wal', signal))) return;
    const after = await opened.handle.stat({ bigint: true });
    if (before.size !== after.size || before.mtimeNs !== after.mtimeNs ||
        (!hasWal && await lstat(walPath).catch(() => null))) return;
    db = new sqlite.DatabaseSync(copy);
    db.exec('PRAGMA query_only = ON; PRAGMA trusted_schema = OFF;');
    const tables = new Set(db.prepare("SELECT name FROM sqlite_schema WHERE type = 'table'").all().map(({ name }) => name));
    for (const table of ['session_v2', 'session'].filter((name) => tables.has(name))) {
      const columns = new Set(db.prepare('SELECT name FROM pragma_table_info(?)').all(table).map(({ name }) => name));
      if (!['id', 'directory', 'title', 'time_updated'].every((name) => columns.has(name))) continue;
      const sql = 'SELECT id, directory, title, time_updated FROM ' + table +
        (sessionId ? ' WHERE id = ?' : '') + ' ORDER BY time_updated DESC LIMIT ' + maxFiles;
      for (const meta of db.prepare(sql).iterate(...(sessionId ? [sessionId] : []))) {
        signal?.throwIfAborted();
        if (!sessionIdPattern.test(meta.id ?? '')) continue;
        const messages = opencodeProjection(db, tables, meta.id);
        if (!messages?.keys.length) continue;
        const keys = messages.keys.slice(0, maxDatabaseMessages);
        const sample = [...new Set([keys.findLast((key) => key.role === 'user'), keys[0]].filter(Boolean))]
          .map(messages.load);
        const session = describeRecords({ source: 'opencode' }, { id: meta.id, cwd: meta.directory, title: meta.title,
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

export function createCliImport({ home = homedir(), codexHome = process.env.CODEX_HOME, xdgDataHome = process.env.XDG_DATA_HOME } = {}) {
  async function* entries(source, signal, sessionId) {
    if (/^[\\/]{2}/.test(home)) return;
    const root = await realpath(home).catch(() => null);
    if (!root || /^[\\/]{2}/.test(root)) return;
    const adapter = adapters[source];
    const context = { home: root, source, codexHome, xdgDataHome, signal, sessionId };
    yield* adapter.sessions ? adapter.sessions(context) : fileSessions(context, adapter);
  }

  return {
    async list({ source = 'all', query, cwd, limit } = {}, signal) {
      if (source !== 'all' && !Object.hasOwn(adapters, source)) throw invalid();
      const needle = filterText(query, 240).toLowerCase();
      const directory = filterText(cwd, 2048).replaceAll('\\', '/').toLowerCase();
      const count = intOption(limit, 24, 1, 80);
      const sessions = [];
      for (const type of source === 'all' ? Object.keys(adapters) : [source]) {
        const seen = new Set();
        for await (const { session: entry } of entries(type, signal)) {
          if (seen.has(entry.sessionId) || (directory && !entry.cwd.replaceAll('\\', '/').toLowerCase().includes(directory)) ||
              (needle && ![entry.fullTitle ?? entry.title, entry.summary, entry.cwd].some((value) => value.toLowerCase().includes(needle)))) continue;
          seen.add(entry.sessionId);
          sessions.push(entry);
          if (seen.size >= count) break;
        }
      }
      return { sessions: sessions.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, count) };
    },
    async prepare(input, signal) {
      const { source, sessionId, includeToolsSummary = true, includeThinking = false, mode = 'auto', language = 'zh' } = input ?? {};
      if (!Object.hasOwn(adapters, source) || typeof sessionId !== 'string' || !sessionIdPattern.test(sessionId) ||
          typeof includeToolsSummary !== 'boolean' || typeof includeThinking !== 'boolean' ||
          !modes.includes(mode) || !Object.hasOwn(labels, language)) throw invalid();
      const maxRecentTurns = intOption(input?.maxRecentTurns, 12, 1, 60);
      for await (const entry of entries(source, signal, sessionId)) {
        return await handoff(entry, { includeToolsSummary, includeThinking, maxRecentTurns, mode, language, signal });
      }
      throw new CliImportError('cli-session-not-found', 404);
    },
  };
}
