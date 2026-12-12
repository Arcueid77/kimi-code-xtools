import assert from 'node:assert/strict';
import test from 'node:test';
import { exportSettings, featurePreset, importSettings, normalizeSnippets, snippetLimits, validateSnippetText } from '../src/feature-config.mjs';
import { createSnippetLibrary, previewSnippetImport } from '../src/prompt-snippets.mjs';
import { portableWorkflow } from '../scripts/workflow-services.mjs';

const id = '07c5b1d6-fdf5-4bd0-962f-0db9616fc5ea';
const sample = { id, title: 'Review', content: 'Check the active change.\nUse TOKEN=$' + '{FIXTURE_TOKEN}', updatedAt: 2000 };

test('keeps short snippets with explicit settings transfer and preserves legacy documents', () => {
  const settings = featurePreset();
  const old = exportSettings(settings, 'zh');
  assert.equal(Object.hasOwn(importSettings(old, settings), 'snippets'), false);
  assert.equal(Object.hasOwn(portableWorkflow(old), 'snippets'), false);
  const current = exportSettings(settings, 'zh', [{ ...sample, id: id.toUpperCase(), credential: 'ignored' }]);
  const file = JSON.parse(JSON.stringify(current));
  assert.deepEqual(importSettings(file, settings).snippets, [sample]);
  assert.deepEqual(portableWorkflow(file).snippets, [sample]);
  assert.deepEqual(importSettings({ ...file, snippets: [] }, settings).snippets, []);
  assert.deepEqual(portableWorkflow({ ...file, snippets: [] }).snippets, []);
});

test('both transfer paths preserve snippets unless replacement was explicitly selected for this preview', () => {
  const data = new Map();
  const library = createSnippetLibrary({ getItem: k => data.get(k), setItem: (k, v) => data.set(k, v) });
  library.replace([sample]);
  const plan = previewSnippetImport(library, []);
  assert.equal(plan.current, 1);
  assert.equal(plan.incoming, 0);
  plan.apply();
  assert.deepEqual(library.list(), [sample]);
  plan.apply(true);
  assert.deepEqual(library.list(), []);
  const incoming = previewSnippetImport(library, [sample]);
  const edited = { ...sample, title: 'Changed in another window' };
  library.replace([edited]);
  assert.throws(() => incoming.apply(true), /snippets-changed/);
  assert.deepEqual(library.list(), [edited]);
  previewSnippetImport(library, undefined).apply(true);
  assert.deepEqual(library.list(), [edited]);
  previewSnippetImport(library, [sample]).apply(true);
  assert.deepEqual(library.list(), [sample]);
});

test('rejects duplicates, malformed shapes, detected credentials and oversized libraries', () => {
  const settings = featurePreset();
  assert.equal(normalizeSnippets([sample, { ...sample, id: id.toUpperCase() }]), null);
  assert.equal(normalizeSnippets([{ ...sample, content: 'a'.repeat(snippetLimits.content + 1) }]), null);
  assert.equal(validateSnippetText({ title: 'Example', content: 'Authorization: Bearer fixture-secret-1234' }), 'secret');
  const many = Array.from({ length: snippetLimits.count }, (_, index) => ({ ...sample,
    id: 'f'.repeat(8) + '-f000-abcd-1234-' + index.toString(16).padStart(12, '0'), content: '评'.repeat(snippetLimits.content) }));
  assert.equal(normalizeSnippets(many), null);
  const value = { ...exportSettings(settings, 'en'), snippets: [{ ...sample, title: 'PASSWORD=actual-secret' }] };
  assert.equal(importSettings(value, settings), null);
  assert.throws(() => portableWorkflow(value), { message: 'invalid-sync-document' });
});

test('persisted snippets can be edited and removed without resetting other local items', () => {
  const local = new Map();
  const storage = { getItem: (key) => local.get(key) ?? null, setItem: (key, value) => local.set(key, value) };
  const library = createSnippetLibrary(storage);
  assert.deepEqual(library.list(), []);
  library.replace([sample]);
  const otherWindow = createSnippetLibrary(storage);
  assert.deepEqual(otherWindow.list(), [sample]);
  library.replace([{ ...sample, title: 'Troubleshoot', updatedAt: 3000 }]);
  assert.equal(otherWindow.list()[0].title, 'Troubleshoot');
  assert.throws(() => otherWindow.replace([{ ...sample, id: 'invalid' }]), { message: 'invalid-prompt-snippets' });
  assert.equal(library.list()[0].title, 'Troubleshoot');
  otherWindow.replace([]);
  assert.deepEqual(library.list(), []);
});
