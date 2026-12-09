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
  assert.match(handoff.text, /Read src\/settings\.js/);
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
    assert.equal((await post('/features', setFeatureMode(settings, 'chat.cli-import', 'off'))).status, 200);
    assert.equal((await fetch(url + '/cli-import/sessions', { headers })).status, 403);
  } finally {
    await host.close();
  }
  await setSafeMode(stateDir, true);
  assert.equal(await startControlHost({ stateDir, monitorUpdates: false, cliImportOptions: { home, codexHome } }), null);
});
