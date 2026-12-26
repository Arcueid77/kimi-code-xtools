import { nativeInstances } from './native-ui.mjs';
import { remoteIdOrigin } from './remote-identity.mjs';

const shellTool = /^(bash|shell|powershell|terminal|exec_command|shell_command)$/i;
const pageSize = 50;
const literal = (value) => new RegExp(value.replace(/[.*+?^$(){}[\]\\|]/g, '\\$&'), 'iu');

export function searchTurn(turn, query, { includeTerminal = true } = {}) {
  if (!query || !Array.isArray(turn?.items)) return;
  const match = literal(query);
  for (const item of turn.items) {
    const message = item?.type === 'user_message' || item?.type === 'assistant_message';
    const terminal = includeTerminal && item?.type === 'tool_call' && shellTool.test(item.name);
    if (!message && !terminal) continue;
    const fields = message ? [item.text] : [item.input?.command, item.output, item.error];
    for (const value of fields) {
      if (typeof value !== 'string') continue;
      const hit = match.exec(value);
      if (!hit) continue;
      const start = Math.max(0, hit.index - 80);
      const end = hit.index + hit[0].length;
      return { category: terminal ? 'terminal' : 'message', before: (start ? '…' : '') + value.slice(start, hit.index),
        hit: hit[0], after: value.slice(end, end + 115) + (end + 115 < value.length ? '…' : '') };
    }
  }
}

export function createHistorySearch({ list, turns }) {
  let sessions = [], next, archived = false, done = false, skipped = 0, checked = 0, turnCount = 0;
  const visitedPages = new Set();
  const seen = new Set();
  // Keep completed reads if the view closes partway through this batch.
  let matches = [];
  return async (query, signal, pages = 12) => {
    for (let reads = 0; reads < pages && !done; reads++) {
      signal.throwIfAborted();
      if (!sessions.length) {
        const listPage = await list({ archived, cursor: next, signal });
        signal.throwIfAborted();
        sessions = listPage.items.filter(item => {
          if (!item?.id || seen.has(item.id) || item.parent_session_id || remoteIdOrigin(item.id) ||
              (item.environment_id != null && item.environment_id !== 'local')) return false;
          seen.add(item.id);
          return true;
        });
        next = listPage.next;
        if (next) {
          const pageKey = JSON.stringify([archived, next]);
          if (visitedPages.has(pageKey)) { next = undefined; skipped++; }
          else visitedPages.add(pageKey);
        }
        if (!sessions.length && !next) {
          if (archived) done = true;
          archived = true;
        }
        continue;
      }
      const session = sessions[0];
      const before = session.beforeOrdinal;
      try {
        const page = await turns(session.id, before, signal);
        signal.throwIfAborted();
        if (!Array.isArray(page?.turns)) throw new Error('missing-turns');
        turnCount += page.turns.length;
        let oldest = Infinity;
        for (const turn of page.turns) {
          if (!Number.isSafeInteger(turn.ordinal)) continue;
          oldest = Math.min(oldest, turn.ordinal);
          const hit = searchTurn(turn, query);
          if (hit && typeof turn.turn_id === 'string') matches.push({ ...hit, session: session.id, title: session.title,
            turn: turn.turn_id, turnNumber: turn.turn_number, ordinal: turn.ordinal });
        }
        if (page.has_more && Number.isFinite(oldest) && (before === undefined || oldest < before)) {
          // Interleave long conversations with the others in this list page.
          sessions.shift();
          sessions.push({ id: session.id, title: session.title, beforeOrdinal: oldest });
          continue;
        }
        if (page.has_more) skipped++;
      } catch {
        signal.throwIfAborted();
        skipped++;
      }
      checked++;
      sessions.shift();
      if (!sessions.length && !next) {
        if (archived) done = true;
        archived = true;
      }
    }
    const batch = { matches, more: !done, skipped, checked, turnCount };
    matches = [];
    return batch;
  };
}

const strings = {
  zh: { title: '本机正文搜索', query: '关键词', find: '搜索', more: '继续搜索', pause: '暂停', cancel: '取消搜索', turns: '已读取轮次', loading: '正在搜索…',
    previous: '上一页', next: '下一页', found: '命中轮次', done: '扫描结束', partial: '还有历史未扫描',
    coverage: '搜索本机正文、代码块和 KAP 已保留的终端工具输出，自动分批搜索普通和归档会话，离开本页会暂停。',
    rows: '已扫描会话', skipped: '读取失败或覆盖不完整', unavailable: '无法读取本机历史。',
    message: '正文', terminal: '终端', untitled: '会话', missing: '已打开会话，当前版本无法自动加载此轮次。' },
  en: { title: 'Local text search', query: 'Search text', find: 'Search', more: 'Resume search', pause: 'Pause', cancel: 'Cancel search', turns: 'Turns read', loading: 'Searching…',
    previous: 'Previous', next: 'Next', found: 'Matching turns', done: 'Scan finished', partial: 'More history to scan',
    coverage: 'Scans local messages, code blocks and terminal tool output retained by KAP in batches, including archived chats. Leaving this page pauses the search.',
    rows: 'Chats scanned', skipped: 'Failed or incomplete', unavailable: 'Could not read local history.',
    message: 'Message', terminal: 'Terminal', untitled: 'Conversation', missing: 'Chat opened. This version could not load the matching turn automatically.' },
};

