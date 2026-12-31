import { importDeliveryNotice, setImportOptions } from './cli-import-page.mjs';
import { icon, nativeInstances } from './native-ui.mjs';
import { remoteIdOrigin } from './remote-identity.mjs';
import { redactSecrets } from './secret-redaction.mjs';
import { exportSessionMarkdown } from './session-markdown.mjs';
import { findStandaloneWorkspace, isRemoteStandaloneWorkspace, standaloneRoot } from './workspace.mjs';

const words = {
  zh: {
    action: '复制对话到其他项目…', heading: '复制对话到其他项目', target: '目标项目', choose: '请选择项目',
    local: '本机', empty: '没有其他可用项目。', send: '创建并发送', cancel: '取消',
    details: '交接包含用户消息和 Kimi 回复，不含原附件。长对话或远程交接会上传 Markdown 到目标主机。发送会使用模型额度。',
    preview: '预览交接', draft: '创建草稿', previewLabel: '交接预览', working: '正在准备交接…',
    noContent: '这段对话还没有可复制的文本。',
    tooLarge: '对话超过 512 KiB，无法整段复制。', unavailable: '目标项目已不可用，请重新选择。',
    failed: '未发送对话。请检查源会话和目标项目是否可用。',
    fallback: '新会话已创建，未能确认交接内容已完整填入。请先检查草稿，缺失时可复制交接文本。',
    copy: '复制交接文本', copied: '交接文本已复制。', copyFailed: '无法复制交接文本。',
    masked: '已遮盖可识别的凭据。',
  },
  en: {
    action: 'Copy Conversation to Another Project…', heading: 'Copy Conversation to Another Project', target: 'Destination project',
    choose: 'Choose a project', local: 'This computer', empty: 'No other projects are available.', send: 'Create and send', cancel: 'Cancel',
    details: 'Copy user messages and Kimi replies without original attachments. Long or remote handoffs upload Markdown to the destination host. Sending uses model allowance.',
    preview: 'Preview handoff', draft: 'Create draft', previewLabel: 'Handoff preview', working: 'Preparing the handoff…',
    noContent: 'This conversation has no text to copy.',
    tooLarge: 'This transcript exceeds the 512 KiB copy limit.', unavailable: 'The destination is unavailable. Choose another project.',
    failed: 'The conversation was not sent. Check that the source and destination are available.',
    fallback: 'The new chat is open. Check the draft first. Copy the handoff only if it is missing.',
    copy: 'Copy handoff text', copied: 'Handoff text copied.', copyFailed: 'Could not copy the handoff text.',
    masked: 'Detected credentials were masked.',
  },
};
const menuSelector = '.menu.ui-menu-floating';
const projectKey = ({ id, host }) => JSON.stringify([host ?? null, id]);

export function projectCopyTargets(workspaces, remoteTargets, source, localName) {
  const local = workspaces?.workspaces ?? [];
  const standalone = findStandaloneWorkspace({ workspaces: local }, standaloneRoot(workspaces?.fsHome));
  const seen = new Set([projectKey({ id: source.workspaceId, host: remoteIdOrigin(source.id)?.host })]);
  const groups = [
    { name: localName, projects: local.filter((item) => item.hostId == null && !remoteIdOrigin(item.id) && item.id !== standalone?.id) },
    ...remoteTargets.filter((item) => item.attachments).map((item) => ({
      ...item, projects: item.projects.filter((project) => remoteIdOrigin(project.id)?.host === item.id &&
        !isRemoteStandaloneWorkspace({ ...project, hostId: item.id })),
    })),
  ];
  const choices = [];
  for (const { id: host, name, projects } of groups) {
    for (const project of projects) {
      if (!project.id || typeof project.root !== 'string' || !project.root) continue;
      const choice = { id: project.id, host, root: project.root, label: name + ' · ' + (project.name || project.root) };
      const key = projectKey(choice);
      if (seen.has(key)) continue;
      seen.add(key);
      choices.push(choice);
    }
  }
  return choices;
}

export async function prepareProjectHandoff(source, { readTurns, language, signal }) {
  const title = redactSecrets(source.title ?? '');
  const transcript = await exportSessionMarkdown({ title, language, signal, includeAttachments: false,
    requireMessages: true, maxBytes: 512 * 1024, request: (cursor) => readTurns(source.id, cursor, signal) });
  const text = redactSecrets(transcript.text);
  return { title, text, mode: text.length > 10_000 ? 'attachment' : 'draft', redacted: text !== transcript.text || title !== (source.title ?? '') };
}

