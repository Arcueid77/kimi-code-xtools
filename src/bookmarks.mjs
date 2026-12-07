const storageKey = 'kimi-code-xtools.turn-bookmarks.v1';
const copy = {
  zh: { title: '轮次书签', save: '收藏此轮', remove: '移除书签', empty: '暂无轮次书签。', open: '打开原轮次',
    unavailable: '无法定位原轮次。请检查会话或主机是否可用。', write: '无法保存书签。' },
  en: { title: 'Turn bookmarks', save: 'Bookmark turn', remove: 'Remove bookmark', empty: 'No bookmarked turns.', open: 'Open original turn',
    unavailable: 'Could not locate the turn. Check the conversation and device.', write: 'Could not save the bookmark.' },
};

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
  list.className = 'xtools-workspace-group xtools-bookmarks';
  root.append(heading, list, note);
  let stored;
  let scope;
  let rendered;
  let notice;
  let navigation;
  let decoratedSession;
  let renderedPane;
  const strings = () => copy[language()] ?? copy.en;

  function load() {
    const subject = identity();
    const key = subject && `${storageKey}.${JSON.stringify(subject)}`;
    if (scope !== key) {
      scope = key;
      navigation?.abort();
      stored = [];
      try {
        const previous = key && JSON.parse(window.localStorage.getItem(key) ?? '[]');
        if (Array.isArray(previous)) stored = previous.filter((item) => typeof item.session === 'string' && typeof item.turn === 'string');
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
    window.setTimeout(() => item.remove(), 4500);
  }

  function render() {
    const bookmarks = load();
    const text = strings();
    const key = JSON.stringify([language(), bookmarks, notice, bookmarks.map((item) => canOpen(item.session))]);
    if (key === rendered) return;
    rendered = key;
    heading.textContent = text.title;
    note.textContent = notice ? text[notice] : bookmarks.length ? '' : text.empty;
    list.replaceChildren(...bookmarks.map((bookmark) => {
      const row = document.createElement('div');
      row.className = 'xtools-workspace-row';
      const title = document.createElement('span');
      const jump = document.createElement('button');
      const remove = document.createElement('button');
      title.textContent = bookmark.title || bookmark.session;
      jump.type = remove.type = 'button';
      jump.className = remove.className = 'xtools-workspace-button';
      jump.textContent = text.open;
      jump.disabled = !canOpen(bookmark.session);
      jump.onclick = () => void open(bookmark).catch(() => toast(text.unavailable));
      remove.textContent = text.remove;
      remove.onclick = () => toggle(bookmark.session, bookmark.turn);
      row.append(title, jump, remove);
      return row;
    }));
  }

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
        button.textContent = '☆';
        owner.append(button);
      }
      const marked = bookmarks.some((item) => item.session === session && item.turn === turn);
      const label = marked ? text.remove : text.save;
      if (button.title !== label || button.dataset.session !== session || button.dataset.turn !== turn) {
        button.textContent = marked ? '★' : '☆';
        button.setAttribute('aria-pressed', String(marked));
        button.setAttribute('aria-label', label);
        button.title = label;
        button.dataset.session = session;
        button.dataset.turn = turn;
        button.onclick = () => toggle(session, turn);
      }
    }
  }

  return { root, render, decorate, dispose() {
    navigation?.abort();
    for (const node of app.querySelectorAll('.xtools-turn-bookmark')) node.remove();
    for (const node of app.querySelectorAll('.xtools-bookmark-owner')) node.classList.remove('xtools-bookmark-owner');
  } };
}
