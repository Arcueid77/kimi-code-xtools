import assert from 'node:assert/strict';
import test from 'node:test';
import { insertAtCaret } from '../src/prompt-snippets.mjs';
import { referenceCandidates, recentPaths, sameProject } from '../src/project-references.mjs';
import { remoteHost, remoteId } from '../src/remote-identity.mjs';

const target = { root: 'D:\\Work', id: 'p' };
const session = { id: 'old', workspace_id: 'p', cwd: 'D:/Work/src' };
const write = (path, day) => ({ type: 'tool_call', name: 'Write', created_at: '2026-01-0' + day, input: { path } });
const turns = [{ items: [write('d:/work/test.txt', 2), write('demo.md', 1), write('D:/Work/SRC/Demo.md', 3),
  write('d:/work2/out', 5), write('..\\other', 6), write('D:/Work/../other', 7), write('D:/Work/.env', 8)] }];

test('recent tools resolve against session cwd, fold Windows case and reject escapes', () => {
  assert.deepEqual(recentPaths(target, [{ session, turns }]), ['SRC/Demo.md', 'test.txt']);
  const unix = { ...target, root: '/src' };
  assert.deepEqual(recentPaths(unix, [{ session: { ...session, cwd: '/src' },
    turns: [{ items: [write('a', 3), write('A', 2), write('/Src/no', 1)] }] }]), ['a', 'A']);
});

test('only sessions of the selected workspace and device are read, missing files are skipped', async () => {
  const host = remoteHost('acc', 'pc');
  const project = { id: remoteId(host, 'p'), host, root: target.root };
  const owned = { ...session, id: remoteId(host, session.id), host_id: host, workspace_id: project.id };
  assert.ok(!sameProject(project, session));
  assert.ok(!sameProject(project, { ...owned, workspace_root: 'D:/Work2' }));
  const result = await referenceCandidates(project, {
    listConversations: async options => {
      assert.equal(options.workspace, project.id);
      assert.equal(options.host, host);
      return { items: [owned, session, { ...owned, host_id: 'ssh' }, { ...owned, workspace_id: 'other' },
        { ...owned, id: remoteId(remoteHost('acc', 'other'), session.id) }] };
    },
    readTurnPage: async id => { assert.equal(id, owned.id); return { turns }; },
  }, async ({ action, path }) => {
    assert.equal(action, 'exists');
    if (path === 'test.txt') throw new Error('missing');
    return { exists: true };
  }, new AbortController().signal);
  assert.deepEqual(result, { paths: ['SRC/Demo.md'], incomplete: true });
});

test('insert the reference after the selection without replacing draft text', () => {
  let text = 'before after';
  let collapsed;
  const range = { collapse(end) { assert.equal(end, false); collapsed = true; } };
  const editor = { isConnected: true, isContentEditable: true, getClientRects: () => [1], contains: () => true,
    focus() {}, ownerDocument: { getSelection: () => ({ removeAllRanges() {}, addRange: r => assert.equal(r, range) }),
      execCommand(command, _, value) {
        assert.equal(command, 'insertText');
        assert.equal(collapsed, true);
        text = text.slice(0, 7) + value + text.slice(7);
        return true;
      } } };
  assert.ok(insertAtCaret(editor, range, '@src/a.js '));
  assert.equal(text, 'before @src/a.js after');
  assert.equal(insertAtCaret({ ...editor, isConnected: false }, range, 'oops'), false);
});
