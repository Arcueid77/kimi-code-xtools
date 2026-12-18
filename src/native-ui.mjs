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

export function createNativeUi(window, root, manifest) {
  let api;
  let pending;
  async function load() {
    if (!manifest) return false;
    pending ??= (async () => {
      try {
        const names = ['createApp', 'vnode', ...nativeComponents, ...nativeVisuals, 'Markdown', 'workspaceViews', 'deviceApi'];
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
    get deviceApi() {
      try { return api?.deviceApi?.(); } catch { return undefined; }
    },
    get historyRenderer() { return api?.Markdown && { component: api.Markdown, vnode: api.vnode }; },
  };
}

export function icon(api, name, size = 'sm', props = {}) {
  return api.Icon ? api.vnode(api.Icon, { name, size, 'aria-hidden': 'true', ...props }) : null;
}
