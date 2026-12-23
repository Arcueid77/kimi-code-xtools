// Keep bounded, account/space/host-scoped receipt IDs. Never persist a prompt,
// an assistant response, a summary or an attachment. A guide is not a review.
const eventId = (turn, item) => JSON.stringify([turn, item]);
function compaction(item, started = false) {
  return item?.type === 'system' && item.kind === 'compaction' && !item.error &&
    typeof item.item_id === 'string' && item.item_id &&
    (!item.outcome || item.outcome === 'completed') &&
    (!item.status || ['completed', 'ended'].includes(item.status)) &&
    (!started || item.summary || Number.isFinite(item.tokens_after));
}

export function createAdvisorInstructions({ storage, legacyStorage, key, copy, language, changed, resolve }) {
  const rows = new Map();
  const skipped = new Set();
  const sending = new WeakMap();
  const phrases = Object.values(copy).map(t => t.ask);
  const contains = text => typeof text === 'string' && phrases.some(phrase => text.includes(phrase));
  const id = ({ defaults, session }) => JSON.stringify([defaults, session]);
  let snapshot;
  function load(source) {
    try {
      const value = source?.getItem(key);
      if (source === storage && snapshot === value) return;
      const entries = JSON.parse(value || '[]').slice(-128);
      if (source === storage) snapshot = value;
      for (const [name, row] of entries) {
        if (typeof name !== 'string' || !Array.isArray(row?.events)) continue;
        const current = rows.get(name);
        // Preserve in-flight callbacks when another window saves a different chat.
        if (!sending.has(current) && JSON.stringify(current) !== JSON.stringify(row)) rows.set(name, row);
      }
    } catch { /* Storage is optional. */ }
  }
  function persist() {
    while (rows.size > 128) rows.delete(rows.keys().next().value);
    try {
      const value = rows.size ? JSON.stringify([...rows]) : null;
      if (value) storage?.setItem(key, value);
      else storage?.removeItem(key);
      snapshot = value;
      legacyStorage?.removeItem(key);
    } catch { /* Continue in memory. */ }
  }
  load(legacyStorage);
  const migrate = rows.size > 0;
  load(storage);
  if (migrate) persist();

  function save(target, row) {
    const name = id(target);
    rows.delete(name);
    if (row) rows.set(name, row);
    persist();
    changed();
  }
  function pending(target) {
    return target.session ? rows.get(id(target))?.pending : !skipped.has(target.defaults) && 'first';
  }
  function status(target) {
    if (pending(target)) return 'pending';
    const row = rows.get(id(target));
    if (row?.skipped || (!target.session && skipped.has(target.defaults))) return 'skipped';
    if (row?.confirmed) return row.queued ? 'queued' : 'active';
    if (row?.prompt) return sending.has(row) ? 'sending' : 'uncertain';
    return 'missing';
  }
  function cancel(target) {
    if (target.session) save(target, { skipped: true, events: rows.get(id(target))?.events ?? [] });
    else { skipped.add(target.defaults); changed(); }
  }
  function arm(target, reason = 'first', resume = false) {
    if (!target.session) {
      if (resume) skipped.delete(target.defaults);
      return;
    }
    const row = rows.get(id(target));
    if (reason === 'first' && skipped.delete(target.defaults)) { cancel(target); return; }
    if (row) {
      const state = status(target);
      if (!(resume && ['skipped', 'missing'].includes(state)) && !(reason === 'retry' && state === 'uncertain')) return;
    }
    save(target, { pending: reason === 'retry' ? 'next' : reason, events: row?.events ?? [] });
  }

  function prepare(target, prompt, body, automatic = true) {
    if (!target.session || typeof prompt !== 'string' || !prompt || !Array.isArray(body.content)) return;
    const name = id(target);
    const row = rows.get(name);
    const text = body.content.filter(p => p?.type === 'text' && typeof p.text === 'string');
    const manual = text.some(p => contains(p.text));
    const retry = row?.prompt === prompt;
    if (!manual && (!automatic || (!row?.pending && !retry))) return;
    // An example of the marker or a goal control request must not consume a pending guide.
    if (body.goal_control || body.goal_objective || (!manual && (!text.some(p => p.text.trim()) ||
        text.some(p => p.text.includes('[[XT_ADVISOR]]')) || (retry && !copy[row.locale])))) return;
    const locale = manual ? undefined : retry ? row.locale : language();
    const updated = locale && { ...body, content: [...body.content, { type: 'text', text: '\n\n' + copy[locale].ask }] };
    // Duplicate PUTs must use the same body without starting another review or
    // consuming a later restore. Only a matching receipt may commit this claim.
    if (retry && row.confirmed) return { body: updated, replay: true };
    const claim = retry && !row.pending ? row : { prompt, locale, events: row?.events ?? [] };
    sending.set(claim, (sending.get(claim) ?? 0) + 1);
    if (claim !== row) save(target, claim);
    else changed();
    function current() { return rows.get(name) === claim && !claim.confirmed; }
    return { body: updated, prompt, accepted(delivery) {
      if (!current()) return;
      sending.delete(claim);
      claim.confirmed = true;
      if (delivery === 'queued' && !claim.turn) claim.queued = true;
      if (claim.compacted) claim.pending = 'restore';
      save(target, claim);
    }, failed(rejected) {
      if (!current()) return;
      const remaining = sending.get(claim) - 1;
      if (remaining) { sending.set(claim, remaining); return; }
      sending.delete(claim);
      if (claim.turn) {
        claim.confirmed = true;
        if (claim.compacted) claim.pending = 'restore';
        save(target, claim);
      } else if (rejected) {
        // Retain the locale for an idempotent retry, even after a UI language change.
        save(target, { ...claim, pending: 'retry' });
      } else changed();
    } };
  }

  // Reconcile the latest *main* page in chronological order. The desktop may
  // expose only display_text, so also match our receipt against prompt_ids.
  function reconcile(target, turns) {
    if (!target.session || !Array.isArray(turns)) return;
    const previous = rows.get(id(target));
    if (previous?.skipped) return;
    let row = previous;
    let found = false;
    const events = new Set(previous?.events ?? []);
    for (const turn of turns) {
      if (typeof turn?.turn_id !== 'string' || !turn.turn_id || !Array.isArray(turn.items)) continue;
      for (const item of turn.items) {
        if (item?.type === 'user_message') {
          const ids = Array.isArray(item.prompt_ids) ? item.prompt_ids.filter(p => typeof p === 'string' && p) : [];
          const match = previous?.prompt ? ids.includes(previous.prompt) :
            previous?.turn === turn.turn_id && contains(item.text);
          if (!match && (!contains(item.text) || (previous?.prompt && !found))) continue;
          // A historical replay of the original turn cannot undo a newer compaction.
          if (match && previous.pending === 'restore') { found = true; continue; }
          found = true;
          row = { prompt: match ? previous.prompt : ids.at(-1), locale: match ? previous.locale : undefined,
            turn: turn.turn_id, confirmed: true };
        } else if (compaction(item)) {
          const token = eventId(turn.turn_id, item.item_id);
          if (!events.has(token) || found) {
            if (row?.confirmed) row = { ...row, pending: 'restore' };
            events.add(token);
          }
        }
      }
    }
    if (!row) return;
    const next = { ...row, events: [...events].slice(-16) };
    if (sending.has(previous) && !found) return;
    if (JSON.stringify(next) !== JSON.stringify(previous)) save(target, next);
  }

  function observe(raw) {
    if (typeof raw !== 'string' || (!raw.includes('"compaction"') && !raw.includes('"user_message"') &&
        !raw.includes('"turns.removed"')) ||
        !/"type"\s*:\s*"(?:turns|turns\.removed|item\.(?:started|ended)|turn\.(?:started|ended))"/.test(raw)) return;
    let frame;
    try { frame = JSON.parse(raw); } catch { return; }
    const event = frame?.payload?.type ? frame.payload : frame;
    const session = event?.session_id ?? frame?.session_id;
    if (typeof session !== 'string' || !session || (event.agent_id ?? frame.agent_id) !== 'main' ||
        (frame.session_id && frame.session_id !== session) || (frame.agent_id && frame.agent_id !== 'main')) return;
    // A background turn may compact after the user has selected a different chat.
    const target = resolve(session);
    if (target?.session !== session) return;
    if (event.type === 'turns') return reconcile(target, event.turns);
    const row = rows.get(id(target));
    if (!row || row.skipped) return;
    if (event.type === 'turns.removed') {
      if (row.turn && Array.isArray(event.turn_ids) && event.turn_ids.includes(row.turn)) {
        save(target, { pending: 'next', events: row.events });
      }
      return;
    }
    const turn = ['turn.started', 'turn.ended'].includes(event.type) ? event.turn : undefined;
    const turnId = turn?.turn_id ?? event.turn_id;
    const items = turn?.items ?? (['item.started', 'item.ended'].includes(event.type) ? [event.item] : []);
    if (typeof turnId !== 'string' || !turnId || !Array.isArray(items)) return;
    let dirty = false;
    for (const item of items) {
      if (item?.type === 'user_message' && row.prompt && Array.isArray(item.prompt_ids) &&
          item.prompt_ids.includes(row.prompt) && row.turn !== turnId) {
        row.turn = turnId;
        delete row.queued;
        if (!row.confirmed && !sending.has(row)) {
          row.confirmed = true;
          delete row.pending;
          if (row.compacted) row.pending = 'restore';
        }
        dirty = true;
      }
      if (!compaction(item, event.type === 'item.started')) continue;
      const token = eventId(turnId, item.item_id);
      if (row.events.includes(token)) continue;
      row.events = [...row.events.slice(-15), token];
      if (row.confirmed) row.pending = 'restore';
      else if (row.prompt) row.compacted = true;
      dirty = true;
    }
    if (dirty) save(target, row);
  }

  async function check(target, read) {
    const row = rows.get(id(target));
    if (!target.session || row?.skipped || row?.pending === 'first' || sending.has(row)) return;
    try {
      const turns = await read();
      if (rows.get(id(target)) === row) reconcile(target, turns);
    } catch { /* Missing history must not erase a valid receipt or prevent sending. */ }
  }

  return { pending, status, cancel, arm, prepare, observe, reconcile, check,
    manual(target) { save(target, { manual: true, events: rows.get(id(target))?.events ?? [] }); },
    sync() { load(storage); changed(); },
    disconnect() { skipped.clear(); },
    reset() { skipped.clear(); rows.clear(); persist(); changed(); },
  };
}
