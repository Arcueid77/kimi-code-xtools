import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { link, mkdir, mkdtemp, readFile, realpath, rm, symlink, truncate, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { createCliImport } from '../scripts/cli-import.mjs';
import { startControlHost } from '../scripts/control-host.mjs';
import { setSafeMode } from '../scripts/feature-settings.mjs';
import { featurePreset, setFeatureMode } from '../src/feature-config.mjs';

const stamp = '2026-12-09T10:00:00Z';
const claude = (sessionId, cwd, type, content) => ({ sessionId, cwd, type, timestamp: stamp, message: { role: type, content } });
const codex = (type, payload) => ({ timestamp: stamp, type, payload });
const codexText = (role, text) => codex('response_item', {
  type: 'message', role, content: [{ type: role === 'user' ? 'input_text' : 'output_text', text }],
});

async function fixtures(context) {
  const parent = await realpath(tmpdir());
  const root = await mkdtemp(join(parent, 'xtools-cli-import-test-'));
  context.after(async () => {
    if (await realpath(root) === root && dirname(root) === parent) await rm(root, { recursive: true, force: true });
  });
  async function write(path, rows) {
    const target = join(root, ...path);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, rows.map((row) => JSON.stringify(row)).join('\n') + '\n');
    return target;
  }
  return { root, write, home: root, codexHome: join(root, 'custom-codex') };
}

test('lists local Claude and Codex sessions and prepares a redacted, bounded handoff', async (context) => {
  const { root, home, codexHome, write } = await fixtures(context);
  const cwd = join(root, 'work', 'alpha');
  const raw = await write(['.claude', 'projects', 'alpha', 'alpha-session.jsonl'], [
    claude('alpha-session', cwd, 'user', 'Review the settings panel.'),
    claude('alpha-session', cwd, 'assistant', [
      { type: 'text', text: 'Found the panel.' },
      { type: 'tool_use', name: 'Read', input: { file_path: 'src/settings.js' } },
      { type: 'thinking', thinking: 'Visible only with explicit opt-in.' },
    ]),
    claude('alpha-session', cwd, 'user', [{ type: 'tool_result', content: 'Private tool output.' }]),
    claude('alpha-session', cwd, 'user', 'Update the label. API_KEY="not-for-handoff"'),
    claude('alpha-session', cwd, 'assistant', [
      { type: 'tool_use', name: 'Edit', input: { file_path: 'src/settings.js', old_string: 'Private tool argument.' } },
      { type: 'text', text: 'Updated the title.' },
    ]),
  ]);
  await write(['.claude', 'projects', 'alpha', 'alpha-session', 'subagents', 'agent-1.jsonl'], [
    claude('subagent', cwd, 'user', 'Subagent history'),
  ]);
  await write(['custom-codex', 'sessions', '2026', '12', '09', 'rollout-active-id.jsonl'], [
    codex('session_meta', { id: 'active-id', cwd, timestamp: stamp }),
    codexText('user', 'Check the toolbar.'),
  ]);
  await write(['custom-codex', 'archived_sessions', 'rollout-archived-id.jsonl'], [
    codex('session_meta', { id: 'archived-id', cwd: join(root, 'beta'), timestamp: stamp }),
    codex('event_msg', { type: 'user_message', message: 'Check the sidebar.' }),
    codexText('user', 'Check the sidebar.'),
    codex('response_item', { type: 'function_call', name: 'exec_command', arguments: JSON.stringify({ cmd: 'cat src/sidebar.js' }) }),
    codex('response_item', { type: 'custom_tool_call', name: 'apply_patch', input: '*** Begin Patch\n*** Update File: src/sidebar.js\n@@\n*** End Patch' }),
    codex('response_item', { type: 'reasoning', summary: [{ type: 'summary_text', text: 'Inspect the selection.' }], encrypted_content: 'secret-state' }),
    codexText('assistant', 'The sidebar is ready.'),
  ]);
  const importer = createCliImport({ home, codexHome });
  const before = await readFile(raw, 'utf8');
  const list = (await importer.list()).sessions;
  assert.deepEqual([...list.map((row) => row.sessionId)].sort(), ['active-id', 'alpha-session', 'archived-id']);
  assert.equal((await importer.list({ source: 'claude', query: 'settings', cwd: 'alpha', limit: '1' })).sessions[0].turns, 2);
  const handoff = await importer.prepare({ source: 'claude', sessionId: 'alpha-session', language: 'en', maxRecentTurns: 1 });
  assert.doesNotMatch(handoff.text, /Read src\/settings\.js/);
  assert.match(handoff.text, /Modified src\/settings\.js/);
  assert.match(handoff.text, /Updated the title/);
  assert.match(handoff.text, /\[REDACTED:assignment\]/);
  assert.equal(handoff.redactedCount, 1);
  assert.doesNotMatch(handoff.text, /Review the settings panel|not-for-handoff|Private tool|Visible only/);
  assert.equal(handoff.includedTurns, 1);
  assert.equal(handoff.bytes, Buffer.byteLength(handoff.text));
  assert.equal(handoff.mode, 'draft');
  assert.equal(await readFile(raw, 'utf8'), before);

  const archived = await importer.prepare({ source: 'codex', sessionId: 'archived-id', includeThinking: true,
    includeToolsSummary: false, mode: 'attachment', language: 'en' });
  assert.equal(archived.text.match(/Check the sidebar\./g).length, 1);
  assert.match(archived.text, /Inspect the selection/);
  assert.match(archived.text, /Read src\/sidebar\.js/);
  assert.match(archived.text, /Modified src\/sidebar\.js/);
  assert.doesNotMatch(archived.text, /secret-state|Tool actions|cat src/);
  assert.equal(archived.mode, 'attachment');
});

test('preserves the explicit title for detail and searches beyond the list title limit', async (context) => {
  const { home, root, write } = await fixtures(context);
  const id = 'long-title';
  const title = 'Long title '.repeat(22) + 'unique ending';
  await write(['.claude', 'projects', 'titles', id + '.jsonl'], [
    claude(id, root, 'user', 'A short request'),
    { type: 'custom-title', sessionId: id, customTitle: title },
  ]);
  const [entry] = (await createCliImport({ home }).list({ source: 'claude', query: 'unique ending' })).sessions;
  assert.ok(entry.title.length <= 160);
  assert.equal(entry.fullTitle, title);
});

test('rejects escaping directory links, hardlinks and invalid source identifiers', async (context) => {
  const { home, root, write } = await fixtures(context);
  const origin = await write(['outside', 'outside-id.jsonl'], [claude('outside-id', root, 'user', 'Outside the source root')]);
  const projects = join(home, '.claude', 'projects');
  await mkdir(join(projects, 'inside'), { recursive: true });
  await symlink(dirname(origin), join(projects, 'escape'), process.platform === 'win32' ? 'junction' : 'dir');
  await link(origin, join(projects, 'inside', 'outside-id.jsonl'));
  const importer = createCliImport({ home });
  assert.deepEqual((await importer.list({ source: 'claude' })).sessions, []);
  await assert.rejects(importer.prepare({ source: 'claude', sessionId: 'outside-id' }), { message: 'cli-session-not-found' });
  await assert.rejects(importer.prepare({ source: 'codex', sessionId: '../outside' }), { message: 'invalid-cli-import' });
});

