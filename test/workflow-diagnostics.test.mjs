import assert from 'node:assert/strict';
import test from 'node:test';
import { contextNumbers, observedCompactions, quotaCurves, recordQuotaSamples, requestAnomalies, usageBuckets } from '../src/diagnostic-insights.mjs';
import { filterRequests } from '../src/request-page.mjs';
import { createHistorySearch, searchTurn } from '../src/local-search.mjs';
import { findNativeTurn, pastePlan, readyToRewind, pathSegments } from '../src/editor-flow.mjs';
import { liveOutboundRows, trayCounts } from '../src/attention.mjs';
import { remoteHost, remoteId } from '../src/remote-identity.mjs';
import { featurePreset, importSettings, normalizeFeatures, workflowOptions } from '../src/feature-config.mjs';
import { offlineCss } from '../src/appearance.mjs';

test('flags only short-interval, same-scope cache drops and explicit signals', () => {
  const row = { kind: 'step', account: 'local', space: 'first', session: 'abc', agent: 'main', model: 'x', device: null };
  const fast = { ...row, at: 1, usage: { input_other: 5, input_cache_creation: 0, input_cache_read: 95, output: 3 } };
  const cold = { ...row, at: 60_001, usage: { input_other: 0, input_cache_creation: 100, input_cache_read: 0, output: 4 } };
  const cross = { ...cold, space: 'other' };
  const later = { ...fast, at: 5_001, session: 'old' };
  const late = { ...cold, session: 'old', at: 1_000_000 };
  const incomplete = { ...row, at: 90_001, usage: { input_cache_read: 0 } };
  const compact = { ...row, kind: 'turn', turn: 'b', compactionCount: 2 };
  const model = { ...row, requestedModel: 'requested', returnedModel: 'returned' };
  const rows = [cold, fast, later, late, cross, incomplete, compact, model];
  const result = requestAnomalies(rows);
  assert.deepEqual(result.get(cold), ['cold', 'drop']);
  for (const isolated of [cross, late]) assert.deepEqual(result.get(isolated), ['cold']);
  assert.equal(result.has(incomplete), false);
  assert.deepEqual(result.get(model), ['model']);
  assert.deepEqual(filterRequests(rows, { anomaly: 'drop' }), [cold]);
  assert.equal(observedCompactions([compact, { ...compact, kind: 'step', compacted: true }, { ...compact, turn: 'c', reverted: true }]), 2);
  const aggregate = usageBuckets([fast, incomplete, compact], 0, item => item.model).get('x');
  assert.deepEqual(aggregate, { requests: 2, tokens: 103, complete: 1 });
});

test('context and quota charts use native fields without joining reset windows', () => {
  const value = contextNumbers({ tokens: { used: 10, max: 100 }, groups: [
    { role: 'tool', tokens: 3, count: 1, text: 'never keep this' },
    { role: 'user', count: 4 },
    { role: 'unknown', tokens: 8, count: 2 },
  ] });
  assert.deepEqual(value.groups, [{ role: 'tool', tokens: 3, count: 1 }]);
  assert.equal(contextNumbers({ tokens: { used: 100 } }), null);
  const length = 300 * 60_000, firstReset = 1_800_000_000_000;
  let rows = recordQuotaSamples([], { fetchedAt: firstReset - length / 2, entries: [
    { key: 'limit5h', remaining: 0.7, resetAt: firstReset },
    { key: 'limit7d', remaining: 0.5 },
  ] });
  rows = recordQuotaSamples(rows, { fetchedAt: firstReset - length / 2 + 1000, entries: [
    { key: 'limit5h', remaining: 0.6, resetAt: firstReset },
  ] });
  assert.equal(rows.length, 1);
  rows = recordQuotaSamples(rows, { fetchedAt: firstReset + length / 4, entries: [
    { key: 'limit5h', remaining: 0.9, resetAt: firstReset + length },
  ] });
  const [curve] = quotaCurves(rows);
  assert.equal(curve.points.length, 1);
  assert.equal(curve.points[0].elapsed, 0.25);
  assert.equal(curve.resetAt, firstReset + length);
});

test('rewind requires idle local state and resolves the exact native turn ID', async () => {
  const idle = { activity: 'idle', pending_interaction: 'none', environment_id: 'local' };
  assert.equal(readyToRewind(idle), true);
  for (const row of [{ ...idle, activity: 'turn' }, { ...idle, pending_interaction: 'approval' },
    { ...idle, archived: true }, { ...idle, environment_id: 'ssh' }]) assert.equal(readyToRewind(row), false);
  assert.equal(readyToRewind(idle, 0, 1), false);
  const requests = [];
  const signal = new AbortController().signal;
  const id = await findNativeTurn(async before => {
    requests.push(before);
    return before === undefined ? { has_more: true, turns: [{ ordinal: 5, turn_number: 6 }] } :
      { turns: [{ ordinal: 1, turn_number: 2, turn_id: 'stored-b' }] };
  }, 2, signal);
  assert.equal(id, 'stored-b');
  assert.deepEqual(requests, [undefined, 5]);
  assert.equal(await findNativeTurn(async () => ({ has_more: true, turns: [{ ordinal: 1 }] }), 9, signal), undefined);
});

