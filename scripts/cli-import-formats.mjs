import { basename, dirname, join, relative } from 'node:path';

const list = (value) => Array.isArray(value) ? value : [];
const text = (parts) => parts.map((item) => typeof item?.text === 'string' ? item.text : '').filter(Boolean).join('\n');
const folderId = (file) => basename(dirname(file.path));
const jsonl = (name, depth) => depth === 1 && /^(?!agent-).+\.jsonl$/i.test(name);

function copilotEvent(row) {
  // The CLI also logs transformed prompts, agent events and streaming deltas.
  if (row.agentId || row.data?.agentId || row.data?.parentToolCallId) return;
  return row.data;
}

function nestedMessage(row) {
  if (row.type !== 'message' || row.message?.visibility === 'llm_only') return;
  const { role, content } = row.message ?? {};
  if (role !== 'user' && role !== 'assistant') return;
  return { role, content, reasoning: role === 'assistant' ? list(content)
    .filter((part) => part?.type === 'thinking' && typeof part.thinking === 'string')
    .map((part) => part.thinking).join('\n') : undefined };
}

function nestedCalls(row) {
  if (row.type !== 'message' || row.message?.role !== 'assistant' || row.message.visibility === 'llm_only') return [];
  return list(row.message.content).filter((part) => part?.type === 'toolCall' || part?.type === 'tool_use');
}

export const functionCalls = (row) => row.role === 'assistant' && !row.injected
  ? list(row.tool_calls).flatMap((call) => call?.function ? [call.function] : []) : [];

const projectFiles = (base) => ({ base, folder: 'projects', depth: 1, matches: jsonl });

function question(content, tag) {
  if (typeof content !== 'string') return;
  const start = content.lastIndexOf('<' + tag + '>');
  if (start < 0) return content;
  return content.slice(start + tag.length + 2).split('</' + tag + '>', 1)[0].trim();
}

function buddyDirectories({ home, env }) {
  return [env.WORKBUDDY_CONFIG_DIR || join(home, '.workbuddy'), env.WORKBUDDY_AI_CONFIG_DIR || join(home, '.workbuddy-ai')];
}

const buddy = {
  metadata({ rows, file }) {
    const start = rows.find((row) => typeof row.sessionId === 'string');
    if (!start || start.sessionId !== basename(file.path, '.jsonl')) return;
    return { id: start.sessionId, cwd: rows.find((row) => row.cwd)?.cwd, timestamp: rows.at(-1)?.timestamp,
      title: rows.findLast((row) => row.type === 'ai-title')?.aiTitle };
  },
  message(row) {
    if (row.providerData?.isMeta) return;
    if (row.type === 'reasoning') return { role: 'reasoning', reasoning: text(list(row.rawContent)) };
    if (row.type !== 'message') return;
    const content = typeof row.content === 'string' ? row.content : text(list(row.content)
      .filter((part) => ['input_text', 'output_text', 'text'].includes(part?.type)));
    return { role: row.role, content: row.role === 'user' ? question(content, 'user_query') : content };
  },
  calls: (row) => row.type === 'function_call' && !row.providerData?.isMeta ? [row] : [],
};

const piMessages = {
  metadata({ head, rows }) {
    const start = head[0]?.type === 'title' ? head[1] : head[0];
    if (start?.type !== 'session') return;
    return { id: start.id, cwd: start.cwd, timestamp: start.timestamp,
      title: rows.findLast((row) => row.type === 'session_info')?.name ?? head[0]?.title };
  },
  message: nestedMessage,
  calls: nestedCalls,
};

function harnessMessage(row) {
  if (row.surfaceOp?.op === 'replace' || row.surfaceOp === 'replace') return;
  if (row.type === 'user/message' && (!row.data?.source?.kind || row.data.source.kind === 'user')) return row.data;
  if (row.type === 'assistant/message') return row.data?.message;
}

export const claudeMessages = {
  message: (row) => ({ role: row.type, content: row.message?.content,
    reasoning: row.type === 'assistant' ? list(row.message?.content).filter((item) => item?.type === 'thinking')
      .map((item) => item.thinking).join('\n') : undefined }),
  calls: (row) => row.type === 'assistant' ? list(row.message?.content).filter((item) => item?.type === 'tool_use') : [],
};

