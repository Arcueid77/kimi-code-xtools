export const nativeComponents = ['Checkbox', 'Button', 'Input', 'Menu'];
export const nativeVisuals = ['Icon', 'IconButton', 'MenuItem', 'SegmentedControl', 'Spinner', 'Switch'];

export function* nativeInstances(root, name, within) {
  const stack = [root._vnode];
  while (stack.length) {
    const node = stack.pop();
    if (!node || typeof node !== 'object') continue;
    if (within && typeof node.type === 'string' && node.el?.nodeType === 1 &&
        !node.el.contains(within) && !within.contains(node.el)) continue;
    const instance = node.component;
    if (instance) {
      if (instance.type.__name === name && !instance.isUnmounted) yield instance;
      stack.push(instance.subTree);
    } else if (node.suspense) {
      stack.push(node.suspense.activeBranch);
    } else if (Array.isArray(node.children)) {
      for (const child of node.children) stack.push(child);
    }
  }
}

// Small DOM-only additions can't rely on a Vue provider. Keep a consistent 16px stroke and no extra tab stops.
const glyphs = {
  parallel: 'M5 4v16M19 4v16M5 8c0 4 14 4 14 8M19 8c0 4-14 4-14 8',
  advisor: 'M6 4h12a3 3 0 0 1 3 3v9a3 3 0 0 1-3 3H9l-5 3v-4a3 3 0 0 1-1-2V7a3 3 0 0 1 3-3Z M8 11l3 3 5-6',
  model: 'm12 3 9 5-9 5-9-5 9-5Z M3 12l9 5 9-5 M3 16l9 5 9-5',
  time: 'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0Z M12 7v5l3 2',
  history: 'M3 4v5h5 M3.6 9a9 9 0 1 1 .3 7 M12 7v5l3 2',
  link: 'M10 13.5a5 5 0 0 0 7.25.25l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.73 M14 10.5a5 5 0 0 0-7.25-.25l-3 3a5 5 0 0 0 7.07 7.07l1.72-1.73',
  trash: 'M3 6h18 M9 6V3h6v3 M5 6l1 15h12l1-15 M10 10v7 M14 10v7',
  target: 'M21.5 10a9.5 9.5 0 1 1-7.5-7.5 M17.5 11a5.5 5.5 0 1 1-4.5-4.5 M12 12l8.5-8.5 M17 7V3l1-1 1 3 3 1-1 1Z',
  bolt: 'M13.5 2 3 14h8l-.5 8L21 10h-8l.5-8Z',
  database: 'M4 5.5a8 3.5 0 1 0 16 0 8 3.5 0 1 0-16 0 M4 5.5v13a8 3.5 0 0 0 16 0v-13 M4 12a8 3.5 0 0 0 16 0',
  archive: 'M4 4h16a2 2 0 0 1 2 2v3H2V6a2 2 0 0 1 2-2Z M4 9v9a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9 M10 13h4',
  adjust: 'M3 7h3m6 0h9M3 17h9m6 0h3 M12 7a3 3 0 1 1-6 0 3 3 0 1 1 6 0Z M18 17a3 3 0 1 1-6 0 3 3 0 1 1 6 0Z',
  folder: 'M3 6a2 2 0 0 1 2-2h5l2 3h7a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z',
  insert: 'M4 5h16M4 11h10M4 17h6m7-3v7m-3.5-3.5h7',
  send: 'M12 20V4m-7 7 7-7 7 7',
  close: 'M6 6l12 12M18 6 6 18',
  plus: 'M5 12h14M12 5v14',
  edit: 'm15 5 4 4M4 20l4.5-1L20 7.5a2 2 0 0 0 0-3.5l-.5-.5a2.5 2.5 0 0 0-3.5.5L5 15.5Z',
  bookmark: 'M5 21V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v16l-7-5Z',
  search: 'M18 10.5a7.5 7.5 0 1 1-15 0 7.5 7.5 0 1 1 15 0ZM16 16l5 5',
  down: 'm6 9 6 6 6-6',
};

