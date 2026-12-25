import { createAdvisorEngine, watchLifetime } from './advisor-engine.mjs';
import { createAdvisorKap, reviewError } from './advisor-kap.mjs';

// A window may own several live main chats. Only the picker follows navigation.
// sessionStorage survives a renderer reload without giving another window or a
// later app launch permission to scan historical chats and start paid reviews.
export function createAdvisorSessions({ storage, settings, hostTarget, guides, local, remote, language, changed, now = Date.now }) {
  const key = settings.key + '.watches.v1';
  const slots = new Map();
  const receipts = new Map();
  let closed = false;
  try {
    for (const row of JSON.parse(storage.getItem(key) || '[]').slice(-128)) {
      if (typeof row?.key === 'string' && typeof row.session === 'string' && row.session &&
          (!row.host || typeof row.host === 'string') && typeof row.prompt === 'string' && row.prompt &&
          Number.isFinite(row.started) && row.started <= now() && now() - row.started < watchLifetime) receipts.set(row.key, row);
    }
  } catch { /* Invalid or unavailable session storage must not block the composer. */ }

  function flush() {
    try {
      if (receipts.size) storage.setItem(key, JSON.stringify([...receipts.values()]));
      else storage.removeItem(key);
    } catch {
      // Never leave an older "watch" on disk if writing the charge boundary
      // failed (e.g. sessionStorage quota). Continue in memory only.
      try { storage.removeItem(key); } catch {}
    }
  }
  function forget(id) {
    if (receipts.delete(id)) flush();
  }
  function drop(slot) {
    slots.delete(slot.target.key);
    slot.read?.abort();
    void slot.engine.dispose();
  }
  function acquire(target, previous) {
    if (closed || !target) return;
    const { key: id, session, host, defaults } = target;
    const existing = slots.get(id);
    if (existing) {
      slots.delete(id);
      slots.set(id, existing);
      return existing;
    }
    const options = settings.read(id, defaults);
    const config = JSON.stringify(options);
    const active = () => !closed && slots.get(id) === slot;
    const matches = () => hostTarget(host, session)?.key === id;
    const slot = { target, settings: options, active, matches, ledger: previous?.ledger ?? {} };
    const kap = createAdvisorKap({ session, host, local, remote, version: target.version,
      guard(cleanup) {
        // Cleanup may finish after cancellation. All reads and writes still
        // require the exact account, space and selected device that owned them.
        if (!matches()) throw reviewError('unavailable');
        if (!cleanup && (!active() || JSON.stringify(settings.read(id, defaults)) !== config)) throw reviewError('stale');
      } });
    const receipt = receipts.get(id);
    if (receipt && (receipt.config !== config || receipt.host !== host || receipt.session !== session ||
        options.mode !== 'smart' || now() - receipt.started >= watchLifetime)) forget(id);
    slot.kap = kap;
    slot.engine = createAdvisorEngine({ kap, active, language, changed, now, preferences: () => options,
      ledger: slot.ledger, history: previous?.engine.history,
      instructionsActive(turn) {
        if (turn && ['active', 'queued', 'sending', 'uncertain'].includes(guides.status(target))) guides.reconcile(target, [turn]);
        return guides.status(target) === 'active';
      },
      persist(record) {
        if (!active() || !session || options.mode !== 'smart') return;
        receipts.delete(id);
        if (record) receipts.set(id, { key: id, host, session, config, ...record });
        while (receipts.size > 128) {
          const oldest = [...receipts.values()].find(row => row.stage === 'done') ?? receipts.values().next().value;
          receipts.delete(oldest.key);
        }
        flush();
      },
    });
    slots.set(id, slot);
    slot.engine.restore(receipts.get(id));
    return slot;
  }
  function trim(visible) {
    // A pending receipt, review or handoff is not an idle cache entry.
    for (const slot of slots.values()) {
      if (slots.size <= 10) break;
      if (slot !== visible && !slot.checking && !slot.engine.retained) drop(slot);
    }
  }
  function restore() {
    if (closed) return;
    // Identity and the remote inventory can become available well after mount.
    for (const row of [...receipts.values()]) {
      if (slots.has(row.key) || !['watch', 'review', 'receipt'].includes(row.stage)) continue;
      const target = hostTarget(row.host, row.session);
      if (target?.key !== row.key) continue;
      try { acquire(target); } catch { forget(row.key); }
    }
  }
  return {
    acquire, trim, restore,
    get busy() { return [...slots.values()].some(slot => slot.engine.busy || slot.engine.receiving); },
    get listening() {
      return [...slots.values()].some(({ engine }) => engine.busy || engine.watching || engine.receiving);
    },
    sync() {
      for (const slot of [...slots.values()]) {
        const { key, defaults } = slot.target;
        if (JSON.stringify(settings.read(key, defaults)) !== JSON.stringify(slot.settings)) {
          drop(slot);
          forget(key);
          // Changing defaults revokes pending work, not prior usage or records.
          acquire(slot.target, slot);
        }
      }
    },
    wake() {
      restore();
      for (const slot of slots.values()) slot.engine.wake();
    },
    observe(raw) {
      if (typeof raw !== 'string') return;
      const mainEvent = /turn\.(?:ended|updated)|turns\.removed|item\.ended/.test(raw);
      if (mainEvent) {
        if (!this.listening) return;
      } else if (!this.busy || !/turn\.started|item\.(?:started|delta|removed)/.test(raw)) return;
      let frame;
      try { frame = JSON.parse(raw); } catch { return; }
      const session = frame?.payload?.session_id ?? frame?.session_id;
      if (!session || (!mainEvent && (frame.payload?.agent_id ?? frame.agent_id) === 'main')) return;
      for (const slot of slots.values()) {
        if (slot.target.session === session && slot.matches()) slot.engine.observe(frame, session);
      }
    },
    reset() {
      for (const slot of slots.values()) {
        forget(slot.target.key);
        drop(slot);
      }
    },
    dispose(reload = false) {
      if (closed) return;
      closed = true;
      if (!reload) { receipts.clear(); flush(); }
      for (const slot of slots.values()) drop(slot);
    },
  };
}
