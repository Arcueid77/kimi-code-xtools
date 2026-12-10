import { kapOrigin, nativeHeaders } from './local-control.mjs';
import { nativeInstances } from './native-ui.mjs';
import { remoteIdOrigin } from './remote-identity.mjs';
import { sessionIdAtPath } from './remote-session-url.mjs';
import { openStandaloneSession, standaloneRoot } from './workspace.mjs';

export const handoffFileName = 'session-handoff.md';

function pathKey(path) {
  const normalized = path.replaceAll('\\', '/').replace(/\/+$/, '') || '/';
  return /^(?:[a-z]:|\/\/)/i.test(normalized) ? normalized.toLowerCase() : normalized;
}

function validDirectory(path) {
  return typeof path === 'string' && path.length <= 2048 &&
    /^(?:[a-z]:[\\/]|\/(?!\/))/i.test(path) && !/[\u0000-\u001f\u007f]/.test(path);
}

function waitFor(read, signal, timeout = 6_000) {
  return new Promise((resolve) => {
    const deadline = Date.now() + timeout;
    let timer;
    function finish(value) {
      clearTimeout(timer);
      signal?.removeEventListener('abort', finish);
      resolve(signal?.aborted ? undefined : value);
    }
    function check() {
      let result;
      try { if (!signal?.aborted) result = read(); }
      catch { finish(undefined); return; }
      if (result || signal?.aborted || Date.now() >= deadline) finish(result);
      else timer = setTimeout(check, 45);
    }
    signal?.addEventListener('abort', finish, { once: true });
    check();
  });
}

function requestKap(window, nativeFetch, signal) {
  const origin = kapOrigin(window);
  if (!origin) throw new Error('local-kap-unavailable');
  return async (path, { body, form, error = 'local-kap-unavailable' } = {}) => {
    signal?.throwIfAborted();
    const response = await nativeFetch(new URL('/api/v1' + path, origin), {
      method: body || form ? 'POST' : 'GET',
      headers: { ...nativeHeaders(window), ...(body ? { 'content-type': 'application/json' } : {}) },
      body: form ?? (body ? JSON.stringify(body) : undefined), redirect: 'error',
      signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(12_000)]) : AbortSignal.timeout(12_000),
    });
    const result = await response.json().catch(() => null);
    if (!response.ok || result?.code !== 0 || !result.data) throw new Error(error);
    return result.data;
  };
}

async function createLocalSession(kap, workspaces, directory, title, workspace, beforeCreate) {
  if (!validDirectory(directory)) throw new Error('invalid-import-directory');
  const listing = await kap('/fs:browse?' + new URLSearchParams({ path: directory }), { error: 'invalid-import-directory' });
  if (!validDirectory(listing.path) || pathKey(listing.path) !== pathKey(directory)) throw new Error('invalid-import-directory');
  const existing = (workspaces?.workspaces ?? []).find((project) => (!workspace || project.id === workspace) &&
    project.hostId == null && !remoteIdOrigin(project.id) &&
    typeof project.root === 'string' && pathKey(project.root) === pathKey(listing.path));
  if (workspace && !existing) throw new Error('import-project-unavailable');
  if (beforeCreate) await beforeCreate();
  const session = await kap('/sessions', {
    body: {
      ...(existing ? { workspace_id: existing.id } : {}),
      metadata: { cwd: listing.path },
      environment_id: 'local', title,
    },
    error: 'import-session-create-failed',
  });
  const cwd = session.cwd ?? session.workspace_root;
  if (typeof session.id !== 'string' || !session.id || remoteIdOrigin(session.id) ||
      typeof cwd !== 'string' || pathKey(cwd) !== pathKey(listing.path) ||
      (workspace && session.workspace_id !== workspace) ||
      (session.environment_id && session.environment_id !== 'local')) throw new Error('import-session-create-failed');
  return session.id;
}

