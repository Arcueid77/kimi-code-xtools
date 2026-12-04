function timestamp(value) {
  return typeof value === 'number' ? value : Date.parse(value) || 0;
}

export async function searchAcrossDevices(query, targets, signal) {
  const sources = await Promise.all(targets.map(async (target) => {
    if (!target.online) return { device: target.name, status: 'offline', items: [] };
    const timeout = AbortSignal.timeout(4_000);
    const deadline = signal ? AbortSignal.any([signal, timeout]) : timeout;
    const search = async (path, payload) => {
      try {
        const response = await target.request(path, payload, deadline);
        const envelope = await response.json();
        return response.ok && envelope.code === 0 && Array.isArray(envelope.data?.items) ? envelope.data : null;
      } catch {
        return null;
      }
    };
    const params = new URLSearchParams({ query, page_size: '40', archived: 'false' });
    const [history, summaries] = await Promise.all([
      search('/search', { query, mode: 'literal', sort: 'score', page_size: 40 }),
      search(`/sessions?${params}`),
    ]);
    const items = new Map();
    for (const hit of history?.items ?? []) {
      if (!hit.session_id || items.has(hit.session_id)) continue;
      items.set(hit.session_id, { id: hit.session_id, title: hit.session_title, snippet: hit.snippet,
        timestamp: timestamp(hit.time), history: true, device: target.name });
    }
    for (const session of summaries?.items ?? []) {
      if (!session.id || items.has(session.id)) continue;
      items.set(session.id, { id: session.id, title: session.title, snippet: session.last_prompt,
        timestamp: timestamp(session.updated_at), history: false, device: target.name });
    }
    let status = summaries ? 'summary' : 'unavailable';
    if (history) status = history.incomplete || history.index_state?.state === 'building' ? 'partial' : 'indexed';
    return { device: target.name, status, items: [...items.values()] };
  }));
  return {
    items: sources.flatMap((source) => source.items),
    sources: sources.map(({ device, status }) => ({ device, status })),
  };
}

const strings = {
  zh: { local: '本机', title: '全局会话', searching: '正在搜索…', untitled: '新会话',
    limited: '仅搜索标题和最近提示', partial: '消息搜索结果可能不完整', skipped: '未能搜索' },
  en: { local: 'This computer', title: 'Search across devices', searching: 'Searching…', untitled: 'New chat',
    limited: 'Titles and recent prompts only', partial: 'Message results may be incomplete', skipped: 'Unavailable' },
};

