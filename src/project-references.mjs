import { remoteIdOrigin } from './remote-identity.mjs';
import { projectPath, projectKey, windowsPath } from './remote-project.mjs';
import { projectFilePath } from './project-files.mjs';
import { projectReader, projectTrigger } from './project-file-panel.mjs';
import { captureCaret, insertAtCaret } from './prompt-snippets.mjs';

function relativePath(root, cwd, raw) {
  if (typeof raw !== 'string' || !raw || raw.length > 4096) return;
  const base = projectPath(root);
  if (!base) return;
  const win = windowsPath(base);
  const normalize = value => win ? value.replaceAll('\\', '/') : value;
  let path = normalize(raw);
  if (!/^(?:\/|[a-z]:)/i.test(path)) {
    if (!projectPath(cwd)) return;
    path = normalize(projectPath(cwd)).replace(/\/$/, '') + '/' + path.replace(/^\.\/+/, '');
  }
  const prefix = normalize(base).replace(/\/$/, '') + '/';
  if (win ? !path.toLowerCase().startsWith(prefix.toLowerCase()) : !path.startsWith(prefix)) return;
  const relative = path.slice(prefix.length);
  if (projectFilePath(root, relative)) return relative;
}

export function sameProject(target, session) {
  return session?.id && session.id !== target.session && !session.parent_session_id && !session.archived &&
    target.id === session.workspace_id && remoteIdOrigin(session.id)?.host === target.host &&
    remoteIdOrigin(session.workspace_id)?.host === target.host && (!session.host_id || session.host_id === target.host) &&
    (!session.environment_id || session.environment_id === 'local') &&
    (!session.workspace_root || projectKey(session.workspace_root) === projectKey(target.root));
}

export function recentPaths(target, history) {
  const found = new Map();
  for (const { session, turns } of history) {
    if (!sameProject(target, session)) continue;
    for (const turn of turns) {
      for (const item of turn.items ?? []) {
        if (item.type !== 'tool_call' || !['Write', 'Edit', 'Read', 'ReadMediaFile'].includes(item.name) || item.error) continue;
        const path = relativePath(target.root, session.cwd ?? session.workspace_root ?? target.root, item.input?.path);
        if (!path) continue;
        const time = Date.parse(item.created_at ?? turn.started_at ?? session.updated_at) || 0;
        const key = windowsPath(target.root) ? path.toLowerCase() : path;
        const prior = found.get(key);
        if (!prior || prior.time <= time) found.set(key, { path, time });
      }
    }
  }
  return [...found.values()].sort((a, b) => b.time - a.time).map(item => item.path);
}

export async function referenceCandidates(target, remote, read, signal) {
  const page = await remote.listConversations({ host: target.host, workspace: target.id, archived: false, signal });
  const recent = page.items.filter(row => sameProject(target, row))
    .sort((a, b) => Date.parse(b.updated_at) - Date.parse(a.updated_at)).slice(0, 12);
  const history = [];
  let incomplete = false;
  // Keep at most two history responses alive. Retain paths, never tool output.
  async function scan() {
    while (recent.length) {
      signal.throwIfAborted();
      const session = recent.shift();
      try {
        const { turns } = await remote.readTurnPage(session.id, undefined, signal, 10);
        history.push({ session, turns: turns.map(turn => ({ started_at: turn.started_at,
          items: (turn.items ?? []).filter(i => i.type === 'tool_call' && i.input?.path && !i.error)
            .map(i => ({ type: i.type, name: i.name, created_at: i.created_at, input: { path: i.input.path } })),
        })) });
      } catch { signal.throwIfAborted(); incomplete = true; }
    }
  }
  await Promise.all([scan(), scan()]);
  const paths = recentPaths(target, history).slice(0, 30);
  const results = [];
  async function verify() {
    while (paths.length) {
      signal.throwIfAborted();
      const path = paths.shift();
      const item = { path };
      results.push(item);
      try { item.confirmed = (await read({ action: 'exists', path })).exists === true; }
      catch { signal.throwIfAborted(); incomplete = true; }
    }
  }
  await Promise.all([verify(), verify(), verify()]);
  signal.throwIfAborted();
  return { paths: results.filter(row => row.confirmed).map(row => row.path), incomplete };
}