export const transcriptFormats = {
  workbuddy: {
    ...buddy,
    locations: (context) => buddyDirectories(context).map(projectFiles),
  },
  codebuddy: {
    ...buddy,
    locations(context) {
      const base = context.env.CODEBUDDY_CONFIG_DIR || join(context.home, '.codebuddy');
      // WorkBuddy may set CODEBUDDY_CONFIG_DIR to its own profile.
      return [projectFiles(buddyDirectories(context).some((dir) => relative(dir, base) === '')
        ? join(context.home, '.codebuddy') : base)];
    },
  },
  qoder: {
    ...claudeMessages,
    locations: ({ home, env }) => [env.QODER_CONFIG_DIR || join(home, '.qoder'),
      env.QODERCN_CONFIG_DIR || join(home, '.qoder-cn')].map(projectFiles),
    metadata({ rows }) {
      const first = rows.find((row) => !row.isSidechain && row.sessionId && ['user', 'assistant'].includes(row.type));
      return first && { id: first.sessionId, cwd: first.cwd, timestamp: first.timestamp,
        title: rows.findLast((row) => row.type === 'custom-title')?.customTitle };
    },
  },
  cowork: {
    ...claudeMessages,
    locations: ({ home, appData }) => [appData || join(home, 'AppData', 'Roaming'),
      join(home, 'AppData', 'Local', 'Packages', 'Claude_pzs8sxrjxfjjc', 'LocalCache', 'Roaming'),
      join(home, 'Library', 'Application Support'), join(home, '.config')].flatMap((dir) => ['Claude', 'Claude-3p'].map((profile) => ({
      base: join(dir, profile), folder: 'local-agent-mode-sessions', depth: 3,
      matches: (name, depth, dir) => depth >= 1 && name === 'audit.jsonl' && /^[\w-]{1,128}$/.test(basename(dir)),
    }))),
    metadata({ file, context, head }) {
      const name = folderId(file);
      const id = name.startsWith('local_') ? name : context.get(dirname(file.path));
      // A Cowork cwd is a path inside its guest, not a host project.
      return id && { id, timestamp: head[0]?._audit_timestamp };
    },
  },
  agy: {
    locations: ({ home }) => ['antigravity-cli', 'antigravity', 'antigravity-ide', 'antigravity-acp'].map((name) => ({
      base: join(home, '.gemini', name), folder: 'brain', depth: 1,
      fixedFile: '.system_generated/logs/transcript_full.jsonl',
    })),
    metadata: ({ file, head }) => ({ id: basename(dirname(dirname(dirname(file.path)))), timestamp: head[0]?.created_at }),
    message(row) {
      if (row.type === 'USER_INPUT') return { role: 'user', content: question(row.content, 'USER_REQUEST') };
      if (row.type === 'PLANNER_RESPONSE') return { role: 'assistant', content: row.content, reasoning: row.thinking };
    },
    calls: (row) => row.type === 'PLANNER_RESPONSE' ? list(row.tool_calls).filter(Boolean)
      .map((call) => ({ name: call.name, input: call.args })) : [],
  },
  grokbuild: {
    locations: ({ home }) => ['sessions', 'archived_sessions'].map((folder) => ({
      base: join(home, '.grok'), folder, depth: 2, matches: (name, depth) => depth === 2 && name === 'chat_history.jsonl',
    })),
    async metadata({ file, readSibling }) {
      const meta = await readSibling('summary.json');
      if (meta?.info?.id !== folderId(file)) return;
      return { id: meta.info.id, cwd: meta.info.cwd, timestamp: meta.last_active_at ?? meta.updated_at,
        title: meta.generated_title || meta.session_summary };
    },
    message: (row) => ({ role: row.type, content: row.type === 'reasoning' ? undefined : row.content,
      reasoning: row.type === 'reasoning' ? text(list(row.summary)) : undefined }),
    calls: (row) => functionCalls({ role: row.type, tool_calls: row.tool_calls }),
  },
  dsh: {
    locations: ({ home, env }) => [{ base: env.DSH_HOME || join(home, '.dsh'), folder: 'sessions', depth: 2,
      matches: (name, depth) => depth === 2 && /^session\.v\d{1,8}\.jsonl(?:\.zstd)?$/.test(name) }],
    metadata({ head }) {
      const first = head[0];
      if (!['session', 'header'].includes(first?.type)) return;
      return { id: first.id, cwd: first.cwd, timestamp: first.createdAt };
    },
    message(row) {
      const value = harnessMessage(row);
      if (value) return { role: row.type === 'assistant/message' ? 'assistant' : 'user', content: value.content,
        reasoning: list(value.content).filter((p) => ['thinking', 'reasoning'].includes(p?.type))
          .map((p) => p.text ?? p.thinking).join('\n') };
    },
    calls: (row) => row.type === 'assistant/message'
      ? list(harnessMessage(row)?.content).filter((p) => p?.type === 'tool-call') : [],
  },
  copilot: {
    locations: ({ home }) => [{ base: join(home, '.copilot'), folder: 'session-state', depth: 1,
      matches: (name, depth) => depth === 1 && name === 'events.jsonl' }],
    metadata({ head, rows, file }) {
      const start = head.find((row) => row.type === 'session.start')?.data;
      if (!start || start.sessionId !== folderId(file)) return;
      return { id: start.sessionId, cwd: start.context?.cwd, timestamp: start.startTime,
        title: rows.findLast((row) => row.type === 'session.title_changed')?.data?.title };
    },
    message(row) {
      const data = copilotEvent(row);
      if (!data) return;
      if (row.type === 'user.message') return { role: 'user', content: data.content };
      if (row.type === 'assistant.message') return { role: 'assistant', content: data.content, reasoning: data.reasoningText };
    },
    calls(row) {
      const data = copilotEvent(row);
      return row.type === 'tool.execution_start' && data ? [{ name: data.toolName, arguments: data.arguments }] : [];
    },
  },
  qwen: {
    locations: ({ home }) => ['projects', 'tmp'].map((folder) => ({ base: join(home, '.qwen'), folder, depth: 2,
      matches: (name, depth, directory) => depth === 2 && basename(directory) === 'chats' && /^(?!agent-).+\.jsonl$/i.test(name) })),
    branch: ['uuid', 'parentUuid'],
    metadata({ head, rows }) {
      const start = head.find((row) => typeof row.sessionId === 'string');
      return start && { id: start.sessionId, cwd: start.cwd, timestamp: start.timestamp,
        title: rows.findLast((row) => row.subtype === 'custom_title')?.systemPayload?.customTitle };
    },
    message(row) {
      if (row.type === 'user' && row.subtype && !['mid_turn_user_message', 'at_command'].includes(row.subtype)) return;
      if (row.type !== 'user' && row.type !== 'assistant') return;
      const parts = list(row.message?.parts);
      return { role: row.type, content: text(parts.filter((item) => !item?.thought)),
        reasoning: text(parts.filter((item) => item?.thought)) };
    },
    calls: (row) => row.type === 'assistant' ? list(row.message?.parts).flatMap((part) =>
      part?.functionCall ? [{ name: part.functionCall.name, input: part.functionCall.args }] : []) : [],
  },
  pi: {
    ...piMessages,
    locations: ({ home }) => [{ base: join(home, '.pi', 'agent'), folder: 'sessions', depth: 1, matches: jsonl }],
    branch: ['id', 'parentId'],
  },
  omp: {
    ...piMessages,
    locations: ({ home, xdgDataHome }) => [
      { base: join(home, '.omp', 'agent'), folder: 'sessions', depth: 1, matches: jsonl },
      { base: join(home, '.omp'), folder: 'profiles', depth: 4, matches: (name, depth, dir) => depth === 4 &&
        basename(dirname(dir)) === 'sessions' && basename(dirname(dirname(dir))) === 'agent' && jsonl(name, 1) },
      ...(xdgDataHome ? [{ base: join(xdgDataHome, 'omp'), folder: 'sessions', depth: 1, matches: jsonl }] : []),
    ],
    branch: ['id', 'parentId'],
  },
  openclaw: {
    ...piMessages,
    locations: ({ home, env }) => [{ base: env.OPENCLAW_STATE_DIR || join(home, '.openclaw'), folder: 'agents', depth: 2,
      matches: (name, depth, dir) => depth === 2 && basename(dir) === 'sessions' && jsonl(name, 1) }],
    branch: ['id', 'parentId'],
  },
  droid: {
    locations: ({ home }) => [{ base: join(home, '.factory'), folder: 'sessions', depth: 1, matches: jsonl }],
    metadata({ head }) {
      const start = head.find((row) => row.type === 'session_start');
      if (!start || start.callingSessionId) return;
      return { id: start.id, cwd: start.cwd, timestamp: start.timestamp, title: start.title };
    },
    message: nestedMessage,
    calls: nestedCalls,
  },
  vibe: {
    locations: ({ home }) => [{ base: join(home, '.vibe', 'logs'), folder: 'session', depth: 1,
      matches: (name, depth) => depth === 1 && name === 'messages.jsonl' }],
    async metadata({ readSibling }) {
      const meta = await readSibling('meta.json');
      if (!meta || meta.parent_session_id) return;
      return { id: meta.session_id, cwd: meta.environment?.working_directory, timestamp: meta.end_time ?? meta.start_time };
    },
    message(row) {
      if (row.injected) return;
      return { role: row.role, content: row.role === 'user' && typeof row.input_text === 'string' ? row.input_text : row.content,
        reasoning: typeof row.reasoning_content === 'string' ? row.reasoning_content : text(list(row.reasoning_content)) };
    },
    calls: functionCalls,
  },
};