test('samples large transcripts and reads recent turns past oversized and incomplete JSONL records', async (context) => {
  const { root, home, write } = await fixtures(context);
  const chat = await write(['.codex', 'sessions', '2026', '12', '09', 'rollout-long-id.jsonl'], [
    codex('session_meta', { id: 'long-id', cwd: root, timestamp: stamp }),
    codexText('user', 'First user title'),
    codex('response_item', { type: 'function_call_output', output: 'Unbounded tool output'.repeat(150_000) }),
    ...Array.from({ length: 5 }, (_, i) => [codexText('user', 'User ' + i), codexText('assistant', ('fixture passage ' + i + ' ').repeat(520))]).flat(),
  ]);
  const { appendFile } = await import('node:fs/promises');
  await appendFile(chat, '{"type":"partial');
  const importer = createCliImport({ home, codexHome: join(home,'.codex') });
  const [entry] = (await importer.list()).sessions;
  assert.equal(entry.title, 'First user title');
  assert.equal(entry.estimated, true);
  const prepared = await importer.prepare({ source: 'codex', sessionId: 'long-id', maxRecentTurns: 2 });
  assert.equal(prepared.recommendedMode, 'attachment');
  assert.equal(prepared.includedTurns, 2);
  assert.match(prepared.text, /User 4/);
  assert.doesNotMatch(prepared.text, /Unbounded tool output|User 2/);
});

test('imports bounded Gemini JSON and legacy Kimi contexts while omitting system and tool data', async (context) => {
  const { root, home, write } = await fixtures(context);
  const cwd = join(root, 'fixture-work');
  const gemini = ['.gemini', 'tmp', 'project-hash'];
  const old = { sessionId: 'gemini-example', projectHash: 'project-hash', lastUpdated: stamp, messages: [
    { type: 'user', content: 'Check this Gemini fixture' },
    { type: 'gemini', content: [{ text: 'Gemini reply' }, { inlineData: { data: 'private-image' } }],
      toolCalls: [{ name: 'write_file', args: { file_path: 'src/demo.js' }, result: 'private-result' }] },
  ] };
  const json = await write([...gemini, 'chats', 'session-01.json'], [old]);
  await writeFile(join(root, ...gemini, '.project_root'), cwd);
  const oversized = await write([...gemini, 'chats', 'session-large.json'], [{ ...old, sessionId: 'oversized' }]);
  await truncate(oversized, 64 * 1024 * 1024 + 1);
  await write([...gemini, 'chats', 'session-agent.json'], [{ ...old, sessionId: 'subagent', kind: 'subagent' }]);
  const casePart = createHash('md5').update(cwd).digest('hex');
  await write(['.kimi', 'kimi.json'], [{ work_dirs: [{ path: cwd, kaos: 'local' }] }]);
  await write(['.kimi', 'sessions', casePart, 'kimi-example', 'context.jsonl'], [
    { role: '_system_prompt', content: 'private-system' },
    { role: 'user', content: 'Check this Kimi fixture' },
    { role: 'assistant', content: [{ type: 'text', text: 'Kimi reply' }, { type: 'think', think: 'private-reasoning' }],
      tool_calls: [{ type: 'function', function: { name: 'Read', arguments: '{"path":"src/a.js"}' } }] },
    { role: 'tool', content: 'private-tool' },
  ]);
  const importer = createCliImport({ home, xdgDataHome: '' });
  const bytes = await readFile(json);
  assert.deepEqual((await importer.list()).sessions.map(({ source, cwd }) => [source, cwd]).sort(),
    [['gemini', cwd], ['kimi', cwd]]);
  const geminiHandoff = await importer.prepare({ source: 'gemini', sessionId: 'gemini-example', language: 'en' });
  assert.match(geminiHandoff.text, /Gemini reply/);
  assert.match(geminiHandoff.text, /Modified src\/demo\.js/);
  assert.doesNotMatch(geminiHandoff.text, /private-image|private-result/);
  const kimiHandoff = await importer.prepare({ source: 'kimi', sessionId: 'kimi-example', language: 'en' });
  assert.match(kimiHandoff.text, /Kimi reply/);
  assert.match(kimiHandoff.text, /Read src\/a\.js/);
  assert.doesNotMatch(kimiHandoff.text, /private-system|private-tool|private-reasoning/);
  assert.deepEqual(await readFile(json), bytes);
});

test('reads both OpenCode message layouts through a private snapshot, including committed WAL data', async (context) => {
  const sqlite = await import('node:sqlite').catch(() => null);
  if (!sqlite) { context.skip('Node SQLite is unavailable'); return; }
  const { root, home } = await fixtures(context);
  const xdgDataHome = join(root, 'xdg');
  const directory = join(xdgDataHome, 'opencode');
  await mkdir(directory, { recursive: true });
  const path = join(directory, 'opencode.db');
  const db = new sqlite.DatabaseSync(path);
  try {
    db.exec("PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0;" +
      "CREATE TABLE session (id TEXT, title TEXT, directory TEXT, time_updated INTEGER);" +
      "CREATE TABLE session_v2 (id TEXT, title TEXT, directory TEXT, time_updated INTEGER);" +
      "CREATE TABLE message (id TEXT, session_id TEXT, time_created INTEGER, data TEXT);" +
      "CREATE TABLE part (id TEXT, message_id TEXT, session_id TEXT, data TEXT);" +
      "CREATE TABLE session_message (id TEXT, session_id TEXT, type TEXT, seq INTEGER, data TEXT);");
    db.prepare("INSERT INTO session VALUES ('ses_legacy','Legacy fixture',?,?)").run(root, Date.parse(stamp));
    db.prepare("INSERT INTO session_v2 VALUES ('ses_current','Current fixture',?,?)").run(root, Date.parse(stamp) + 1);
    db.prepare("INSERT INTO message VALUES ('m1','ses_legacy',1,?)").run(JSON.stringify({ role: 'user' }));
    db.prepare("INSERT INTO message VALUES ('m2','ses_legacy',2,?)").run(JSON.stringify({ role: 'assistant' }));
    db.prepare("INSERT INTO part VALUES ('p1','m1','ses_legacy',?)").run(JSON.stringify({ type: 'text', text: 'Legacy prompt' }));
    db.prepare("INSERT INTO part VALUES ('p2','m2','ses_legacy',?)").run(JSON.stringify({ type: 'text', text: 'Legacy answer' }));
    db.prepare("INSERT INTO session_message VALUES ('u','ses_current','user',1,?)").run(JSON.stringify({ text: 'Current prompt' }));
    db.prepare("INSERT INTO session_message VALUES ('a','ses_current','assistant',2,?)").run(JSON.stringify({
      content: [{ type: 'text', text: 'Current answer' }, { type: 'reasoning', text: 'private thought' }],
    }));
    const bytes = await Promise.all(['', '-wal', '-shm'].map((ext) => readFile(path + ext)));
    const importer = createCliImport({ home, xdgDataHome });
    assert.deepEqual((await importer.list({ source: 'opencode' })).sessions.map(({ sessionId }) => sessionId),
      ['ses_current', 'ses_legacy']);
    assert.match((await importer.prepare({ source: 'opencode', sessionId: 'ses_legacy' })).text, /Legacy answer/);
    const handoff = await importer.prepare({ source: 'opencode', sessionId: 'ses_current' });
    assert.match(handoff.text, /Current answer/);
    assert.doesNotMatch(handoff.text, /private thought/);
    assert.deepEqual(await Promise.all(['', '-wal', '-shm'].map((ext) => readFile(path + ext))), bytes);
  } finally { db.close(); }
});