export function lineIcon(doc, name) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = doc.createElementNS(ns, 'svg');
  svg.setAttribute('class', 'xtools-line-icon');
  svg.setAttribute('width', '16');
  svg.setAttribute('height', '16');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('viewBox', '0 0 24 24');
  const path = doc.createElementNS(ns, 'path');
  path.setAttribute('d', glyphs[name]);
  svg.append(path);
  return svg;
}

export function createNativeUi(window, root, manifest) {
  let api;
  let pending;
  async function load() {
    if (!manifest) return false;
    pending ??= (async () => {
      try {
        const names = ['createApp', 'vnode', ...nativeComponents, ...nativeVisuals, 'Markdown', 'workspaceViews', 'sessionViews', 'deviceApi'];
        const entries = await Promise.all(names.map(async (name) => {
          const { file, symbol } = manifest[name] ?? {};
          if (!/^[\w.-]+\.js$/.test(file) || !/^[\w$]+$/.test(symbol)) return [name, undefined];
          try {
            const imported = (await import(new URL(`/assets/${file}`, window.location.href).href))[symbol];
            return [name, nativeVisuals.includes(name) && imported?.__name !== name ? undefined : imported];
          } catch { return [name, undefined]; }
        }));
        const loaded = Object.fromEntries(entries);
        if (typeof loaded.createApp !== 'function' || typeof loaded.vnode !== 'function' ||
            nativeComponents.some((name) => loaded[name]?.__name !== name)) return false;
        api = loaded;
        return true;
      } catch { return false; }
    })();
    return pending;
  }

  function mount(container, render) {
    const native = root.__vue_app__;
    if (!native?._context || !api) return null;
    // The app factory and VNodes come from the same Vue runtime already used by Kimi.
    const view = api.createApp({ render: () => render(api) });
    Object.setPrototypeOf(view._context.provides, native._context.provides);
    Object.setPrototypeOf(view.config.globalProperties, native.config.globalProperties);
    const instance = view.mount(container);
    return { update: () => instance.$forceUpdate(), dispose: () => view.unmount() };
  }

  function replace(original, component, render) {
    if (!original?.parentNode || !api?.[component]) return null;
    const anchor = original.ownerDocument.createElement('span');
    anchor.className = 'xtools-native-control';
    original.replaceWith(anchor);
    const view = mount(anchor, render);
    if (!view) { anchor.replaceWith(original); return null; }
    return { update: view.update, dispose() { view.dispose(); anchor.replaceWith(original); } };
  }

  return { load, mount, replace, has: (name) => Boolean(api?.[name]), get available() { return Boolean(api); },
    get workspaceViews() {
      try { return api?.workspaceViews?.(); } catch { return undefined; }
    },
    get sessionViews() {
      try { return api?.sessionViews?.(); } catch { return undefined; }
    },
    get deviceApi() {
      try { return api?.deviceApi?.(); } catch { return undefined; }
    },
    get historyRenderer() { return api?.Markdown && { component: api.Markdown, vnode: api.vnode }; },
  };
}

// Use the native tooltip on icon buttons and an explicitly named compact button on older builds.
export function iconButton(api, name, label, { tooltip = label, fallback = label, ...props }) {
  const native = api.IconButton && api.Icon;
  return api.vnode(native ? api.IconButton : api.Button, {
    type: 'button', 'aria-label': label, ...props,
    ...(native ? { size: 'sm', label, tooltip } : {
      size: 'xs', variant: 'secondary', title: tooltip, class: [props.class, 'xtools-quiet xtools-icon-fallback'],
    }),
  }, { default: () => icon(api, name, 'md') ?? fallback });
}

export function icon(api, name, size = 'sm', props = {}) {
  return api.Icon ? api.vnode(api.Icon, { name, size, 'aria-hidden': 'true', ...props }) : null;
}