export function installCrossDeviceSearch(document, { search, openSession, language, cachedMatches, onError = () => {} }) {
  const window = document.defaultView;
  let detach;
  let mounted;

  function mount(dialog) {
    const input = dialog.querySelector('.sd-search input');
    const list = dialog.querySelector('.sd-list');
    if (!input || !list) return undefined;
    const section = document.createElement('div');
    section.className = 'xtools-search-results';
    list.append(section);
    let controller;
    let timer;
    let lastQuery = '';
    let selected;
    let selectedAria;

    function options() {
      return [...list.querySelectorAll('.sd-row-ws, .xtools-search-hit')];
    }

    function choose(row) {
      if (selected === row) return;
      if (selected) {
        selected.classList.remove('xtools-search-selected');
        if (selectedAria === null) selected.removeAttribute('aria-selected');
        else selected.setAttribute('aria-selected', selectedAria);
      }
      selected = row;
      if (selected) {
        selectedAria = selected.getAttribute('aria-selected');
        selected.classList.add('xtools-search-selected');
        selected.setAttribute('aria-selected', 'true');
      }
    }

    function reset() {
      clearTimeout(timer);
      controller?.abort();
      choose(undefined);
      list.classList.remove('xtools-search-active');
      section.replaceChildren();
    }

    function statusLine(message) {
      const status = document.createElement('p');
      status.className = 'xtools-search-status';
      status.textContent = message;
      section.append(status);
    }

    function open(id) {
      dialog.closest('[role="dialog"]')?.querySelector('.ui-dialog__close')?.click();
      openSession(id);
    }

    function paint(result, query) {
      const label = strings[language()] ?? strings.en;
      const matches = new Map(result.items.map((item) => [item.id, item]));
      for (const item of cachedMatches(query)) if (!matches.has(item.id)) matches.set(item.id, item);
      const needle = query.toLowerCase();
      const score = (item) => item.title?.toLowerCase().includes(needle) ? 2 : item.history ? 1 : 0;
      const items = [...matches.values()].sort((a, b) => score(b) - score(a) || (b.timestamp ?? 0) - (a.timestamp ?? 0)).slice(0, 200);
      section.replaceChildren();
      list.classList.toggle('xtools-search-active', items.length > 0);
      if (items.length) {
        const title = document.createElement('div');
        title.className = 'xtools-search-heading';
        title.textContent = label.title;
        section.append(title);
      }
      for (const hit of items) {
        const row = document.createElement('button');
        row.type = 'button';
        row.className = 'xtools-search-hit';
        row.setAttribute('role', 'option');
        row.setAttribute('aria-selected', 'false');
        row.dataset.xtoolsSearchSession = hit.id;
        const line = document.createElement('span');
        line.className = 'xtools-search-line';
        const name = document.createElement('span');
        name.className = 'xtools-search-title';
        name.textContent = hit.title || label.untitled;
        const device = document.createElement('span');
        device.className = 'xtools-search-device';
        device.textContent = hit.device || label.local;
        line.append(name, device);
        row.append(line);
        if (hit.snippet) {
          const snippet = document.createElement('span');
          snippet.className = 'xtools-search-snippet';
          snippet.textContent = hit.snippet;
          row.append(snippet);
        }
        row.addEventListener('click', () => open(hit.id));
        section.append(row);
      }
      for (const [states, text] of [
        [['summary'], label.limited], [['partial'], label.partial], [['offline', 'unavailable'], label.skipped],
      ]) {
        const devices = result.sources.filter((source) => states.includes(source.status)).map((source) => source.device || label.local);
        if (devices.length) statusLine(`${text} · ${devices.join('、')}`);
      }
      if (items.length) choose(options()[0]);
    }

    function update(event) {
      if (event?.isComposing) return;
      const query = input.value.trim();
      if (query === lastQuery) return;
      lastQuery = query;
      reset();
      if (!query) return;
      statusLine((strings[language()] ?? strings.en).searching);
      controller = new AbortController();
      const signal = controller.signal;
      timer = setTimeout(() => {
        void search(query, signal).then((result) => {
          if (!signal.aborted && dialog.isConnected) paint(result, query);
        }).catch(() => {
          if (!signal.aborted) { reset(); onError(); }
        });
      }, 220);
    }

    function onKey(event) {
      if (event.isComposing || !list.classList.contains('xtools-search-active')) return;
      const rows = options();
      if (!rows.length || !['ArrowDown', 'ArrowUp', 'Enter'].includes(event.key)) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      if (event.key === 'Enter') (selected ?? rows[0])?.click();
      else {
        const offset = event.key === 'ArrowDown' ? 1 : -1;
        const index = Math.max(0, Math.min(rows.length - 1, rows.indexOf(selected) + offset));
        choose(rows[index]);
        selected?.scrollIntoView({ block: 'nearest' });
      }
    }

    function onPointer(event) {
      if (!list.classList.contains('xtools-search-active')) return;
      const row = event.target.closest('.sd-row-ws, .xtools-search-hit');
      if (row) choose(row);
    }

    input.addEventListener('input', update);
    input.addEventListener('compositionend', update);
    input.addEventListener('keydown', onKey, true);
    list.addEventListener('pointerover', onPointer);
    const changes = new window.MutationObserver(() => update());
    changes.observe(list, { childList: true, subtree: true });
    update();
    return () => {
      changes.disconnect();
      input.removeEventListener('input', update);
      input.removeEventListener('compositionend', update);
      input.removeEventListener('keydown', onKey, true);
      list.removeEventListener('pointerover', onPointer);
      reset();
      section.remove();
    };
  }

  const scan = () => {
    const dialog = document.querySelector('.sd-body');
    if (dialog === mounted) return;
    detach?.();
    mounted = dialog;
    detach = dialog ? mount(dialog) : undefined;
  };
  const observer = new window.MutationObserver((records) => {
    if (mounted?.isConnected) return;
    if (mounted || records.some((record) => [...record.addedNodes].some((entry) =>
      entry.nodeType === 1 && (entry.matches('.sd-body') || entry.querySelector('.sd-body'))))) scan();
  });
  observer.observe(document.body, { childList: true, subtree: true });
  scan();
  const dispose = () => {
    window.removeEventListener('pagehide', dispose);
    observer.disconnect();
    detach?.();
    detach = undefined;
    mounted = undefined;
  };
  window.addEventListener('pagehide', dispose, { once: true });
  return dispose;
}
