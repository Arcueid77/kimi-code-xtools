import { redactSecrets } from '../src/secret-redaction.mjs';
import { cliSources } from '../src/cli-sources.mjs';
import { asList, textParts, decodeLine, maxLineBytes } from './cli-adapters.mjs';

const maxDraftChars = 10_000;
const maxHandoffChars = 80_000;

export function clean(value, max = 8_000, tally, onLimit) {
  if (typeof value !== 'string') return '';
  const result = redactSecrets(value.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '')
    .replace(/<system-reminder\b[^>]*>[\s\S]*?(?:<\/system-reminder>|$)/gi, ''), tally).trim();
  if (result.length > max) onLimit?.();
  return result.length > max ? result.slice(0, max - 1).trimEnd() + '…' : result;
}

export function short(value, max, tally) {
  return clean(value, max, tally).replace(/\s+/g, ' ');
}

export function messages(row, adapter, thinking = false, tally) {
  if (!row || row.isSidechain || row.isMeta) return;
  const { role, content, reasoning, fallback = false } = adapter.message(row) ?? {};
  if (!['user', 'assistant', 'reasoning'].includes(role)) return undefined;
  const raw = role === 'reasoning' ? '' : typeof content === 'string' ? content : textParts(asList(content)
    .filter((item) => ['text', 'input_text', 'output_text'].includes(item?.type)));
  if (role === 'user' && /^\s*<(?:local-command-|command-name|environment_context|user_instructions|user-notice|subagent_notification)/i.test(raw)) return undefined;
  let shortened = false;
  const limited = () => { shortened = true; };
  const text = clean(raw, 8_000, tally, limited);
  const thought = thinking ? clean(reasoning, 2_000, tally, limited) : '';
  return text || thought ? { role, text, reasoning: thought, fallback, shortened } : undefined;
}

function inputObject(value) {
  if (value && typeof value === 'object' && !Array.isArray(value)) return value;
  if (typeof value !== 'string' || value.length > maxLineBytes) return {};
  const decoded = decodeLine(value);
  return decoded && typeof decoded === 'object' && !Array.isArray(decoded) ? decoded : {};
}

function addPath(activity, paths, value, tally) {
  const name = clean(value, 400, tally, () => activity.limited = true).replace(/\s+/g, ' ');
  if (!name) return;
  if (paths.size < 60) paths.add(name);
  else if (!paths.has(name)) activity.limited = true;
}