test('masks common credentials before listing, trimming, and preparing a handoff', async (context) => {
  const { home, root, write } = await fixtures(context);
  const secrets = ['test-bearer-12345', 'test-base64-67890', 'AIza' + 'g'.repeat(35), 'sk-' + 's'.repeat(24),
    'ghp_' + 'h'.repeat(36), 'AKIA' + 'A'.repeat(16), 'pem-fixture-value', 'password words', 'secret-word', 'token-word'];
  const prompt = 'Bearer ' + secrets[0] + '\nAuthorization: Basic ' + secrets[1] + '\n' + secrets.slice(2, 6).join('\n') +
    '\n-----BEGIN PRIVATE KEY-----\n' + secrets[6] + '\n-----END PRIVATE KEY-----\nPASSWORD="' + secrets[7] +
    '" SECRET=' + secrets[8] + ' TOKEN=' + secrets[9];
  await write(['.claude', 'projects', 'demo', 'redact.jsonl'], [claude('redact', root, 'user', prompt)]);
  const importer = createCliImport({ home });
  const list = await importer.list({ source: 'claude' });
  const result = await importer.prepare({ source: 'claude', sessionId: 'redact' });
  assert.equal(result.redactedCount, secrets.length);
  assert.deepEqual(result.redactedKinds, ['api-key', 'assignment', 'authorization', 'bearer', 'private-key']);
  for (const secret of secrets) {
    assert.equal(JSON.stringify(list).includes(secret), false);
    assert.equal(result.text.includes(secret), false);
  }
});

test('imports Copilot events without transformed prompts, duplicate deltas, tool results or agent messages', async (context) => {
  const { home, write } = await fixtures(context);
  const file = await write(['.copilot', 'session-state', 'chat-1', 'events.jsonl'], [
    { type: 'session.start', data: { sessionId: 'chat-1', startTime: stamp, context: { cwd: '/repo/copilot' } } },
    { type: 'user.message', data: { content: 'Inspect main TOKEN=fake-secret', transformedContent: 'private context' } },
    { type: 'assistant.message_delta', data: { deltaContent: 'private delta' } },
    { type: 'assistant.message', agentId: 'helper', data: { content: 'private agent' } },
    { type: 'tool.execution_start', data: { toolName: 'view', arguments: { path: 'src/main.js', extra: 'private value' } } },
    { type: 'tool.execution_complete', data: { result: { content: 'private output' } } },
    { type: 'assistant.message', data: { content: 'Finished', reasoningText: 'Recorded thought' } },
  ]);
  await write(['.copilot', 'session-state', 'chat-2', 'events.jsonl'], [
    { type: 'session.start', data: { sessionId: 'wrong-folder' } }, { type: 'user.message', data: { content: 'not a match' } },
  ]);
  const before = await readFile(file);
  const api = createCliImport({ home });
  const { sessions } = await api.list({ source: 'copilot', query: 'inspect', cwd: '/repo' });
  assert.equal(sessions.length, 1);
  assert.equal(sessions[0].turns, 1);
  assert.equal(sessions[0].summary, 'Finished');
  assert.doesNotMatch(JSON.stringify(sessions), /fake-secret|private/);
  const choice = { source: 'copilot', sessionId: 'chat-1', language: 'en' };
  const draft = await api.prepare(choice);
  assert.match(draft.text, /GitHub Copilot CLI/);
  assert.match(draft.text, /Read src\/main.js/);
  assert.match(draft.text, /view × 1/);
  assert.equal(draft.redactedCount, 1);
  assert.doesNotMatch(draft.text, /fake-secret|private|Recorded thought/);
  assert.match((await api.prepare({ ...choice, includeThinking: true })).text, /Recorded thought/);
  await assert.rejects(api.prepare({ ...choice, source: ['copilot'] }), { message: 'invalid-cli-import' });
  assert.deepEqual(await readFile(file), before);
});

test('Pi and Qwen hand off the active branch, never messages or tools from a discarded fork', async (context) => {
  const { home, write } = await fixtures(context);
  const pi = (id, parentId, role, content) => ({ type: 'message', id, parentId, message: { role, content } });
  const parent = ['.pi', 'agent', 'sessions', '--repo--'];
  await write([...parent, '2026-12-19_shared.jsonl'], [
    { type: 'session', version: 3, id: 'shared', cwd: '/repo/pi', timestamp: stamp },
    pi('a', null, 'user', 'First question'),
    pi('b', 'a', 'assistant', [{ type: 'text', text: 'First answer' }]),
    pi('c', 'b', 'user', 'Discarded turn'),
    pi('d', 'c', 'assistant', [{ type: 'toolCall', name: 'write', arguments: { path: 'discarded.js' } }]),
    pi('e', 'd', 'toolResult', 'big tool output'.repeat(26000)),
    pi('f', 'b', 'user', 'Keep this turn'),
    pi('g', 'f', 'assistant', [{ type: 'toolCall', name: 'edit', arguments: { path: 'active.js' } },
      { type: 'thinking', thinking: 'hidden' }, { type: 'text', text: 'Latest Pi answer' }]),
    { type: 'session_info', id: 'h', parentId: 'g', name: 'Review Pi' },
  ]);
  await write([...parent, 'cycle.jsonl'], [{ type: 'session', id: 'cycle' }, pi('a', 'a', 'user', 'invalid')]);
  const qwen = (uuid, parentUuid, type, ...parts) => ({ uuid, parentUuid, sessionId: 'shared', cwd: '/repo/qwen',
    timestamp: stamp, type, message: { role: type === 'user' ? 'user' : 'model', parts } });
  await write(['.qwen', 'projects', 'demo', 'chats', 'shared.jsonl'], [
    qwen('u', null, 'user', { text: 'Original question' }),
    qwen('v', 'u', 'assistant', { text: 'Discarded answer' }),
    { ...qwen('w', 'u', 'system'), subtype: 'rewind' },
    qwen('x', 'w', 'assistant', { text: 'Qwen answer' }, { thought: true, text: 'hidden' },
      { functionCall: { name: 'write_file', args: { file_path: 'active.js', content: 'hidden' } } }),
    { ...qwen('y', 'x', 'system'), subtype: 'custom_title', systemPayload: { customTitle: 'Review Qwen' } },
  ]);
  const api = createCliImport({ home, xdgDataHome: '', codexHome: join(home, '.codex') });
  const sessions = (await api.list()).sessions;
  assert.deepEqual(sessions.map((item) => item.title).sort(), ['Review Pi', 'Review Qwen']);
  assert.deepEqual(sessions.map((item) => item.sessionId), ['shared', 'shared']);
  assert.equal(sessions.find((item) => item.source === 'qwen').turns, 1);
  for (const source of ['pi', 'qwen']) {
    const result = await api.prepare({ source, sessionId: 'shared', language: 'en' });
    assert.equal(result.includedTurns, source === 'pi' ? 2 : 1);
    assert.match(result.text, /Modified active.js/);
    assert.match(result.text, source === 'pi' ? /Latest Pi answer/ : /Qwen answer/);
    assert.doesNotMatch(result.text, /discarded|hidden|big tool output/i);
    const thought = await api.prepare({ source, sessionId: 'shared', includeThinking: true, maxRecentTurns: 1 });
    assert.match(thought.text, /hidden/);
    assert.doesNotMatch(thought.text, /First question|discarded/i);
  }
});

