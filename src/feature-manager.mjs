export function defineFeature(definition) { return definition; }

function inOrder(items, visit, index = 0) {
  for (let i = index; i < items.length; i += 1) {
    const result = visit(items[i]);
    if (result?.then) return result.then(() => inOrder(items, visit, i + 1));
  }
}

export function featureOrder(definitions) {
  const features = new Map(definitions.map((entry) => [entry.id, entry]));
  if (features.size !== definitions.length) throw new Error('duplicate-feature-id');
  const visiting = new Set();
  const visited = new Set();
  const sorted = [];
  function visit(id) {
    if (visited.has(id)) return;
    if (visiting.has(id)) throw new Error(`feature-dependency-cycle: ${id}`);
    const feature = features.get(id);
    if (!feature) throw new Error(`unknown-feature-dependency: ${id}`);
    visiting.add(id);
    for (const dependency of feature.dependencies ?? []) visit(dependency);
    visiting.delete(id);
    visited.add(id);
    sorted.push(feature);
  }
  for (const id of features.keys()) visit(id);
  return sorted;
}

export function createScope(onError = () => {}, onSuccess = () => {}) {
  const cleanups = [];
  const abort = new AbortController();
  let disposing;
  function own(cleanup) {
    if (typeof cleanup !== 'function') return;
    if (abort.signal.aborted) {
      try { Promise.resolve(cleanup()).catch(() => onError('dispose-failed')); } catch { onError('dispose-failed'); }
    } else cleanups.push(cleanup);
  }
  function guard(callback) {
    return (...args) => {
      if (abort.signal.aborted) return;
      try {
        const value = callback(...args);
        if (value?.then) return value.then((result) => { onSuccess(); return result; }, () => onError('runtime-error'));
        onSuccess();
        return value;
      } catch { onError('runtime-error'); }
    };
  }
  return {
    own, guard, signal: abort.signal,
    listen(target, type, callback, options) {
      const listener = guard(callback);
      target.addEventListener(type, listener, options);
      own(() => target.removeEventListener(type, listener, options));
    },
    observe(Observer, target, options, callback) {
      const observer = new Observer(guard(callback));
      observer.observe(target, options);
      own(() => observer.disconnect());
    },
    subscribe(store, callback) {
      if (typeof store?.$subscribe === 'function') own(store.$subscribe(guard(callback), { detached: true }));
    },
    mount(container, node) {
      container.append(node);
      own(() => node.remove());
      return node;
    },
    interval(window, callback, time) {
      const id = window.setInterval(guard(callback), time);
      own(() => window.clearInterval(id));
    },
    dispose() {
      if (disposing) return disposing;
      abort.abort();
      disposing = (async () => {
        let failed = false;
        for (const cleanup of cleanups.splice(0).reverse()) {
          try { await cleanup(); } catch { failed = true; }
        }
        return failed;
      })();
      return disposing;
    },
  };
}