// wire.jsonl contains both model context and committed display events. Keep
// line numbers, not message bodies, when finding the active branch.
export function kimiWireIndex() {
  const segments = new Map(), committed = [];
  let current = { from: 0 }, line = 0;
  segments.set('main', current);
  return {
    add(row) {
      const index = line++;
      if (row?.type === 'agent.switched') {
        const base = row.base;
        if (!base || !segments.has(base.branch) || typeof row.branch !== 'string' || segments.has(row.branch) ||
            !Number.isSafeInteger(base.line) || base.line < 0 || base.line > index || segments.size >= 4096) return false;
        current.to = index;
        current = { base, from: line };
        segments.set(row.branch, current);
      } else if (row?.type === 'agent.message.appended' || row?.type === 'human.agent.message.appended') {
        committed.push(index);
      }
      return true;
    },
    reader() {
      const ranges = [];
      let end = line;
      for (let part = current; part;) {
        ranges.push([part.from, Math.min(end, part.to ?? line)]);
        end = part.base?.line;
        part = segments.get(part.base?.branch);
      }
      let pos = ranges.length - 1;
      const active = (i) => {
        while (pos >= 0 && i >= ranges[pos][1]) pos--;
        return pos >= 0 && ranges[pos][0] <= i;
      };
      const visible = committed.some(active);
      pos = ranges.length - 1;
      let i = 0;
      return (row) => {
        if (!active(i++) || !row) return;
        if (visible) return ['agent.message.appended', 'human.agent.message.appended'].includes(row.type)
          ? row.message?.message : undefined;
        if (row.type === 'context.append_message') return row.message;
      };
    },
  };
}