test('Droid, Cline and Vibe isolate user-visible history, restrict sidecars and handle missing working directories', async (context) => {
  const { home, write } = await fixtures(context);
  const droid = ['.factory', 'sessions', '-repo'];
  const message = { type: 'message', message: { role: 'user', content: [{ type: 'text', text: 'Droid question' }] } };
  await write([...droid, 'droid-id.jsonl'], [
    { type: 'session_start', id: 'droid-id', title: 'Droid demo', cwd: '/repo/droid' },
    { type: 'message', message: { role: 'user', visibility: 'llm_only', content: 'private injection' } }, message,
    { type: 'message', message: { role: 'assistant', content: [{ type: 'text', text: 'Droid reply' },
      { type: 'tool_use', name: 'Edit', input: { file_path: 'app.js', old_str: 'private value' } }] } },
    { type: 'message', message: { role: 'user', content: [{ type: 'tool_result', content: 'private result' }] } },
  ]);
  await write([...droid, 'sub.jsonl'], [{ type: 'session_start', id: 'sub', callingSessionId: 'droid-id' }, message]);
  const tasks = ['.cline', 'data'];
  await write([...tasks, 'state', 'taskHistory.json'], [[{ id: 'task-1', cwdOnTaskInitialization: '/repo/cline' }]]);
  const cline = [ { type: 'say', say: 'task', text: 'Cline question' },
    { type: 'say', say: 'tool', text: 'private tool output' },
    { type: 'say', say: 'text', partial: true, text: 'private delta' },
    { type: 'say', say: 'user_feedback', text: 'Keep going' },
    { type: 'say', say: 'completion_result', text: 'Cline reply' } ];
  await write([...tasks, 'tasks', 'task-1', 'ui_messages.json'], [cline]);
  await write([...tasks, 'tasks', 'task-2', 'ui_messages.json'], [cline]);
  const big = await write([...tasks, 'tasks', 'huge', 'ui_messages.json'], [cline]);
  await truncate(big, 64 * 1024 * 1024 + 1);
  const vibe = ['.vibe', 'logs', 'session'];
  const meta = { session_id: 'vibe-id', environment: { working_directory: '/repo/vibe' } };
  await write([...vibe, 'session_1', 'meta.json'], [meta]);
  const rows = [{ role: 'system', content: 'private prompt' }, { role: 'user', content: 'Vibe question' },
    { role: 'user', injected: true, content: 'private instructions' },
    { role: 'assistant', content: 'Vibe reply', reasoning_content: 'private thought',
      tool_calls: [{ function: { name: 'read_file', arguments: '{"path":"file.js"}' } }] }];
  await write([...vibe, 'session_1', 'messages.jsonl'], rows);
  await write([...vibe, 'session_2', 'messages.jsonl'], rows);
  const origin = await write(['outside', 'meta.json'], [{ ...meta, session_id: 'escape' }]);
  await link(origin, join(home, ...vibe, 'session_2', 'meta.json'));
  const api = createCliImport({ home, xdgDataHome: '', codexHome: join(home, '.codex') });
  const sessions = (await api.list()).sessions;
  assert.deepEqual(sessions.map((row) => row.sessionId).sort(), ['droid-id', 'task-1', 'task-2', 'vibe-id']);
  assert.equal(sessions.find((row) => row.sessionId === 'task-2').cwd, '');
  for (const [source, sessionId, expected] of [['droid', 'droid-id', /Modified app.js/], ['cline', 'task-1', /Keep going/],
    ['vibe', 'vibe-id', /Read file.js/]]) {
    const result = await api.prepare({ source, sessionId, language: 'en' });
    assert.equal(result.cwd, '/repo/' + source);
    assert.match(result.text, expected);
    assert.match(result.text, /question/);
    assert.match(result.text, /reply/);
    assert.doesNotMatch(result.text, /private/);
  }
});

test('Hermes and Goose query private SQLite snapshots, only import interactive history and leave the WAL untouched', async (context) => {
  const sqlite = await import('node:sqlite').catch(() => null);
  if (!sqlite) return context.skip('Node SQLite is unavailable');
  const { home } = await fixtures(context);
  const appData = join(home, 'roaming'), hermesHome = join(home, 'hermes-home');
  const api = createCliImport({ home, appData, hermesHome, xdgDataHome: '' });
  for (const source of ['hermes', 'goose']) {
    const path = source === 'hermes' ? join(hermesHome, 'state.db') : join(appData, 'Block', 'goose', 'data', 'sessions', 'sessions.db');
    await mkdir(dirname(path), { recursive: true });
    const db = new sqlite.DatabaseSync(path);
    try {
      db.exec('PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0;');
      if (source === 'hermes') {
        db.exec("CREATE TABLE sessions(id TEXT PRIMARY KEY, source TEXT, cwd TEXT, title TEXT, started_at REAL, hidden INTEGER);" +
          "CREATE TABLE messages(id INTEGER PRIMARY KEY, session_id TEXT, role TEXT, content TEXT, tool_calls TEXT, reasoning_content TEXT, active INTEGER);" +
          "INSERT INTO sessions VALUES ('shared','cli','/local/hermes','Hermes sample',1750000000,0)," +
          "('gateway','telegram','/g','private',1750000001,0),('interactive','tui','/local','TUI sample',1750000001,0)," +
          "('filtered','cli','/g','private',1750000001,1);");
        const insert = db.prepare('INSERT INTO messages VALUES (NULL,?,?,?,?,?,?)');
        for (const id of ['gateway', 'filtered']) insert.run(id, 'user', 'private chat', null, null, 1);
        insert.run('interactive', 'user', 'Terminal question', null, null, 1);
        insert.run('shared', 'user', 'private inactive message', null, null, 0);
        insert.run('shared', 'user', 'Question SECRET=private', null, null, 1);
        insert.run('shared', 'assistant', 'Answer', JSON.stringify([{ function: { name: 'read_file',
          arguments: '{"path":"notes.md"}' } }]), 'private reasoning', 1);
        insert.run('shared', 'tool', 'private tool output', null, null, 1);
      } else {
        db.exec("CREATE TABLE sessions(id TEXT PRIMARY KEY, name TEXT, session_type TEXT, working_dir TEXT, updated_at TEXT);" +
          "CREATE TABLE messages(id INTEGER PRIMARY KEY, session_id TEXT, role TEXT, content_json TEXT, metadata_json TEXT);" +
          "INSERT INTO sessions VALUES ('shared','Goose sample','user','/local/goose','2026-12-10 10:00:01')," +
          "('filtered','private','scheduled','/g','2026-12-10 10:00:02');");
        const insert = db.prepare('INSERT INTO messages VALUES (NULL,?,?,?,?)');
        insert.run('filtered', 'user', JSON.stringify([{ type: 'text', text: 'private chat' }]), null);
        insert.run('shared', 'user', JSON.stringify([{ type: 'text', text: 'private internal' }]), '{"userVisible":false}');
        insert.run('shared', 'user', JSON.stringify([{ type: 'text', text: 'Question SECRET=private' }]), null);
        insert.run('shared', 'assistant', JSON.stringify([
          { type: 'toolRequest', toolCall: { status: 'success', value: { name: 'read_file', arguments: { path: 'notes.md' } } } },
          { type: 'text', text: 'Answer' }, { type: 'thinking', thinking: 'private thinking' }]), null);
        insert.run('shared', 'user', JSON.stringify([{ type: 'toolResponse', content: 'private tool output' }]), null);
      }
      const bytes = () => Promise.all(['', '-wal', '-shm'].map((suffix) => readFile(path + suffix)));
      const before = await bytes();
      const { sessions } = await api.list({ source });
      assert.deepEqual(sessions.map((row) => row.sessionId).sort(), source === 'hermes' ? ['interactive', 'shared'] : ['shared']);
      assert.doesNotMatch(JSON.stringify(sessions), /private/);
      const entry = sessions.find((row) => row.sessionId === 'shared');
      assert.equal(entry.turns, 1);
      assert.equal(entry.summary, 'Answer');
      assert.equal(entry.cwd, '/local/' + source);
      const result = await api.prepare({ source, sessionId: 'shared', language: 'en' });
      assert.match(result.text, /Read notes.md/);
      assert.match(result.text, /Question SECRET=\[REDACTED:assignment\]/);
      assert.match(result.text, /Answer/);
      assert.doesNotMatch(result.text, /private/);
      await assert.rejects(api.prepare({ source, sessionId: 'filtered' }), { message: 'cli-session-not-found' });
      assert.deepEqual(await bytes(), before);
    } finally { db.close(); }
  }
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(api.list({ source: 'hermes' }, controller.signal), { name: 'AbortError' });
});

