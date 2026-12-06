import assert from 'node:assert/strict';
import test from 'node:test';
import { exportConversationBatch, exportSessionMarkdown, markdownFilename } from '../src/session-markdown.mjs';

test('exports all pages in timeline order and limits the transcript to visible conversation content', async () => {
  const say = (type, text) => ({ type, text });
  const middle = { ordinal: 3, items: [say('assistant_message', 'Previous answer')] };
  const cursors = [];
  const result = await exportSessionMarkdown({ title: 'Review / #7', language: 'en', async request(cursor) {
    cursors.push(cursor);
    if (cursor === undefined) return { has_more: true, turns: [middle, { ordinal: 9, items: [say('assistant_message', 'Latest answer')] }] };
    return { has_more: false, turns: [{ ordinal: 1, items: [
      { ...say('user_message', 'First prompt'), attachments: [{ name: 'test [sample].txt', id: 'private-file-handle' }] },
      say('reasoning', 'secret trace'), say('tool_call', 'arg details'),
    ] }, middle] };
  } });
  assert.deepEqual(cursors, [undefined, 3]);
  assert.equal(result.name, 'XTools - Review   #7.md');
  assert.equal(result.text, '# Review / \\#7\n\n## User\n\nFirst prompt\n\nAttachments\n- test \\[sample\\]\\.txt\n\n' +
    '## Kimi\n\nPrevious answer\n\n## Kimi\n\nLatest answer\n');
  assert.equal(markdownFilename('..?'), 'XTools - conversation.md');
});

test('packs duplicate titles and writes a partial-failure report to the same ZIP', async () => {
  const conversations = [{ id: 'first', title: '同名' }, { id: 'second', title: '同名', host: 'Lab' }, { id: 'error', title: 'Offline' }];
  const result = await exportConversationBatch(conversations, { language: 'en', async request(id) {
    if (id === 'error') throw new Error('disconnected');
    return { turns: [{ ordinal: 1, items: [{ type: 'assistant_message', text: id }] }] };
  } });
  const output = Buffer.concat(result.parts);
  assert.equal(output.readUInt32LE(output.length - 22), 0x06054b50);
  assert.equal(output.readUInt16LE(output.length - 12), 3);
  assert.deepEqual(result.results.map((item) => item.file), ['XTools - 同名.md', 'XTools - 同名 (2).md', undefined]);
  assert.match(output.toString('utf8'), /Export failed/);
});

test('stops when pagination makes no progress and propagates cancellation', async () => {
  await assert.rejects(exportSessionMarkdown({ request: async () => ({ has_more: true, turns: [{ ordinal: 1 }] }) }), /session-export-cursor/);
  const signal = AbortSignal.abort();
  await assert.rejects(exportSessionMarkdown({ signal, request() { assert.fail('aborted request ran'); } }), { name: 'AbortError' });
});