export function installProjectReferences(window, app, options) {
  const { scope, context, remote, language } = options;
  const zh = () => language() === 'zh';
  const title = () => zh() ? '引用项目文件' : 'Reference project files';
  const document = app.ownerDocument;
  const dialog = document.createElement('dialog');
  dialog.className = 'xtools-prompt-dialog xtools-project-files';
  dialog.innerHTML = '<header><h2></h2><button type="button" class="xtools-icon-button">×</button></header>' +
    '<input type="search" maxlength="100"><p role="status"></p><div class="xtools-project-file-list" role="listbox"></div>';
  const [header, search, status, list] = dialog.children;
  scope.mount(document.body, dialog);
  let state;
  function clear() {
    state?.cancel.abort();
    state = undefined;
    list.replaceChildren();
    search.value = status.textContent = '';
  }
  function hide() { if (dialog.open) dialog.close(); clear(); }
  scope.own(hide);
  scope.listen(dialog, 'close', () => { if (!dialog.open) clear(); });
  scope.listen(header.lastElementChild, 'click', hide);
  const current = () => JSON.stringify([context(), language()]);
  async function choose(path) {
    const saved = state;
    if (!saved || !path || saved.busy || current() !== saved.key) return;
    saved.busy = true;
    try {
      if (!(await saved.read({ action: 'exists', path })).exists) throw new Error('missing');
      if (state !== saved || current() !== saved.key || !saved.editor.isConnected) return;
      hide();
      if (!insertAtCaret(saved.editor, saved.caret, '@' + path + ' ')) {
        dialog.showModal();
        status.textContent = zh() ? '当前编辑器无法插入。' : 'This editor cannot insert text.';
      }
    } catch {
      if (state === saved) status.textContent = zh() ? '文件已移走或无法核实，未插入。' : 'File unavailable. Nothing inserted.';
    } finally { saved.busy = false; }
  }
  function highlight() {
    for (const [i, button] of Array.from(list.children).entries()) {
      button.setAttribute('aria-selected', String(i === state.index));
      if (i === state.index) button.scrollIntoView({ block: 'nearest' });
    }
  }
  function render() {
    if (!state?.paths) return;
    const needle = search.value.trim().toLowerCase();
    state.filtered = state.paths.filter(path => path.toLowerCase().includes(needle));
    state.index = 0;
    status.textContent = (zh() ? '同项目最近 12 个其他会话，每个最近 10 轮，最多 30 个文件。' :
      'Up to 30 files from the last 10 turns in 12 other recent project chats.') +
      (state.incomplete ? (zh() ? ' 部分历史路径无法核实，已隐藏。' : ' Unverified history paths are hidden.') : '') +
      (!state.filtered.length ? (zh() ? ' 暂无匹配。' : ' No matches.') : '');
    list.replaceChildren(...state.filtered.map(path => {
      const button = document.createElement('button');
      button.type = 'button';
      button.setAttribute('role', 'option');
      button.textContent = path;
      button.onclick = () => choose(path);
      return button;
    }));
    highlight();
  }
  scope.listen(search, 'input', render);
  scope.listen(search, 'keydown', event => {
    if (event.isComposing || !state?.filtered?.length) return;
    if (!['ArrowUp', 'ArrowDown', 'Enter'].includes(event.key)) return;
    event.preventDefault();
    event.stopPropagation();
    if (event.key === 'Enter') return choose(state.filtered[state.index]);
    const n = state.filtered.length;
    state.index = (state.index + (event.key === 'ArrowUp' ? -1 : 1) + n) % n;
    highlight();
  });
  const draw = projectTrigger(app, scope, { label: title, icon: 'archive', enabled: () => Boolean(context()), hide,
    async open(composer) {
      const target = context();
      const editor = composer?.querySelector('.ProseMirror[contenteditable="true"]');
      if (!target || !editor) return;
      const cancel = new AbortController();
      const read = projectReader(options, target, cancel.signal);
      const saved = state = { key: current(), editor, caret: captureCaret(editor), cancel, read };
      header.firstElementChild.textContent = title();
      header.lastElementChild.setAttribute('aria-label', zh() ? '关闭' : 'Close');
      dialog.setAttribute('aria-label', title());
      search.placeholder = zh() ? '按文件名或路径筛选' : 'Filter by name or path';
      search.setAttribute('aria-label', search.placeholder);
      status.textContent = zh() ? '正在核对项目文件…' : 'Checking project files…';
      dialog.showModal();
      search.focus();
      try {
        const result = await referenceCandidates(target, remote, read, AbortSignal.any([cancel.signal, AbortSignal.timeout(30_000)]));
        if (saved !== state || current() !== saved.key) return;
        Object.assign(state, result);
        render();
      } catch {
        if (saved === state) status.textContent = zh() ? '无法读取项目历史，请检查连接。' : 'Project history unavailable. Check your connection.';
      }
    } });
  return () => {
    if (state && (current() !== state.key || !state.editor.isConnected)) hide();
    draw();
  };
}
