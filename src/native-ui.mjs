export function createNativeUi(window, root, manifest) {
  let api;
  let pending;
  async function load() {
    if (!manifest) return false;
    pending ??= (async () => {
      try {
        const components = ['Checkbox', 'Button', 'Input', 'Menu'];
        const names = ['createApp', 'vnode', ...components];
        const entries = await Promise.all(names.map(async (name) => {
          const { file, symbol } = manifest[name];
          if (!/^[\w.-]+\.js$/.test(file) || !/^[\w$]+$/.test(symbol)) throw new Error('native-ui-manifest');
          return [name, (await import(new URL(`/assets/${file}`, window.location.href).href))[symbol]];
        }));
        const loaded = Object.fromEntries(entries);
        if (typeof loaded.createApp !== 'function' || typeof loaded.vnode !== 'function' ||
            components.some((name) => loaded[name]?.__name !== name)) return false;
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

  return { load, mount, get available() { return Boolean(api); } };
}
