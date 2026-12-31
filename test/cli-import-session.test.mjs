import assert from 'node:assert/strict';
import test from 'node:test';
import { importCliSession } from '../src/cli-import-session.mjs';
import { importDeliveryNotice, orphanTargets } from '../src/cli-import-page.mjs';
import { remoteHost, remoteId, remoteIdOrigin } from '../src/remote-identity.mjs';
import { createPatchManager } from '../src/patch-manager.mjs';

function desktop({ supported = true, disabledSend = false, occupied = false, rejectDirectory = false,
  returnedWorkspace, returnedId = 'new-session', rejectUpload = false, afterWrite, reply, changeBody,
  legacy = false, noRequest = false } = {}) {
  const directory = 'C:/fixture/project';
  const calls = [];
  const attachments = [];
  let id;
  let clicks = 0;
  let focused = false;
  let shown = false;
  const logs = [], requests = [];
  const sessions = { sessions: [] };
  let writes = 0;
  const send = { getClientRects: () => [{}], click() {
    clicks++;
    if (noRequest) return;
    const remote = remoteIdOrigin(id);
    const path = remote ? '/hosts/' + remote.host + '/proxy/api/v1/sessions/' + remote.id : '/sessions/' + id;
    const content = [{ type: 'text', text: editor.textContent }, ...entries().map(item => ({ type: 'file', file_id: item.fileId }))];
    const body = legacy ? { content, prompt_id: 'prompt-1' } : { content, metadata: { kimi_code_composer: snapshot() } };
    changeBody?.(body);
    void window.fetch('http://127.0.0.1:8123/api/v1' + path + (legacy ? '/prompts' : '/prompts/prompt-1'),
      { method: legacy ? 'POST' : 'PUT', body: JSON.stringify(body) }).catch(() => {});
  } };
  const composer = {
    querySelector(selector) {
      assert.equal(selector, 'button.send:not(:disabled)');
      return (typeof disabledSend === 'function' ? disabledSend() : disabledSend) ? null : send;
    },
  };
  let editor = {
    textContent: occupied ? 'User draft' : '',
    getClientRects: () => [{}],
    closest: () => composer,
  };
  const entries = () => attachments.map((file, i) => ({ ...file, attId: String(i + 1) }));
  const doc = () => ({ type: 'doc', content: editor.textContent.split('\n').map((text, i) => ({
    type: 'paragraph', content: [{ type: 'text', text }, ...(i ? [] : entries().map(attrs => ({ type: 'attachment', attrs })))],
  })) });
  editor.pmViewDesc = { node: { toJSON: doc } };
  const snapshot = () => ({ version: 1, doc: doc(), attachments: entries(), attachmentOrder: entries().map(e => e.attId) });
  const pane = {
    props: {},
    type: { __name: 'ConversationPane' },
    exposed: supported ? {
      isComposerEmpty: () => !editor.textContent,
      loadComposerForEdit(text, files) {
        editor.textContent = text;
        attachments.push(...files);
        writes++;
        afterWrite?.();
        return true;
      },
      focusComposer() { focused = true; },
    } : null,
    subTree: { el: {
      querySelectorAll: (selector) => selector.includes('ProseMirror') ? [editor] : entries().map(({ name, attId }) => ({ textContent: name, dataset: { attachmentId: attId } })),
    } },
  };
  const app = Object.assign(new EventTarget(), { _vnode: { component: pane } });
  const transport = async (url, options) => {
    requests.push({ url, ...options });
    return reply ? reply() : Response.json({ code: 0, data: { prompt_id: 'prompt-1', submitted: true, accepted_as: 'turn' } });
  };
  const window = Object.assign(new EventTarget(), {
    fetch: transport, console: { warn: (...args) => logs.push(args) },
    location: { href: 'app://renderer/?kimi_origin=http://127.0.0.1:8123', pathname: '/' },
    localStorage: { getItem: key => key === 'kimi-web.draft-snapshot.' + id
      ? JSON.stringify(snapshot())
      : JSON.stringify({ version: 1, expiresAt: Date.now() + 60_000, credential: 'fixture' }) },
    Blob, FormData,
  });
  const patches = createPatchManager(window);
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
    directory, calls, attachments, logs, requests, sessions, window, app, send, transport,
    get editor() { return editor; },
    writes: () => writes,
    remount() {
      app._vnode.component.isUnmounted = true;
      editor.isConnected = false;
      editor = { ...editor, isConnected: true };
      app._vnode.component = { ...pane, isUnmounted: false, exposed: { ...pane.exposed } };
    },
    clicks: () => clicks, focused: () => focused,
    import(extra = {}) {
      return importCliSession(window, app, {
        prepared: { title: 'Fixture', text: 'Fixture transcript', mode: 'draft' }, directory,
        workspaces: { workspaces: [{ id: 'remote', root: directory, hostId: 'remote-host' }, { id: 'native-project', root: directory }] },
        language: 'en', nativeFetch, sessions, patches, activeSession: () => id, showChat() { shown = true; },
        openSession(selected) {
          assert.equal(shown, true);
          id = pane.props.sessionId = selected;
          sessions.sessions = [{ id, hostId: extra.host, workspaceId: returnedWorkspace ?? extra.workspace ?? 'native-project',
            cwd: extra.standalone ? '/home/fixture/.kimi-code-xtools-standalone' : extra.host ? extra.directory : directory }];
          window.location.pathname = '/sessions/' + selected;
        },
        ...extra,
      });
    },
  };
}

