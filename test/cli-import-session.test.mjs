import assert from 'node:assert/strict';
import test from 'node:test';
import { importCliSession } from '../src/cli-import-session.mjs';
import { orphanTargets } from '../src/cli-import-page.mjs';
import { remoteHost, remoteId } from '../src/remote-identity.mjs';

function desktop({ supported = true, disabledSend = false, occupied = false, rejectDirectory = false,
  returnedWorkspace, returnedId = 'new-session', rejectUpload = false } = {}) {
  const directory = 'C:/fixture/project';
  const calls = [];
  const attachments = [];
  let id;
  let clicks = 0;
  let focused = false;
  let shown = false;
  const send = { getClientRects: () => [{}], click() { clicks++; } };
  const composer = {
    querySelector(selector) {
      assert.equal(selector, 'button.send:not(:disabled)');
      return (typeof disabledSend === 'function' ? disabledSend() : disabledSend) ? null : send;
    },
  };
  const editor = {
    textContent: occupied ? 'User draft' : '',
    getClientRects: () => [{}],
    closest: () => composer,
  };
  const entries = () => attachments.map((file, i) => ({ ...file, attId: String(i + 1) }));
  const doc = () => ({ type: 'doc', content: editor.textContent.split('\n').map((text, i) => ({
    type: 'paragraph', content: [{ type: 'text', text }, ...(i ? [] : entries().map(attrs => ({ type: 'attachment', attrs })))],
  })) });
  editor.pmViewDesc = { node: { toJSON: doc } };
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
      querySelectorAll: (selector) => selector.includes('ProseMirror') ? [editor] : entries().map(({ name, attId }) => ({ textContent: name, dataset: { attachmentId: attId } })),
    } },
  };
  const app = { _vnode: { component: pane } };
  const window = {
    location: { href: 'app://renderer/?kimi_origin=http://127.0.0.1:8123', pathname: '/' },
    localStorage: { getItem: key => key === 'kimi-web.draft-snapshot.' + id
      ? JSON.stringify({ version: 1, doc: doc(), attachments: entries(), attachmentOrder: entries().map(e => e.attId) })
      : JSON.stringify({ version: 1, expiresAt: Date.now() + 60_000, credential: 'fixture' }) },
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
      return Response.json({ code: 0, data: { id: returnedId, cwd: directory, environment_id: 'local', workspace_id: returnedWorkspace } });
    case '/api/v1/files':
      assert.equal(options.body.get('file').name, 'session-handoff.md');
      assert.equal(await options.body.get('file').text(), 'Fixture transcript');
      if (rejectUpload) return Response.json({ code: 40001 }, { status: 400 });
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

test('orphan handoff targets only the current or matching registered local project and leaves a draft', async () => {
  const fixture = desktop({ returnedWorkspace: 'native-project' });
  const items = [{ id: 'native-project', root: fixture.directory }, { id: 'ssh', hostId: 'other', root: fixture.directory },
    { id: 'other', root: '/Home' }, { id: 'active', root: '/current' }, { id: 'stale', root: fixture.directory }];
  const view = { items, activeId: 'active' };
  const registered = items.slice(0, -1);
  assert.deepEqual(orphanTargets({ cwd: 'c:\\FIXTURE\\project\\' }, view, registered).map(t => t.id), ['native-project', 'active']);
  assert.deepEqual(orphanTargets({ cwd: '/home' }, view, registered).map(t => t.id), ['active']);
  assert.deepEqual(await fixture.import({ sourceId: 'original', workspace: 'native-project' }), { id: 'new-session', status: 'draft' });
  assert.equal(fixture.clicks(), 0);
  assert.equal(fixture.focused(), true);
  assert.match(fixture.editor.textContent, /Fixture transcript/);
  await assert.rejects(fixture.import({ sourceId: 'original', workspace: 'removed' }), /project-unavailable/);
});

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

test('a project copy verifies the selected project even when a different project has the same path', async () => {
  const fixture = desktop({ returnedWorkspace: 'selected-project' });
  const options = {
    sourceId: 'original', workspace: 'selected-project', sendImmediately: true,
    workspaces: { workspaces: ['other-project', 'selected-project'].map((id) => ({ id, root: fixture.directory })) },
  };
  const draft = desktop({ returnedWorkspace: 'selected-project' });
  assert.deepEqual(await draft.import({ ...options, sendImmediately: false }), { id: 'new-session', status: 'draft' });
  assert.equal(draft.clicks(), 0);
  assert.match(draft.editor.textContent, /another project[\s\S]*Fixture transcript/);
  assert.deepEqual(await fixture.import(options), { id: 'new-session', status: 'submitted' });
  assert.equal(JSON.parse(fixture.calls.at(-1).body).workspace_id, 'selected-project');
  assert.equal(fixture.clicks(), 1);
  assert.match(fixture.editor.textContent, /another project[\s\S]*Fixture transcript/);
  const wrong = desktop({ returnedWorkspace: 'other-project' });
  await assert.rejects(wrong.import(options), { message: 'import-session-create-failed' });
  assert.equal(wrong.clicks(), 0);
  const source = desktop({ returnedWorkspace: 'selected-project', returnedId: 'original' });
  await assert.rejects(source.import(options), { message: 'import-session-create-failed' });
  assert.equal(source.clicks(), 0);
});

test('a failed project copy attachment does not create a session or submit a prompt', async () => {
  const fixture = desktop({ rejectUpload: true });
  await assert.rejects(fixture.import({ sourceId: 'original', workspace: 'native-project', sendImmediately: true,
    prepared: { title: 'Fixture', text: 'Fixture transcript', mode: 'attachment' },
  }), { message: 'import-attachment-failed' });
  assert.deepEqual(fixture.calls.map(({ path }) => path), ['/api/v1/fs:browse', '/api/v1/files']);
  assert.equal(fixture.clicks(), 0);
});

test('a project copy waits for the native send button after an attachment appears', async () => {
  let checks = 0;
  const fixture = desktop({ returnedWorkspace: 'native-project', disabledSend: () => ++checks === 1 });
  assert.deepEqual(await fixture.import({ sourceId: 'original', workspace: 'native-project', sendImmediately: true,
    prepared: { title: 'Fixture', text: 'Fixture transcript', mode: 'attachment' },
  }), { id: 'new-session', status: 'submitted' });
  assert.equal(fixture.clicks(), 1);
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

test('a remote project copy checks the chosen directory before upload and sends only in the returned scoped session', async () => {
  const fixture = desktop();
  const host = remoteHost('fixture', 'selected');
  const workspace = remoteId(host, 'project');
  const id = remoteId(host, 'new-session');
  const calls = [];
  const directory = '/projects/selected';
  const options = { sourceId: 'original', host, workspace, directory, sendImmediately: true,
    nativeFetch: () => assert.fail('used local KAP'),
    async remoteRequest(owner, path, input) {
      assert.equal(owner, host);
      calls.push(path);
      if (path === '/workspaces') return { items: [{ id: workspace, root: directory }] };
      if (path === '/sessions') {
        assert.equal(input.body.workspace_id, workspace);
        return { id, workspace_id: workspace, cwd: directory };
      }
      assert.equal(path, '/files');
      assert.equal(await input.form.get('file').text(), 'Fixture transcript');
      return { id: remoteId(host, 'handoff'), name: 'session-handoff.md' };
    },
  };
  await assert.rejects(fixture.import({ ...options, directory: '/projects/stale' }), { message: 'remote-import-project' });
  assert.deepEqual(calls.splice(0), ['/workspaces']);
  const draft = desktop();
  assert.deepEqual(await draft.import({ ...options, sendImmediately: false }), { id, status: 'draft' });
  assert.deepEqual(calls.splice(0), ['/workspaces', '/files', '/sessions']);
  assert.equal(draft.clicks(), 0);
  const patch = desktop();
  const transfer = { ...options, sourceId: remoteId(host, 'session_parent'), parallelPatch: true };
  await assert.rejects(patch.import(transfer), /invalid-cli-import/);
  await assert.rejects(patch.import({ ...transfer, sendImmediately: false, sourceId: 'local' }), /invalid-cli-import/);
  assert.deepEqual(await patch.import({ ...transfer, sendImmediately: false }), { id, status: 'draft' });
  assert.deepEqual(calls.splice(0), ['/workspaces', '/files', '/sessions']);
  assert.match(patch.editor.textContent, /attached Parallel patch/);
  assert.equal(patch.clicks(), 0);
  assert.deepEqual(await fixture.import(options), { id, status: 'submitted' });
  assert.deepEqual(calls, ['/workspaces', '/files', '/sessions']);
  assert.equal(fixture.clicks(), 1);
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

test('a missing line or extra text cannot pass complete draft verification', async () => {
  const fixture = desktop();
  let value = '';
  Object.defineProperty(fixture.editor, 'textContent', {
    get: () => value, set: text => { value = text.replace('middle', ''); },
  });
  const result = await fixture.import({ sendImmediately: true,
    prepared: { title: 'Fixture', text: 'first\nmiddle\nlast', mode: 'draft' } });
  assert.equal(result.status, 'fallback');
  assert.equal(fixture.clicks(), 0);
});

test('handoff rechecks the exact upload before dispatch and never retries after drift', async () => {
  for (const mutate of [
    f => f.attachments.pop(),
    f => { f.attachments[0].comment = 'a manual annotation'; },
    f => { f.attachments[0].fileId = 'same-name-different-file'; },
    f => f.attachments.push({ ...f.attachments[0], fileId: 'extra' }),
    f => { f.editor.textContent += ' user edited'; },
    f => { f.editor.pmViewDesc = null; },
  ]) {
    const fixture = desktop({ returnedWorkspace: 'native-project', disabledSend() { mutate(fixture); return true; } });
    const result = await fixture.import({ sourceId: 'original', workspace: 'native-project', sendImmediately: true,
      prepared: { title: 'Fixture', text: 'Fixture transcript', mode: 'attachment' } });
    assert.equal(result.status, 'draft-needs-send');
    assert.equal(fixture.clicks(), 0);
  }
});
