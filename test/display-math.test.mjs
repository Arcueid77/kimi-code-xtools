import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { centerDisplayMath } from '../src/appearance.mjs';
import { featureDefinitions, featurePreset, setFeatureMode } from '../src/feature-config.mjs';
import { createFeatureManager } from '../src/feature-manager.mjs';

test('display math is opt-in and unmounts on disable and safe mode', async () => {
  const id = 'appearance.math-center';
  const key = 'data-xtools-math-center';
  const attrs = new Set();
  const app = { setAttribute: name => attrs.add(name), removeAttribute: name => attrs.delete(name) };
  const feature = { ...featureDefinitions.find(f => f.id === id),
    probe: () => ({ state: 'supported' }), start: () => centerDisplayMath(app) };
  const off = featurePreset('full');
  assert.equal(off.features[id], 'off');
  const on = setFeatureMode(off, id, 'on');
  const manager = createFeatureManager([feature], off);
  await manager.update(off);
  assert.equal(attrs.size, 0);
  await manager.update(on);
  assert.ok(attrs.has(key));
  await manager.update(off);
  assert.equal(attrs.size, 0);
  await manager.update(on);
  await manager.close();
  assert.equal(attrs.size, 0);
  await createFeatureManager([feature], on, { safe: true }).update(on);
  assert.equal(attrs.size, 0);
  const css = await readFile(new URL('../src/styles.css', import.meta.url), 'utf8');
  const rules = css.split('}').filter(rule => rule.includes(key));
  assert.equal(rules.length, 1);
  assert.ok(rules[0].trim().startsWith('[data-xtools-math-center] .md [data-markstream-math="block"] .katex-display > .katex {'));
  assert.match(rules[0], /text-align: center/);
  assert.doesNotMatch(rules[0], /overflow|inline-math|pre\b/);
});
