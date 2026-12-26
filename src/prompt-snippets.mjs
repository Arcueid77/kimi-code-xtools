import { lineIcon } from './native-ui.mjs';
import { normalizeSnippets, snippetLimits, validateSnippetText } from './feature-config.mjs';
import { insertPlainText } from './editor-flow.mjs';

export function captureCaret(editor) {
  const selection = editor.ownerDocument.getSelection();
  const caret = selection?.rangeCount && editor.contains(selection.getRangeAt(0).commonAncestorContainer)
    ? selection.getRangeAt(0).cloneRange() : null;
  caret?.collapse(false);
  return caret;
}

export function insertAtCaret(editor, caret, text) {
  if (!editor?.isConnected || !editor.isContentEditable || !editor.getClientRects().length) return false;
  const document = editor.ownerDocument;
  const selection = document.getSelection();
  if (!selection) return false;
  editor.focus();
  const range = caret && editor.contains(caret.commonAncestorContainer) ? caret : document.createRange();
  if (range !== caret) range.selectNodeContents(editor);
  range.collapse(false);
  selection.removeAllRanges();
  selection.addRange(range);
  try { return insertPlainText(editor, text); } catch { return false; }
}

const key = 'kimi-code-xtools.prompt-snippets.v1';
const editable = '.ProseMirror[contenteditable="true"]';
const words = {
  zh: { entry: '提示词', insert: '插入提示词片段', search: '搜索片段', add: '新建片段', edit: '编辑', close: '关闭',
    title: '标题', text: '片段正文', save: '保存', remove: '删除片段', back: '返回', copy: '复制',
    create: '新建提示词片段', modify: '编辑提示词片段', first: '新建片段后，点击标题即可插入到光标处。', confirm: '确认删除',
    empty: '暂无匹配片段。', invalid: '请输入标题和片段正文，并检查长度。',
    secret: '片段疑似含有凭据。可改用变量占位符。', limit: '片段库已达到条数或体积上限。',
    storage: '无法保存片段。', unavailable: '当前输入框无法插入，可复制片段。', copied: '已复制片段。' },
  en: { entry: 'Prompts', insert: 'Insert prompt snippet', search: 'Search snippets', add: 'New snippet', edit: 'Edit', close: 'Close',
    title: 'Title', text: 'Snippet text', save: 'Save', remove: 'Delete snippet', back: 'Back', copy: 'Copy',
    create: 'New prompt snippet', modify: 'Edit prompt snippet', first: 'Create a snippet, then select its title to insert it at the cursor.', confirm: 'Confirm deletion',
    empty: 'No matching snippets.', invalid: 'Enter a title and text within the length limits.',
    secret: 'This snippet may contain a credential. Use a variable placeholder.',
    limit: 'The library has reached its size or item limit.', storage: 'Could not save the snippet.',
    unavailable: 'This composer could not insert the text. You can copy the snippet.', copied: 'Snippet copied.' },
};

export function createSnippetLibrary(storage) {
  return {
    list() {
      try { return normalizeSnippets(JSON.parse(storage.getItem(key))) ?? []; }
      catch { return []; }
    },
    replace(value) {
      const next = normalizeSnippets(value);
      if (!next) throw new Error('invalid-prompt-snippets');
      storage.setItem(key, JSON.stringify(next));
      return next;
    },
  };
}

export function previewSnippetImport(library, snippets) {
  const snapshot = library.list();
  return {
    current: snapshot.length, incoming: snippets?.length,
    apply(replace) {
      if (replace !== true || snippets === undefined) return;
      if (JSON.stringify(snapshot) !== JSON.stringify(library.list())) throw new Error('snippets-changed');
      library.replace(snippets);
    },
  };
}

export function snippetReplacementLabel({ current, incoming }, language) {
  if (language === 'zh') return incoming === 0 ? '清空本机全部 ' + current + ' 条提示词片段' :
    '用导入的 ' + incoming + ' 条提示词片段替换本机 ' + current + ' 条';
  return incoming === 0 ? 'Clear all local prompt snippets (' + current + ')' :
    'Replace local prompt snippets (' + current + ') with the imported list (' + incoming + ')';
}

