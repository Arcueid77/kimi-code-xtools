import { lineIcon } from './native-ui.mjs';
import { accessProjectFiles, envTemplate, previewLimit } from './project-files.mjs';
import { remoteIdOrigin } from './remote-identity.mjs';
import { projectPath } from './remote-project.mjs';

export function draftProject(view, active, route) {
  if (active || route || !view.activeId) return;
  const item = view.visible ?? view.items.find(row => row.id === view.activeId);
  if (!item || item.id !== view.activeId || !projectPath(item.root)) return;
  const host = remoteIdOrigin(item.id)?.host;
  if ((item.hostId ?? undefined) !== host || (!host && /^xrc[_.]/.test(item.id))) return;
  return { id: item.id, root: item.root, host };
}

export function projectReader({ context, remote, kap }, target, signal) {
  const check = () => {
    signal.throwIfAborted();
    const now = context();
    if (!now || now.session !== target.session || now.id !== target.id || now.root !== target.root || now.host !== target.host ||
        remoteIdOrigin(now.id)?.host !== now.host) throw new Error('project-changed');
  };
  return async options => {
    check();
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(12_000)]);
    const response = target.host
      ? await remote.projectBrowser(target.host).files(target.id, target.root, options, deadline)
      : await accessProjectFiles((path, init) => { check(); return kap(path, init); }, target.root, options, deadline);
    check();
    return response;
  };
}

export function projectTrigger(app, scope, { icon, label, enabled, open, hide }) {
  const document = app.ownerDocument;
  const trigger = document.createElement('button');
  trigger.type = 'button';
  trigger.className = 'xtools-prompt-trigger';
  trigger.append(lineIcon(document, icon));
  trigger.setAttribute('aria-haspopup', 'dialog');
  scope.listen(trigger, 'mousedown', event => event.preventDefault());
  scope.listen(trigger, 'click', () => open(trigger.closest('.composer')));
  scope.own(() => trigger.remove());
  return () => {
    const bar = enabled() && [...app.querySelectorAll('.composer .toolbar-left')].find(node => node.getClientRects().length);
    if (!bar) { trigger.remove(); hide(); return; }
    const name = label();
    if (trigger.title !== name) { trigger.title = name; trigger.setAttribute('aria-label', name); }
    if (trigger.parentElement !== bar) {
      const plus = bar.querySelector('button.composer-attach');
      if (plus) plus.after(trigger);
      else bar.prepend(trigger);
    }
  };
}

export function installDraftFiles(window, app, options) {
  const { scope, language, context, inDraft } = options;
  const zh = () => language() === 'zh';
  const title = () => zh() ? '浏览文件' : 'Browse files';
  const document = app.ownerDocument;
  const dialog = document.createElement('dialog');
  dialog.className = 'xtools-prompt-dialog xtools-project-files';
  dialog.innerHTML = '<header><h2></h2><button type="button" class="xtools-icon-button"></button></header>' +
    '<p dir="auto"></p><div role="status"></div><div class="xtools-project-file-list"></div><pre tabindex="0" hidden></pre>';
  scope.mount(document.body, dialog);
  const [heading, close] = dialog.firstElementChild.children;
  close.append(lineIcon(document, 'close'));
  const [, location, status, list, preview] = dialog.children;
  let controller, key;
  const current = () => JSON.stringify([context(), language(), options.templates()]);
  function clear() {
    controller?.abort();
    list.replaceChildren();
    preview.textContent = location.textContent = status.textContent = '';
    preview.hidden = true;
  }
  const hide = () => { if (dialog.open) dialog.close(); clear(); };
  scope.listen(close, 'click', hide);
  scope.listen(dialog, 'close', () => { if (!dialog.open) clear(); });
  scope.own(hide);
  function row(name, click, folder, disabled = false) {
    const button = document.createElement('button');
    button.type = 'button';
    if (folder) button.append(lineIcon(document, 'folder'));
    button.append(name);
    button.disabled = disabled;
    button.onclick = click;
    list.append(button);
  }
  async function show(path = '', action = 'list') {
    clear();
    const project = context();
    if (!project) {
      status.textContent = zh() ? '没有可浏览的目录。请选择本机或已连接的远程项目。' :
        'No folder available. Select a local or connected Remote Control project.';
      return;
    }
    location.textContent = (project.label || (zh() ? '本机' : 'Local')) + ' · ' + project.root + (path ? ' / ' + path : '');
    controller = new AbortController();
    const { signal } = controller;
    const read = projectReader(options, project, signal);
    if (path) row(zh() ? '返回上级' : 'Parent folder', () => show(path.split('/').slice(0, -1).join('/')), true);
    status.textContent = zh() ? '正在读取…' : 'Loading…';
    try {
      const data = await read({ action, path, templates: options.templates() });
      if (signal.aborted) return;
      if (action === 'read') {
        preview.hidden = false;
        preview.textContent = data.text;
        const template = envTemplate(path.split('/').at(-1));
        status.textContent = [template && (zh() ? '模板文件 · 只读' : 'Template · Read-only'),
          data.redacted && (zh() ? '已隐藏疑似密钥。' : 'Potential secrets masked.')].filter(Boolean).join(' · ');
        preview.focus();
        return;
      }
      status.textContent = data.truncated ? (zh() ? '只显示部分条目。' : 'Partial listing.') :
        !data.items.length ? (zh() ? '没有可显示的文件。' : 'No visible files.') : '';
      for (const entry of data.items) {
        const folder = entry.kind === 'directory';
        const big = !folder && entry.size > previewLimit;
        const type = envTemplate(entry.name) ? (zh() ? ' · 模板文件' : ' · Template') : '';
        row(entry.name + type + (big ? ' (>128 KiB)' : ''), () => show(entry.path, folder ? 'list' : 'read'), folder, big);
      }
    } catch {
      if (!signal.aborted) status.textContent = zh() ? '无法安全读取。请检查连接、权限、文件大小和文本编码。' :
        'Cannot read safely. Check connection, permissions, size and text encoding.';
    }
  }
  const draw = projectTrigger(app, scope, { label: title, icon: 'folder', enabled: inDraft, hide, open() {
    key = current();
    heading.textContent = title();
    dialog.setAttribute('aria-label', title());
    close.setAttribute('aria-label', zh() ? '关闭' : 'Close');
    dialog.showModal();
    void show();
  } });
  return () => {
    if (dialog.open && key !== current()) hide();
    draw();
  };
}
