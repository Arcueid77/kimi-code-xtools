import { nativeInstances } from './native-ui.mjs';
import { remoteIdOrigin } from './remote-identity.mjs';

const shellTool = /^(bash|shell|powershell|terminal|exec_command|shell_command)$/i;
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
  let sessions = [], next, index = 0, before, archived = false, done = false, skipped = 0, checked = 0;
  const seen = new Set();
  return async (query, signal, pages = 12) => {
    const matches = [];
    for (let reads = 0; reads < pages && !done; reads++) {
      signal.throwIfAborted();
      if (index >= sessions.length) {
        const listPage = await list({ archived, cursor: next, signal });
        signal.throwIfAborted();
        sessions = listPage.items.filter(item => {
          if (!item?.id || seen.has(item.id) || item.parent_session_id || remoteIdOrigin(item.id) ||
              (item.environment_id != null && item.environment_id !== 'local')) return false;
          seen.add(item.id);
          return true;
        });
        index = 0;
        next = listPage.next;
        if (!sessions.length && !next) {
          if (archived) done = true;
          archived = true;
        }
        continue;
      }
      const session = sessions[index];
      try {
        const page = await turns(session.id, before, signal);
        signal.throwIfAborted();
        if (!Array.isArray(page?.turns)) throw new Error('missing-turns');
        let oldest = Infinity;
        for (const turn of page.turns) {
          if (!Number.isSafeInteger(turn.ordinal)) continue;
          oldest = Math.min(oldest, turn.ordinal);
          const hit = searchTurn(turn, query);
          if (hit && typeof turn.turn_id === 'string') matches.push({ ...hit, session: session.id, title: session.title,
            turn: turn.turn_id, turnNumber: turn.turn_number, ordinal: turn.ordinal });
        }
        if (page.has_more && Number.isFinite(oldest) && (before === undefined || oldest < before)) {
          before = oldest;
          continue;
        }
        if (page.has_more) skipped++;
      } catch {
        signal.throwIfAborted();
        skipped++;
      }
      checked++;
      before = undefined;
      index++;
      if (index === sessions.length && !next) {
        if (archived) done = true;
        archived = true;
      }
    }
    return { matches, more: !done, skipped, checked };
  };
}

const strings = {
  zh: { title: '本机正文搜索', query: '关键词', find: '搜索', more: '继续扫描', loading: '正在读取本机历史…',
    coverage: '搜索本机正文、代码块和 KAP 已保留的终端工具输出，逐批扫描普通和归档会话。',
    rows: '已扫描会话', skipped: '读取失败或覆盖不完整', unavailable: '无法读取本机历史。',
    message: '正文', terminal: '终端', untitled: '会话', missing: '已打开会话，当前版本无法自动加载此轮次。' },
  en: { title: 'Local text search', query: 'Search text', find: 'Search', more: 'Scan more', loading: 'Reading local history…',
    coverage: 'Scans local messages, code blocks and terminal tool output retained by KAP in batches, including archived chats.',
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
  const coverage = document.createElement('p'), status = document.createElement('p'), results = document.createElement('div');
  heading.id = 'xtools-local-search-title';
  root.setAttribute('aria-labelledby', heading.id);
  input.type = 'search';
  input.maxLength = 160;
  input.required = true;
  submit.type = 'submit';
  more.type = 'button';
  more.hidden = true;
  submit.className = 'xtools-workspace-button xtools-workspace-primary';
  more.className = 'xtools-workspace-button';
  coverage.className = status.className = 'xtools-workspace-note';
  status.setAttribute('role', 'status');
  form.className = 'xtools-workflow-form';
  form.append(input, submit, more);
  root.append(heading, coverage, form, status, results);
  let query, cursor, scope, pending, highlightedRow, jumpTimer, navigation;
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

  async function scan(reset) {
    if (!scope || root.hidden || (pending && !reset)) return;
    if (reset) {
      pending?.abort();
      query = input.value.trim();
      cursor = createHistorySearch({ list, turns });
      results.replaceChildren();
    }
    if (!query) return;
    const controller = new AbortController();
    pending = controller;
    more.hidden = true;
    status.textContent = words().loading;
    const signal = AbortSignal.any([scope.signal, controller.signal]);
    try {
      const value = await cursor(query, signal);
      if (signal.aborted) return;
      status.textContent = words().rows + ' · ' + value.checked + ' · ' + words().skipped + ' · ' + value.skipped;
      for (const hit of value.matches.slice(0, 120)) {
        const button = document.createElement('button'), title = document.createElement('strong'), match = document.createElement('mark');
        button.type = 'button';
        button.className = 'xtools-local-search-hit';
        title.textContent = (hit.title || words().untitled) + ' · ' + words()[hit.category];
        match.textContent = hit.hit;
        button.append(title, document.createTextNode(hit.before), match, document.createTextNode(hit.after));
        button.onclick = () => choose(hit);
        results.append(button);
      }
      while (results.children.length > 500) results.firstChild.remove();
      more.hidden = !value.more;
    } catch { if (!signal.aborted) status.textContent = words().unavailable; }
    finally { if (pending === controller) pending = undefined; }
  }

  form.onsubmit = (event) => { event.preventDefault(); void scan(true); };
  more.onclick = () => void scan(false);
  return {
    root,
    start(currentScope) {
      scope = currentScope;
      navigation = 0;
      scope.own(() => {
        pending?.abort();
        window.clearTimeout(jumpTimer);
        clearMark();
        results.replaceChildren();
        input.value = status.textContent = '';
        scope = pending = cursor = query = undefined;
      });
    },
    visible(visible) {
      if (!visible) { pending?.abort(); pending = undefined; }
    },
    clear: clearMark,
    reset() {
      pending?.abort();
      pending = cursor = query = undefined;
      ++navigation;
      window.clearTimeout(jumpTimer);
      clearMark();
      results.replaceChildren();
      input.value = status.textContent = '';
      more.hidden = true;
    },
    render() { const label = words(); heading.textContent = label.title; input.setAttribute('aria-label', label.query);
      input.placeholder = label.query; submit.textContent = label.find; more.textContent = label.more; coverage.textContent = label.coverage; },
  };
}
