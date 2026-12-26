import { basename, dirname, join } from 'node:path';
import { claudeMessages, functionCalls, transcriptFormats } from './cli-import-formats.mjs';

export const maxLineBytes = 2 * 1024 * 1024;

export const sessionIdPattern = /^[a-z0-9_-]{1,128}$/i;

export function decodeLine(line) {
  try { return JSON.parse(line.replace(/^\uFEFF/, '')); } catch { return undefined; }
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

export const asList = (value) => Array.isArray(value) ? value : [];
export const textParts = (value) => asList(value).map((item) => typeof item?.text === 'string' ? item.text : '').filter(Boolean).join('\n');

function opencodeMessage(row) {
  if (!['user', 'assistant'].includes(row.role)) return;
  const parts = asList(row.content);
  return { role: row.role, content: typeof row.text === 'string' ? row.text : parts,
    reasoning: textParts(parts.filter((part) => part?.type === 'reasoning')) };
}

const noCalls = () => [];
const rolloutFile = (name) => /^rollout-.+\.jsonl$/i.test(name);
const partMessages = {
  message: opencodeMessage,
  calls: (row) => row.role === 'assistant' ? asList(row.content).filter((part) => part?.type === 'tool')
    .map((part) => ({ name: part.tool ?? part.name, input: part.state?.input ?? part.input })) : [],
};
export function createAdapters({ coworkDirectories, harnessDocument, clineDirectories, clineDocument, geminiDocument, kimiDirectories }) {
  return {
    ...transcriptFormats,
    cowork: { ...transcriptFormats.cowork, context: coworkDirectories },
    dsh: { ...transcriptFormats.dsh, document: harnessDocument },
    cline: {
      locations: ({ home }) => [{ base: join(home, '.cline', 'data'), folder: 'tasks', depth: 1,
        matches: (name, depth) => depth === 1 && name === 'ui_messages.json' }],
      context: clineDirectories,
      document: clineDocument,
      message: (row) => ({ role: ['task', 'user_feedback'].includes(row.say) ? 'user' : 'assistant', content: row.text }),
      calls: noCalls,
    },
    claude: {
      ...claudeMessages,
      locations: ({ home }) => [{ base: join(home, '.claude'), folder: 'projects', depth: 1,
        matches: (name, depth) => depth === 1 && /^(?!agent-).+\.jsonl$/i.test(name) }],
      metadata({ rows }) {
        const row = rows.find((value) => typeof value.cwd === 'string' && value.cwd && sessionIdPattern.test(value.sessionId ?? '') && !value.isSidechain);
        return row && { id: row.sessionId, cwd: row.cwd, timestamp: row.timestamp,
          title: rows.findLast((value) => value.type === 'custom-title')?.customTitle || row.title };
      },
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
        matches: (name, depth, directory) => depth === 2 && basename(directory) === 'chats' && /^session-.+\.jsonl?$/i.test(name) }],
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
      locations: ({ home, env }) => [{ base: env.KIMI_CODE_HOME || join(home, '.kimi-code'), folder: 'sessions', depth: 2, fixedFile: 'agents/main/wire.jsonl' },
        { base: join(home, '.kimi'), folder: 'sessions', depth: 2,
        matches: (name, depth, directory) => depth === 2 && name === 'context.jsonl' && sessionIdPattern.test(basename(directory)) }],
      context: kimiDirectories,
      metadata: ({ file, context }) => ({ id: basename(dirname(file.path)), cwd: context.get(basename(dirname(dirname(file.path)))) }),
      message: (row) => ({ role: row.role, content: row.content,
        reasoning: asList(row.content).filter((item) => item?.type === 'think').map((item) => item.think).join('\n') }),
      calls: (row) => row.role === 'assistant' && Array.isArray(row.toolCalls) ? row.toolCalls.filter(Boolean) : functionCalls(row),
    },
    opencode: { database: 'opencode.db', ...partMessages },
    zcode: { database: 'db.sqlite', ...partMessages },
    mcode: { database: 'runtime-state.sqlite', message: (row) => row, calls: noCalls },
    hermes: {
      database: 'state.db',
      message: (row) => row,
      calls: functionCalls,
    },
    goose: {
      database: 'sessions.db',
      message: (row) => row,
      calls: (row) => row.role === 'assistant' ? asList(row.content).flatMap((part) =>
        part?.type === 'toolRequest' && part.toolCall?.status === 'success' && part.toolCall.value ? [part.toolCall.value] : []) : [],
    },
  };
}