test('missing, incompatible and linked databases cannot hide file-based sessions in all sources', async (context) => {
  const { home, write } = await fixtures(context);
  const paths = ['.local', 'share', 'goose', 'sessions'];
  await write([...paths, 'sessions.db'], ['not a database']);
  const outside = await write(['outside', 'data.db'], ['private']);
  await mkdir(join(home, '.hermes'));
  await link(outside, join(home, '.hermes', 'state.db'));
  await write(['.qwen', 'tmp', 'sample', 'chats', 'one.jsonl'], [
    { type: 'user', sessionId: 'one', message: { parts: [{ text: 'Review this' }] } },
  ]);
  const api = createCliImport({ home, xdgDataHome: '', codexHome: join(home, '.codex') });
  assert.deepEqual((await api.list()).sessions.map((row) => row.sessionId), ['one']);
  await assert.rejects(api.prepare({ source: 'qwen', sessionId: '../one' }), { message: 'invalid-cli-import' });
});

test('MiniMax imports visible display rows once across migrations and ZCode keeps fork order, filters children and deletions', async (context) => {
  const sqlite = await import('node:sqlite').catch(() => null);
  if (!sqlite) { context.skip('Node SQLite is unavailable'); return; }
  const { home } = await fixtures(context);
  const paths = [join(home, '.minimax', 'v2', 'sqlite', 'runtime-state.sqlite'), join(home, '.zcode', 'cli', 'db', 'db.sqlite')];
  for (const path of paths) await mkdir(dirname(path), { recursive: true });
  const [mini, z] = paths.map((path) => new sqlite.DatabaseSync(path));
  try {
    mini.exec("PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0;" +
      "CREATE TABLE local_runtime_sessions(session_id, title, workspace_dir, updated_at_ms, visibility, archived, parent_session_id, session_kind);" +
      "CREATE TABLE local_runtime_message_rows(session_id, role, id, data_json);" +
      "CREATE TABLE local_runtime_message_row_migrations(session_id);" +
      "CREATE TABLE local_runtime_messages(session_id, display_messages_json);" +
      "INSERT INTO local_runtime_message_row_migrations VALUES ('m-new');");
    for (const [id, visibility, archived, parent, kind] of [
      ['m-new', 'visible', 0, null, 'chat'], ['m-old', 'visible', 0, null, 'chat'],
      ['hidden', 'hidden', 0, null, 'chat'], ['archive', 'visible', 1, null, 'chat'],
      ['child', 'visible', 0, 'parent', 'chat'], ['job', 'visible', 0, null, 'cron'],
    ]) {
      mini.prepare('INSERT INTO local_runtime_sessions VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(
        id, 'MiniMax', home, Date.parse(stamp), visibility, archived, parent, kind);
      mini.prepare('INSERT INTO local_runtime_messages VALUES (?, ?)').run(id, JSON.stringify([
        { role: 'user', msg_content: 'Old question' }, { role: 'assistant', msg_content: 'Old answer' },
      ]));
    }
    const add = mini.prepare("INSERT INTO local_runtime_message_rows VALUES ('m-new', ?, ?, ?)");
    add.run('user', 1, JSON.stringify({ msg_content: 'New question TOKEN=abcdefghijklmnop' }));
    add.run('assistant', 2, JSON.stringify({ msg_content: [{ type: 'text', text: 'New answer' }], execution: 'private execution' }));
    add.run('tool', 3, JSON.stringify({ msg_content: 'private execution' }));
    z.exec("PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0;" +
      "CREATE TABLE session(id, title, directory, time_updated, task_type, time_deleted, parent_id);" +
      "CREATE TABLE message(id, session_id, sequence, data);" +
      "CREATE TABLE part(id, message_id, session_id, sequence, data);");
    for (const [id, type, deleted, parent] of [['fork', 'fork', null, 'parent'], ['gone', 'interactive', 1, null],
      ['agent', 'subagent', null, 'parent'], ['main', 'interactive', null, null]]) {
      z.prepare('INSERT INTO session VALUES (?, ?, ?, ?, ?, ?, ?)').run(id, id, home, Date.parse(stamp), type, deleted, parent);
      for (const [index, name, role] of [[1, 'z', 'user'], [2, 'a', 'assistant']]) {
        z.prepare("INSERT INTO message VALUES (?, ?, ?, ?)").run(name, id, index, JSON.stringify({ role }));
        z.prepare("INSERT INTO part VALUES ('p', ?, ?, 1, ?)").run(name, id, JSON.stringify({ type: 'text', text: id + '-' + role }));
      }
    }
    const capture = () => Promise.all(paths.flatMap((path) => ['', '-wal', '-shm'].map((suffix) => readFile(path + suffix))));
    const before = await capture();
    const importer = createCliImport({ home });
    assert.deepEqual((await importer.list()).sessions.map((s) => s.sessionId).sort(), ['fork', 'm-new', 'm-old', 'main']);
    const current = await importer.prepare({ source: 'mcode', sessionId: 'm-new' });
    assert.match(current.text, /New question[\s\S]*New answer/);
    assert.doesNotMatch(current.text, /Old|execution|abcdefghijklmnop/);
    assert.match((await importer.prepare({ source: 'mcode', sessionId: 'm-old' })).text, /Old answer/);
    const fork = await importer.prepare({ source: 'zcode', sessionId: 'fork' });
    assert.match(fork.text, /fork-user[\s\S]*fork-assistant/);
    assert.doesNotMatch(fork.text, /main-user/);
    for (const [source, sessionId] of [['zcode', 'gone'], ['mcode', 'child']]) {
      await assert.rejects(importer.prepare({ source, sessionId }), /cli-session-not-found/);
    }
    assert.deepEqual(await capture(), before);
  } finally { mini.close(); z.close(); }
});