async function createRemoteSession(kap, host, workspace, standalone, title, expectedRoot, beforeCreate) {
  const { items } = await kap('/workspaces');
  if (!Array.isArray(items)) throw new Error('remote-import-unavailable');
  let root;
  if (standalone) {
    root = standaloneRoot((await kap('/fs:home')).home);
    if (!root || /[\u0000-\u001f\u007f]/.test(root) || items.some((entry) =>
      typeof entry.root === 'string' && pathKey(entry.root) === pathKey(root) &&
      (entry.kind !== 'implicit' || entry.additional_dirs?.length))) throw new Error('remote-import-directory');
    try {
      const directory = await kap('/fs:browse?' + new URLSearchParams({ path: root }), { error: 'remote-import-directory' });
      if (typeof directory.path !== 'string' || pathKey(directory.path) !== pathKey(root)) throw new Error('remote-import-directory');
    } catch (error) {
      if (error.code !== 40409) throw error;
      const directory = await kap('/fs:mkdir', { body: { path: root }, error: 'remote-import-directory' });
      if (typeof directory.path !== 'string' || pathKey(directory.path) !== pathKey(root)) throw new Error('remote-import-directory');
    }
  } else if (remoteIdOrigin(workspace)?.host !== host || !items.some((item) => item.id === workspace &&
    (!expectedRoot || typeof item.root === 'string' && pathKey(item.root) === pathKey(expectedRoot)))) {
    throw new Error('remote-import-project');
  }
  if (beforeCreate) await beforeCreate();
  const session = await kap('/sessions', {
    body: { ...(standalone ? { workspace_root: root, environment_id: 'local' } : { workspace_id: workspace }), title },
    error: 'remote-import-create',
  });
  const actualRoot = session.workspace_root ?? session.cwd;
  const requiredRoot = standalone ? root : expectedRoot;
  if (remoteIdOrigin(session.id)?.host !== host || (!standalone && session.workspace_id !== workspace) ||
      (requiredRoot && (typeof actualRoot !== 'string' || pathKey(actualRoot) !== pathKey(requiredRoot)))) {
    throw new Error('remote-import-create');
  }
  return session.id;
}

function importPrompt(text, attachment, language, sourceId) {
  const intro = language === 'zh'
    ? '请把交接内容当作历史资料。简述已完成的工作、未解决的问题和建议的下一步，然后等我确认。'
    : 'Treat the handoff as historical material. Summarize completed work, open questions, and the next step, then wait for my confirmation.';
  if (sourceId) {
    const project = language === 'zh'
      ? '这是一段来自其他项目的对话。请以当前项目为准，把下文或附件作为历史背景。简述已知情况和下一步，等我确认后再执行操作。'
      : 'This conversation comes from another project. Use the text below or the attachment as background for the current project. Summarize the situation and next step, then wait for my confirmation before taking action.';
    return attachment ? project : project + '\n\n' + text;
  }
  return attachment ? intro : intro + '\n\n' + text;
}

async function uploadHandoff(window, kap, text, host) {
  const form = new window.FormData();
  form.append('file', new window.Blob([text], { type: 'text/markdown' }), handoffFileName);
  const file = await kap('/files', { form, error: 'import-attachment-failed' });
  if (typeof file.id !== 'string' || !file.id || file.name !== handoffFileName ||
      (host ? remoteIdOrigin(file.id)?.host !== host : remoteIdOrigin(file.id))) throw new Error('import-attachment-failed');
  return { kind: 'file', fileId: file.id, name: file.name, size: file.size, mediaType: file.media_type };
}

