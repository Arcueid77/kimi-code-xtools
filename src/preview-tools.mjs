import { icon, nativeInstances } from './native-ui.mjs';

const selectedTab = '.ptb-tab-main[aria-selected="true"][data-tab-id]';
const diffPanels = '.global-preview.open .pt-body :is(.changes-pane.panel-file-head, .td.panel-file-head)';
const words = {
  zh: { find: '在文件中查找', previous: '上一处', next: '下一处', close: '关闭查找', empty: '无匹配' },
  en: { find: 'Find in file', previous: 'Previous match', next: 'Next match', close: 'Close find', empty: 'No matches' },
};

function collectRanges(body, query) {
  const document = body.ownerDocument;
  const pattern = new RegExp(query.replace(/[.*+?^$\u007b\u007d()|[\]\\]/g, '\\$&'), 'giu');
  const lines = body.querySelectorAll('.hl-text');
  const blocks = lines.length ? lines : body.querySelectorAll('.md :is(p, h1, h2, h3, h4, h5, h6, pre, td, th)');
  const matches = [];
  for (const block of blocks) {
    const walker = document.createTreeWalker(block, 4);
    const offsets = [];
    let text = '';
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      offsets.push({ node, start: text.length, end: text.length + node.length });
      text += node.data;
    }
    let index = 0;
    for (const match of text.matchAll(pattern)) {
      const end = match.index + match[0].length;
      while (offsets[index].end <= match.index) index++;
      let last = index;
      while (offsets[last].end < end) last++;
      const range = document.createRange();
      range.setStart(offsets[index].node, match.index - offsets[index].start);
      range.setEnd(offsets[last].node, end - offsets[last].start);
      matches.push(range);
    }
  }
  return matches;
}