test('WorkBuddy and CodeBuddy keep distinct histories, extract the actual question and discard injected messages', async (context) => {
  const { home, write } = await fixtures(context);
  const log = (prompt) => [
    { type: 'session-meta', sessionId: 'same-id', cwd: home },
    { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'private injected' }], providerData: { isMeta: true } },
    { type: 'message', role: 'user', content: [{ type: 'input_text', text: prompt }] },
    { type: 'function_call', name: 'read_file', arguments: JSON.stringify({ path: 'file.js', extra: 'private input' }) },
    { type: 'function_call_result', output: { text: 'private result' } },
    { type: 'reasoning', rawContent: [{ type: 'reasoning_text', text: 'private thought' }] },
    { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Answer' }] },
    { type: 'ai-title', aiTitle: 'Real title' },
  ];
  await write(['.workbuddy', 'projects', 'p', 'same-id.jsonl'], log('private context<user_query>Work question</user_query>private'));
  await write(['.workbuddy-ai', 'projects', 'p', 'same-id.jsonl'], log('private context<user_query>Work question</user_query>private'));
  await write(['.codebuddy', 'projects', 'p', 'same-id.jsonl'], log('Code question'));
  await write(['.workbuddy', 'projects', 'p', 'same-id', 'subagents', 'same-id.jsonl'], log('private agent'));
  const importer = createCliImport({ home });
  assert.equal((await importer.list({ query: 'Real title' })).sessions.length, 2);
  for (const [source, word] of [['workbuddy', 'Work'], ['codebuddy', 'Code']]) {
    const input = { source, sessionId: 'same-id' };
    const preview = await importer.prepare(input);
    assert.equal(preview.turns, 1);
    assert.ok(preview.text.includes(word + ' question'));
    assert.match(preview.text, /file\.js[\s\S]*Answer/);
    assert.doesNotMatch(preview.text, /private|user_query/);
    assert.match((await importer.prepare({ ...input, includeThinking: true })).text, /private thought/);
  }
});

test('OpenClaw, Oh My Pi, Grok, Qoder, Cowork and Antigravity use only their own local transcripts', async (context) => {
  const { home, write } = await fixtures(context);
  const history = (id) => [
    { type: 'session', id, cwd: home },
    { type: 'message', id: 'x', parentId: null, message: { role: 'user', content: 'Visible question' } },
    { type: 'message', id: 'y', parentId: 'x', message: { role: 'assistant', content: 'private abandoned' } },
    { type: 'message', id: 'z', parentId: 'x', message: { role: 'assistant', content: [{ type: 'text', text: 'Visible reply' }] } },
  ];
  await write(['.openclaw', 'agents', 'main', 'sessions', 'claw.jsonl'], history('claw'));
  await write(['.openclaw', 'agents', 'main', 'sessions', 'claw.jsonl.deleted.1'], history('deleted'));
  await write(['.omp', 'agent', 'sessions', 'project', 'a.jsonl'], [{ type: 'title', title: 'OMP' }, ...history('omp')]);
  const grok = ['.grok', 'archived_sessions', 'project', 'grok'];
  await write([...grok, 'summary.json'], [{ info: { id: 'grok', cwd: home }, generated_title: 'Grok title' }]);
  await write([...grok, 'chat_history.jsonl'], [{ type: 'user', content: 'Visible question' },
    { type: 'tool', content: 'private output' }, { type: 'assistant', content: 'Visible reply' }]);
  const records = [claude('qoder', home, 'user', 'Visible question'), claude('qoder', home, 'assistant', 'Visible reply')];
  await write(['.qoder-cn', 'projects', 'p', 'qoder.jsonl'], records);
  await write(['.qoder', 'projects', 'p', 'qoder', 'subagents', 'agent-a.jsonl'], records);
  const local = ['.config', 'Claude', 'local-agent-mode-sessions', 'project', 'account'];
  await write([...local, 'local_abc', 'audit.jsonl'], records);
  await write([...local, 'wrong', 'audit.jsonl'], records);
  await write([...local, 'short-folder', 'audit.jsonl'], records);
  await write([...local, 'local_new.json'], [{ sessionId: 'local_new', processName: 'short-folder', cwd: '/sessions/guest' }]);
  await write([...local, 'local_invalid.json'], [{ sessionId: 'local_invalid', processName: '../wrong' }]);
  const brain = ['.gemini', 'antigravity-cli', 'brain'];
  const transcript = await write([...brain, 'agy', '.system_generated', 'logs', 'transcript_full.jsonl'], [
    { type: 'USER_INPUT', step_index: 0, content: '<USER_REQUEST>Visible question</USER_REQUEST>private metadata' },
    { type: 'PLANNER_RESPONSE', step_index: 1, content: 'private draft' },
    { type: 'PLANNER_RESPONSE', step_index: 1, content: 'Visible reply', thinking: 'private thought' },
    { type: 'TOOL_RESULT', source: 'MODEL', step_index: 2, content: 'private output' },
  ]);
  await mkdir(join(home, ...brain, 'linked'));
  await symlink(dirname(dirname(transcript)), join(home, ...brain, 'linked', '.system_generated'), 'junction');
  const importer = createCliImport({ home });
  const { sessions } = await importer.list();
  assert.deepEqual(sessions.map((s) => s.source).sort(), ['agy', 'cowork', 'cowork', 'grokbuild', 'omp', 'openclaw', 'qoder']);
  assert.deepEqual(sessions.filter((s) => s.source === 'cowork').map((s) => s.sessionId).sort(), ['local_abc', 'local_new']);
  for (const { source, sessionId, turns } of sessions) {
    assert.equal(turns, 1, source);
    const preview = await importer.prepare({ source, sessionId });
    assert.match(preview.text, /Visible question[\s\S]*Visible reply/, source);
    assert.doesNotMatch(preview.text, /private/, source);
    if (source === 'cowork') assert.equal(preview.cwd, '');
  }
});