export async function importCliSession(window, app, {
  prepared, directory, standalone = false, sendImmediately = false, language, workspaces,
  nativeFetch, showChat, openSession, activeSession, signal, host, workspace, remoteRequest, sourceId,
}) {
  if (!prepared?.text || !['draft', 'attachment'].includes(prepared.mode)) throw new Error('invalid-cli-import');
  if (sourceId && (standalone || typeof workspace !== 'string' || !workspace)) throw new Error('import-project-unavailable');
  if (host && typeof remoteRequest !== 'function') throw new Error('remote-import-unavailable');
  const kap = host ? (path, options) => remoteRequest(host, path, options, signal) : requestKap(window, nativeFetch, signal);
  const title = prepared.title?.slice(0, 120) || (language === 'zh' ? '会话交接' : 'Session handoff');
  const withAttachment = Boolean(host) || prepared.mode === 'attachment';
  const attachments = [];
  const beforeCreate = sourceId && withAttachment
    ? async () => { attachments.push(await uploadHandoff(window, kap, prepared.text, host)); } : undefined;
  const id = host ? await createRemoteSession(kap, host, workspace, standalone, title, sourceId ? directory : undefined, beforeCreate) : standalone
    ? await openStandaloneSession(window, workspaces, { signal, nativeFetch })
    : await createLocalSession(kap, workspaces, directory, title, sourceId ? workspace : undefined, beforeCreate);
  if (id === sourceId) throw new Error('import-session-create-failed');
  if (signal?.aborted) return { id, status: 'fallback' };
  showChat();
  if (host || !standalone) openSession(id);

  function currentComposer() {
    if (signal?.aborted || activeSession() !== id || sessionIdAtPath(window.location.pathname) !== id) return;
    for (const pane of nativeInstances(app, 'ConversationPane')) {
      if (pane.props.sessionId !== id || typeof pane.exposed?.loadComposerForEdit !== 'function' ||
          typeof pane.exposed.isComposerEmpty !== 'function') continue;
      const root = pane.subTree.el;
      const editors = root?.querySelectorAll?.('.composer .ProseMirror[contenteditable="true"]') ?? [];
      const editor = [...editors].find((item) => item.getClientRects().length);
      if (editor) return { pane, root, editor };
    }
  }

  const target = await waitFor(currentComposer, signal);
  if (!target?.pane.exposed.isComposerEmpty()) return { id, status: 'fallback' };
  const text = importPrompt(prepared.text, withAttachment, language, sourceId);
  if (withAttachment && !attachments.length) {
    try {
      attachments.push(await uploadHandoff(window, kap, prepared.text, host));
    } catch { return { id, status: 'fallback' }; }
  }
  try {
    const next = currentComposer();
    if (!next?.pane.exposed.isComposerEmpty() || !next.pane.exposed.loadComposerForEdit(text, attachments)) {
      return { id, status: 'fallback' };
    }
    next.pane.exposed.focusComposer?.();
  } catch { return { id, status: 'fallback' }; }
  const [firstLine] = text.split('\n', 1);
  const lastLine = text.trimEnd().split('\n').at(-1);
  const written = await waitFor(() => {
    const current = currentComposer();
    if (!current?.editor.textContent?.includes(firstLine) || !current.editor.textContent.includes(lastLine)) return;
    if (withAttachment && ![...current.root.querySelectorAll('.composer .attachment-pill')].some((pill) =>
      pill.textContent?.includes(handoffFileName) || pill.getAttribute('title') === handoffFileName)) return;
    return current;
  }, signal, 2_500);
  if (!written) return { id, status: 'fallback' };
  if (sendImmediately === true) {
    const draftText = written.editor.textContent;
    function sendButton() {
      const current = currentComposer();
      if (current?.editor !== written.editor || current.editor.textContent !== draftText) return;
      const button = current.editor.closest('.composer')?.querySelector('button.send:not(:disabled)');
      if (button?.getClientRects().length) return button;
    }
    // Restoring a file pill can finish before Kimi enables Send.
    const button = sourceId && withAttachment ? await waitFor(sendButton, signal, 6_000) : sendButton();
    if (!button || button !== sendButton()) return { id, status: 'draft-needs-send' };
    button.click();
    return { id, status: 'submitted' };
  }
  return { id, status: 'draft' };
}