function collectTools(row, adapter, activity, tally, options) {
  const calls = adapter.calls(row);
  for (const call of calls) {
    const name = short(call.name, 72, tally);
    if (!name) continue;
    if (options.includeToolsSummary) {
      if (activity.tools.size < 40 || activity.tools.has(name)) activity.tools.set(name, (activity.tools.get(name) ?? 0) + 1);
      else activity.limited = true;
    }
    if (!options.includeFilePaths) continue;
    const input = inputObject(call.arguments ?? call.input);
    const candidates = [input.file_path, input.filePath, input.notebook_path, input.path, input.file, input.TargetFile];
    const write = /(?:^|[_-])(?:write|edit|replace|delete|move|rename|patch)(?:$|[_-])|apply_patch|notebookedit|multiedit/i.test(name);
    const read = /(?:^|[_-])(?:read|view)(?:$|[_-])/i.test(name);
    if (write || read) {
      const paths = write ? activity.modified : activity.read;
      for (const path of candidates) addPath(activity, paths, path, tally);
    }
    if (name === 'exec_command' && typeof input.cmd === 'string') {
      const command = input.cmd.match(/^\s*(?:get-content|cat|type|head|tail)\s+(?:(?:-literalpath|-path|-n\s+\d+)\s+)?(?:"([^"\n]+)"|'([^'\n]+)'|([^\s|;&]+))\s*$/i);
      if (command) addPath(activity, activity.read, command[1] ?? command[2] ?? command[3], tally);
    }
    if (name === 'apply_patch') {
      const patch = typeof call.input === 'string' ? call.input : input.patch;
      if (typeof patch === 'string') for (const match of patch.matchAll(/^\*\*\* (?:(?:Add|Update|Delete) File|Move to): (.+)$/gm)) {
        addPath(activity, activity.modified, match[1], tally);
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

export class CliImportError extends Error {
  constructor(code, status) {
    super(code);
    this.status = status;
  }
}

function newTurn() {
  return { parts: [], tools: new Map(), read: new Set(), modified: new Set(), redactions: new Map(), omissions: new Set() };
}

function summaryOf(turns, heading, copy, omissions) {
  const lines = [...heading];
  const totals = newTurn();
  for (const turn of turns) {
    for (const key of ['read', 'modified']) {
      for (const path of turn[key]) {
        if (totals[key].size < 60) totals[key].add(path);
        else if (!totals[key].has(path)) omissions.add('tools');
      }
    }
    for (const [name, count] of turn.tools) {
      if (totals.tools.size < 40 || totals.tools.has(name)) totals.tools.set(name, (totals.tools.get(name) ?? 0) + count);
      else omissions.add('tools');
    }
  }
  if (totals.read.size || totals.modified.size) {
    lines.push('', '## ' + copy.files, ...[...totals.read].map(path => '- ' + copy.read + ' ' + path),
      ...[...totals.modified].map(path => '- ' + copy.modified + ' ' + path));
  }
  if (totals.tools.size) lines.push('', '## ' + copy.tools, ...[...totals.tools].map(([name, count]) => '- ' + name + ' × ' + count));
  lines.push('', '## ' + copy.recent);
  return lines.join('\n');
}

export async function handoff(entry, adapter, options) {
  const { includeToolsSummary, includeFilePaths, includeThinking, maxRecentTurns, mode, language, signal } = options;
  const { session } = entry;
  const copy = labels[language];
  const omissions = new Set();
  if (entry.truncated) omissions.add('source');
  const turns = [];
  let previous, turn, userTurns = 0;
  for await (const row of entry.read()) {
    signal?.throwIfAborted();
    if (!row) { omissions.add('source'); continue; }
    if (row.isMeta || row.isSidechain) continue;
    const tally = new Map();
    const message = messages(row, adapter, includeThinking, tally);
    if (message && previous?.role === message.role && previous.text === message.text && previous.fallback !== message.fallback) continue;
    if (message?.role === 'user') userTurns++;
    if (message && (!turn || message.role === 'user')) {
      turn = newTurn();
      turns.push(turn);
      if (turns.length > maxRecentTurns) { turns.shift(); omissions.add('turns'); }
    }
    if (!turn) continue;
    if (includeToolsSummary || includeFilePaths) collectTools(row, adapter, turn, tally, options);
    for (const [kind, count] of tally) turn.redactions.set(kind, (turn.redactions.get(kind) ?? 0) + count);
    if (!message) continue;
    previous = message;
    if (message.shortened) turn.omissions.add('message');
    if (message.text) turn.parts.push('### ' + copy[message.role] + '\n\n' + message.text);
    if (message.reasoning) turn.parts.push('### ' + copy.thinking + '\n\n' + message.reasoning);
    if (turn.parts.length > 14) {
      turn.parts.splice(1, turn.parts.length - 14);
      turn.omissions.add('parts');
    }
  }
  if (!turns.length) throw new CliImportError('empty-cli-session', 422);
  const redactions = new Map();
  const directory = clean(entry.cwd, 2048, redactions);
  const heading = ['# ' + copy.title, '- ' + copy.source + ' ' + cliSources[session.source],
    ...(directory ? ['- ' + copy.dir + ' ' + directory] : []), '- ' + copy.id + ' ' + session.sessionId];
  // Evict whole turns together with their paths, tools and redaction counts.
  let summary;
  let blocks = turns.map(t => t.parts.join('\n\n'));
  let chars = blocks.reduce((total, block) => total + block.length + 2, -2);
  while (turns.length) {
    summary = summaryOf(turns, heading, copy, omissions);
    const budget = maxHandoffChars - summary.length - copy.skipped.length - 8;
    if (chars <= budget) break;
    omissions.add('size');
    if (turns.length > 1) {
      turns.shift();
      chars -= blocks.shift().length + 2;
      continue;
    }
    const [question, ...rest] = turns[0].parts;
    blocks = [question, '…', rest.join('\n\n').slice(-(budget - question.length - 6))];
    break;
  }
  for (const item of turns) {
    for (const key of item.omissions) omissions.add(key);
    if (item.limited) omissions.add('tools');
    for (const [kind, count] of item.redactions) redactions.set(kind, (redactions.get(kind) ?? 0) + count);
  }
  const truncated = omissions.size > 0;
  const text = summary + (truncated ? '\n' + copy.skipped : '') + '\n\n' + blocks.join('\n\n');
  const recommendedMode = text.length > maxDraftChars ? 'attachment' : 'draft';
  return { ...session, text, chars: text.length, bytes: Buffer.byteLength(text), includedTurns: turns.length,
    ...(session.orphanWorkspace ? { turns: userTurns, estimated: false } : {}),
    truncated, omissions: [...omissions], recommendedMode, mode: mode === 'auto' ? recommendedMode : mode,
    redactedCount: [...redactions.values()].reduce((total, count) => total + count, 0), redactedKinds: [...redactions.keys()].sort() };
}
