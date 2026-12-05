function inline(value) {
  return String(value).replace(/\s+/g, ' ').trim().replace(/[\\`*_{}\[\]()#+\-.!|<>]/g, '\\$&');
}

export function markdownFilename(title) {
  const safe = String(title ?? '').replace(/[<>:"/\\|?*\u0000-\u001f]/g, ' ').trim().slice(0, 80).replace(/[. ]+$/, '');
  return `XTools - ${safe || 'conversation'}.md`;
}

export async function exportSessionMarkdown({ title, language, request, signal }) {
  const turns = new Map();
  let cursor;
  for (;;) {
    signal?.throwIfAborted();
    const page = await request(cursor, signal);
    if (!Array.isArray(page?.turns)) throw new Error('session-export-unavailable');
    let oldest = Infinity;
    for (const turn of page.turns) if (Number.isSafeInteger(turn.ordinal)) {
      turns.set(turn.ordinal, turn);
      oldest = Math.min(oldest, turn.ordinal);
    }
    if (!page.has_more) break;
    if (!Number.isFinite(oldest) || (cursor !== undefined && oldest >= cursor)) throw new Error('session-export-cursor');
    cursor = oldest;
  }

  const zh = language === 'zh';
  const parts = [`# ${inline(title || (zh ? '会话' : 'Conversation'))}`];
  for (const [, turn] of [...turns].sort(([a], [b]) => a - b)) {
    for (const item of turn.items ?? []) {
      const user = item.type === 'user_message';
      if (!user && item.type !== 'assistant_message') continue;
      const text = typeof item.text === 'string' ? item.text.trim() : '';
      const names = user && Array.isArray(item.attachments) ? item.attachments.map((file) => file.name).filter(Boolean) : [];
      if (!text && !names.length) continue;
      parts.push(`## ${user ? (zh ? '用户' : 'User') : 'Kimi'}`);
      if (text) parts.push(text);
      if (names.length) parts.push(`${zh ? '附件' : 'Attachments'}\n${names.map((name) => `- ${inline(name)}`).join('\n')}`);
    }
  }
  return { name: markdownFilename(title), text: parts.join('\n\n') + '\n' };
}
