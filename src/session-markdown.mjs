function inline(value) {
  return String(value).replace(/\s+/g, ' ').trim().replace(/[\\`*_{}\[\]()#+\-.!|<>]/g, '\\$&');
}

export function markdownFilename(title) {
  const safe = String(title ?? '').replace(/[<>:"/\\|?*\u0000-\u001f]/g, ' ').trim().slice(0, 80).replace(/[. ]+$/, '');
  return `XTools - ${safe || 'conversation'}.md`;
}

export async function exportSessionMarkdown({
  title, language, request, signal, includeAttachments = true, requireMessages = false, maxBytes = Infinity,
}) {
  const zh = language === 'zh';
  const heading = `# ${inline(title || (zh ? '会话' : 'Conversation'))}`;
  const turns = new Map();
  let bytes = encoder.encode(heading).length + 1;
  let messages = 0;
  let cursor;
  for (;;) {
    signal?.throwIfAborted();
    const page = await request(cursor, signal);
    if (!Array.isArray(page?.turns)) throw new Error('session-export-unavailable');
    let oldest = Infinity;
    for (const turn of page.turns) if (Number.isSafeInteger(turn.ordinal)) {
      oldest = Math.min(oldest, turn.ordinal);
      if (turns.has(turn.ordinal)) continue;
      const parts = [];
      for (const item of turn.items ?? []) {
        const user = item.type === 'user_message';
        if (!user && item.type !== 'assistant_message') continue;
        const text = typeof item.text === 'string' ? item.text.trim() : '';
        const names = includeAttachments && user && Array.isArray(item.attachments)
          ? item.attachments.map((file) => file.name).filter(Boolean) : [];
        if (!text && !names.length) continue;
        messages++;
        parts.push(`## ${user ? (zh ? '用户' : 'User') : 'Kimi'}`);
        if (text) parts.push(text);
        if (names.length) parts.push(`${zh ? '附件' : 'Attachments'}\n${names.map((name) => `- ${inline(name)}`).join('\n')}`);
      }
      if (Number.isFinite(maxBytes)) {
        for (const part of parts) bytes += encoder.encode(part).length + 2;
        if (bytes > maxBytes) throw new Error('session-export-too-large');
      }
      turns.set(turn.ordinal, parts);
    }
    if (!page.has_more) break;
    if (!Number.isFinite(oldest) || (cursor !== undefined && oldest >= cursor)) throw new Error('session-export-cursor');
    cursor = oldest;
  }

  if (requireMessages && !messages) throw new Error('session-export-empty');
  const parts = [heading, ...[...turns].sort(([a], [b]) => a - b).flatMap(([, items]) => items)];
  return { name: markdownFilename(title), text: parts.join('\n\n') + '\n' };
}

const encoder = new TextEncoder();
const crcTable = Uint32Array.from({ length: 256 }, (_, byte) => {
  let value = byte;
  for (let bit = 0; bit < 8; bit++) value = (value >>> 1) ^ (value & 1 ? 0xedb88320 : 0);
  return value;
});

function zipHeader(size, signature) {
  const bytes = new Uint8Array(size);
  const view = new DataView(bytes.buffer);
  view.setUint32(0, signature, true);
  return { bytes, view };
}

function zipDocuments(documents) {
  const local = [];
  const central = [];
  let offset = 0;
  let directorySize = 0;
  for (const document of documents) {
    const name = encoder.encode(document.name);
    const content = encoder.encode(document.text);
    let crc = 0xffffffff;
    for (const byte of content) crc = (crc >>> 8) ^ crcTable[(crc ^ byte) & 0xff];
    crc = (crc ^ 0xffffffff) >>> 0;
    const file = zipHeader(30, 0x04034b50);
    const entry = zipHeader(46, 0x02014b50);
    file.view.setUint16(4, 20, true);
    entry.view.setUint16(4, 20, true);
    entry.view.setUint16(6, 20, true);
    for (const { view, start } of [{ view: file.view, start: 6 }, { view: entry.view, start: 8 }]) {
      view.setUint16(start, 0x800, true);
      view.setUint16(start + 6, 33, true);
      view.setUint32(start + 8, crc, true);
      view.setUint32(start + 12, content.length, true);
      view.setUint32(start + 16, content.length, true);
      view.setUint16(start + 20, name.length, true);
    }
    entry.view.setUint32(42, offset, true);
    local.push(file.bytes, name, content);
    central.push(entry.bytes, name);
    offset += file.bytes.length + name.length + content.length;
    directorySize += entry.bytes.length + name.length;
    if (offset + directorySize > 0xffffffff || documents.length > 0xffff) throw new Error('session-export-too-large');
  }
  const end = zipHeader(22, 0x06054b50);
  end.view.setUint16(8, documents.length, true);
  end.view.setUint16(10, documents.length, true);
  end.view.setUint32(12, directorySize, true);
  end.view.setUint32(16, offset, true);
  return [...local, ...central, end.bytes];
}

export async function exportConversationBatch(sessions, { language, request, signal }) {
  const files = [];
  const names = new Set(['xtools - export-results.md']);
  const results = [];
  const zh = language === 'zh';
  for (const session of sessions) {
    signal?.throwIfAborted();
    try {
      const document = await exportSessionMarkdown({ title: session.title, language, signal,
        request: (cursor) => request(session.id, cursor, signal) });
      const base = document.name.slice(0, -3);
      for (let index = 2; names.has(document.name.toLowerCase()); index++) document.name = `${base} (${index}).md`;
      names.add(document.name.toLowerCase());
      files.push(document);
      results.push({ session, file: document.name });
    } catch {
      signal?.throwIfAborted();
      results.push({ session });
    }
  }
  const summary = results.map(({ session, file }) => `- ${inline(session.host ?? (zh ? '本机' : 'This computer'))} · ${inline(session.title || session.id)} · ${file ? inline(file) : zh ? '导出失败' : 'Export failed'}`);
  files.push({ name: 'XTools - export-results.md', text: `# ${zh ? '导出结果' : 'Export results'}\n\n${summary.join('\n')}\n` });
  return { parts: zipDocuments(files), results };
}
