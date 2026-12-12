const feature = 'chat.history-images';
const manualAt = 5;
const pixel = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7#xtools-';
const words = {
  zh: { image: '图片', load: '加载图片', loading: '加载中…', retry: '加载失败，重试', open: '查看原图',
    all: '加载全部', retryAll: '重试失败项', count: (done, total) => '图片 ' + done + ' / ' + total },
  en: { image: 'Image', load: 'Load image', loading: 'Loading…', retry: 'Failed · Retry', open: 'View original',
    all: 'Load all', retryAll: 'Retry failed', count: (done, total) => 'Images ' + done + ' / ' + total },
};

export function supportsHistoryImages(window, renderer) {
  const type = renderer?.component;
  return type?.__name === 'Markdown' && typeof type.setup === 'function' &&
    Object.getOwnPropertyDescriptor(type, 'setup')?.writable === true &&
    ['resolveImage', 'text', 'stateKey', 'streaming'].every(name => Object.hasOwn(type.props ?? {}, name)) &&
    typeof renderer.vnode === 'function' && typeof window.IntersectionObserver === 'function' &&
    typeof window.MutationObserver === 'function' && typeof window.FileReader === 'function' &&
    typeof window.Blob === 'function' && (typeof Uint8Array.fromBase64 === 'function' || typeof window.atob === 'function') &&
    typeof window.URL?.createObjectURL === 'function' && typeof window.URL.revokeObjectURL === 'function' &&
    typeof window.crypto?.randomUUID === 'function';
}

// Only accept the native resolver's successful bitmap response. Never turn a
// rejected path, HTML, SVG or a third-party URL into a browser request.
export function historyBitmap(window, result) {
  if (typeof result !== 'string') return;
  const header = /^data:(image\/(?:png|gif|jpe?g|webp|avif|bmp));base64,/i.exec(result);
  if (!header || result.length > 14 * 1024 * 1024) return;
  const data = result.slice(header[0].length);
  if (!data) return;
  const bytes = Uint8Array.fromBase64 ? Uint8Array.fromBase64(data) :
    Uint8Array.from(window.atob(data), c => c.charCodeAt(0));
  if (bytes.length && bytes.length <= 10 * 1024 * 1024) return new window.Blob([bytes], { type: header[1] });
}

// Cache only compressed image bytes, never the long data strings or the owning Vue instance.
export function createHistoryImagePool(window, { maxBytes = 80 * 1024 * 1024, maxItems = 64 } = {}) {
  const entries = new Map();
  const cache = new Map();
  const queue = [];
  const running = new Set();
  let bytes = 0;

  function notify(entry, phase) {
    entry.phase = phase;
    for (const view of entry.views) view.update(phase, entry.url);
  }

  function discard(entry, phase) {
    if (cache.delete(entry)) {
      bytes -= entry.blob.size;
      window.URL.revokeObjectURL(entry.url);
      entry.blob = entry.url = undefined;
    }
    if (!entry.views.size) entries.delete(entry.key);
    notify(entry, phase);
  }

  function touch(entry) {
    if (cache.delete(entry)) cache.set(entry, true);
  }

  function current(entry) {
    return entries.get(entry.key) === entry && [...entry.views].find(view => view.current());
  }

  async function read(entry, view) {
    running.add(entry);
    try {
      const url = await view.resolve();
      if (!current(entry)) return;
      const blob = historyBitmap(window, url);
      if (!blob || blob.size > maxBytes) throw new Error('image-unavailable');
      entry.url = window.URL.createObjectURL(blob);
      entry.blob = blob;
      bytes += blob.size;
      cache.set(entry, true);
      while (cache.size > maxItems || bytes > maxBytes) discard(cache.keys().next().value, 'idle');
      notify(entry, 'ready');
    } catch {
      if (current(entry)) discard(entry, 'failed');
    } finally {
      if (running.delete(entry)) {
        if (!entry.views.size && !entry.url && entries.get(entry.key) === entry) entries.delete(entry.key);
        pump();
      }
    }
  }

  function pump() {
    while (running.size < 2 && queue.length) {
      const entry = queue.shift();
      const view = current(entry);
      if (view) void read(entry, view);
    }
  }

  return {
    bind(key, view) {
      let entry = entries.get(key);
      if (!entry) {
        entry = { key, views: new Set(), phase: 'idle' };
        entries.set(key, entry);
      }
      entry.views.add(view);
      touch(entry);
      view.update(entry.phase, entry.url);
      return {
        load() {
          if (!entry.views.has(view) || !view.current() || entries.get(key) !== entry) return;
          if (entry.phase === 'ready') { touch(entry); return; }
          if (entry.phase === 'loading') return;
          notify(entry, 'loading');
          queue.push(entry);
          pump();
        },
        original() { touch(entry); return entry.blob; },
        failed(url) { if (entry.url === url) discard(entry, 'failed'); },
        detach() {
          entry.views.delete(view);
          if (!entry.views.size && !entry.url && !running.has(entry) && entries.get(key) === entry) entries.delete(key);
        },
      };
    },
    clear() {
      // The native resolver has no abort signal. An old remote read must not
      // occupy a new session's slots or release one when it finally settles.
      running.clear();
      queue.length = 0;
      for (const entry of entries.values()) {
        entry.views.clear();
        discard(entry, 'idle');
      }
      entries.clear();
    },
  };
}