const attachment = { title: 'Fixture', text: 'Fixture transcript', mode: 'attachment' };
const sendCopy = { sourceId: 'original', workspace: 'native-project', prepared: attachment, sendImmediately: true };

async function withClock(t, run) {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.now() });
  try {
    let done = false;
    const task = run().finally(() => { done = true; });
    for (let i = 0; i < 22 && !done; i++) {
      await new Promise(resolve => setImmediate(resolve));
      t.mock.timers.tick(500);
    }
    return await task;
  } finally { t.mock.timers.reset(); }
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

test('preserves an existing draft, handles native send gating, and rejects an invalid destination before creating', async t => {
  const occupied = desktop({ occupied: true });
  assert.deepEqual(await occupied.import(), { id: 'new-session', status: 'fallback' });
  assert.equal(occupied.editor.textContent, 'User draft');
  const gated = desktop({ disabledSend: true });
  assert.equal((await withClock(t, () => gated.import({ sendImmediately: true }))).status, 'draft-needs-send');
  assert.equal(gated.logs[0][1].reason, 'send-disabled');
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

test('handoff rechecks the exact upload before dispatch and never retries after drift', async t => {
  for (const mutate of [
    f => f.attachments.pop(),
    f => { f.attachments[0].comment = 'a manual annotation'; },
    f => { f.attachments[0].fileId = 'same-name-different-file'; },
    f => f.attachments.push({ ...f.attachments[0], fileId: 'extra' }),
    f => { f.editor.textContent += ' user edited'; },
    f => { f.editor.pmViewDesc = null; },
  ]) {
    const fixture = desktop({ returnedWorkspace: 'native-project', disabledSend() { mutate(fixture); return true; } });
    const result = await withClock(t, () => fixture.import(sendCopy));
    assert.equal(result.status, 'draft-needs-send');
    assert.equal(fixture.clicks(), 0);
  }
});

test('project copy and CLI import survive a replacement pane, delayed snapshot, and later send availability', async () => {
  for (const cross of [true, false]) {
    let checks = 0;
    const fixture = desktop({ returnedWorkspace: 'native-project',
      afterWrite() {
        fixture.remount();
        fixture.attachments[0].uploading = true;
        setTimeout(() => { fixture.attachments[0].uploading = false; }, 24);
      },
      disabledSend() {
        assert.equal(fixture.attachments[0].uploading, false);
        if (++checks === 1) {
          fixture.remount();
          const file = fixture.attachments.pop();
          setTimeout(() => fixture.attachments.push(file), 65);
        }
        return checks < 3;
      },
    });
    const result = await fixture.import(cross ? sendCopy : { prepared: attachment, sendImmediately: true });
    assert.equal(result.status, 'submitted');
    assert.deepEqual([fixture.writes(), fixture.clicks(), fixture.requests.length], [1, 1, 1]);
    assert.equal(fixture.calls.filter(call => call.path.endsWith('/files')).length, 1);
    assert.equal(fixture.window.fetch, fixture.transport);
    assert.deepEqual(fixture.logs, []);
  }
});

test('a remounted draft remains a draft without explicit send consent', async () => {
  const f = desktop({ afterWrite: () => f.remount() });
  const result = await f.import({ prepared: attachment });
  assert.equal(result.status, 'draft');
  assert.deepEqual([f.writes(), f.clicks(), f.requests.length], [1, 0, 0]);
});

test('a destination change, edited draft or substituted upload after remount stops the handoff permanently', async () => {
  for (const [reason, change] of [
    ['session-changed', f => {
      f.window.location.pathname = '/sessions/other';
      f.window.dispatchEvent(new Event('popstate'));
      f.window.location.pathname = '/sessions/new-session';
    }],
    ['project-changed', f => { f.sessions.sessions[0].workspaceId = 'other'; }],
    ['host-changed', f => { f.sessions.sessions[0].hostId = 'other'; }],
    ['directory-changed', f => { f.sessions.sessions[0].cwd = 'C:/elsewhere'; }],
    ['text-mismatch', f => { f.editor.textContent = ' ' + f.editor.textContent; }],
    ['file-mismatch', f => { f.attachments[0].fileId = 'other-file'; }],
    ['order-mismatch', f => {
      const get = f.window.localStorage.getItem;
      f.window.localStorage.getItem = key => JSON.stringify({ ...JSON.parse(get(key)), attachmentOrder: ['2'] });
    }],
    ['user-interaction', f => {
      f.app.closest = selector => selector === '.composer';
      f.app.dispatchEvent(new Event('beforeinput'));
    }],
  ]) {
    const f = desktop({ returnedWorkspace: 'native-project', disabledSend() { f.remount(); change(f); return true; } });
    assert.equal((await f.import(sendCopy)).status, 'draft-needs-send', reason);
    assert.equal(f.logs.at(-1)[1].reason, reason);
    assert.deepEqual([f.writes(), f.clicks(), f.requests.length], [1, 0, 0]);
  }
});

test('only a matching positive receipt proves submission, including queued and legacy prompts', async () => {
  for (const [legacy, data, status, reason] of [
    [true, { prompt_id: 'prompt-1', status: 'running' }, 'submitted'],
    [false, { prompt_id: 'prompt-1', submitted: true, accepted_as: 'queue' }, 'submitted'],
    [false, { prompt_id: 'prompt-1', status: 'queued', aborted: true }, 'draft-needs-send', 'rejected'],
    [false, { prompt_id: 'other', status: 'running' }, 'send-unknown', 'receipt-mismatch'],
    [false, { session_id: 'other', prompt_id: 'prompt-1', status: 'running' }, 'send-unknown', 'receipt-mismatch'],
    [false, { prompt_id: 'prompt-1' }, 'send-unknown', 'receipt-mismatch'],
  ]) {
    const f = desktop({ legacy, reply: () => Response.json({ code: 0, data }) });
    const result = await f.import({ sendImmediately: true });
    assert.equal(result.status, status);
    assert.equal(f.logs.at(-1)?.[1].reason, reason);
    assert.equal(f.window.fetch, f.transport);
    assert.equal(f.clicks(), 1);
  }
});

test('a click alone does not count, uncertain delivery never requests a second click or logs private data', async t => {
  for (const [options, expected, reason] of [
    [{ noRequest: true }, 'draft-needs-send', 'no-request'],
    [{ reply: () => new Promise(() => {}) }, 'send-unknown', 'receipt-timeout'],
    [{ reply: () => { throw new Error('Fixture transcript or secret'); } }, 'send-unknown', 'response-unavailable'],
    [{ reply: () => Response.json({ code: 50301, msg: 'private' }, { status: 503 }) }, 'send-unknown', 'request-error'],
    [{ changeBody: body => { body.content[1].file_id = 'wrong'; } }, 'send-unknown', 'request-mismatch'],
  ]) {
    const f = desktop({ ...options, returnedWorkspace: 'native-project' });
    const result = await withClock(t, () => f.import(sendCopy));
    assert.equal(result.status, expected);
    assert.equal(f.clicks(), 1);
    assert.deepEqual(f.logs, [['[XTools] handoff', { feature: 'chat.project-handoff', status: expected, reason }]]);
    assert.equal(f.window.fetch, f.transport);
  }
  for (const lang of ['zh', 'en']) {
    assert.doesNotMatch(importDeliveryNotice('draft-needs-send', lang), /复制|copy/i);
    assert.match(importDeliveryNotice('send-unknown', lang), /队列|queue/);
  }
});

test('an unrelated session, host or KAP origin cannot acknowledge the click', async t => {
  const f = desktop({ noRequest: true });
  const origin = 'http://127.0.0.1:8123/api/v1';
  f.send.click = () => {
    for (const url of [origin + '/sessions/other', origin + '/hosts/other/proxy/api/v1/sessions/new-session',
      'http://127.0.0.1:8124/api/v1/sessions/new-session']) {
      void f.window.fetch(url + '/prompts/prompt-1', { method: 'PUT',
        body: JSON.stringify({ content: [{ type: 'text', text: f.editor.textContent }] }) });
    }
  };
  const result = await withClock(t, () => f.import({ sendImmediately: true }));
  assert.equal(result.status, 'draft-needs-send');
  assert.equal(f.requests.length, 3);
  assert.equal(f.logs.at(-1)[1].reason, 'no-request');
});

test('a foreign fetch replacement leaves the verified draft untouched and prevents automatic dispatch', async () => {
  const f = desktop();
  const foreign = f.window.fetch = () => assert.fail('foreign fetch');
  const result = await f.import({ sendImmediately: true });
  assert.equal(result.status, 'draft-needs-send');
  assert.equal(f.logs.at(-1)[1].reason, 'observer-unavailable');
  assert.equal(f.window.fetch, foreign);
  assert.deepEqual([f.writes(), f.clicks()], [1, 0]);
});

test('a manual send during button restoration stops the pending automatic click', async () => {
  const f = desktop({ disabledSend() {
    f.app.closest = selector => selector === '.composer' || selector === 'button.send';
    f.app.dispatchEvent(new Event('click'));
    return true;
  } });
  const result = await f.import({ sendImmediately: true });
  assert.equal(result.status, 'send-unknown');
  assert.equal(f.logs.at(-1)[1].reason, 'manual-send');
  assert.equal(f.clicks(), 0);
});

test('one in-flight send per window, no retry on cancellation', async () => {
  const controller = new AbortController();
  const pending = Promise.withResolvers();
  const clicked = Promise.withResolvers();
  const f = desktop({ reply: () => { clicked.resolve(); return pending.promise; } });
  const first = f.import({ sendImmediately: true, signal: controller.signal });
  await clicked.promise;
  await assert.rejects(f.import({ sendImmediately: true }), /handoff-in-progress/);
  assert.equal(f.calls.filter(c => c.path.endsWith('/sessions')).length, 1);
  controller.abort();
  assert.equal((await first).status, 'send-unknown');
  pending.resolve(Response.json({ code: 0, data: { prompt_id: 'prompt-1', status: 'queued' } }));
  assert.equal(f.window.fetch, f.transport);
  assert.deepEqual([f.writes(), f.clicks(), f.requests.length], [1, 1, 1]);
});