test('orphan scan compares project IDs before limiting, revalidates previews and never changes the originals', async context => {
  const { home, write } = await fixtures(context);
  const record = content => ({ type: 'agent.message.appended', message: { message: { role: 'user', content } } });
  const originals = [];
  for (const workspace of ['removed.1', 'visible', 'archived', 'wrong-id', 'child']) {
    const dir = ['.kimi-code', 'sessions', workspace, 'same-id'];
    originals.push(await write([...dir, 'state.json'], [{ id: workspace === 'wrong-id' ? 'different' : 'same-id',
      cwd: home, title: 'TOKEN=privatevalue123', archived: workspace === 'archived', custom: { session_kind: workspace } }]));
    originals.push(await write([...dir, 'agents', 'main', 'wire.jsonl'], [
      record(workspace + ' PASSWORD=privatevalue123'), record('Second question'),
    ]));
  }
  await write(['.kimi-code', 'sessions', 'index.jsonl'], [{}]);
  await write(['.kimi', 'sessions', 'old', 'legacy', 'context.jsonl'], [{ role: 'user', content: 'legacy' }]);
  const read = () => Promise.all(originals.map(file => readFile(file)));
  const before = await read();
  const importer = createCliImport({ home });
  const visibleIds = ['visible'];
  const { sessions } = await importer.orphans({ visibleIds });
  assert.deepEqual(sessions.map(s => [s.orphanWorkspace, s.sessionId, s.cwd, s.turns]), [['removed.1', 'same-id', home, 2]]);
  assert.doesNotMatch(JSON.stringify(sessions), /privatevalue/);
  const selection = { visibleIds, orphanWorkspace: 'removed.1', sessionId: 'same-id' };
  const preview = await importer.orphans(selection);
  assert.match(preview.text, /removed\.1.*REDACTED/);
  assert.doesNotMatch(preview.text, /privatevalue|visible/);
  const limited = await importer.orphans({ ...selection, maxRecentTurns: 1 });
  assert.equal(limited.turns, 2);
  assert.equal(limited.includedTurns, 1);
  await assert.rejects(importer.orphans({ ...selection, visibleIds: ['removed.1'] }), /not-found/);
  await assert.rejects(importer.orphans({ ...selection, orphanWorkspace: '../visible' }), /not-found/);
  await assert.rejects(importer.orphans({}), /invalid/);
  assert.deepEqual(await read(), before);
});

test('modern Kimi and Gemini logs replay committed active history without stale generations', async (context) => {
  const { home, write } = await fixtures(context);
  const project = ['.kimi-code', 'sessions', 'workspace'];
  const record = (role, text) => ({ type: 'agent.message.appended', message: { message: { role, content: [{ type: 'text', text }] } } });
  for (const id of ['main', 'archived', 'child']) {
    await write([...project, id, 'session-meta', 'state.json'], [{ cwd: home, title: 'Kimi', archived: id === 'archived',
      custom: { session_kind: id } }]);
    await write([...project, id, 'agents', 'main', 'wire.jsonl'], [
      { type: 'context.append_message', message: { role: 'user', content: 'private context copy' } },
      record('user', 'Keep this'), record('assistant', 'private abandoned'),
      { type: 'agent.switched', branch: 'next', base: { branch: 'main', line: 2 } },
      record('assistant', 'Correct reply'),
    ]);
  }
  const gem = ['.gemini', 'tmp', 'hash', 'chats'];
  await write([...gem, 'session-new.json'], [{ sessionId: 'old', messages: [{ type: 'user', content: 'private legacy' }] }]);
  await write([...gem, 'session-new.jsonl'], [
    { sessionId: 'current', projectHash: 'hash' }, { $set: { summary: 'Gemini' } },
    { id: 'u', type: 'user', content: 'Keep this' },
    { id: 'x', type: 'gemini', content: 'private obsolete' },
    { id: 'y', type: 'user', content: 'private ignored' }, { $rewindTo: 'x' },
    { id: 'a', type: 'gemini', content: 'private draft' }, { $patch: { updates: [{ id: 'a', content: 'Correct reply' }] } },
  ]);
  const importer = createCliImport({ home });
  const { sessions } = await importer.list();
  assert.deepEqual(sessions.map((s) => s.sessionId).sort(), ['current', 'main']);
  for (const { source, sessionId } of sessions) {
    const { text, turns } = await importer.prepare({ source, sessionId });
    assert.equal(turns, 1);
    assert.match(text, /Keep this[\s\S]*Correct reply/);
    assert.doesNotMatch(text, /private/);
  }
});

test('DeepSeek Harness selects the highest generation, limits compressed records and ignores replacements and tool output', async (context) => {
  const { home, write } = await fixtures(context);
  const { zstdCompressSync } = await import('node:zlib');
  const session = ['.dsh', 'sessions', 'p', 'test'];
  const rows = [
    { type: 'session', id: 'test', cwd: home },
    { type: 'user/message', data: { id: 'q', source: { kind: 'user' }, content: [{ type: 'text', text: 'Active prompt' }] } },
    { type: 'user/message', surfaceOp: { op: 'replace' }, data: { id: 'r', content: 'private replaced' } },
    { type: 'assistant/message', data: { message: { id: 'a', content: [
      { type: 'text', text: 'Active answer' }, { type: 'tool-call', name: 'read', arguments: '{"path":"src/a.js"}' },
    ] } } },
    { type: 'tool/result', data: { message: { content: 'private result' } } },
  ];
  await write([...session, 'session.v2.jsonl'], [rows[0], { type: 'user/message', data: { content: 'private older' } }]);
  await write([...session, 'session.v10.jsonl'], rows);
  const importer = createCliImport({ home });
  async function verify() {
    const { sessions } = await importer.list({ source: 'dsh' });
    assert.equal(sessions.length, 1);
    const { text } = await importer.prepare({ source: 'dsh', sessionId: 'test' });
    assert.match(text, /src\/a\.js[\s\S]*Active prompt[\s\S]*Active answer/);
    assert.doesNotMatch(text, /private/);
  }
  await verify();
  if (zstdCompressSync) {
    const path = join(home, ...session, 'session.v11.jsonl.zstd');
    await writeFile(path, Buffer.concat(rows.map((row) => zstdCompressSync(JSON.stringify(row) + '\n'))));
    await verify();
    await writeFile(path, Buffer.from('broken'));
    assert.deepEqual((await importer.list({ source: 'dsh' })).sessions, []);
    const block = zstdCompressSync(Buffer.alloc(1024 * 1024, 32));
    await writeFile(path, Buffer.concat([zstdCompressSync(rows.map((row) => JSON.stringify(row)).join('\n') + '\n'),
      ...Array(65).fill(block)]));
    await assert.rejects(importer.prepare({ source: 'dsh', sessionId: 'test' }), /cli-session-not-found/);
  }
});