export function installProjectHandoff(window, app, { scope, nativeUi, language, targets, readTurns, createSession }) {
  const document = window.document;
  const dialog = document.createElement('dialog');
  dialog.className = 'xtools-prompt-dialog xtools-project-handoff';
  dialog.setAttribute('aria-labelledby', 'xtools-project-handoff-heading');
  dialog.innerHTML = `
    <h2 id="xtools-project-handoff-heading"></h2>
    <p data-copy="details"></p>
    <form>
      <label><span data-copy="target"></span><select required></select></label>
      <p data-target-path></p>
      <label hidden><span data-copy="previewLabel"></span><textarea readonly rows="7"></textarea></label>
      <p data-notice role="status"></p>
      <div class="xtools-workflow-actions">
        <button class="xtools-workspace-button" type="button" data-copy="cancel"></button>
        <button class="xtools-workspace-button" type="button" data-copy="preview"></button>
        <button class="xtools-workspace-button xtools-workspace-primary" type="submit" data-copy="draft"></button>
        <button class="xtools-workspace-button" type="submit" data-copy="send"></button>
      </div>
    </form>`;
  scope.mount(document.body, dialog);
  const resultNotice = document.createElement('div');
  resultNotice.className = 'xtools-standalone-opening xtools-project-handoff-notice';
  resultNotice.hidden = true;
  resultNotice.setAttribute('role', 'status');
  scope.mount(document.body, resultNotice);

  const select = dialog.querySelector('select');
  const preview = dialog.querySelector('[data-copy="preview"]');
  const transcript = dialog.querySelector('textarea');
  const submits = dialog.querySelectorAll('[type="submit"]');
  let prepared;
  const cancel = dialog.querySelector('[data-copy="cancel"]');
  const status = dialog.querySelector('[data-notice]');
  const path = dialog.querySelector('[data-target-path]');
  const entries = new Map();
  let choices, source, trigger, busy = false, timer;
  const copy = () => words[language()] ?? words.en;

  function selectTarget() {
    const choice = choices?.get(select.value);
    path.textContent = choice?.root ?? '';
    preview.disabled = busy || !source;
    for (const submit of submits) submit.disabled = busy || !choice;
  }

  function close(refocus) {
    if (dialog.open) dialog.close();
    if (refocus && trigger?.isConnected) trigger.focus?.();
    source = trigger = choices = prepared = undefined;
    transcript.value = '';
    transcript.parentElement.hidden = true;
  }

  function open(session, row) {
    if (dialog.open || busy || scope.signal.aborted) return;
    source = session;
    trigger = row;
    const labels = copy();
    choices = new Map(targets(session, labels.local).map((project) => [projectKey(project), project]));
    for (const node of dialog.querySelectorAll('[data-copy]')) node.textContent = labels[node.dataset.copy];
    dialog.querySelector('h2').textContent = labels.heading;
    setImportOptions(select, [{ id: '', name: choices.size ? labels.choose : labels.empty },
      ...[...choices].map(([id, choice]) => ({ id, name: choice.label }))], '');
    select.disabled = !choices.size;
    status.textContent = '';
    selectTarget();
    dialog.showModal();
    (choices.size ? select : cancel).focus();
  }

  function notice(message, prepared) {
    if (scope.signal.aborted) return;
    window.clearTimeout(timer);
    resultNotice.replaceChildren(document.createTextNode(message));
    resultNotice.hidden = false;
    if (prepared) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'xtools-workspace-button';
      button.textContent = copy().copy;
      button.onclick = async () => {
        try { await window.navigator.clipboard.writeText(prepared.text); notice(copy().copied); }
        catch { resultNotice.firstChild.nodeValue = copy().copyFailed; }
      };
      resultNotice.append(button);
    } else timer = window.setTimeout(() => { resultNotice.hidden = true; }, 8_000);
  }

  select.onchange = selectTarget;
  cancel.onclick = () => close(true);
  dialog.oncancel = (event) => { event.preventDefault(); if (!busy) close(true); };
  preview.onclick = () => void run('preview');
  dialog.querySelector('form').onsubmit = event => {
    event.preventDefault();
    void run(event.submitter?.dataset.copy === 'send' ? 'send' : 'draft');
  };
  async function run(action) {
    const project = choices?.get(select.value);
    if (busy || !source || (!project && action !== 'preview')) return;
    const selectedSource = source;
    const labels = copy();
    const checkTarget = () => {
      if (!targets(selectedSource, labels.local).some((item) => projectKey(item) === projectKey(project) && item.root === project.root)) {
        throw new Error('import-project-unavailable');
      }
    };
    busy = select.disabled = cancel.disabled = true;
    selectTarget();
    status.textContent = labels.working;
    const signal = AbortSignal.any([scope.signal, AbortSignal.timeout(120_000)]);
    try {
      if (action !== 'preview') checkTarget();
      const handoff = prepared ?? await prepareProjectHandoff(selectedSource, { readTurns, language: language(), signal });
      signal.throwIfAborted();
      if (action === 'preview') {
        prepared = handoff;
        transcript.value = handoff.text;
        transcript.parentElement.hidden = false;
        status.textContent = handoff.redacted ? labels.masked : '';
        transcript.focus();
        return;
      }
      checkTarget();
      const result = await createSession({
        prepared: handoff, signal, directory: project.root, host: project.host, workspace: project.id,
        sourceId: selectedSource.id, sendImmediately: action === 'send', beforeOpen: () => close(false),
      });
      if (scope.signal.aborted) return;
      if (dialog.open) close(false);
      if (result.status === 'fallback') notice(labels.fallback, handoff);
      else if (result.status !== 'submitted') notice(importDeliveryNotice(
        result.status === 'draft' ? 'drafted' : result.status, language()));
      else if (handoff.redacted) notice(labels.masked);
    } catch (error) {
      if (scope.signal.aborted) return;
      const message = ({
        'session-export-empty': labels.noContent, 'session-export-too-large': labels.tooLarge,
        'handoff-in-progress': importDeliveryNotice('handoff-in-progress', language()),
        'import-project-unavailable': labels.unavailable, 'remote-import-project': labels.unavailable,
      })[error.message] ?? labels.failed;
      if (dialog.open) status.textContent = message;
      else notice(message);
    } finally {
      busy = cancel.disabled = false;
      select.disabled = !choices?.size;
      selectTarget();
    }
  }

  function renderMenu() {
    for (const [menu, entry] of entries) {
      if (menu.isConnected) continue;
      entry.dispose();
      entries.delete(menu);
    }
    const menus = [...document.body.querySelectorAll(':scope > ' + menuSelector)];
    if (menus.every((menu) => entries.has(menu))) return;
    const nativeFork = app.__vue_app__?.config.globalProperties.$t?.('sidebar.fork');
    for (const row of nativeInstances(app, 'SessionRow')) {
      const session = row.props.session;
      if (!session?.id || typeof row.exposed?.closeMenu !== 'function') continue;
      for (const component of nativeInstances({ _vnode: row.subTree }, 'Menu')) {
        const menu = component.subTree.el;
        if (!menus.includes(menu) || entries.has(menu)) continue;
        const click = () => {
          const { id, title, cwd, workspaceId } = row.props.session;
          let parent = row.parent;
          while (parent && parent.type.__name !== 'WorkspaceGroup') parent = parent.parent;
          const currentProject = workspaceId ?? parent?.props.group?.workspace?.id;
          row.exposed.closeMenu();
          open({ id, title, cwd, workspaceId: currentProject }, row.subTree.el);
        };
        const fallback = document.createElement('button');
        fallback.type = 'button';
        fallback.className = 'ui-menu-item xtools-project-handoff-entry';
        fallback.setAttribute('role', 'menuitem');
        fallback.setAttribute('aria-haspopup', 'dialog');
        fallback.onclick = click;
        const position = [...menu.children].find((item) => item.textContent.trim() === nativeFork);
        if (position) position.after(fallback);
        else menu.insertBefore(fallback, menu.querySelector(':scope > .ui-menu-sep'));
        const view = nativeUi.replace(fallback, 'MenuItem', (api) => api.vnode(api.MenuItem, {
          class: 'xtools-project-handoff-entry', hasPopup: 'dialog', onClick: click,
        }, { icon: () => icon(api, 'copy'), default: () => copy().action }));
        fallback.textContent = copy().action;
        entries.set(menu, { dispose() { view?.dispose(); fallback.remove(); } });
      }
    }
  }
  scope.observe(window.MutationObserver, document.body, { childList: true }, renderMenu);
  scope.own(() => {
    close(false);
    window.clearTimeout(timer);
    for (const entry of entries.values()) entry.dispose();
    entries.clear();
  });
  renderMenu();
  return { get busy() { return busy; } };
}
