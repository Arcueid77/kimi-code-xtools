import { constants } from 'node:fs';
import { lstat, open, readdir, realpath } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, isAbsolute, join, relative, sep } from 'node:path';

export const cliImportFeature = 'chat.cli-import';
const sources = ['claude', 'codex'];
const names = { claude: 'Claude Code', codex: 'Codex CLI' };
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

async function filesWithin(root, source, maxDepth, signal) {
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
      const valid = source === 'codex' ? /^rollout-.+\.jsonl$/i.test(entry.name) : depth === 1 && /^(?!agent-).+\.jsonl$/i.test(entry.name);
      if (!entry.isFile() || !valid) continue;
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

function clean(value, max = 8_000) {
  if (typeof value !== 'string') return '';
  const result = value.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '')
    .replace(/<system-reminder\b[^>]*>[\s\S]*?(?:<\/system-reminder>|$)/gi, '')
    .replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g, '[redacted private key]')
    .replace(/\b(?:Bearer\s+)[a-z0-9._~+/=-]{8,}/gi, 'Bearer [redacted]')
    .replace(/\b(?:sk-[a-z0-9_-]{12,}|gh[pousr]_[a-z0-9]{16,}|github_pat_[a-z0-9_]{16,}|xox[baprs]-[a-z0-9-]{12,})\b/gi, '[redacted token]')
    .replace(/(\b(?:[\w.-]*(?:api[_-]?key|access[_-]?token|refresh[_-]?token|secret|password)|authorization)\b\s*["']?\s*[:=]\s*)("[^"\r\n]*"|'[^'\r\n]*'|[^\s,;}]+)/gi, '$1[redacted]')
    .trim();
  return result.length > max ? result.slice(0, max - 1).trimEnd() + '…' : result;
}

function short(value, max) {
  return clean(value, max).replace(/\s+/g, ' ');
}

function messages(row, source, thinking = false) {
  if (!row || row.isSidechain || row.isMeta) return undefined;
  const payload = row.payload ?? {};
  let role, content, reasoning, fallback = false;
  if (source === 'claude') {
    role = row.type;
    content = row.message?.content;
  } else if (row.type === 'response_item' && payload.type === 'message') {
    role = payload.role;
    content = payload.content;
  } else if (row.type === 'event_msg' && ['user_message', 'agent_message'].includes(payload.type)) {
    role = payload.type === 'user_message' ? 'user' : 'assistant';
    content = payload.message;
    fallback = true;
  } else if (thinking && row.type === 'response_item' && payload.type === 'reasoning') {
    reasoning = Array.isArray(payload.summary) ? payload.summary.map((item) => item?.text).filter(Boolean).join('\n') : '';
    role = 'reasoning';
  }
  const blocks = Array.isArray(content) ? content : [];
  if (thinking && role === 'assistant' && source === 'claude') {
    reasoning = blocks.filter((item) => item?.type === 'thinking').map((item) => item.thinking).join('\n');
  }
  if (!['user', 'assistant', 'reasoning'].includes(role)) return undefined;
  const raw = typeof content === 'string' ? content : blocks
    .filter((item) => ['text', 'input_text', 'output_text'].includes(item?.type)).map((item) => item.text).join('\n');
  if (role === 'user' && /^\s*<(?:local-command-|command-name|environment_context|user_instructions|user-notice|subagent_notification)/i.test(raw)) return undefined;
  const text = clean(raw);
  reasoning = clean(reasoning, 2_000);
  return text || reasoning ? { role, text, reasoning, fallback } : undefined;
}

async function describeTranscript(file, opened) {
  const { handle, size } = opened;
  const headLength = Math.min(size, sampleBytes);
  const mergedSample = size <= sampleBytes * 2;
  const head = await sample(handle, 0, mergedSample ? size : headLength, mergedSample);
  const tail = mergedSample ? [] : await sample(handle, size - sampleBytes, sampleBytes, true);
  const rows = [...head, ...tail];
  const meta = file.source === 'codex' ? head.find((row) => row.type === 'session_meta')?.payload :
    rows.find((row) => typeof row.cwd === 'string' && sessionIdPattern.test(row.sessionId ?? '') && !row.isSidechain);
  const id = file.source === 'codex' ? meta?.id : meta?.sessionId;
  if (typeof id !== 'string' || !sessionIdPattern.test(id) || typeof meta?.cwd !== 'string' || !meta.cwd) return;
  const conversation = rows.map((row) => messages(row, file.source)).filter(Boolean);
  const canonicalUsers = conversation.filter((message) => message.role === 'user' && !message.fallback);
  const users = canonicalUsers.length ? canonicalUsers : conversation.filter((message) => message.role === 'user');
  const customTitle = [...rows].reverse().find((row) => row.type === 'custom-title')?.customTitle;
  const explicitTitle = customTitle || meta.title;
  const sampleLength = mergedSample ? size : headLength + sampleBytes;
  return {
    source: file.source, sessionId: id, cwd: meta.cwd.slice(0, 2048),
    title: short(explicitTitle || users[0]?.text, 160),
    fullTitle: explicitTitle ? short(explicitTitle, 2048) : undefined,
    summary: short(conversation.at(-1)?.text, 200),
    updatedAt: new Date(Math.max(file.updatedAt || 0, Date.parse(meta.timestamp) || 0)).toISOString(),
    turns: mergedSample ? users.length : Math.round(users.length * size / sampleLength),
    estimated: !mergedSample,
  };
}

function inputObject(value) {
  if (value && typeof value === 'object' && !Array.isArray(value)) return value;
  if (typeof value !== 'string' || value.length > maxLineBytes) return {};
  const decoded = decodeLine(value);
  return decoded && typeof decoded === 'object' && !Array.isArray(decoded) ? decoded : {};
}

function collectTools(row, source, activity) {
  const payload = row.payload ?? {};
  const calls = source === 'claude' && row.type === 'assistant' && Array.isArray(row.message?.content)
    ? row.message.content.filter((item) => item?.type === 'tool_use')
    : source === 'codex' && row.type === 'response_item' && ['function_call', 'custom_tool_call'].includes(payload.type)
      ? [payload] : [];
  for (const call of calls) {
    const name = short(call.name, 72);
    if (!name) continue;
    if (activity.tools.size < 40 || activity.tools.has(name)) activity.tools.set(name, (activity.tools.get(name) ?? 0) + 1);
    const input = inputObject(call.arguments ?? call.input);
    const candidates = [input.file_path, input.notebook_path, input.path, input.file];
    const write = /(?:^|[_-])(?:write|edit|replace|delete|move|rename|patch)(?:$|[_-])|apply_patch|notebookedit|multiedit/i.test(name);
    const read = /(?:^|[_-])(?:read|view)(?:$|[_-])/i.test(name);
    if (write || read) {
      const paths = write ? activity.modified : activity.read;
      for (const path of candidates.map((item) => short(item, 400)).filter(Boolean)) if (paths.size < 60) paths.add(path);
    }
    if (name === 'exec_command' && typeof input.cmd === 'string') {
      const command = input.cmd.match(/^\s*(?:get-content|cat|type|head|tail)\s+(?:(?:-literalpath|-path|-n\s+\d+)\s+)?(?:"([^"\n]+)"|'([^'\n]+)'|([^\s|;&]+))\s*$/i);
      if (command && activity.read.size < 60) activity.read.add(short(command[1] ?? command[2] ?? command[3], 400));
    }
    if (name === 'apply_patch') {
      const patch = typeof call.input === 'string' ? call.input : input.patch;
      if (typeof patch === 'string') for (const match of patch.matchAll(/^\*\*\* (?:(?:Add|Update|Delete) File|Move to): (.+)$/gm)) {
        if (activity.modified.size < 60) activity.modified.add(short(match[1], 400));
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

async function handoff(file, opened, session, { includeToolsSummary, includeThinking, maxRecentTurns, mode, language, signal }) {
  const copy = labels[language];
  const activity = { tools: new Map(), read: new Set(), modified: new Set() };
  const turns = [];
  const start = Math.max(0, opened.size - maxScanBytes);
  let turn, previous, seen = 0;
  for await (const row of streamRows(opened.handle, start, opened.size, signal)) {
    if (!row || row.isMeta || row.isSidechain) continue;
    collectTools(row, file.source, activity);
    const message = messages(row, file.source, includeThinking);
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
  const directory = clean(session.cwd, 2048);
  const summary = ['# ' + copy.title, '- ' + copy.source + ' ' + names[file.source], '- ' + copy.dir + ' ' + directory,
    '- ' + copy.id + ' ' + session.sessionId];
  if (activity.read.size || activity.modified.size) {
    summary.push('', '## ' + copy.files, ...[...activity.read].filter(Boolean).map((path) => '- ' + copy.read + ' ' + path),
      ...[...activity.modified].filter(Boolean).map((path) => '- ' + copy.modified + ' ' + path));
  }
  if (includeToolsSummary && activity.tools.size) {
    summary.push('', '## ' + copy.tools, ...[...activity.tools].map(([name, count]) => '- ' + name + ' × ' + count));
  }
  summary.push('', '## ' + copy.recent);
  let truncated = start > 0 || seen > turns.length;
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
    truncated, recommendedMode, mode: mode === 'auto' ? recommendedMode : mode };
}

export function createCliImport({ home = homedir(), codexHome = process.env.CODEX_HOME } = {}) {
  async function candidates(source, signal) {
    if (/^[\\/]{2}/.test(home)) return [];
    const root = await realpath(home).catch(() => null);
    if (!root) return [];
    const claudeHome = join(root, '.claude');
    const codex = codexHome || join(root, '.codex');
    const batches = [];
    if (source !== 'codex' && await trustedDirectory(claudeHome, root)) {
      batches.push(filesWithin(join(claudeHome, 'projects'), 'claude', 1, signal));
    }
    if (source !== 'claude' && isAbsolute(codex) && !/^[\\/]{2}/.test(codex) && await trustedDirectory(codex)) {
      batches.push(filesWithin(join(codex, 'sessions'), 'codex', 5, signal),
        filesWithin(join(codex, 'archived_sessions'), 'codex', 2, signal));
    }
    return (await Promise.all(batches)).flat().sort((a, b) => b.updatedAt - a.updatedAt);
  }

  return {
    async list({ source = 'all', query, cwd, limit } = {}, signal) {
      if (!['all', ...sources].includes(source)) throw invalid();
      const needle = filterText(query, 240).toLowerCase();
      const directory = filterText(cwd, 2048).replaceAll('\\', '/').toLowerCase();
      const count = intOption(limit, 24, 1, 80);
      const seen = new Set();
      const sessions = [];
      for (const file of await candidates(source, signal)) {
        signal?.throwIfAborted();
        const opened = await openTranscript(file);
        if (!opened) continue;
        try {
          const entry = await describeTranscript(file, opened);
          if (!entry) continue;
          const key = entry.source + ':' + entry.sessionId;
          if (seen.has(key) || (directory && !entry.cwd.replaceAll('\\', '/').toLowerCase().includes(directory)) ||
              (needle && ![entry.fullTitle ?? entry.title, entry.summary, entry.cwd].some((value) => value.toLowerCase().includes(needle)))) continue;
          seen.add(key);
          sessions.push(entry);
          if (sessions.length >= count) break;
        } finally { await opened.handle.close(); }
      }
      return { sessions };
    },
    async prepare(input, signal) {
      const { source, sessionId, includeToolsSummary = true, includeThinking = false, mode = 'auto', language = 'zh' } = input ?? {};
      if (!sources.includes(source) || typeof sessionId !== 'string' || !sessionIdPattern.test(sessionId) ||
          typeof includeToolsSummary !== 'boolean' || typeof includeThinking !== 'boolean' ||
          !modes.includes(mode) || !Object.hasOwn(labels, language)) throw invalid();
      const maxRecentTurns = intOption(input?.maxRecentTurns, 12, 1, 60);
      const byName = (file) => basename(file.path, '.jsonl').toLowerCase().endsWith(sessionId.toLowerCase());
      const files = (await candidates(source, signal)).sort((a, b) => Number(byName(b)) - Number(byName(a)));
      for (const file of files) {
        signal?.throwIfAborted();
        const opened = await openTranscript(file);
        if (!opened) continue;
        try {
          const session = await describeTranscript(file, opened);
          if (session?.sessionId !== sessionId) continue;
          return await handoff(file, opened, session, { includeToolsSummary, includeThinking, maxRecentTurns, mode, language, signal });
        } finally { await opened.handle.close(); }
      }
      throw new CliImportError('cli-session-not-found', 404);
    },
  };
}