test('OpenCode reads only matching legacy JSON parts, prefers the database and rejects paths supplied by records', async (context) => {
  const { home, write } = await fixtures(context);
  const storage = ['.local', 'share', 'opencode', 'storage'];
  const session = (id, title) => write([...storage, 'session', 'project', id + '.json'], [{ id, title, directory: home }]);
  await session('ses_legacy', 'Legacy export');
  await session('ses_bad', 'Wrong message');
  await session('ses_same', 'Obsolete JSON');
  for (const [id, role, created] of [['msg_1', 'user', 1], ['msg_2', 'assistant', 2]]) {
    await write([...storage, 'message', 'ses_legacy', id + '.json'], [{ id, role, time: { created } }]);
    await write([...storage, 'part', id, 'prt_1.json'], [{ type: 'text', text: 'Visible ' + role, messageID: id }]);
    await write([...storage, 'part', id, 'prt_2.json'], [{ type: 'text', text: 'private', sessionID: 'other' }]);
    await write([...storage, 'part', id, 'prt_3.json'], [{ type: 'text', text: 'private', synthetic: true }]);
  }
  await write([...storage, 'message', 'ses_bad', 'msg_3.json'], [{ id: '../msg_1', role: 'user' }]);
  await write([...storage, 'message', 'ses_same', 'msg_4.json'], [{ id: 'msg_4', role: 'user' }]);
  await write([...storage, 'part', 'msg_4', 'prt_1.json'], [{ type: 'text', text: 'Obsolete JSON' }]);
  const importer = createCliImport({ home });
  const source = 'opencode';
  assert.equal((await importer.list({ source, query: 'ses_legacy' })).sessions.length, 1);
  const preview = await importer.prepare({ source, sessionId: 'ses_legacy' });
  assert.match(preview.text, /Visible user[\s\S]+Visible assistant/);
  assert.doesNotMatch(preview.text, /private/);
  await assert.rejects(importer.prepare({ source, sessionId: 'ses_bad' }), /cli-session-not-found/);
  const sqlite = await import('node:sqlite').catch(() => null);
  if (!sqlite) return;
  const db = new sqlite.DatabaseSync(join(home, '.local', 'share', 'opencode', 'opencode.db'));
  try {
    db.exec("CREATE TABLE session_v2 (id, title, directory, time_updated);" +
      "CREATE TABLE session_message (id, session_id, type, seq, data);" +
      "INSERT INTO session_v2 VALUES ('ses_same', 'Current', '/project', 1);");
    db.prepare("INSERT INTO session_message VALUES ('x','ses_same','user',1,?)").run(JSON.stringify({ text: 'Database prompt' }));
    assert.deepEqual((await importer.list({ source, query: 'Obsolete JSON' })).sessions, []);
    assert.match((await importer.prepare({ source, sessionId: 'ses_same' })).text, /Database prompt/);
  } finally { db.close(); }
});

test('CLI import routes are authenticated and independent of Remote Control', async (context) => {
  const { root, home, codexHome, write } = await fixtures(context);
  await write(['.claude', 'projects', 'alpha', 'alpha-session.jsonl'], [claude('alpha-session', root, 'user', 'Local fixture')]);
  const stateDir = join(root, 'xtools');
  const host = await startControlHost({ stateDir, monitorUpdates: false, cliImportOptions: { home, codexHome } });
  const url = 'http://127.0.0.1:' + host.endpoint.port;
  const headers = { authorization: 'Bearer ' + host.endpoint.secret, origin: 'app://renderer', 'content-type': 'application/json' };
  const post = (path, value) => fetch(url + path, { headers, method: 'POST', body: JSON.stringify(value) });
  try {
    assert.equal((await fetch(url + '/cli-import/sessions')).status, 403);
    assert.equal((await fetch(url + '/cli-import/sessions', { headers: { origin: 'app://renderer' } })).status, 401);
    const settings = setFeatureMode(featurePreset(), 'remote.core', 'off');
    assert.equal((await post('/features', settings)).status, 200);
    assert.equal((await (await fetch(url + '/cli-import/sessions', { headers })).json()).sessions.length, 1);
    const prepared = await post('/cli-import/prepare', { source: 'claude', sessionId: 'alpha-session' });
    assert.equal(prepared.status, 200);
    assert.match((await prepared.json()).text, /Local fixture/);
    assert.equal((await post('/cli-import/prepare', { source: 'claude', sessionId: '../../other' })).status, 400);
    assert.deepEqual(await (await post('/cli-import/orphans', { visibleIds: [] })).json(), { sessions: [] });
    assert.equal((await post('/features', setFeatureMode(settings, 'chat.orphan-sessions', 'off'))).status, 200);
    assert.equal((await post('/cli-import/orphans', { visibleIds: [] })).status, 403);
    assert.equal((await post('/features', setFeatureMode(settings, 'chat.orphan-sessions', 'on'))).status, 200);
    assert.deepEqual(await (await post('/cli-import/orphans', { visibleIds: [] })).json(), { sessions: [] });
    assert.equal((await post('/features', setFeatureMode(settings, 'chat.cli-import', 'off'))).status, 200);
    assert.equal((await post('/cli-import/orphans', { visibleIds: [] })).status, 403);
    assert.equal((await fetch(url + '/cli-import/sessions', { headers })).status, 403);
  } finally {
    await host.close();
  }
  await setSafeMode(stateDir, true);
  assert.equal(await startControlHost({ stateDir, monitorUpdates: false, cliImportOptions: { home, codexHome } }), null);
});

test('handoff limits and file paths follow the selected turns', async context => {
  const { home, write } = await fixtures(context);
  const id = 'turn-limits';
  await write(['.claude', 'projects', 'demo', id + '.jsonl'], [
    claude(id, home, 'user', 'old request'),
    claude(id, home, 'assistant', [{ type: 'tool_use', name: 'Read', input: { file_path: 'early.txt' } }]),
    claude(id, home, 'user', 'keep my question'),
    ...Array.from({ length: 15 }, (_, i) => claude(id, home, 'assistant', 'answer-' + i + '-')),
    claude(id, home, 'assistant', [{ type: 'tool_use', name: 'Write', input: { file_path: 'latest.txt' } }]),
    claude(id, home, 'assistant', 'x'.repeat(8500)),
  ]);
  const api = createCliImport({ home });
  const input = { source: 'claude', sessionId: id, maxRecentTurns: 1, language: 'en' };
  const recent = await api.prepare(input);
  assert.ok(recent.truncated);
  assert.deepEqual(recent.omissions.sort(), ['message', 'parts', 'turns']);
  assert.doesNotMatch(recent.text, /early.txt|Read ×|answer-0-/);
  assert.match(recent.text, /latest.txt[\s\S]+keep my question[\s\S]+answer-14-/);
  const noPaths = await api.prepare({ ...input, includeFilePaths: false });
  assert.doesNotMatch(noPaths.text, /latest.txt|early.txt/);
  assert.match(noPaths.text, /Write × 1/);
  const all = await api.prepare({ ...input, maxRecentTurns: 12 });
  assert.deepEqual(all.omissions.sort(), ['message', 'parts']);
  await assert.rejects(api.prepare({ ...input, includeFilePaths: 'false' }), /invalid-cli-import/);
});

test('an oversized turn keeps its question and latest answer, excluding evicted paths and tools', async context => {
  const { home, write } = await fixtures(context);
  const id = 'size-budget';
  await write(['.claude', 'projects', 'demo', id + '.jsonl'], [
    claude(id, home, 'user', 'old request'),
    claude(id, home, 'assistant', [{ type: 'tool_use', name: 'Read', input: { file_path: 'evicted.txt' } }]),
    claude(id, home, 'user', 'preserve this question'),
    ...Array.from({ length: 12 }, (_, i) => claude(id, home, 'assistant', 'x'.repeat(7900) + ' answer-' + i)),
  ]);
  const result = await createCliImport({ home }).prepare({ source: 'claude', sessionId: id });
  assert.deepEqual(result.omissions, ['size']);
  assert.equal(result.includedTurns, 1);
  assert.ok(result.text.length <= 80_000);
  assert.match(result.text, /preserve this question[\s\S]*answer-11$/);
  assert.doesNotMatch(result.text, /old request|evicted\.txt|Read ×/);
});
