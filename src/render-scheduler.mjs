// One subscription per Pinia store. Keep feature order deterministic when a frame
// combines transcript changes, store writes and an explicit full refresh.
export function createRenderScheduler(window, { active, store, context, shell }) {
  const renderers = new Map();
  const bindings = new Map();
  let dirty = new Set();
  let all = false;
  let frame;
  let previous;
  let disposed = false;

  function refresh(ids) {
    if (disposed || !active()) return;
    const current = context();
    if (current !== previous) ids = undefined;
    previous = current;
    for (const [id, entry] of renderers) if (!ids || ids.has(id)) entry.render();
    if (!ids || ids.has('shell')) shell();
  }

  function request(...ids) {
    if (disposed || !active()) return;
    if (!ids.length) all = true;
    if (!all) for (const id of ids) dirty.add(id);
    if (frame !== undefined) return;
    frame = window.requestAnimationFrame(() => {
      const selected = all ? undefined : dirty;
      frame = undefined;
      dirty = new Set();
      all = false;
      refresh(selected);
    });
  }

  function subscribe(id, target) {
    if (typeof target?.$subscribe !== 'function') return;
    let binding = bindings.get(target);
    if (!binding) {
      const ids = new Set([id]);
      const stop = target.$subscribe(() => request(...ids, 'shell'), { detached: true });
      binding = { ids, stop };
      bindings.set(target, binding);
    }
    binding.ids.add(id);
    return () => {
      binding.ids.delete(id);
      if (binding.ids.size) return;
      bindings.delete(target);
      binding.stop?.();
    };
  }

  function draw(scope, id, callback, keys = []) {
    let stores = [];
    let releases = [];
    const unbind = () => { for (const release of releases.splice(0)) release?.(); };
    const render = scope.guard(() => {
      const next = keys.map(store);
      if (next.some((target, i) => target !== stores[i])) {
        unbind();
        for (const target of new Set(next)) releases.push(subscribe(id, target));
        stores = next;
      }
      callback();
    });
    renderers.set(id, { render, invalidate: callback.invalidate && scope.guard(callback.invalidate) });
    scope.own(() => { renderers.delete(id); unbind(); });
  }

  function dispose() {
    disposed = true;
    if (frame !== undefined) window.cancelAnimationFrame(frame);
    frame = undefined;
    dirty.clear();
    renderers.clear();
    // Feature scopes own the subscriptions and may finish disposing after the frame.
  }

  return { request, refresh, draw, dispose, get scheduled() { return frame !== undefined; },
    render: id => renderers.get(id)?.render(), invalidate: (id, record) => renderers.get(id)?.invalidate?.(record) };
}

export function routeMutations(records, scheduler, { localeText, hostElements, sidebarContent }) {
  let full = false;
  let transcript = false;
  let structure = false;
  let preview = false;
  for (const record of records) {
    const target = record.target.nodeType === 1 ? record.target : record.target.parentElement;
    if (record.type === 'attributes') {
      if (target?.matches('.ptb-tab-main, .global-preview .panel-file-head [data-file-path]')) preview = true;
      continue;
    }
    if (target?.closest('.chat-scroll')) {
      // Invalidate every changed block even if another record already requires a full frame.
      if (target.closest('.a-msg .msg') || record.type === 'childList') {
        scheduler.invalidate('file-references', record);
        transcript = true;
      }
      if (record.type === 'childList' && !target.closest('.md')) structure = true;
      continue;
    }
    if (full) continue;
    if (target?.closest('.file-preview .fp-content')) { preview = true; continue; }
    if (target?.closest(localeText + ', .ws-list')) { full = true; continue; }
    const sidebar = record.type === 'childList' && target?.closest('.session-list-panel');
    full = [...record.addedNodes, ...record.removedNodes].some(node =>
      node.nodeType === 1 && (node.matches(hostElements) || node.querySelector(hostElements) ||
        (sidebar && (node.matches(sidebarContent) || node.querySelector(sidebarContent)))));
  }
  if (full) return scheduler.request();
  if (transcript) scheduler.request('file-references');
  if (structure) scheduler.request('bookmarks', 'history-images', 'rewind');
  if (preview) scheduler.request('preview-tools', 'open-editor');
}
