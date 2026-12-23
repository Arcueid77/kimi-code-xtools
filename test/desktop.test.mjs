import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { runDesktop } from '../scripts/desktop.mjs';
import { featurePreset } from '../src/feature-config.mjs';

const original = ['<!doctype html>', '<title>Kimi Code</title>',
  '<script src="/boot.js"></script>', '<script type="module" src="/assets/main-example.js"></script>'].join('\r\n');

test('install twice and uninstall preserve the original renderer and adjacent edits', (context) => {
  const parent = realpathSync(tmpdir());
  const renderer = mkdtempSync(join(parent, 'xtools-test-'));
  assert.equal(realpathSync(renderer), renderer);
  context.after(() => rmSync(renderer, { recursive: true }));
  const file = join(renderer, 'index.html');
  writeFileSync(file, original);

  const setup = runDesktop('install', renderer);
  const installed = readFileSync(file, 'utf8');
  assert.equal(runDesktop('status', renderer).installed, true);
  assert.equal(runDesktop('install', renderer).revision, setup.revision);
  assert.equal(readFileSync(file, 'utf8'), installed);
  assert.ok(installed.indexOf('/xtools.mjs') < installed.indexOf('/assets/main-example.js'));
  // A working source-tree or portable build does not guarantee that the
  // Windows installation and its offline repair cache include every import.
  const dir = join(renderer, 'kimi-code-xtools', setup.revision);
  const assets = new Set(JSON.parse(readFileSync(join(dir, 'assets.json'), 'utf8')).map(file => file.name));
  for (const name of assets) {
    if (!name.endsWith('.mjs')) continue;
    const source = readFileSync(join(dir, name), 'utf8');
    for (const [, dependency] of source.matchAll(/(?:\bfrom\s+|\bimport\s*\(?)['"]\.\/([\w.-]+\.mjs)['"]/g)) {
      assert.ok(assets.has(dependency), name + ' needs missing asset ' + dependency);
    }
  }

  const addition = '\r\n<!-- host reload setting -->';
  writeFileSync(file, installed + addition);
  runDesktop('uninstall', renderer);
  assert.equal(readFileSync(file, 'utf8'), original + addition);
});

test('redirects native terminal initialization and restores the original module entry on uninstall', (context) => {
  const parent = realpathSync(tmpdir());
  const renderer = mkdtempSync(join(parent, 'xtools-terminal-test-'));
  assert.equal(realpathSync(renderer), renderer);
  context.after(() => rmSync(renderer, { recursive: true, force: true }));
  const file = join(renderer, 'index.html');
  const assets = join(renderer, 'assets');
  const main = join(assets, 'main-example.js');
  const source = [
    'function target(){return state().visibleWorkspace?.hostId}',
    'function terminal(){return store??=factory(typeof window>"u"?void 0:window.kimiDesktop,target)}',
    'const toggles={__name:"ViewToggles"};',
  ].join('');
  mkdirSync(assets);
  writeFileSync(file, original);
  writeFileSync(main, source);

  const configured = { settings: featurePreset('full') };
  assert.equal(runDesktop('install', renderer, configured).terminal, true);
  assert.equal(runDesktop('status', renderer).terminal, true);
  const installed = readFileSync(file, 'utf8');
  const map = JSON.parse(installed.match(/<script type="importmap">(.*?)<\/script>/)[1]);
  const injected = map.imports['/assets/main-example.js'];
  assert.match(readFileSync(join(renderer, injected.slice(1)), 'utf8'), /kimi-code-xtools\.native-terminal/);
  assert.ok(installed.includes(`src="${injected}"`));
  assert.equal(readFileSync(main, 'utf8'), source);
  runDesktop('install', renderer, configured);
  assert.equal(readFileSync(file, 'utf8'), installed);
  runDesktop('install', renderer, { settings: featurePreset('compatible') });
  assert.equal(runDesktop('status', renderer).terminal, false);
  assert.doesNotMatch(readFileSync(file, 'utf8'), /type="importmap"/);
  assert.ok(readFileSync(file, 'utf8').includes('/assets/main-example.js'));
  runDesktop('uninstall', renderer);
  assert.equal(readFileSync(file, 'utf8'), original);
});
