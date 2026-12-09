import assert from 'node:assert/strict';
import test from 'node:test';
import { importCliSession } from '../src/cli-import-session.mjs';
import { remoteHost, remoteId } from '../src/remote-identity.mjs';

function desktop({ supported = true, disabledSend = false, occupied = false, rejectDirectory = false } = {}) {
  const directory = 'C:/fixture/project';
  const calls = [];
  const attachments = [];
  let id;
  let clicks = 0;
  let focused = false;
  let shown = false;
  const composer = {
    querySelector(selector) {
      assert.equal(selector, 'button.send:not(:disabled)');
      return disabledSend ? null : { getClientRects: () => [{}], click() { clicks++; } };
    },
  };
  const editor = {
    textContent: occupied ? 'User draft' : '',
    getClientRects: () => [{}],
    closest: () => composer,
  };
  const pane = {
    props: {},
    type: { __name: 'ConversationPane' },
    exposed: supported ? {
      isComposerEmpty: () => !editor.textContent,
      loadComposerForEdit(text, files) {
        editor.textContent = text;
        attachments.push(...files);
        return true;
      },
      focusComposer() { focused = true; },
    } : null,
    subTree: { el: {
      querySelectorAll: (selector) => selector.includes('ProseMirror') ? [editor] : attachments.map(({ name }) => ({ textContent: name })),
    } },
  };
  const app = { _vnode: { component: pane } };
  const window = {
    location: { href: 'app://renderer/?kimi_origin=http://127.0.0.1:8123', pathname: '/' },
    localStorage: { getItem: () => JSON.stringify({ version: 1, expiresAt: Date.now() + 60_000, credential: 'fixture' }) },
    Blob, FormData,
  };
  const nativeFetch = async (url, options) => {
    assert.equal(url.origin, 'http://127.0.0.1:8123');
    assert.equal(options.headers.authorization, 'Bearer fixture');
    calls.push({ path: url.pathname, ...options });
    switch (url.pathname) {
    case '/api/v1/fs:browse':
      assert.equal(url.searchParams.get('path'), directory);
      return rejectDirectory ? Response.json({ code: 40001 }) : Response.json({ code: 0, data: { path: directory } });
    case '/api/v1/sessions':
      return Response.json({ code: 0, data: { id: 'new-session', cwd: directory, environment_id: 'local' } });
    case '/api/v1/files':
      assert.equal(options.body.get('file').name, 'session-handoff.md');
      assert.equal(await options.body.get('file').text(), 'Fixture transcript');
      return Response.json({ code: 0, data: { id: 'fixture-file', name: 'session-handoff.md', media_type: 'text/markdown', size: 18 } });
    default:
      assert.fail('Unexpected KAP operation: ' + url.pathname);
    }
  };
  return {
    directory, calls, attachments, editor,
    clicks: () => clicks, focused: () => focused,
    import(extra = {}) {
      return importCliSession(window, app, {
        prepared: { title: 'Fixture', text: 'Fixture transcript', mode: 'draft' }, directory,
        workspaces: { workspaces: [{ id: 'remote', root: directory, hostId: 'remote-host' }, { id: 'native-project', root: directory }] },
        language: 'en', nativeFetch, activeSession: () => id, showChat() { shown = true; },
        openSession(selected) {
          assert.equal(shown, true);
          id = pane.props.sessionId = selected;
          window.location.pathname = '/sessions/' + selected;
        },
        ...extra,
      });
    },
  };
}

test('creates a local session through KAP, reuses its project and leaves a focused draft by default', async () => {
  const fixture = desktop();
  assert.deepEqual(await fixture.import(), { id: 'new-session', status: 'draft' });
  assert.deepEqual(JSON.parse(fixture.calls[1].body), {
    workspace_id: 'native-project', metadata: { cwd: fixture.directory }, environment_id: 'local', title: 'Fixture',
  });
  assert.equal(fixture.calls.length, 2);
  assert.match(fixture.editor.textContent, /Fixture transcript/);
  assert.equal(fixture.focused(), true);
  assert.equal(fixture.clicks(), 0);
});

