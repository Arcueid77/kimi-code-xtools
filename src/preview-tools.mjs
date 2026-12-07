import { icon, nativeInstances } from './native-ui.mjs';

const selectedFileTab = '.ptb-tab-main[aria-selected="true"][data-tab-id]';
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
  let anchor;
  let trigger;
  let bar;
  let triggerView;
  let barView;
  let opened = false;
  let pointerInPreview = false;
  let tabRequest;
  let query = '';
  let matches = [];
  let selected = 0;

  function drawControls() {
    triggerView?.update();
    barView?.update();
  }

  function clearHighlights() {
    highlights?.delete('xtools-preview-matches');
    highlights?.delete('xtools-preview-current');
    matches = [];
  }

  function revealMatch() {
    if (!matches.length || !current) return;
    const range = matches[selected];
    highlights?.set('xtools-preview-current', new window.Highlight(range));
    const area = current.body.getBoundingClientRect();
    const match = range.getBoundingClientRect();
    if (match.top < area.top || match.bottom > area.bottom) {
      current.body.scrollTop += match.top - area.top - current.body.clientHeight / 3;
    }
    if (match.left < area.left || match.right > area.right) {
      current.body.scrollLeft += match.left - area.left - 12;
    }
  }

  function search(value, scroll = true) {
    query = value;
    clearHighlights();
    selected = 0;
    if (opened && query && current) {
      matches = collectRanges(current.body, query);
      if (matches.length) {
        highlights.set('xtools-preview-matches', new window.Highlight(...matches.slice(0, 5_000)));
        if (scroll) revealMatch();
      }
    }
    drawControls();
  }

  function step(delta) {
    if (!matches.length) return;
    selected = (selected + delta + matches.length) % matches.length;
    revealMatch();
    drawControls();
  }

  function setOpen(value) {
    opened = value;
    if (value) {
      search(query);
      window.requestAnimationFrame(() => {
        if (!opened || scope.signal.aborted) return;
        const input = bar?.querySelector('input');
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
    barView?.dispose();
    triggerView?.dispose();
    bar?.remove();
    trigger?.remove();
    barView = triggerView = bar = trigger = undefined;
    clearHighlights();
  }

  function mountControls(root) {
    const actions = root.querySelector('.panel-file-head-actions');
    const content = root.querySelector('.fp-content');
    if (!actions || !content || !highlights || typeof window.Highlight !== 'function') return;
    trigger = document.createElement('span');
    trigger.className = 'xtools-preview-trigger';
    actions.prepend(trigger);
    triggerView = nativeUi.mount(trigger, (api) => api.vnode(api.IconButton ?? api.Button, {
      size: 'xs', variant: 'ghost', label: words[language()].find, 'aria-label': words[language()].find,
      tooltip: words[language()].find + ' (Ctrl+F)', 'aria-expanded': opened, onClick: () => setOpen(!opened),
    }, { default: () => icon(api, 'search') ?? '⌕' }));
    bar = document.createElement('div');
    bar.className = 'xtools-preview-find';
    content.before(bar);
    barView = nativeUi.mount(bar, (api) => {
      bar.hidden = !opened;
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
  }

  function remember() {
    if (!current?.body.isConnected || !current.key || activeSession() !== current.session ||
        app.querySelector(selectedFileTab)?.dataset.tabId !== current.tabId) return;
    positions.delete(current.key);
    positions.set(current.key, { top: current.body.scrollTop, left: current.body.scrollLeft });
    if (positions.size > 256) positions.delete(positions.keys().next().value);
  }

  scope.listen(app, 'pointerdown', (event) => {
    pointerInPreview = Boolean(current?.root.contains(event.target));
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
    if (event.isComposing || !current || !barView) return;
    const target = event.target;
    if (target.matches?.(selectedFileTab) && !event.altKey && !event.ctrlKey && !event.metaKey &&
        ['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) {
      remember();
      tabRequest = { from: target.dataset.tabId, session: activeSession() };
    }
    const fileFocused = current.root.contains(target) ||
      (target === document.body && pointerInPreview) || target.matches?.(selectedFileTab);
    if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === 'f' && fileFocused) {
      event.preventDefault();
      event.stopImmediatePropagation();
      setOpen(true);
    } else if (opened && bar.contains(target) && ['Enter', 'Escape'].includes(event.key)) {
      if (event.key === 'Enter' && !target.matches('input')) return;
      event.preventDefault();
      event.stopPropagation();
      if (event.key === 'Escape') setOpen(false);
      else step(event.shiftKey ? -1 : 1);
    }
  }, true);
  scope.own(removeControls);

  return function render() {
    const tabId = app.querySelector(selectedFileTab)?.dataset.tabId;
    const session = activeSession();
    const visiblePreview = [...app.querySelectorAll('.file-preview')].find((element) => element.getClientRects().length);
    const view = visiblePreview && [...nativeInstances(app, 'FilePreview', visiblePreview)].find((instance) =>
      instance.subTree.el?.getClientRects?.().length && !instance.props.loading && instance.props.file?.path);
    const root = view?.subTree.el;
    const body = root?.querySelector('.fp-content > .fp-body');
    const key = session && tabId && body ? JSON.stringify([session, tabId, view.props.file.path]) : undefined;
    const file = view?.props.file;
    if (current?.body === body && current?.key === key && current?.file === file) {
      drawControls();
      return;
    }
    if (!body) {
      current = undefined;
      removeControls();
      return;
    }
    const previous = current;
    current = { root, body, file, session, key, tabId };
    const supportsSearch = body.matches('.fp-code') || Boolean(body.querySelector('.md'));
    if (previous?.root !== root || !trigger?.isConnected || !supportsSearch) {
      removeControls();
      if (supportsSearch) mountControls(root);
    }
    const restore = tabRequest && tabRequest.session === session && (tabRequest.id === tabId || (tabRequest.from && tabRequest.from !== tabId));
    if (restore) tabRequest = undefined;
    const position = restore && positions.get(key);
    if (position) {
      const view = current;
      window.requestAnimationFrame(() => {
        if (scope.signal.aborted || current !== view) return;
        body.scrollTop = position.top;
        body.scrollLeft = position.left;
      });
    }
    if (opened && barView) search(query, false);
  };
}
