import { lineIcon } from './native-ui.mjs';
const storageKey = 'kimi-code-xtools.turn-bookmarks.v1';
const copy = {
  zh: { title: '轮次书签', save: '收藏此轮', remove: '移除书签', empty: '暂无轮次书签。', open: '打开原轮次',
    unavailable: '无法定位原轮次。请检查会话或主机是否可用。', write: '无法保存书签。',
    filter: '筛选轮次书签', edit: '编辑书签', note: '备注', tags: '标签，用逗号分隔', apply: '保存', cancel: '取消', noMatch: '没有匹配的书签。' },
  en: { title: 'Turn bookmarks', save: 'Bookmark turn', remove: 'Remove bookmark', empty: 'No bookmarked turns.', open: 'Open original turn',
    unavailable: 'Could not locate the turn. Check the conversation and device.', write: 'Could not save the bookmark.',
    filter: 'Filter turn bookmarks', edit: 'Edit bookmark', note: 'Note', tags: 'Tags, separated by commas', apply: 'Save', cancel: 'Cancel', noMatch: 'No matching bookmarks.' },
};

export function bookmarkMetadata(note, tags) {
  return { note: String(note ?? '').trim().slice(0, 1000),
    tags: [...new Set(String(tags ?? '').split(/[,，]/).map((tag) => tag.trim().slice(0, 32)).filter(Boolean))].slice(0, 12) };
}

export function filterBookmarks(bookmarks, query) {
  const key = query.trim().toLocaleLowerCase();
  return key ? bookmarks.filter((item) => [item.title, item.note, ...(item.tags ?? [])]
    .some((value) => typeof value === 'string' && value.toLocaleLowerCase().includes(key))) : bookmarks;
}

function conversationComponents(app, sessionId) {
  const queue = [app._vnode];
  const checked = new Set();
  let chat;
  let toc;
  while (queue.length && (!chat || !toc)) {
    const vnode = queue.pop();
    if (!vnode || typeof vnode !== 'object' || checked.has(vnode)) continue;
    checked.add(vnode);
    const instance = vnode.component;
    if (instance?.props?.sessionId === sessionId) {
      if (instance.type?.__name === 'ChatPane') chat = instance;
      if (instance.type?.__name === 'ConversationToc') toc = instance;
    }
    if (instance?.subTree) queue.push(instance.subTree);
    if (Array.isArray(vnode.children)) queue.push(...vnode.children);
    if (vnode.suspense?.activeBranch) queue.push(vnode.suspense.activeBranch);
  }
  return { chat, toc };
}

function chatRoot(chat) {
  const node = chat?.subTree?.el;
  return node?.nodeType === 1 ? node : node?.parentElement;
}

export async function revealBookmarkedTurn(window, app, bookmark, { activeSession, signal }) {
  const selector = `[data-turn-id="${window.CSS.escape(bookmark.turn)}"]`;
  let page;
  let opened = false;
  let selected = false;
  while (!signal.aborted) {
    if (activeSession() !== bookmark.session) {
      if (opened) return false;
    } else {
      opened = true;
      const { chat, toc } = conversationComponents(app, bookmark.session);
      const row = chatRoot(chat)?.querySelector(selector);
      if (row) { row.scrollIntoView({ block: 'center' }); return true; }
      const turns = chat?.props?.turns;
      if (Array.isArray(turns)) {
        if (turns.some((turn) => turn.id === bookmark.turn)) {
          if (!selected && toc) { selected = true; toc.emit('select', bookmark.turn); }
        } else if (!chat.props.loadingMore && !chat.props.sessionLoading) {
          if (!chat.props.hasMoreMessages || chat.props.loadingMoreError) return false;
          const first = turns[0]?.id ?? '';
          if (page !== first) {
            page = first;
            chat.emit('loadOlderMessages', { manual: true });
          }
        }
      }
    }
    await new Promise((resolve) => window.setTimeout(resolve, 100));
  }
  return false;
}