test('binds the uploaded Markdown by file ID and sends only on explicit opt-in', async () => {
  for (const sendImmediately of [false, true]) {
    const fixture = desktop();
    const result = await fixture.import({ prepared: { title: 'Fixture', text: 'Fixture transcript', mode: 'attachment' }, sendImmediately });
    assert.deepEqual(fixture.attachments, [{ kind: 'file', fileId: 'fixture-file', name: 'session-handoff.md', size: 18, mediaType: 'text/markdown' }]);
    assert.equal(fixture.calls.at(-1).path, '/api/v1/files');
    assert.doesNotMatch(fixture.editor.textContent, /Fixture transcript/);
    assert.equal(result.status, sendImmediately ? 'submitted' : 'draft');
    assert.equal(fixture.clicks(), Number(sendImmediately));
  }
});

test('preserves an existing draft, handles native send gating, and rejects an invalid destination before creating', async () => {
  const occupied = desktop({ occupied: true });
  assert.deepEqual(await occupied.import(), { id: 'new-session', status: 'fallback' });
  assert.equal(occupied.editor.textContent, 'User draft');
  const gated = desktop({ disabledSend: true });
  assert.equal((await gated.import({ sendImmediately: true })).status, 'draft-needs-send');
  assert.equal(gated.clicks(), 0);
  const invalid = desktop({ rejectDirectory: true });
  await assert.rejects(invalid.import(), { message: 'invalid-import-directory' });
  assert.deepEqual(invalid.calls.map(({ path }) => path), ['/api/v1/fs:browse']);
});

test('uses the selected host for session creation and the forced Markdown attachment', async () => {
  const fixture = desktop();
  const host = remoteHost('fixture', 'second');
  const project = remoteId(host, 'shared-project');
  const id = remoteId(host, 'new-session');
  const file = remoteId(host, 'attachment');
  const calls = [];
  const result = await fixture.import({ host, workspace: project, nativeFetch: () => assert.fail('used local KAP'),
    async remoteRequest(target, path, input) {
      assert.equal(target, host);
      calls.push(path);
      if (path === '/workspaces') return { items: [{ id: project }] };
      if (path === '/sessions') {
        assert.deepEqual(input.body, { workspace_id: project, title: 'Fixture' });
        return { id, workspace_id: project };
      }
      assert.equal(path, '/files');
      assert.equal(await input.form.get('file').text(), 'Fixture transcript');
      return { id: file, name: 'session-handoff.md' };
    },
  });
  assert.deepEqual(calls, ['/workspaces', '/sessions', '/files']);
  assert.deepEqual(result, { id, status: 'draft' });
  assert.equal(fixture.attachments[0].fileId, file);
  assert.equal(fixture.focused(), true);
  assert.equal(fixture.clicks(), 0);
});

test('derives a standalone directory on the selected remote and rejects another host’s project', async () => {
  const fixture = desktop();
  const host = remoteHost('fixture', 'linux');
  const elsewhere = remoteId(remoteHost('fixture', 'elsewhere'), 'same-project');
  const id = remoteId(host, 'standalone-session');
  const expected = '/home/fixture/.kimi-code-xtools-standalone';
  const calls = [];
  const request = async (target, path, input) => {
    assert.equal(target, host);
    calls.push(path.split('?')[0]);
    if (path === '/workspaces') return { items: [{ id: elsewhere }] };
    if (path === '/fs:home') return { home: '/home/fixture' };
    if (path.startsWith('/fs:browse?')) {
      assert.equal(new URL(path, 'http://local').searchParams.get('path'), expected);
      throw Object.assign(new Error('missing'), { code: 40409 });
    }
    if (path === '/fs:mkdir') {
      assert.deepEqual(input.body, { path: expected });
      return { path: expected };
    }
    if (path === '/sessions') {
      assert.deepEqual(input.body, { workspace_root: expected, environment_id: 'local', title: 'Fixture' });
      return { id, workspace_root: expected };
    }
    return { id: remoteId(host, 'file'), name: 'session-handoff.md' };
  };
  await assert.rejects(fixture.import({ host, workspace: elsewhere, remoteRequest: request }), { message: 'remote-import-project' });
  assert.deepEqual(calls, ['/workspaces']);
  calls.length = 0;
  assert.deepEqual(await fixture.import({ host, standalone: true, remoteRequest: request }), { id, status: 'draft' });
  assert.deepEqual(calls, ['/workspaces', '/fs:home', '/fs:browse', '/fs:mkdir', '/sessions', '/files']);
  assert.deepEqual(fixture.calls, []);
});
