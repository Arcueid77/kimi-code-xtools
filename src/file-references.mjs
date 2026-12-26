import { nativeInstances } from './native-ui.mjs';

const reference = /(^|[\s([{'"“‘（【])([\p{L}\p{N}_-][\p{L}\p{N}_.-]*\.[\p{L}][\p{L}\p{N}]{0,11}):([1-9]\d{0,7})(?=$|[\s)\]}"'”’.,!?;，。！？；）】])/gu;
const absolute = /^(?:[a-z]:\/|\/)/i;
const approvedText = '.chat-scroll .a-msg .msg .md';
const suggestionLimit = 20;

export async function suggestReferenceFiles(kap, name, { root, host, signal }) {
  const prefix = host ? `/hosts/${encodeURIComponent(host)}/proxy/api/v1` : '';
  const result = await kap(prefix + '/fs:suggest', { body: { roots: [root], query: name, limit: suggestionLimit }, signal });
  if (!result?.truncated) return result?.items;
}

function pathName(path) {
  return path.replaceAll('\\', '/').split('/').at(-1);
}

export function uniqueReferencePath(name, searches) {
  const matches = new Map();
  for (const { root, items } of searches) {
    if (typeof root !== 'string' || !absolute.test(root.replaceAll('\\', '/')) || !Array.isArray(items)) return undefined;
    const base = root.replaceAll('\\', '/').replace(/\/+$/, '');
    const insensitive = /^(?:[a-z]:|\/\/)/i.test(base);
    const key = (path) => insensitive ? path.toLowerCase() : path;
    if (items.length >= suggestionLimit) return undefined; // A full suggestion page cannot rule out further matches.
    for (const item of items) {
      if (item.kind !== 'file' || typeof item.path !== 'string' || key(pathName(item.path)) !== key(name)) continue;
      const candidate = item.path.replaceAll('\\', '/');
      if (candidate.split('/').some((part) => part === '.' || part === '..') || /[\0\r\n]/.test(candidate)) continue;
      const path = absolute.test(candidate) ? candidate : base + '/' + candidate;
      if (key(path).startsWith(key(base + '/'))) matches.set(key(path), path);
    }
  }
  return matches.size === 1 ? matches.values().next().value : undefined;
}

export function installFileReferences(app, { scope, context, language }) {
  const document = app.ownerDocument;
  const links = new Map();
  let transcript, session;
  let discover = true;
  let prune = false;
  let owners = new WeakMap();
  const pending = new Set();
  const status = document.createElement('span');
  status.className = 'xtools-file-reference-status';
  status.setAttribute('role', 'status');
  status.hidden = true;

  function message(link, label) {
    status.textContent = label;
    status.hidden = !label;
    if (label) link.after(status);
  }

  async function open(link, entry) {
    const source = context();
    if (!source?.session || source.session !== entry.session || !source.roots.length || entry.pending || entry.instance.isUnmounted) return;
    entry.pending = true;
    link.setAttribute('aria-busy', 'true');
    message(link, '');
    let path;
    try {
      const results = await Promise.all(source.roots.map(async (root) => ({
        root, items: await source.search(entry.name, { root, signal: scope.signal }),
      })));
      path = uniqueReferencePath(entry.name, results);
    } catch {
      // The session might have changed while the native search was in flight.
    } finally {
      entry.pending = false;
      link.removeAttribute('aria-busy');
    }
    if (scope.signal.aborted || !link.isConnected || entry.instance.isUnmounted || context()?.session !== source.session) return;
    if (path) {
      entry.instance.props.openFile({ path, line: entry.line });
    } else {
      message(link, language() === 'zh' ? '项目内未找到唯一的匹配文件' : 'No unique matching file in this project');
    }
  }

  function activate(event) {
    if (event.type === 'keydown' && (event.isComposing || event.repeat || !['Enter', ' '].includes(event.key))) return;
    const link = event.target.closest?.('.xtools-file-reference');
    const entry = links.get(link);
    if (!entry) return;
    event.preventDefault();
    event.stopPropagation();
    return open(link, entry);
  }

  scope.listen(app, 'click', activate);
  scope.listen(app, 'keydown', activate);
  scope.own(() => {
    status.remove();
    for (const link of links.keys()) link.replaceWith(document.createTextNode(link.textContent));
    links.clear();
    pending.clear();
  });

  // The runtime already observes the transcript. A streaming text mutation only
  // dirties its owner. Discover new Vue instances on mount or structural changes.
  function invalidate(record) {
    const target = record.target.nodeType === 1 ? record.target : record.target.parentElement;
    if (record.removedNodes?.length) prune = true;
    const md = target?.closest(approvedText);
    const owner = md && owners.get(md);
    if (!owner || owner.isUnmounted || owner.subTree.el !== md) discover = true;
    else pending.add(owner);
  }

  function render() {
    const root = app.querySelector('.chat-scroll');
    const current = context()?.session;
    if (root !== transcript || session !== current) {
      transcript = root;
      session = current;
      owners = new WeakMap();
      pending.clear();
      discover = true;
    }
    if (discover || prune) {
      for (const link of links.keys()) if (!app.contains(link)) links.delete(link);
      prune = false;
    }
    if (discover) {
      if (!transcript || !session) return;
      discover = false;
      for (const instance of nativeInstances(app, 'Markdown', transcript)) {
        const md = instance.subTree.el;
        if (!md?.matches?.(approvedText) || owners.get(md) === instance) continue;
        owners.set(md, instance);
        pending.add(instance);
      }
    }
    for (const instance of pending) {
      const md = instance.subTree.el;
      if (instance.isUnmounted || !md?.matches?.(approvedText) || !transcript.contains(md)) {
        pending.delete(instance);
        continue;
      }
      if (instance.props.streaming) continue;
      pending.delete(instance);
      if (typeof instance.props.openFile !== 'function') continue;
      const walker = document.createTreeWalker(md, 4);
      const nodes = [];
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        if (node.parentElement?.closest('a, button, pre, .md-file-link, svg, [role="status"]')) continue;
        if (node.data.includes(':')) nodes.push(node);
      }
      for (const node of nodes) {
        const matches = [...node.data.matchAll(reference)];
        if (!matches.length) continue;
        const parts = document.createDocumentFragment();
        let begin = 0;
        for (const match of matches) {
          const start = match.index + match[1].length;
          const end = match.index + match[0].length;
          const link = document.createElement('span');
          link.className = 'md-file-link xtools-file-reference';
          link.setAttribute('role', 'button');
          link.tabIndex = 0;
          link.textContent = node.data.slice(start, end);
          link.title = link.textContent;
          links.set(link, { name: match[2], line: Number(match[3]), instance, session });
          parts.append(node.data.slice(begin, start), link);
          begin = end;
        }
        parts.append(node.data.slice(begin));
        node.replaceWith(parts);
      }
    }
  }
  render.invalidate = invalidate;
  return render;
}