test('text paste leaves existing file data with the native clipboard handler', () => {
  const data = (plain, html, files = []) => ({ files, getData: type => type === 'text/plain' ? plain : html });
  assert.deepEqual(pastePlan(data('plain', '<b>plain</b>'), 30), { text: 'plain', offerAttachment: false });
  assert.deepEqual(pastePlan(data('a'.repeat(32), ''), 30), { text: 'a'.repeat(32), offerAttachment: true });
  assert.equal(pastePlan(data('plain', '', [{}]), 1), null);
  assert.equal(pastePlan(data('plain', ''), 10), null);
  assert.equal(pathSegments('C:\\work\\some file'), 'C:/work/some file');
  assert.equal(pathSegments('/tmp/../escape'), null);
  assert.equal(pathSegments('ssh://host/remote'), null);
});

test('local search uses stable cursors, exact snippets and archived local histories', async () => {
  const turnsRead = [];
  const local = { id: 'local', title: 'Local' };
  const scanner = createHistorySearch({
    list: async ({ archived }) => ({ items: archived ? [{ id: 'archived' }] : [local, { id: 'other', environment_id: 'ssh' }] }),
    turns: async (id, before) => {
      turnsRead.push([id, before]);
      return id === 'local' && !before ? { has_more: true, turns: [{ ordinal: 4, turn_id: 'new', items: [
        { type: 'assistant_message', text: 'code [Token] used in example' },
      ] }] } : { turns: [{ ordinal: 1, turn_id: 'old', items: [{ type: 'tool_call', name: 'Bash', output: 'echo [token]' }] }] };
    },
  });
  const signal = new AbortController().signal;
  const first = await scanner('[token]', signal, 2);
  const rest = await scanner('[token]', signal);
  assert.equal(first.matches[0].hit, '[Token]');
  assert.equal(rest.matches[0].category, 'terminal');
  assert.deepEqual(turnsRead, [['local', undefined], ['local', 4], ['archived', undefined]]);
  assert.equal(rest.checked, 2);
  assert.equal(rest.more, false);
  assert.equal(searchTurn({ items: [{ type: 'tool_call', name: 'Read', output: 'hidden' }] }, 'hidden'), undefined);
});

test('attention counts merge active native and remote rows and exclude stale snapshots', () => {
  const hostId = remoteHost('owner', 'host');
  const groups = [{ hostId, status: 'ready', rows: [
    { id: remoteId(hostId, 'remote'), kind: 'approval', at: 100, title: 'private' },
    { id: remoteId(hostId, 'done'), kind: 'completed', at: 101 },
    { id: remoteId(hostId, 'stale'), kind: 'failed', at: 105, stale: true },
  ] }];
  const value = trayCounts([{ id: 'native', pendingInteraction: 'question' }, { id: remoteId(hostId, 'remote'), pendingInteraction: 'approval' }],
    { native: true }, {}, groups);
  assert.equal(value.approvals, 1);
  assert.equal(value.questions, 1);
  assert.equal(value.unread, 2);
  assert.deepEqual(liveOutboundRows(groups, 100), [
    { status: 'approval', device: hostId, session: remoteId(hostId, 'remote'), event: '100' },
    { status: 'completed', device: hostId, session: remoteId(hostId, 'done'), event: '101' },
  ]);
});

test('experimental switches require opt-in and optional preferences round-trip', () => {
  const full = featurePreset('full');
  for (const id of ['chat.rewind', 'chat.paste', 'appearance.user-css', 'appearance.user-scripts', 'attention.webhook', 'settings.webdav']) {
    assert.equal(full.features[id], 'off');
  }
  const legacy = normalizeFeatures({ version: 1, profile: 'custom', features: { 'chat.standalone': 'auto' } });
  assert.equal(legacy.features['settings.webdav'], 'off');
  const changed = importSettings({ ...legacy, format: 'kimi-code-xtools-settings', language: 'en',
    options: { compact: true, pasteLimit: 200, weight: 650, bubble: '#AACCFF', unknown: 'ignored' } }, full);
  assert.deepEqual(changed.settings.options, workflowOptions({ compact: true, pasteLimit: 500, weight: 650, bubble: '#aaccff' }));
});

test('custom styles retain safe layout and colors while discarding network-bearing rules', () => {
  class Sheet {
    replaceSync() {
      const declarations = Object.assign(['color', 'background-image', 'border-image-source', '--brand', 'margin'],
        { getPropertyValue: name => ({ color: 'red', margin: '4px' })[name] ?? 'url(https://example.invalid)',
          getPropertyPriority: () => '' });
      this.cssRules = [{ type: 3, cssText: '@import url(https://example.invalid)' },
        { type: 1, selectorText: '#app', style: declarations }];
    }
  }
  assert.equal(offlineCss({ CSSStyleSheet: Sheet }, 'fixture').trim(), '#app{color:red;margin:4px}');
});

test('a long chat does not starve short chats and repeated list cursors terminate', async () => {
  const read = [];
  const scan = createHistorySearch({
    list: async ({ archived }) => archived ? { items: [] } : { items: [{ id: 'long' }, { id: 'short' }], next: { token: 'same' } },
    turns: async (id, before) => {
      read.push(id);
      return { has_more: id === 'long' && !before, turns: [{ ordinal: before ? 1 : 2, turn_id: id, items: [] }] };
    },
  });
  const result = await scan('test', new AbortController().signal);
  assert.deepEqual(read, ['long', 'short', 'long']);
  assert.equal(result.more, false);
  assert.equal(result.skipped, 1);
});