export async function geminiLog(records) {
  const meta = {}, messages = new Map(), order = [];
  function upsert(message) {
    if (typeof message?.id !== 'string') return;
    if (!messages.has(message.id)) order.push(message.id);
    messages.set(message.id, message);
  }
  for await (const row of records) {
    if (!row) continue;
    if (typeof row.$rewindTo === 'string') {
      while (order.length) {
        const id = order.pop();
        messages.delete(id);
        if (id === row.$rewindTo) break;
      }
    } else if (row.$patch) {
      for (const patch of [row.$patch, ...list(row.$patch.updates)]) {
        const message = messages.get(patch?.id);
        if (message && Object.hasOwn(patch, 'content')) message.content = patch.content;
      }
    } else if (row.id) upsert(row);
    else if (row.$set || row.sessionId) {
      const data = row.$set ?? row;
      if (row.$set && Array.isArray(data.messages)) {
        order.length = 0;
        messages.clear();
      }
      for (const message of list(data.messages)) upsert(message);
      for (const key of ['sessionId', 'kind', 'lastUpdated', 'startTime', 'summary']) {
        if (Object.hasOwn(data, key)) meta[key] = data[key];
      }
    }
    if (order.length > 100_000) return;
  }
  return { ...meta, messages: [...messages.values()] };
}

// Pi and Qwen append new branches to the same file. Index only links, then
// replay the last leaf's ancestors in file order. Never follow external paths.
export function branchIndex([idKey, parentKey]) {
  const parents = new Map();
  let leaf, invalid = false;
  return {
    add(row) {
      if (!row || !Object.hasOwn(row, parentKey)) return;
      const id = row[idKey], parent = row[parentKey];
      if (typeof id !== 'string' || !id || id.length > 128 || parents.has(id) || parents.size >= 100_000 ||
          (parent !== null && (typeof parent !== 'string' || parent.length > 128))) {
        invalid = true;
        return;
      }
      parents.set(id, parent);
      leaf = id;
    },
    resolve() {
      if (invalid) return;
      if (!leaf) return { accepts: () => true, truncated: false };
      const active = new Set();
      let cursor = leaf;
      while (parents.has(cursor)) {
        if (active.has(cursor)) return;
        active.add(cursor);
        cursor = parents.get(cursor);
      }
      return { accepts: (row) => row && Object.hasOwn(row, parentKey) && active.has(row[idKey]), truncated: cursor !== null };
    },
  };
}
