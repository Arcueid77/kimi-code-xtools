import { nativeInstances } from './native-ui.mjs';

const text = {
  zh: {
    rewind: '回退到本轮之前', confirm: '回退会从这条会话中移除本轮及后续轮次。文件和工具执行结果需单独处理。确定继续？',
    proceed: '确认回退', busy: '会话正在运行、等待交互或刚刚发生变化。', rewound: '已回退会话。', failed: '原生操作未完成，请检查会话状态。',
    paste: '长文本粘贴', keep: '保留纯文本', attach: '转为 TXT 附件', restore: '还原为纯文本', cancel: '取消',
    editor: '在外部编辑器打开', local: '仅本机文件支持此编辑器入口。', needsEditor: '所选编辑器不可用。请检查安装位置。',
    default: '系统默认', code: 'VS Code', cursor: 'Cursor',
  },
  en: {
    rewind: 'Rewind to before this turn', confirm: 'Rewinding removes this turn and all later turns from the chat. File and tool side effects require separate handling. Continue?',
    proceed: 'Confirm rewind', busy: 'The chat is running, waiting for input, or has changed.', rewound: 'Conversation rewound.',
    failed: 'The native action did not complete. Check the conversation status.',
    paste: 'Long text paste', keep: 'Keep plain text', attach: 'Attach as TXT', restore: 'Restore plain text', cancel: 'Cancel',
    editor: 'Open in external editor', local: 'This editor action supports local files only.', needsEditor: 'The selected editor is unavailable. Check its installation.',
    default: 'System default', code: 'VS Code', cursor: 'Cursor',
  },
};

export function readyToRewind(session, approvals = 0, questions = 0) {
  return session?.activity === 'idle' && (session.pending_interaction === 'none' || session.pending_interaction == null) &&
    !approvals && !questions && !session.archived &&
    (session.environment_id === undefined || session.environment_id === 'local');
}

export function pathSegments(path) {
  if (typeof path !== 'string' || path.length > 4096 || /[\x00-\x1f\x7f]/.test(path)) return null;
  const normal = path.replaceAll('\\', '/');
  if (!/^(?:[a-z]:\/|\/(?!\/))/i.test(normal) || normal.split('/').some(part => part === '.' || part === '..')) return null;
  return normal;
}

function notice(app, scope) {
  let node, timer;
  scope.own(() => { clearTimeout(timer); node?.remove(); });
  return (message) => {
    clearTimeout(timer);
    if (!node) {
      node = app.ownerDocument.createElement('p');
      node.className = 'xtools-workflow-notice';
      node.setAttribute('role', 'status');
    }
    node.textContent = message;
    app.append(node);
    timer = setTimeout(() => node.remove(), 5000);
  };
}

export async function findNativeTurn(read, number, signal, maxPages = 24) {
  let before;
  for (let i = 0; i < maxPages; i++) {
    signal.throwIfAborted();
    const page = await read(before, signal);
    const items = Array.isArray(page?.turns) ? page.turns : [];
    const target = items.find(turn => turn.turn_number === number);
    if (typeof target?.turn_id === 'string') return target.turn_id;
    const oldest = Math.min(...items.map(turn => Number.isSafeInteger(turn?.ordinal) ? turn.ordinal : Infinity));
    if (!page?.has_more || !Number.isFinite(oldest) || (before !== undefined && oldest >= before)) return;
    before = oldest;
  }
}

