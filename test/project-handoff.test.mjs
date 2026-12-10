import assert from 'node:assert/strict';
import test from 'node:test';
import { prepareProjectHandoff, projectCopyTargets } from '../src/project-handoff.mjs';
import { remoteHost, remoteId } from '../src/remote-identity.mjs';

test('copy destinations keep the selected device and workspace identity and exclude the source project', () => {
  const ready = remoteHost('fixture', 'ready');
  const offline = remoteHost('fixture', 'offline');
  const readyId = remoteId(ready, 'same-id');
  const projects = { workspaces: [
    { id: 'original', root: 'C:/test/original', name: 'Original' },
    { id: 'same-id', root: 'C:/test/destination', name: 'Shared' },
    { id: 'ssh', root: '/same', name: 'SSH', hostId: 'native-ssh' },
  ] };
  const targets = [
    { id: ready, name: 'Ready', attachments: true, projects: [
      { id: readyId, root: '/same', name: 'Shared' }, { id: remoteId(offline, 'same-id'), root: '/same', name: 'Invalid' },
    ] },
    { id: offline, name: 'Offline', attachments: false, projects: [{ id: remoteId(offline, 'same-id'), root: '/same' }] },
  ];
  assert.deepEqual(projectCopyTargets(projects, targets, { id: 'source', workspaceId: 'original' }, 'Local'), [
    { id: 'same-id', root: 'C:/test/destination', label: 'Local · Shared', host: undefined },
    { id: readyId, root: '/same', label: 'Ready · Shared', host: ready },
  ]);
  assert.ok(!projectCopyTargets(projects, targets,
    { id: remoteId(ready, 'source'), workspaceId: readyId }, 'Local').some((item) => item.id === readyId));
});

test('handoff reads the selected conversation in page order, copies only dialogue, and masks detected secrets', async () => {
  const pages = new Map([
    [undefined, { has_more: true, turns: [{ ordinal: 3, items: [
      { type: 'tool_call', text: 'internal tool output' }, { type: 'assistant_message', text: 'Last answer' },
    ] }] }],
    [3, { has_more: false, turns: [{ ordinal: 1, items: [
      { type: 'user_message', text: 'First question', attachments: [{ name: 'source-file.txt' }] },
      { type: 'assistant_message', text: 'PASSWORD=synthetic-credential' },
    ] }] }],
  ]);
  const signal = new AbortController().signal;
  const prepared = await prepareProjectHandoff({ id: 'selected-row', title: 'TOKEN=fixture-title' }, {
    language: 'en', signal, readTurns(id, cursor, suppliedSignal) {
      assert.equal(id, 'selected-row');
      assert.equal(suppliedSignal, signal);
      return pages.get(cursor);
    },
  });
  assert.equal(prepared.mode, 'draft');
  assert.equal(prepared.redacted, true);
  assert.match(prepared.title, /\[REDACTED:assignment\]/);
  assert.match(prepared.text, /First question[\s\S]*REDACTED[\s\S]*Last answer/);
  assert.doesNotMatch(prepared.text, /synthetic-credential|fixture-title|internal tool output|source-file/);
});

test('empty and oversized transcripts fail before submission while long supported text uses an attachment', async () => {
  const prepare = (text) => prepareProjectHandoff({ id: 'source' }, { language: 'zh', readTurns: () => ({
    turns: [{ ordinal: 1, items: [{ type: 'user_message', text }] }],
  }) });
  await assert.rejects(prepare(''), { message: 'session-export-empty' });
  await assert.rejects(prepare('测'.repeat(200_000)), { message: 'session-export-too-large' });
  assert.equal((await prepare('x'.repeat(11_000))).mode, 'attachment');
});
