// Keep only routing/receipt IDs in this window. Never cache the user's prompt,
// the model's response, a summary, or the contents of an attachment.
export function createAdvisorInstructions({ storage, key, copy, language, changed, resolve }) {
  const rows = new Map();
  const skipped = new Set();
  const phrases = Object.values(copy).map(t => t.ask);
  const id = (defaults, session) => JSON.stringify([defaults, session]);
  try {
    for (const [name, row] of JSON.parse(storage?.getItem(key) || '[]').slice(-64)) {
      if (typeof name === 'string' && Array.isArray(row?.events)) rows.set(name, row);
    }
  } catch { /* Session storage is optional. */ }
  function save() {
    if (rows.size > 64) rows.delete(rows.keys().next().value);
    try {
      if (rows.size) storage?.setItem(key, JSON.stringify([...rows]));
      else storage?.removeItem(key);
    } catch { /* Continue in memory. */ }
    changed();
  }
  function pending({ defaults, session }) {
    return session ? rows.get(id(defaults, session))?.pending : !skipped.has(defaults) && 'first';
  }
  function cancel({ defaults, session }) {
    if (session) rows.delete(id(defaults, session));
    else skipped.add(defaults);
    save();
  }
  function arm({ defaults, session }, reason = 'first') {
    if (!session || (reason === 'first' && skipped.delete(defaults))) return;
    const name = id(defaults, session);
    if (reason === 'first' && rows.has(name)) return;
    rows.set(name, { pending: reason, events: [] });
    save();
  }

  function prepare({ defaults, session }, prompt, body) {
    if (!session || typeof prompt !== 'string' || !Array.isArray(body.content)) return;
    const name = id(defaults, session);
    const row = rows.get(name);
    const text = body.content.filter(p => p?.type === 'text' && typeof p.text === 'string');
    const manual = text.some(p => phrases.some(phrase => p.text.includes(phrase)));
    const retry = row?.prompt === prompt;
    if (!manual && !row?.pending && !retry) return;
    // Never append to an example of the marker or to a goal control request.
    if (!manual && (!text.some(p => p.text.trim()) || text.some(p => p.text.includes('[[XT_ADVISOR]]')) ||
        body.goal_control || body.goal_objective || (retry && !row.locale))) {
      if (row?.pending && !retry) cancel({ defaults, session });
      return;
    }
    const locale = manual ? undefined : retry ? row.locale : language();
    const updated = locale && { ...body, content: [...body.content, { type: 'text', text: '\n\n' + copy[locale].ask }] };
    // Claim synchronously. A duplicate PUT must use the same body even after a
    // language switch. A different prompt must never replay an uncertain write.
    const claim = retry ? row : { prompt, locale, events: row?.events ?? [] };
    if (!retry) {
      rows.set(name, claim);
      save();
    }
    return { body: updated, prompt, accepted() {
      if (rows.get(name) !== claim || claim.confirmed) return;
      claim.confirmed = true;
      if (claim.compacted) claim.pending = 'restore';
      save();
    } };
  }

  function observe(raw) {
    if (!rows.size || typeof raw !== 'string' || !raw.includes('"compaction"') ||
        !/"type"\s*:\s*"(?:item\.(?:started|ended)|turn\.ended)"/.test(raw)) return;
    let frame;
    try { frame = JSON.parse(raw); } catch { return; }
    const event = frame?.payload?.type ? frame.payload : frame;
    const session = event?.session_id ?? frame?.session_id;
    if (typeof session !== 'string' || !session || (event.agent_id ?? frame.agent_id) !== 'main' ||
        (frame.session_id && frame.session_id !== session) || (frame.agent_id && frame.agent_id !== 'main')) return;
    // A background turn may compact after the user has selected a different chat.
    const target = resolve(session);
    if (target?.session !== session) return;
    const row = rows.get(id(target.defaults, session));
    if (!row?.prompt) return;
    // Never infer compaction from token counts, "turns" history or a command.
    // Accept item.started only if the system item already carries a result.
    const turn = event.type === 'turn.ended' ? event.turn : undefined;
    const turnId = turn?.turn_id ?? event.turn_id;
    const items = turn?.items ?? (['item.started', 'item.ended'].includes(event.type) ? [event.item] : []);
    if (typeof turnId !== 'string' || !turnId || !Array.isArray(items)) return;
    let dirty = false;
    for (const item of items) {
      if (item?.type !== 'system' || item.kind !== 'compaction' || item.error || typeof item.item_id !== 'string' || !item.item_id ||
          (item.outcome && item.outcome !== 'completed') ||
          (item.status && !['completed', 'ended'].includes(item.status)) ||
          (event.type === 'item.started' && !item.summary && !Number.isFinite(item.tokens_after))) continue;
      const token = JSON.stringify([turnId, item.item_id]);
      if (row.events.includes(token)) continue;
      row.events = [...row.events.slice(-15), token];
      // WebSocket delivery can race the HTTP receipt. A failed or mismatched
      // receipt must never make the guide eligible for an unrelated prompt.
      if (row.confirmed) row.pending = 'restore';
      else row.compacted = true;
      dirty = true;
    }
    if (dirty) save();
  }

  return { pending, cancel, arm, prepare, observe, reset() { skipped.clear(); rows.clear(); save(); } };
}