function injection(provides, name) {
  for (let owner = provides; owner; owner = Object.getPrototypeOf(owner)) {
    const key = Object.getOwnPropertySymbols(owner).find(symbol => symbol.description === name);
    if (key) return key;
  }
}

function chatOwner(instance) {
  for (let node = instance.parent; node; node = node.parent) {
    if (node.type?.__name === 'ChatPane') return node.props;
  }
}

function createReply(window, { session, resolver, current, language, preview, pool, block, guard }) {
  const document = window.document;
  const prefix = pixel + window.crypto.randomUUID() + '-';
  const paths = new Map();
  const slots = new Map();
  let root, observer, visibility, bar, total, batch, turn;
  let locale = language();
  let disposed = false;

  function usable() { return !disposed && root?.isConnected && current(); }

  function summary() {
    if (!bar) return;
    const labels = words[language()];
    const views = [...slots.values()];
    const done = views.filter(item => item.phase === 'ready').length;
    total.textContent = labels.count(done, views.length);
    batch.hidden = done === views.length;
    batch.disabled = views.some(item => item.phase === 'loading');
    batch.textContent = batch.disabled ? labels.loading :
      views.some(item => item.phase === 'idle') ? labels.all : labels.retryAll;
  }

  function paint(slot) {
    const labels = words[language()];
    const label = slot.alt || labels.image + ' ' + slot.number;
    const phase = slot.phase;
    const action = labels[phase === 'ready' ? 'open' : phase === 'idle' ? 'load' : phase];
    slot.button.setAttribute('aria-label', action + ' · ' + label);
    slot.button.title = action;
    slot.button.setAttribute('aria-busy', String(phase === 'loading'));
    slot.button.dataset.phase = phase;
    if (phase !== 'ready') {
      slot.caption.textContent = label;
      slot.action.textContent = action;
      if (!slot.caption.parentNode) slot.button.replaceChildren(slot.caption, slot.action);
    }
  }

  function open(slot) {
    const blob = slot.binding.original();
    if (!blob || !usable()) return;
    // Pass a data URL only on explicit preview. It stays outside Markdown and
    // the native viewer can keep the original after this row scrolls away.
    const reader = new window.FileReader();
    reader.onload = guard(() => {
      if (usable() && slots.get(slot.img) === slot && slot.binding.original() === blob) {
        preview({ src: reader.result, originImg: slot.button.querySelector('img'), alt: slot.alt, path: slot.path });
      }
    });
    reader.readAsDataURL(blob);
  }

  function attach(img, path, number) {
    const host = img.closest('.image-node-container') ?? img;
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'xtools-history-image';
    const slot = { img, path, host, button, number, alt: img.alt, caption: document.createElement('span'),
      action: document.createElement('span'), phase: 'idle' };
    slots.set(img, slot);
    host.setAttribute('data-xtools-history-image', '');
    host.after(button);
    slot.binding = pool.bind(JSON.stringify([session, turn, block, path]), {
      current: () => usable() && slots.get(img) === slot && button.isConnected,
      resolve: () => resolver(path),
      update: guard((phase, url) => {
        slot.phase = phase;
        if (phase === 'ready') {
          const picture = document.createElement('img');
          picture.alt = slot.alt;
          picture.decoding = 'async';
          picture.loading = 'lazy';
          picture.onerror = () => { if (slots.get(img) === slot) slot.binding.failed(url); };
          picture.src = url;
          button.replaceChildren(picture);
        }
        paint(slot);
        summary();
      }),
    });
    button.onclick = guard(event => {
      event.stopPropagation();
      if (slot.phase === 'ready') open(slot);
      else slot.binding.load();
    });
    visibility.observe(button);
  }

  function remove(slot) {
    visibility.unobserve(slot.button);
    slot.binding.detach();
    slot.button.remove();
    slot.host.removeAttribute('data-xtools-history-image');
    slots.delete(slot.img);
  }

  function sync() {
    if (!usable()) return;
    for (const slot of slots.values()) {
      if (!root.contains(slot.img) || !slot.button.isConnected || paths.get(slot.img.getAttribute('src')) !== slot.path) remove(slot);
    }
    for (const img of root.querySelectorAll('img')) {
      const src = img.getAttribute('src');
      if (!src?.startsWith(prefix) || slots.has(img)) continue;
      const path = paths.get(src);
      if (path) attach(img, path, slots.size + 1);
    }
    if (slots.size > 1 && !bar) {
      bar = document.createElement('div');
      bar.className = 'xtools-history-images';
      total = document.createElement('span');
      total.setAttribute('role', 'status');
      batch = document.createElement('button');
      batch.type = 'button';
      batch.onclick = guard(() => { for (const slot of slots.values()) slot.binding.load(); });
      bar.append(total, batch);
      root.before(bar);
    }
    if (bar) bar.hidden = slots.size < 2;
    summary();
  }

  return {
    // The native parser still decides which paths are local and how to decode them.
    // All promises settle together with small, row-local, unguessable identifiers.
    async resolveImage(path) {
      const marker = prefix + paths.size;
      paths.set(marker, path);
      return marker;
    },
    mount(node) {
      root = node.el;
      turn = root.closest('[data-turn-id]')?.dataset.turnId ?? prefix;
      visibility = new window.IntersectionObserver(guard(records => {
        if (!usable()) return;
        for (const record of records) {
          if (!record.isIntersecting) continue;
          const slot = [...slots.values()].find(item => item.button === record.target);
          if (slot && paths.size < manualAt && slots.size < manualAt && slot.phase === 'idle') slot.binding.load();
        }
      }));
      observer = new window.MutationObserver(guard(sync));
      observer.observe(root, { subtree: true, childList: true, attributes: true, attributeFilter: ['src'] });
      sync();
    },
    reset() {
      for (const slot of slots.values()) remove(slot);
      if (bar) bar.hidden = true;
    },
    refresh(changed) {
      if (changed) sync();
      // Updates to the message body also wake the shell's MutationObserver.
      if (locale !== language()) {
        locale = language();
        for (const slot of slots.values()) paint(slot);
        summary();
      }
    },
    dispose() {
      disposed = true;
      observer?.disconnect();
      for (const slot of slots.values()) remove(slot);
      visibility?.disconnect();
      bar?.remove();
      paths.clear();
    },
  };
}