export function installPreviewTools(window, app, { scope, nativeUi, activeSession, language }) {
  const document = app.ownerDocument;
  const positions = new Map();
  const highlights = window.CSS?.highlights;
  let current;
  let trigger;
  let bar;
  let triggerView;
  let barView;
  let textObserver;
  let focusableBody;
  let openedFor;
  let pointerPanel;
  let tabRequest;
  let query = '';
  let matches = [];
  let selected = 0;

  function isOpen() {
    return Boolean(current && openedFor === current.kind);
  }

  function drawControls() {
    triggerView?.update();
    barView?.update();
  }

  function clearHighlights() {
    highlights?.delete('xtools-preview-matches');
    highlights?.delete('xtools-preview-current');
    matches = [];
  }

  function highlightMatch(scroll) {
    if (!matches.length || !current) return;
    const range = matches[selected];
    highlights?.set('xtools-preview-current', new window.Highlight(range));
    if (!scroll) return;
    const area = current.body.getBoundingClientRect();
    const match = range.getBoundingClientRect();
    if (match.top < area.top || match.bottom > area.bottom) {
      current.body.scrollTop += match.top - area.top - current.body.clientHeight / 3;
    }
    if (match.left < area.left || match.right > area.right) {
      current.body.scrollLeft += match.left - area.left - 12;
    }
  }

  function search(value, scroll = true, index = 0) {
    query = value;
    clearHighlights();
    selected = 0;
    if (isOpen() && query) {
      matches = collectRanges(current.body, query);
      if (matches.length) {
        selected = Math.min(index, matches.length - 1);
        highlights.set('xtools-preview-matches', new window.Highlight(...matches.slice(0, 5_000)));
        highlightMatch(scroll);
      }
    }
    drawControls();
  }

  function step(delta) {
    if (!matches.length) return;
    selected = (selected + delta + matches.length) % matches.length;
    highlightMatch(true);
    drawControls();
  }

  function setOpen(value) {
    openedFor = value ? current.kind : undefined;
    if (value) {
      search(query);
      const openedBar = bar;
      window.requestAnimationFrame(() => {
        if (!isOpen() || bar !== openedBar || scope.signal.aborted) return;
        const input = openedBar.querySelector('input');
        input?.focus();
        input?.select();
      });
    } else {
      clearHighlights();
      drawControls();
      trigger?.querySelector('button')?.focus();
    }
  }

  function removeControls() {
    textObserver?.disconnect();
    textObserver = undefined;
    if (focusableBody?.getAttribute('tabindex') === '0') focusableBody.removeAttribute('tabindex');
    focusableBody = undefined;
    barView?.dispose();
    triggerView?.dispose();
    bar?.remove();
    trigger?.remove();
    barView = triggerView = bar = trigger = undefined;
    clearHighlights();
  }

  function mountControls({ root, body, content, kind }) {
    const actions = root.querySelector('.panel-file-head-actions');
    if (!actions || !content || !highlights || typeof window.Highlight !== 'function') return;
    trigger = document.createElement('span');
    trigger.className = 'xtools-preview-trigger';
    actions.prepend(trigger);
    triggerView = nativeUi.mount(trigger, (api) => api.vnode(api.IconButton ?? api.Button, {
      size: 'xs', variant: 'ghost', label: words[language()].find, 'aria-label': words[language()].find,
      tooltip: words[language()].find + ' (Ctrl+F)', 'aria-expanded': isOpen(), onClick: () => setOpen(!isOpen()),
    }, { default: () => icon(api, 'search') ?? '⌕' }));
    bar = document.createElement('div');
    bar.className = 'xtools-preview-find';
    content.before(bar);
    barView = nativeUi.mount(bar, (api) => {
      bar.hidden = !isOpen();
      const copy = words[language()];
      const h = api.vnode;
      const button = (name, symbol, action, disabled = false) => h(api.Button, {
        size: 'xs', variant: 'ghost', title: name, 'aria-label': name, disabled, onClick: action,
      }, { default: () => symbol });
      return h('div', { class: 'xtools-preview-find-controls', role: 'search', 'aria-label': copy.find }, [
        h(api.Input, { size: 'xs', class: 'xtools-preview-query', modelValue: query, maxlength: 240,
          placeholder: copy.find, 'aria-label': copy.find, 'onUpdate:modelValue': (value) => search(String(value).slice(0, 240)) }),
        h('span', { class: 'xtools-preview-match-count', role: 'status' },
          query ? matches.length ? (selected + 1) + ' / ' + matches.length : copy.empty : ''),
        button(copy.previous, '↑', () => step(-1), !matches.length),
        button(copy.next, '↓', () => step(1), !matches.length),
        button(copy.close, '×', () => setOpen(false)),
      ]);
    });
    if (kind !== 'preview' && !body.hasAttribute('tabindex')) {
      body.setAttribute('tabindex', '0');
      focusableBody = body;
    }
    // Syntax highlighting replaces the text nodes that the CSS ranges point to.
    textObserver = new window.MutationObserver(scope.guard(() => {
      if (current?.body === body && body.isConnected && isOpen() && query) search(query, false, selected);
    }));
    textObserver.observe(body, { childList: true, characterData: true, subtree: true });
  }

  function remember() {
    if (current?.kind !== 'preview' || !current.body.isConnected || !current.key || activeSession() !== current.session ||
        app.querySelector(selectedTab)?.dataset.tabId !== current.tabId) return;
    positions.delete(current.key);
    positions.set(current.key, { top: current.body.scrollTop, left: current.body.scrollLeft });
    if (positions.size > 256) positions.delete(positions.keys().next().value);
  }

  scope.listen(app, 'pointerdown', (event) => {
    pointerPanel = current?.root.contains(event.target) ? current.root : undefined;
  }, true);
  scope.listen(app, 'click', (event) => {
    const tab = event.target.closest?.('.ptb-tab-main[data-tab-id]');
    if (tab) {
      remember();
      tabRequest = { id: tab.dataset.tabId, session: activeSession() };
    } else if (event.target.closest?.('.md-file-link, .file-tree-row, .ft-node')) {
      tabRequest = undefined;
    }
  }, true);
  scope.listen(app, 'scroll', (event) => { if (current?.body === event.target) remember(); }, true);
  scope.listen(window, 'keydown', (event) => {
    if (event.isComposing || event.defaultPrevented || !current?.body.isConnected || !barView) return;
    const target = event.target;
    const activeTab = app.querySelector(selectedTab);
    if (activeTab?.dataset.tabId !== current.tabId) return;
    if (target === activeTab && !event.altKey && !event.ctrlKey && !event.metaKey &&
        ['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) {
      remember();
      tabRequest = { from: target.dataset.tabId, session: activeSession() };
    }
    const focused = current.root.contains(target) ||
      (target === document.body && pointerPanel === current.root) || target === activeTab;
    if (!focused) return;
    if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === 'f') {
      event.preventDefault();
      event.stopImmediatePropagation();
      setOpen(true);
    } else if (isOpen() && (event.key === 'Escape' || (event.key === 'Enter' &&
        ((current.kind !== 'preview' && target === current.body) || (bar.contains(target) && target.matches('input')))))) {
      event.preventDefault();
      event.stopImmediatePropagation();
      if (event.key === 'Escape') setOpen(false);
      else step(event.shiftKey ? -1 : 1);
    }
  }, true);
  scope.own(removeControls);

  function activeFile() {
    const tabId = app.querySelector(selectedTab)?.dataset.tabId;
    const session = activeSession();
    const diff = [...app.querySelectorAll(diffPanels)].find((element) => element.getClientRects().length);
    if (diff) {
      const git = diff.matches('.changes-pane');
      const body = diff.querySelector(git ? '.dv-lines-wrap:not(.diff-content-leave-active)' : '.td-body');
      const content = git ? diff.querySelector('.dv-detail-body') : body;
      const file = diff.querySelector('[data-file-path]')?.dataset.filePath;
      if (!file || !body?.querySelector('.hl-text')) return;
      return {
        root: diff, body, content, file, session, tabId, kind: git ? 'git-diff' : 'turn-diff',
        key: JSON.stringify([session, tabId, file]), supportsSearch: true,
      };
    }
    const visiblePreview = [...app.querySelectorAll('.file-preview')].find((element) => element.getClientRects().length);
    const view = visiblePreview && [...nativeInstances(app, 'FilePreview', visiblePreview)].find((instance) =>
      instance.subTree.el?.getClientRects?.().length && !instance.props.loading && instance.props.file?.path);
    const root = view?.subTree.el;
    const content = root?.querySelector('.fp-content');
    const body = content?.querySelector(':scope > .fp-body');
    if (!body) return;
    const file = view.props.file;
    return {
      root, body, content, file, session, tabId, kind: 'preview',
      key: session && tabId ? JSON.stringify([session, tabId, file.path]) : undefined,
      supportsSearch: body.matches('.fp-code') || Boolean(body.querySelector('.md')),
    };
  }

  return function render() {
    const next = activeFile();
    if (!next) {
      if (current) removeControls();
      current = undefined;
      return;
    }
    const previous = current;
    const changed = previous?.body !== next.body || previous?.key !== next.key || previous?.file !== next.file;
    current = next;
    let mounted = false;
    if (previous?.body !== next.body || !trigger?.isConnected || !bar?.isConnected || !next.supportsSearch) {
      removeControls();
      if (next.supportsSearch && nativeUi.available) {
        mountControls(next);
        mounted = Boolean(barView);
      }
    }
    if ((changed || mounted) && barView && isOpen()) search(query, false);
    else drawControls();
    if (!changed || next.kind !== 'preview') return;
    const { session, tabId, body, key } = next;
    const restore = tabRequest && tabRequest.session === session && (tabRequest.id === tabId || (tabRequest.from && tabRequest.from !== tabId));
    if (!restore) return;
    tabRequest = undefined;
    const position = positions.get(key);
    if (position) {
      window.requestAnimationFrame(() => {
        if (scope.signal.aborted || current?.body !== body || current.key !== key) return;
        body.scrollTop = position.top;
        body.scrollLeft = position.left;
      });
    }
  };
}