export function installRewind(app, { scope, language, activeSession, isLocal, kap, pending, readTurns }) {
  const controls = new Map();
  let working = false;
  let cancelConfirmation;
  const inform = notice(app, scope);
  scope.own(() => { cancelConfirmation?.(); for (const node of controls.values()) node.remove(); controls.clear(); });
  function confirm(strings) {
    const document = app.ownerDocument;
    const modal = document.createElement('dialog');
    const message = document.createElement('p');
    modal.className = 'xtools-rewind-confirm';
    modal.setAttribute('aria-label', strings.rewind);
    message.textContent = strings.confirm;
    modal.append(message);
    return new Promise(resolve => {
      const finish = (value) => {
        cancelConfirmation = undefined;
        modal.remove();
        resolve(value);
      };
      cancelConfirmation = () => finish(false);
      for (const [label, accepted] of [[strings.cancel, false], [strings.proceed, true]]) {
        const action = document.createElement('button');
        action.type = 'button';
        action.className = 'xtools-workspace-button';
        if (accepted) action.classList.add('xtools-danger');
        action.autofocus = !accepted;
        action.textContent = label;
        action.onclick = () => finish(accepted);
        modal.append(action);
      }
      modal.oncancel = (event) => { event.preventDefault(); finish(false); };
      app.append(modal);
      try { modal.showModal(); } catch { finish(false); }
    });
  }
  async function rewind(id, number, stillPresent) {
    const strings = text[language()] ?? text.en;
    if (working || !stillPresent()) return;
    working = true;
    const sessionPath = '/sessions/' + encodeURIComponent(id);
    const valid = (session) => stillPresent() && readyToRewind(session, ...(pending(id) ?? []));
    try {
      const before = await kap(sessionPath, { signal: scope.signal });
      if (!valid(before) || !Number.isFinite(Date.parse(before.updated_at))) { inform(strings.busy); return; }
      const turnId = await findNativeTurn((cursor, signal) => readTurns(id, cursor, signal), number, scope.signal);
      if (!turnId || !stillPresent()) { inform(strings.failed); return; }
      if (!await confirm(strings)) return;
      const after = await kap(sessionPath, { signal: scope.signal });
      if (!valid(after) || before.updated_at !== after.updated_at) { inform(strings.busy); return; }
      const result = await kap(sessionPath + ':undo', { body: { turn_id: turnId }, signal: scope.signal });
      const removed = Array.isArray(result.removed_turn_ids) && result.removed_turn_ids.includes(turnId);
      if (!scope.signal.aborted) inform(removed ? strings.rewound : strings.failed);
    } catch { if (!scope.signal.aborted) inform(strings.failed); }
    finally { working = false; }
  }
  return () => {
    const id = activeSession();
    const live = new Set();
    if (id && isLocal(id)) for (const instance of nativeInstances(app, 'ChatPane')) {
      const anchor = instance.subTree?.el;
      const root = anchor?.nodeType === 1 ? anchor : anchor?.parentElement;
      const turns = instance.props?.turns;
      if (!root?.getClientRects?.().length || !Array.isArray(turns) || instance.props.readOnly) continue;
      for (const row of root.querySelectorAll('.a-msg[data-turn-id]')) {
        const actions = row.querySelector('.a-reply-actions, .a-msg-meta');
        const turn = turns.find(value => value.id === row.dataset.turnId);
        if (!actions || !Number.isSafeInteger(turn?.daemonTurnId) || !Number.isSafeInteger(turn.forkTurnIndex)) continue;
        live.add(actions);
        let action = controls.get(actions);
        if (!action) {
          action = app.ownerDocument.createElement('button');
          action.type = 'button';
          action.className = 'xtools-turn-rewind xtools-workspace-button xtools-quiet';
          actions.append(action);
          controls.set(actions, action);
        }
        action.textContent = (text[language()] ?? text.en).rewind;
        action.onclick = scope.guard(() => rewind(id, turn.daemonTurnId, () =>
          !scope.signal.aborted && action.isConnected && activeSession() === id && isLocal(id) &&
          instance.props.turns?.some(value => value.daemonTurnId === turn.daemonTurnId)));
      }
    }
    for (const [parent, action] of controls) if (!live.has(parent)) { action.remove(); controls.delete(parent); }
  };
}

export function pastePlan(clipboard, limit) {
  if (!clipboard || clipboard.files?.length || [...(clipboard.items ?? [])].some(item => item.kind === 'file')) return null;
  const plain = clipboard.getData('text/plain');
  if (!plain) return null;
  if (plain.length > limit) return { text: plain, offerAttachment: true };
  return clipboard.getData('text/html') ? { text: plain, offerAttachment: false } : null;
}

export function insertPlainText(editor, value) {
  return editor.ownerDocument.execCommand?.('insertText', false, value) === true;
}