export function createFeatureManager(definitions, initial, { safe = false, changed = () => {}, context = {} } = {}) {
  const ordered = featureOrder(definitions);
  const reverse = [...ordered].reverse();
  const permittedAtBoot = new Set(ordered.filter(({ id }) => initial.features[id] !== 'off').map(({ id }) => id));
  const entries = new Map(ordered.map(({ id, restartPolicy }) => [
    id, { state: 'disabled', reason: 'not-started', failures: 0, restartPolicy },
  ]));
  let settings = initial;
  let running;
  let dirty = false;
  let reprobe = false;

  function status(id, state, reason, evidence) {
    const entry = entries.get(id);
    if (entry.state !== state || entry.reason !== reason || entry.evidence !== evidence) {
      Object.assign(entry, { state, reason, evidence });
      changed();
    }
  }

  function stop(id) {
    const entry = entries.get(id);
    const scope = entry.scope;
    if (!scope) return;
    entry.scope = undefined;
    return scope.dispose().then((failed) => { if (failed) entry.disposeError = 'dispose-failed'; });
  }

  function dependentsDisabled(feature, requireRunning) {
    return (feature.dependencies ?? []).find((id) => settings.features[id] === 'off' ||
      (requireRunning && !entries.get(id).scope));
  }

  function barrier(feature, requireRunning) {
    const { id, restartPolicy } = feature;
    if (safe) return ['disabled', 'safe-mode'];
    if (settings.features[id] === 'off') return ['disabled', 'setting-off'];
    if (dependentsDisabled(feature, requireRunning)) return ['dependency-disabled', 'dependency-not-running'];
    if (entries.get(id).fused) return ['failed', 'session-circuit-open'];
    if (restartPolicy === 'startup' && !permittedAtBoot.has(id)) return ['restart-required', 'startup-required'];
  }

  function block(feature, gate) {
    const stopped = stop(feature.id);
    if (stopped) return stopped.then(() => status(feature.id, ...gate));
    status(feature.id, ...gate);
  }

  function reconcileOne(feature, inspect) {
    const { id } = feature;
    const gate = barrier(feature, true);
    if (gate) return block(feature, gate);
    const entry = entries.get(id);
    if (entry.scope && !inspect) return;
    const handleProbe = (result) => {
      const { state, reason, evidence } = result ?? {};
      if (!['supported', 'degraded'].includes(state)) {
        return block(feature, [['unsupported', 'superseded', 'restart-required'].includes(state) ? state : 'failed',
          reason ?? 'probe-failed', evidence]);
      }
      if (entry.scope) return status(id, state === 'supported' ? 'running' : state, reason, evidence);
      const scope = createScope((kind) => runtimeError(id, kind), () => { entry.failures = 0; });
      entry.scope = scope;
      const started = (cleanup) => {
        scope.own(cleanup);
        status(id, state === 'supported' ? 'running' : state, reason, evidence);
      };
      try {
        const result = feature.start({ ...context, scope, settings });
        if (result?.then) return result.then(started, () => block(feature, ['failed', 'start-failed']));
        started(result);
      } catch { return block(feature, ['failed', 'start-failed']); }
    };
    try {
      const probe = feature.probe({ ...context, settings });
      return probe?.then ? probe.then(handleProbe, () => block(feature, ['unsupported', 'probe-failed'])) : handleProbe(probe);
    } catch { return block(feature, ['unsupported', 'probe-failed']); }
  }

  function reconcile(inspect = false) {
    dirty = true;
    reprobe ||= inspect;
    if (running) return running;
    // Schedule through one queue so parallel changes cannot start the same feature twice.
    running = Promise.resolve().then(async () => {
      while (dirty) {
        dirty = false;
        const probe = reprobe;
        reprobe = false;
        await inOrder(reverse, (feature) => {
          const gate = barrier(feature, false);
          if (gate) return block(feature, gate);
        });
        await inOrder(ordered, (feature) => reconcileOne(feature, probe));
      }
    }).finally(() => { running = undefined; });
    return running;
  }

  function runtimeError(id, kind = 'runtime-error') {
    const entry = entries.get(id);
    if (!entry || !entry.scope || entry.fused) return;
    entry.lastError = kind;
    entry.failures += 1;
    if (entry.failures >= 3) {
      entry.fused = true;
      void reconcile();
    } else changed();
  }

  return {
    reconcile,
    inspect: () => reconcile(true),
    runtimeError,
    healthy(id) { const entry = entries.get(id); if (entry) entry.failures = 0; },
    active: (id) => Boolean(entries.get(id)?.scope),
    update(next, { boot = false } = {}) {
      for (const { id, restartPolicy } of ordered) {
        if (restartPolicy === 'startup' && next.features[id] === 'off') permittedAtBoot.delete(id);
        else if (boot) permittedAtBoot.add(id);
      }
      settings = next;
      return reconcile();
    },
    reprobe() {
      for (const entry of entries.values()) { entry.fused = false; entry.failures = 0; }
      return reconcile(true);
    },
    close() { safe = true; return reconcile(); },
    describe() {
      return Object.fromEntries([...entries].map(([id, { scope: _scope, failures: _failures, fused: _fused, ...entry }]) => [
        id, { ...entry, mode: settings.features[id] },
      ]));
    },
  };
}