export function installPromptSnippets(window, app, { scope, language, context, library }) {
  const document = window.document;
  const entries = new Map();
  const dialog = document.createElement('dialog');
  dialog.className = 'xtools-prompt-dialog xtools-snippets';
  dialog.setAttribute('aria-labelledby', 'xtools-prompt-heading');
  dialog.innerHTML =
    '<header><h2 id="xtools-prompt-heading"></h2><button class="xtools-icon-button" type="button" data-close></button></header>' +
    '<div data-snippet-list>' +
      '<div class="xtools-snippet-tools"><label class="xtools-filter"><input type="search" maxlength="100" data-search></label>' +
      '<button type="button" class="xtools-workspace-button" data-action="add"></button></div><ul data-results></ul>' +
    '</div>' +
    '<form hidden>' +
      '<label><span data-copy="title"></span><input required data-title></label>' +
      '<label><span data-copy="text"></span><textarea required data-body rows="5"></textarea></label>' +
      '<div class="xtools-workflow-actions"><button type="button" class="xtools-workspace-button xtools-quiet xtools-danger" data-action="remove"></button>' +
        '<button type="button" class="xtools-workspace-button" data-action="copy"></button>' +
        '<button type="button" class="xtools-workspace-button" data-action="back"></button>' +
        '<button type="submit" class="xtools-workspace-button xtools-workspace-primary" data-copy="save"></button></div>' +
    '</form><p data-notice role="status"></p>';
  document.body.append(dialog);
  const node = (selector) => dialog.querySelector(selector);
  const search = node('[data-search]');
  const dismiss = node('[data-close]');
  dismiss.append(lineIcon(document, 'close'));
  search.before(lineIcon(document, 'search'));
  const title = node('[data-title]');
  const body = node('[data-body]');
  const form = node('form');
  title.maxLength = snippetLimits.title;
  body.maxLength = snippetLimits.content;
  let active, edit, notice, displayedLanguage, deleting;
  const copy = () => words[language()] ?? words.en;

  function close(refocus = true) {
    const trigger = active?.trigger;
    trigger?.setAttribute('aria-expanded', 'false');
    active = undefined;
    if (dialog.open) dialog.close();
    if (refocus && trigger?.isConnected) trigger.focus();
  }

  function open(editor, trigger) {
    const location = context();
    if (location === undefined || !editor.getClientRects().length || !editor.isContentEditable) return;
    const caret = captureCaret(editor);
    active = { editor, trigger, location, caret };
    search.value = '';
    edit = notice = undefined;
    render();
    dialog.showModal();
    trigger.setAttribute('aria-expanded', 'true');
    search.focus();
  }

  function insert(item) {
    const target = active;
    if (!target || target.location !== context() || !target.editor.isConnected || scope.signal.aborted) {
      close(false);
      return;
    }
    close(false);
    const { editor, caret, trigger } = target;
    if (insertAtCaret(editor, caret, item.content)) return;
    if (!trigger.isConnected) return;
    active = target;
    edit = item.id;
    title.value = item.title;
    body.value = item.content;
    notice = 'unavailable';
    render();
    dialog.showModal();
    trigger.setAttribute('aria-expanded', 'true');
    body.focus();
  }

  function editItem(item) {
    edit = item?.id ?? '';
    title.value = item?.title ?? '';
    body.value = item?.content ?? '';
    notice = undefined;
    render();
    title.focus();
  }

  function render() {
    const labels = copy();
    displayedLanguage = language();
    for (const element of dialog.querySelectorAll('[data-copy], [data-action]')) {
      element.textContent = labels[element.dataset.copy ?? element.dataset.action];
    }
    deleting = false;
    const editing = edit !== undefined;
    node('h2').textContent = !editing ? labels.insert : edit ? labels.modify : labels.create;
    dismiss.title = labels.close;
    dismiss.setAttribute('aria-label', labels.close);
    search.placeholder = labels.search;
    search.setAttribute('aria-label', labels.search);
    node('[data-action="add"]').prepend(lineIcon(document, 'plus'));
    node('[data-snippet-list]').hidden = editing;
    form.hidden = !editing;
    node('[data-action="remove"]').hidden = !edit;
    node('[data-action="copy"]').hidden = !edit;
    node('[data-notice]').textContent = labels[notice] ?? '';
    if (editing) return;
    const query = search.value.trim().toLocaleLowerCase();
    const snippets = library.list();
    const rows = snippets.filter((item) => [item.title, item.content].some((value) => value.toLocaleLowerCase().includes(query)));
    node('[data-action="add"]').disabled = snippets.length >= snippetLimits.count;
    const results = rows.map((item) => {
      const row = document.createElement('li');
      const insertButton = document.createElement('button');
      const editButton = document.createElement('button');
      insertButton.type = editButton.type = 'button';
      insertButton.className = 'xtools-snippet-insert';
      const name = document.createElement('span');
      name.textContent = item.title;
      const preview = document.createElement('small');
      preview.textContent = item.content.slice(0, 160);
      insertButton.append(name, preview);
      insertButton.title = item.title;
      insertButton.onclick = () => insert(item);
      editButton.className = 'xtools-icon-button';
      editButton.title = labels.edit;
      editButton.append(lineIcon(document, 'edit'));
      editButton.setAttribute('aria-label', labels.edit + ' · ' + item.title);
      editButton.onclick = () => editItem(item);
      row.append(insertButton, editButton);
      return row;
    });
    if (!rows.length) {
      const empty = document.createElement('li');
      empty.textContent = snippets.length ? labels.empty : labels.first;
      results.push(empty);
    }
    node('[data-results]').replaceChildren(...results);
  }

  dismiss.onclick = () => close();
  node('[data-action="add"]').onclick = () => editItem();
  const back = () => { edit = notice = undefined; render(); search.focus(); };
  node('[data-action="back"]').onclick = back;
  node('[data-action="copy"]').onclick = async () => {
    try { await window.navigator.clipboard.writeText(body.value); notice = 'copied'; }
    catch { body.focus(); body.select(); }
    if (dialog.open) render();
  };
  const remove = node('[data-action="remove"]');
  remove.onblur = () => { deleting = false; remove.textContent = copy().remove; };
  remove.onclick = () => {
    if (!deleting) {
      deleting = true;
      remove.focus();
      remove.textContent = copy().confirm;
      return;
    }
    try { library.replace(library.list().filter((item) => item.id !== edit)); back(); }
    catch { notice = 'storage'; render(); }
  };
  form.onsubmit = (event) => {
    event.preventDefault();
    const value = { title: title.value, content: body.value };
    notice = validateSnippetText(value);
    if (!notice) {
      const items = library.list();
      const id = edit || window.crypto.randomUUID();
      const saved = [{ ...value, id, updatedAt: Date.now() }, ...items.filter((item) => item.id !== id)];
      try { library.replace(saved); back(); return; }
      catch (error) { notice = error.message === 'invalid-prompt-snippets' ? 'limit' : 'storage'; }
    }
    render();
  };
  search.oninput = render;
  search.onkeydown = (event) => {
    if (event.isComposing || event.key !== 'ArrowDown') return;
    event.preventDefault();
    node('.xtools-snippet-insert')?.focus();
  };
  dialog.oncancel = (event) => { event.preventDefault(); close(); };
  scope.own(() => {
    close(false);
    dialog.remove();
    for (const button of entries.values()) button.remove();
    entries.clear();
  });

  return function paint() {
    if (active && (active.location !== context() || !active.editor.isConnected)) close(false);
    for (const [toolbar, button] of entries) {
      if (app.contains(toolbar) && button.isConnected) continue;
      button.remove();
      entries.delete(toolbar);
    }
    for (const toolbar of app.querySelectorAll('.composer .toolbar-left')) {
      if (!toolbar.closest('.composer')?.querySelector(editable)) continue;
      let button = entries.get(toolbar);
      if (!button) {
        button = document.createElement('button');
        button.type = 'button';
        button.className = 'xtools-prompt-trigger';
        button.append(lineIcon(document, 'insert'), document.createElement('span'));
        button.setAttribute('aria-expanded', 'false');
        button.setAttribute('aria-haspopup', 'dialog');
        button.onmousedown = (event) => { if (event.button === 0) event.preventDefault(); };
        button.onclick = () => {
          const current = toolbar.closest('.composer')?.querySelector(editable);
          if (current) open(current, button);
        };
        const plus = toolbar.querySelector('button.composer-attach');
        if (plus) plus.after(button);
        else toolbar.prepend(button);
        entries.set(toolbar, button);
      }
      const labels = copy();
      button.setAttribute('aria-label', labels.insert);
      if (button.title !== labels.insert) button.title = labels.insert;
      const caption = button.lastElementChild;
      if (caption.textContent !== labels.entry) caption.textContent = labels.entry;
    }
    if (active && displayedLanguage !== language()) render();
  };
}