export function installHistoryImages(window, { renderer, patches, scope, activeSession, language, account = () => null }) {
  const { component, vnode } = renderer;
  const pool = createHistoryImagePool(window);
  const replies = new Set();
  let session = activeSession();
  let identity = account();

  function refresh() {
    const changed = session !== activeSession() || identity !== account();
    if (changed) {
      session = activeSession();
      identity = account();
      for (const reply of replies) reply.reset();
      pool.clear();
    }
    for (const reply of replies) reply.refresh(changed);
  }

  const unpatch = patches.wrapSetup(component, feature, original => {
    const native = { ...component, setup: original };
    return function setup(props, context) {
      if (scope.signal.aborted || props.streaming || typeof props.resolveImage !== 'function' ||
          !/^text-\d+$/.test(props.stateKey) || !/(?:!\[|<img\b)/i.test(props.text)) {
        return original.call(this, props, context);
      }
      let mounted, previous, serial = 0;
      return function render(vm) {
        const instance = vm.$;
        const owner = instance && chatOwner(instance);
        const provides = instance?.provides;
        const preview = provides?.[injection(provides, 'openMarkdownImage')];
        const id = owner?.sessionId;
        if (scope.signal.aborted || !id || owner.readOnly || owner.inspector || props.streaming ||
            typeof preview !== 'function' || typeof props.resolveImage !== 'function') {
          previous = undefined;
          return vnode(native, { ...props });
        }
        if (!previous || previous.text !== props.text || previous.resolver !== props.resolveImage ||
            previous.id !== id || previous.block !== props.stateKey) {
          // The native history cache must never retain our row-local placeholders.
          const cache = injection(provides, 'history-images');
          if (cache && provides[cache]) {
            instance.provides = Object.create(provides);
            instance.provides[cache] = undefined;
          }
          const row = createReply(window, { session: id, resolver: props.resolveImage, preview, pool, language,
            block: props.stateKey, guard: scope.guard, current: () => !scope.signal.aborted && id === activeSession() });
          const restore = () => instance.proxy.$forceUpdate();
          mounted = { key: ++serial, resolveImage: row.resolveImage,
            onVnodeMounted: scope.guard(node => {
              // Vue can mount the new session before the shell's next animation frame.
              if (session !== activeSession() || identity !== account()) refresh();
              replies.add(row);
              row.restore = restore;
              row.mount(node);
            }),
            onVnodeBeforeUnmount: () => { replies.delete(row); row.dispose(); },
          };
          previous = { text: props.text, resolver: props.resolveImage, id, block: props.stateKey };
        }
        return vnode(native, { ...props, ...mounted });
      };
    };
  });
  scope.own(() => {
    unpatch();
    for (const reply of replies) { reply.dispose(); reply.restore(); }
    replies.clear();
    pool.clear();
  });
  return refresh;
}