export function createLocalSearchPage(window, app, { language, list, turns, openSession, activeSession }) {
  const document = app.ownerDocument;
  const root = document.createElement('section');
  root.dataset.xtoolsSection = 'local-search';
  root.hidden = true;
  const heading = document.createElement('h2'), form = document.createElement('form');
  const input = document.createElement('input'), submit = document.createElement('button'), more = document.createElement('button');
  const cancel = document.createElement('button');
  const coverage = document.createElement('p'), status = document.createElement('p'), results = document.createElement('div');
  const pager = document.createElement('div'), position = document.createElement('span');
  const previous = document.createElement('button'), next = document.createElement('button');
  pager.className = 'xtools-request-pagination';
  pager.hidden = true;
  previous.type = next.type = 'button';
  previous.className = next.className = 'xtools-workspace-button';
  position.dataset.pagePosition = '';
  pager.append(previous, position, next);
  heading.id = 'xtools-local-search-title';
  root.setAttribute('aria-labelledby', heading.id);
  input.type = 'search';
  input.maxLength = 160;
  input.required = true;
  submit.type = 'submit';
  more.type = cancel.type = 'button';
  more.hidden = true;
  submit.className = 'xtools-workspace-button xtools-workspace-primary';
  more.className = cancel.className = 'xtools-workspace-button';
  coverage.className = status.className = 'xtools-workspace-note';
  status.setAttribute('role', 'status');
  form.className = 'xtools-workflow-form';
  form.append(input, submit, more, cancel);
  root.append(heading, coverage, form, status, pager, results);
  let query, cursor, scope, pending, highlightedRow, jumpTimer, navigation;
  let matches = [], page = 0, progress, failed = false, locale;
  const words = () => strings[language()] ?? strings.en;
  const clearMark = () => {
    highlightedRow?.removeAttribute('data-xtools-local-search-target');
    highlightedRow = undefined;
    window.CSS?.highlights?.delete('xtools-local-search');
  };

  function choose(hit) {
    clearTimeout(jumpTimer);
    clearMark();
    const token = ++navigation;
    if (openSession(hit.session) === false) return;
    const deadline = Date.now() + 12_000;
    let lastLoad = 0;
    let hasOpened = false;
    function tick() {
      if (!scope || scope.signal.aborted || token !== navigation) return;
      if (Date.now() >= deadline) {
        if (hasOpened) {
          const note = document.createElement('p');
          note.className = 'xtools-workflow-notice';
          note.textContent = words().missing;
          note.setAttribute('role', 'status');
          app.append(note);
          const timer = window.setTimeout(() => note.remove(), 4000);
          scope.own(() => { window.clearTimeout(timer); note.remove(); });
        }
        return;
      }
      if (activeSession() === hit.session) {
        hasOpened = true;
        const pane = [...nativeInstances(app, 'ConversationPane')].find(x => x.props.sessionId === hit.session);
        const chat = pane && [...nativeInstances(app, 'ChatPane', pane.subTree.el)].find(x => !x.props.readOnly);
        const loaded = chat?.props.turns ?? [];
        const wanted = loaded.find(turn => turn.id === hit.turn || turn.id?.startsWith(hit.turn + ':') ||
          (Number.isSafeInteger(hit.turnNumber) && turn.role === 'assistant' &&
            turn.daemonTurnId <= hit.turnNumber && turn.forkTurnIndex >= hit.turnNumber));
        const hostKey = pane && Object.getOwnPropertySymbols(pane.provides ?? {}).find(key => key.description === 'transcript-scroll');
        const host = hostKey && pane.provides[hostKey];
        const row = wanted && pane?.subTree.el.querySelector('[data-turn-id="' + window.CSS.escape(wanted.id) + '"]');
        if (row) {
          if (highlightedRow !== row) {
            highlightedRow = row;
            row.setAttribute('data-xtools-local-search-target', '');
            const walker = document.createTreeWalker(row, window.NodeFilter.SHOW_TEXT);
            const pattern = literal(hit.hit);
            for (let node; (node = walker.nextNode());) {
              const selection = pattern.exec(node.nodeValue);
              if (!selection || typeof window.Highlight !== 'function' || !window.CSS?.highlights) continue;
              const range = document.createRange();
              range.setStart(node, selection.index);
              range.setEnd(node, selection.index + selection[0].length);
              window.CSS.highlights.set('xtools-local-search', new window.Highlight(range));
              break;
            }
          }
          if (typeof host?.navigate === 'function') void Promise.resolve(host.navigate({ row: wanted.id }, { align: 'center', smooth: false })).catch(() => {});
          else row.scrollIntoView({ block: 'center' });
          return;
        }
        if (Date.now() - lastLoad > 800 && host?.controller?.value && wanted) {
          lastLoad = Date.now();
          void Promise.resolve(host.navigate?.({ row: wanted.id }, { align: 'center', smooth: false })).catch(() => {});
        } else if (Date.now() - lastLoad > 800 && chat?.props.hasMoreMessages && !chat.props.loadingMore &&
            !chat.props.sessionLoading && !wanted && typeof chat.emit === 'function') {
          lastLoad = Date.now();
          chat.emit('loadOlderMessages', { manual: true });
        }
      }
      jumpTimer = window.setTimeout(tick, 120);
    }
    tick();
  }

  let painted;
  function paint() {
    const label = words();
    const pages = Math.ceil(matches.length / pageSize);
    previous.textContent = label.previous;
    next.textContent = label.next;
    previous.disabled = page === 0;
    next.disabled = page + 1 >= pages;
    pager.hidden = pages < 2;
    position.textContent = pages ? (page + 1) + ' / ' + pages : '';
    submit.hidden = Boolean(pending);
    more.hidden = cancel.hidden = !pending && !progress?.more;
    more.textContent = pending ? label.pause : label.more;
    cancel.textContent = label.cancel;
    status.textContent = [
      pending ? label.loading : failed ? label.unavailable : progress && (progress.more ? label.partial : label.done),
      ...(progress ? [label.found + ' ' + matches.length, label.rows + ' ' + progress.checked, label.turns + ' ' + (progress.turnCount ?? 0), label.skipped + ' ' + progress.skipped] : []),
    ].filter(Boolean).join(' · ');
    const shown = matches.slice(page * pageSize, (page + 1) * pageSize);
    // Matches are append-only within a query. Keep any focused row mounted
    // while later batches are filling the current page.
    const append = painted?.label === label && painted.first === shown[0] && painted.size <= shown.length;
    const offset = append ? painted.size : 0;
    if (!append) results.replaceChildren();
    if (append && offset === shown.length) return;
    painted = { label, first: shown[0], size: shown.length };
    results.append(...shown.slice(offset).map(hit => {
      const button = document.createElement('button'), title = document.createElement('strong'), match = document.createElement('mark');
      button.type = 'button';
      button.className = 'xtools-local-search-hit';
      title.textContent = (hit.title || label.untitled) + ' · ' + label[hit.category];
      match.textContent = hit.hit;
      button.append(title, document.createTextNode(hit.before), match, document.createTextNode(hit.after));
      button.onclick = () => choose(hit);
      return button;
    }));
  }

  function clearResults() {
    pending?.abort();
    pending = cursor = query = progress = undefined;
    matches = [];
    failed = false;
    page = 0;
    paint();
  }

  async function scan(reset) {
    if (!scope || root.hidden || (pending && !reset)) return;
    if (reset || query !== input.value.trim()) {
      clearResults();
      query = input.value.trim();
      if (!query) return;
      cursor = createHistorySearch({ list, turns });
      progress = { more: true, checked: 0, skipped: 0 };
    }
    const controller = new AbortController();
    pending = controller;
    failed = false;
    paint();
    const signal = AbortSignal.any([scope.signal, controller.signal]);
    try {
      let batchSize = 3;
      while (!signal.aborted) {
        const value = await cursor(query, signal, batchSize);
        if (signal.aborted) return;
        matches.push(...value.matches);
        progress = value;
        if (!value.more) break;
        paint();
        batchSize = 12;
        await new Promise(resolve => setTimeout(resolve, 16));
      }
    } catch { if (!signal.aborted) failed = true; }
    finally { if (pending === controller) { pending = undefined; paint(); } }
  }

  previous.onclick = () => { if (!previous.disabled) { page--; paint(); } };
  next.onclick = () => { if (!next.disabled) { page++; paint(); } };
  input.oninput = () => { if (query && input.value.trim() !== query) clearResults(); };
  form.onsubmit = (event) => { event.preventDefault(); void scan(true); };
  function pause() {
    pending?.abort();
    pending = undefined;
    paint();
  }
  more.onclick = () => pending ? pause() : void scan(false);
  cancel.onclick = () => { clearResults(); input.focus?.(); };
  function reset() {
    ++navigation;
    window.clearTimeout(jumpTimer);
    clearMark();
    clearResults();
    input.value = '';
  }
  return {
    root,
    start(currentScope) {
      scope = currentScope;
      navigation = 0;
      scope.own(() => { reset(); scope = undefined; });
    },
    visible(visible) {
      if (!visible && pending) pause();
    },
    focus() { input.focus?.(); },
    clear: clearMark,
    reset,
    render() {
      const label = words();
      if (locale === label) return;
      locale = label;
      heading.textContent = label.title;
      input.setAttribute('aria-label', label.query);
      input.placeholder = label.query;
      submit.textContent = label.find;
      coverage.textContent = label.coverage;
      paint();
    },
  };
}