export function createTurnBookmarks(window, app, { language, identity, activeSession, titleFor, canOpen, openSession, signal, onChange }) {
  const document = window.document;
  const root = document.createElement('div');
  const heading = document.createElement('h3');
  const note = document.createElement('p');
  note.className = 'xtools-workspace-note';
  note.setAttribute('role', 'status');
  const list = document.createElement('div');
  const filter = document.createElement('input');
  filter.type = 'search';
  filter.className = 'xtools-bookmark-filter';
  list.className = 'xtools-workspace-group xtools-bookmarks';
  root.append(heading, filter, list, note);
  let stored;
  let scope;
  let rendered;
  let notice;
  let navigation;
  let decoratedSession;
  let renderedPane;
  let editing;
  const toasts = new Map();
  const strings = () => copy[language()] ?? copy.en;

  function load() {
    const subject = identity();
    const key = subject && `${storageKey}.${JSON.stringify(subject)}`;
    if (scope !== key) {
      scope = key;
      navigation?.abort();
      editing = undefined;
      filter.value = '';
      stored = [];
      try {
        const previous = key && JSON.parse(window.localStorage.getItem(key) ?? '[]');
        if (Array.isArray(previous)) stored = previous.filter((item) => typeof item?.session === 'string' && typeof item.turn === 'string')
          .map((item) => ({ ...item, ...bookmarkMetadata(item.note, Array.isArray(item.tags) ? item.tags.join(',') : '') }));
      } catch {}
    }
    return stored;
  }

  function toggle(session, turn) {
    const bookmarks = load();
    if (!scope) return;
    const next = bookmarks.some((item) => item.session === session && item.turn === turn) ?
      bookmarks.filter((item) => item.session !== session || item.turn !== turn) :
      [{ session, turn, title: titleFor(session), at: Date.now() }, ...bookmarks];
    persist(next);
  }

  function persist(next) {
    try { window.localStorage.setItem(scope, JSON.stringify(next)); stored = next; notice = undefined; }
    catch { notice = 'write'; }
    onChange();
  }

  async function open(bookmark) {
    if (!load().includes(bookmark) || !canOpen(bookmark.session)) return;
    navigation?.abort();
    const controller = new AbortController();
    navigation = controller;
    const stopped = AbortSignal.any([signal, controller.signal, AbortSignal.timeout(45_000)]);
    notice = undefined;
    openSession(bookmark.session, { replace: activeSession() === bookmark.session });
    const reached = await revealBookmarkedTurn(window, app, bookmark, { activeSession, signal: stopped });
    if (!load().includes(bookmark) || navigation !== controller || controller.signal.aborted) return;
    if (!reached) toast(strings().unavailable);
  }

  function toast(text) {
    const item = document.createElement('div');
    item.className = 'xtools-standalone-opening';
    item.setAttribute('role', 'status');
    item.textContent = text;
    app.append(item);
    toasts.set(item, window.setTimeout(() => { item.remove(); toasts.delete(item); }, 4500));
  }

  function render() {
    const bookmarks = load();
    const text = strings();
    const shown = filterBookmarks(bookmarks, filter.value);
    const key = JSON.stringify([language(), shown, filter.value, editing, notice, shown.map((item) => canOpen(item.session))]);
    if (key === rendered) return;
    rendered = key;
    heading.textContent = text.title;
    filter.placeholder = text.filter;
    filter.setAttribute('aria-label', text.filter);
    note.textContent = notice ? text[notice] : shown.length ? '' : bookmarks.length ? text.noMatch : text.empty;
    list.replaceChildren(...shown.map((bookmark) => {
      const row = document.createElement('div');
      row.className = 'xtools-workspace-row';
      const title = document.createElement('div');
      const name = document.createElement('span');
      const details = document.createElement('p');
      const jump = document.createElement('button');
      const remove = document.createElement('button');
      name.textContent = bookmark.title || bookmark.session;
      details.textContent = [bookmark.note, bookmark.tags?.join(' · ')].filter(Boolean).join(' · ');
      title.append(name, details);
      jump.type = remove.type = 'button';
      jump.className = remove.className = 'xtools-workspace-button';
      jump.textContent = text.open;
      jump.disabled = !canOpen(bookmark.session);
      jump.onclick = () => void open(bookmark).catch(() => toast(text.unavailable));
      remove.classList.add('xtools-quiet', 'xtools-danger');
      remove.textContent = text.remove;
      remove.onclick = () => toggle(bookmark.session, bookmark.turn);
      const edit = document.createElement('button');
      edit.type = 'button';
      edit.className = 'xtools-workspace-button';
      edit.textContent = text.edit;
      edit.onclick = () => { editing = bookmark; render(); };
      row.append(title, jump, edit, remove);
      if (editing === bookmark) {
        const form = document.createElement('form');
        form.className = 'xtools-bookmark-edit';
        const comment = document.createElement('textarea');
        const tags = document.createElement('input');
        comment.value = bookmark.note ?? '';
        comment.maxLength = 1000;
        tags.value = bookmark.tags?.join(', ') ?? '';
        tags.maxLength = 450;
        comment.setAttribute('aria-label', text.note);
        tags.setAttribute('aria-label', text.tags);
        comment.placeholder = text.note;
        tags.placeholder = text.tags;
        const apply = document.createElement('button');
        const cancel = document.createElement('button');
        apply.className = cancel.className = 'xtools-workspace-button';
        apply.classList.add('xtools-workspace-primary');
        cancel.type = 'button';
        apply.type = 'submit';
        apply.textContent = text.apply;
        cancel.textContent = text.cancel;
        cancel.onclick = () => { editing = undefined; render(); };
        form.onsubmit = (event) => {
          event.preventDefault();
          const latest = load();
          if (!latest.includes(bookmark)) return;
          editing = undefined;
          persist(latest.map((item) => item === bookmark ? { ...item, ...bookmarkMetadata(comment.value, tags.value) } : item));
        };
        form.append(comment, tags, apply, cancel);
        row.append(form);
      }
      return row;
    }));
  }
  filter.oninput = () => { editing = undefined; render(); };

  function decorate() {
    const session = activeSession();
    if (!session) return;
    if (session !== decoratedSession || !chatRoot(renderedPane)?.isConnected) {
      decoratedSession = session;
      renderedPane = conversationComponents(app, session).chat;
    }
    const host = chatRoot(renderedPane);
    if (!host?.querySelectorAll) return;
    const bookmarks = load();
    const text = strings();
    for (const node of host.querySelectorAll('.u-turn [data-turn-id], .u-turn[data-turn-id]')) {
      const turn = node.dataset.turnId;
      const owner = node.closest('.u-turn');
      if (!owner || !turn) continue;
      let button = owner.querySelector(':scope > .xtools-turn-bookmark');
      if (!button) {
        owner.classList.add('xtools-bookmark-owner');
        button = document.createElement('button');
        button.type = 'button';
        button.className = 'xtools-turn-bookmark';
        button.append(lineIcon(document, 'bookmark'));
        owner.append(button);
      }
      const marked = bookmarks.some((item) => item.session === session && item.turn === turn);
      const label = marked ? text.remove : text.save;
      if (button.title !== label || button.dataset.session !== session || button.dataset.turn !== turn) {
        button.setAttribute('aria-pressed', String(marked));
        button.setAttribute('aria-label', label);
        button.title = label;
        button.dataset.session = session;
        button.dataset.turn = turn;
        button.onclick = () => toggle(session, turn);
      }
    }
  }

  return { root, render, decorate,
    exportAnchors: () => load().map(({ session, turn }) => ({ session, turn })).slice(0, 250),
    mergeAnchors(items) {
      const current = load();
      if (!scope || !Array.isArray(items)) return;
      const seen = new Set(current.map(item => JSON.stringify([item.session, item.turn])));
      const next = [...current];
      for (const { session, turn } of items.slice(0, 250)) {
        const key = JSON.stringify([session, turn]);
        if (seen.has(key) || typeof session !== 'string' || typeof turn !== 'string') continue;
        seen.add(key);
        next.push({ session, turn, title: titleFor(session), at: Date.now() });
      }
      if (next.length !== current.length) persist(next);
    },
    dispose() {
    navigation?.abort();
    editing = undefined;
    for (const [toast, timer] of toasts) { window.clearTimeout(timer); toast.remove(); }
    toasts.clear();
    for (const node of app.querySelectorAll('.xtools-turn-bookmark')) node.remove();
    for (const node of app.querySelectorAll('.xtools-bookmark-owner')) node.classList.remove('xtools-bookmark-owner');
  } };
}