export function installPlainPaste(window, app, { scope, language, limit, activeSession, isLocal }) {
  const ownEvent = new WeakSet();
  let pending, point, restore, timer;
  function clearRestore() {
    window.clearTimeout(timer);
    restore?.button.remove();
    restore = undefined;
  }
  scope.own(() => { clearRestore(); pending?.remove(); pending = point = undefined; });
  scope.observe(window.MutationObserver, app, { childList: true, subtree: true }, () => {
    if (restore && (!restore.pill.isConnected || activeSession() !== restore.session)) clearRestore();
  });
  function dispatch(editor, value, attachment) {
    if (!attachment && insertPlainText(editor, value)) return;
    const data = new window.DataTransfer();
    if (attachment) data.items.add(new window.File([value], 'pasted-text.txt', { type: 'text/plain' }));
    else data.setData('text/plain', value);
    const event = new window.ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true });
    ownEvent.add(event);
    editor.dispatchEvent(event);
  }
  function restoreAttachment(editor, session, original, before) {
    const deadline = Date.now() + 8000;
    const find = () => {
      if (scope.signal.aborted || !editor.isConnected || activeSession() !== session || Date.now() >= deadline) return;
      const additions = [...editor.querySelectorAll('.attachment-pill')].filter(pill =>
        !before.has(pill) && (pill.dataset.attachmentName ?? pill.textContent) === 'pasted-text.txt');
      if (additions.length !== 1) { timer = window.setTimeout(find, 100); return; }
      const [pill] = additions;
      const document = editor.ownerDocument;
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'xtools-workspace-button xtools-restore-paste';
      button.textContent = (text[language()] ?? text.en).restore;
      button.onclick = () => {
        if (!editor.contains(pill) || activeSession() !== session || scope.signal.aborted) return;
        editor.focus();
        const range = document.createRange();
        range.selectNode(pill);
        const selection = document.getSelection();
        selection.removeAllRanges();
        selection.addRange(range);
        if (document.execCommand?.('insertText', false, original)) clearRestore();
      };
      editor.closest('.composer').after(button);
      restore = { pill, session, button };
    };
    find();
  }
  scope.listen(app, 'paste', (event) => {
    if (ownEvent.has(event) || event.defaultPrevented) return;
    const editor = event.target?.closest?.('.composer .ProseMirror[contenteditable="true"]');
    const session = activeSession();
    if (!editor || (session && !isLocal(session))) return;
    const value = pastePlan(event.clipboardData, limit());
    if (!value) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    clearRestore();
    pending?.remove();
    if (!value.offerAttachment) { dispatch(editor, value.text, false); return; }
    const strings = text[language()] ?? text.en;
    const document = app.ownerDocument;
    const box = document.createElement('div');
    box.className = 'xtools-paste-choice';
    box.setAttribute('role', 'group');
    box.setAttribute('aria-label', strings.paste);
    const label = document.createElement('span');
    label.textContent = strings.paste + ' · ' + value.text.length.toLocaleString(language());
    box.append(label);
    point = document.getSelection()?.rangeCount ? document.getSelection().getRangeAt(0).cloneRange() : undefined;
    function choose(attachment) {
      box.remove();
      pending = undefined;
      if (attachment === undefined || !editor.isConnected || activeSession() !== session || scope.signal.aborted) {
        point = undefined;
        return;
      }
      editor.focus();
      if (point && editor.contains(point.commonAncestorContainer)) {
        const selection = document.getSelection();
        selection.removeAllRanges();
        selection.addRange(point);
      }
      point = undefined;
      const before = new Set(editor.querySelectorAll('.attachment-pill'));
      dispatch(editor, value.text, attachment);
      if (attachment) restoreAttachment(editor, session, value.text, before);
    }
    for (const [title, action] of [[strings.attach, true], [strings.keep, false], [strings.cancel, undefined]]) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'xtools-workspace-button';
      if (action === true) button.classList.add('xtools-workspace-primary');
      if (action === undefined) button.classList.add('xtools-quiet');
      button.textContent = title;
      button.onclick = () => choose(action);
      box.append(button);
    }
    editor.closest('.composer').after(box);
    pending = box;
  }, true);
  scope.listen(app, 'keydown', (event) => {
    if (event.key === 'Escape' && pending?.isConnected && pending.contains(event.target)) {
      pending.remove();
      pending = point = undefined;
    }
  }, true);
}

export function previewLine(root, props) {
  const candidate = props?.line ?? props?.file?.line ?? props?.highlightRange?.startLine ??
    Number(root.querySelector('.line-highlighted[data-line], .hl-highlighted[data-line]')?.dataset.line);
  return Number.isSafeInteger(candidate) && candidate > 0 ? candidate : undefined;
}

export function installExternalEditor(window, app, { scope, language, activeSession, isLocal, editor, kap, openEditor }) {
  let action;
  const inform = notice(app, scope);
  scope.own(() => action?.remove());
  return () => {
    const preview = [...nativeInstances(app, 'FilePreview')].find(instance =>
      instance.subTree.el?.getClientRects?.().length && typeof instance.props.file?.path === 'string');
    const root = preview?.subTree.el;
    const bar = root?.querySelector('.fp-head, .fp-actions') ?? root?.firstElementChild;
    if (!bar) { action?.remove(); return; }
    const id = activeSession(), path = pathSegments(preview.props.file.path);
    const strings = text[language()] ?? text.en;
    if (!action) {
      action = app.ownerDocument.createElement('button');
      action.type = 'button';
      action.className = 'xtools-workspace-button xtools-open-editor xtools-quiet';
    }
    if (action.parentElement !== bar) bar.append(action);
    const choice = editor();
    action.textContent = strings.editor + ' · ' + strings[choice];
    action.disabled = !id || !isLocal(id) || !path;
    action.title = action.disabled ? strings.local : action.textContent;
    action.onclick = scope.guard(async () => {
      if (activeSession() !== id || !isLocal(id) || !path) return;
      const line = previewLine(root, preview.props);
      try {
        if (choice === 'default') await kap('/sessions/' + encodeURIComponent(id) + '/fs:open',
          { body: { path, line }, signal: scope.signal });
        else await openEditor({ session: id, path, line, editor: choice }, scope.signal);
      } catch { if (!scope.signal.aborted) inform(strings.needsEditor); }
    });
  };
}
