import { createScope } from './feature-manager.mjs';

export function createPatchManager(window, { onError = () => {}, onHealthy = () => {}, onConflict = () => {} } = {}) {
  const kinds = ['fetch', 'WebSocket', 'XMLHttpRequest'];
  const slots = new Map(kinds.map((kind) => [kind, { upstream: window[kind], entries: [] }]));
  const conflicts = new Set();
  const sockets = [];
  let serial = 0;

  function conflict(kind) {
    if (conflicts.has(kind)) return;
    conflicts.add(kind);
    onConflict(kind);
  }

  function invoke(entry, action, fallback) {
    try { return action(); }
    catch { onError(entry.feature, 'hook-handler-failed'); return fallback; }
  }

  function matching(slot, arguments_) {
    return slot.entries.filter((entry) => entry.active &&
      invoke(entry, () => !entry.match || entry.match(...arguments_), false));
  }

  function wrapFetch(slot) {
    return function (...args) {
      const caller = this;
      const entries = matching(slot, args);
      function dispatch(index, input) {
        while (entries[index] && !entries[index].active) index += 1;
        const entry = entries[index];
        if (!entry) return Reflect.apply(slot.upstream, caller, input);
        let forwarded = false;
        let response;
        const next = (...replacement) => {
          if (!forwarded) {
            forwarded = true;
            response = dispatch(index + 1, replacement.length ? replacement : input);
          }
          return response;
        };
        const recover = () => {
          onError(entry.feature, 'hook-handler-failed');
          return next();
        };
        try {
          const result = entry.handle(next, ...input);
          if (forwarded && result === response) return result;
          return Promise.resolve(result).then((value) => {
            onHealthy(entry.feature);
            return value;
          }, recover);
        } catch { return recover(); }
      }
      return dispatch(0, args);
    };
  }

  function bindSocket(entry, socket, record) {
    if (!entry.active || !entry.observe || entry.sockets.has(socket) ||
        !invoke(entry, () => !entry.match || entry.match(record.url), false)) return;
    const scope = createScope(() => onError(entry.feature, 'hook-handler-failed'), () => onHealthy(entry.feature));
    entry.sockets.set(socket, scope);
    scope.listen(socket, 'close', () => {
      entry.sockets.delete(socket);
      void scope.dispose();
    }, { once: true });
    const sent = (transform) => {
      record.senders ??= new Map();
      if (!record.sender) {
        const original = socket.send;
        const wrapper = function (data) {
          for (const [rule, map] of [...record.senders].sort(([a], [b]) => (b.priority ?? 0) - (a.priority ?? 0) || a.serial - b.serial)) {
            if (!rule.active) continue;
            try { data = map(data); onHealthy(rule.feature); }
            catch { onError(rule.feature, 'hook-handler-failed'); }
            if (data === undefined) return;
          }
          return original.call(this, data);
        };
        record.sender = { original, wrapper };
        socket.send = wrapper;
      }
      record.senders.set(entry, transform);
      scope.own(() => {
        record.senders.delete(entry);
        if (record.senders.size) return;
        const { original, wrapper } = record.sender;
        if (socket.send === wrapper) socket.send = original;
        else conflict('WebSocket');
        record.sender = undefined;
      });
    };
    invoke(entry, () => scope.own(entry.observe(socket, { scope, owned: record.owner === entry, sent, route: record.route })));
  }

  function wrapSocket(slot) {
    return new Proxy(slot.upstream, {
      construct(target, args, type) {
        let socket;
        let owner;
        let route;
        for (const entry of matching(slot, args)) {
          if (!entry.route) continue;
          route = invoke(entry, () => entry.route(...args));
          if (!route) continue;
          if (route.blocked) throw new DOMException('Remote device unavailable', 'NetworkError');
          socket = invoke(entry, () => Reflect.construct(target, route.args, type));
          if (socket) { owner = entry; break; }
        }
        socket ??= Reflect.construct(target, args, type);
        const record = { ref: new WeakRef(socket), url: args[0], owner, route: owner ? route.context : undefined };
        sockets.push(record);
        if (sockets.length > 64) sockets.shift();
        if (owner) {
          owner.owned.add(socket);
          const release = () => { owner.owned.delete(socket); owner.closed.delete(socket); };
          socket.addEventListener('close', release, { once: true });
          owner.closed.set(socket, release);
        }
        for (const entry of slot.entries) bindSocket(entry, socket, record);
        return socket;
      },
    });
  }

  function wrapXhr(slot) {
    const Original = slot.upstream;
    return class extends Original {
      #request;

      open(method, input, ...args) {
        this.#clear();
        this.#request = undefined;
        for (const entry of matching(slot, [method, input, ...args])) {
          const route = invoke(entry, () => entry.route(method, input, ...args));
          if (!route) continue;
          if (route.blocked) throw new DOMException('Remote device unavailable', 'NetworkError');
          try {
            super.open(method, route.url, ...args);
            for (const [name, value] of Object.entries(route.headers ?? {})) super.setRequestHeader(name, value);
          } catch {
            onError(entry.feature, 'hook-handler-failed');
            return super.open(method, input, ...args);
          }
          this.#request = { entry, route, done: () => this.#clear() };
          entry.requests.add(this);
          this.addEventListener?.('loadend', this.#request.done, { once: true });
          return;
        }
        return super.open(method, input, ...args);
      }

      #clear() {
        const current = this.#request;
        if (!current) return;
        current.entry.requests.delete(this);
        this.removeEventListener?.('loadend', current.done);
      }

      setRequestHeader(name, value) {
        const route = this.#request?.route;
        // A previously routed object still targets the bridge until the native open() runs again.
        if (!route || route.header?.(name) !== false) super.setRequestHeader(name, value);
      }

      send(body) {
        if (this.#request && !this.#request.entry.active) { this.abort?.(); return; }
        return super.send(body);
      }

      get status() {
        const value = super.status;
        const current = this.#request;
        return current?.entry.active ? invoke(current.entry, () => current.route.status?.(value) ?? value, value) : value;
      }

      get responseText() {
        const value = super.responseText;
        const current = this.#request;
        return this.readyState === 4 && current?.entry.active
          ? invoke(current.entry, () => current.route.response?.(value) ?? value, value) : value;
      }
    };
  }

  const wrappers = { fetch: wrapFetch, WebSocket: wrapSocket, XMLHttpRequest: wrapXhr };

  function register(kind, handler) {
    const slot = slots.get(kind);
    if (!slot.upstream) return () => {};
    if (slot.entries.some((entry) => entry.name === handler.name)) throw new Error('duplicate-patch-handler');
    if (window[kind] !== (slot.wrapper ?? slot.upstream)) conflict(kind);
    const entry = { ...handler, active: true, serial: serial += 1 };
    if (kind === 'WebSocket') Object.assign(entry, { sockets: new Map(), owned: new Set(), closed: new Map() });
    if (kind === 'XMLHttpRequest') entry.requests = new Set();
    slot.entries.push(entry);
    slot.entries.sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0) || a.serial - b.serial);
    if (!slot.wrapper && window[kind] === slot.upstream) {
      slot.wrapper = wrappers[kind](slot);
      window[kind] = slot.wrapper;
    }
    if (kind === 'WebSocket' && slot.wrapper) {
      for (const record of sockets) {
        const socket = record.ref.deref();
        if (socket && socket.readyState !== 3) bindSocket(entry, socket, record);
      }
    }
    return () => {
      if (!entry.active) return;
      entry.active = false;
      slot.entries = slot.entries.filter((value) => value !== entry);
      if (kind === 'WebSocket') {
        for (const scope of entry.sockets.values()) void scope.dispose();
        for (const [socket, listener] of entry.closed) socket.removeEventListener('close', listener);
        for (const socket of entry.owned) {
          try { socket.close(); } catch {}
        }
        entry.sockets.clear();
        entry.closed.clear();
        entry.owned.clear();
      }
      if (kind === 'XMLHttpRequest') {
        for (const xhr of entry.requests) {
          try { xhr.abort(); } catch {}
        }
        entry.requests.clear();
      }
      if (slot.wrapper && window[kind] !== slot.wrapper) conflict(kind);
      if (!slot.entries.length && slot.wrapper) {
        if (window[kind] === slot.wrapper) window[kind] = slot.upstream;
        slot.wrapper = undefined;
      }
    };
  }

  return {
    fetch: slots.get('fetch').upstream?.bind(window),
    // Only wrap the detected component definition. Leave foreign replacements intact.
    wrapSetup(component, feature, build) {
      const original = component.setup;
      const wrapper = build(original);
      if (typeof original !== 'function' || typeof wrapper !== 'function') throw new Error('invalid-component-setup');
      component.setup = wrapper;
      return () => {
        if (component.setup === wrapper) component.setup = original;
        else conflict(feature);
      };
    },
    registerFetch: (handler) => register('fetch', handler),
    registerSocket: (handler) => register('WebSocket', handler),
    registerXhr: (handler) => register('XMLHttpRequest', handler),
    conflicts: () => [...conflicts],
    available(kind) {
      const slot = slots.get(kind);
      if (!slot?.upstream) return false;
      if (window[kind] === (slot.wrapper ?? slot.upstream)) return true;
      conflict(kind);
      return false;
    },
  };
}
