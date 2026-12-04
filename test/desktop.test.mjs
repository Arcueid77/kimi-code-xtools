import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { runDesktop } from '../scripts/desktop.mjs';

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

  const addition = '\r\n<!-- host reload setting -->';
  writeFileSync(file, installed + addition);
  runDesktop('uninstall', renderer);
  assert.equal(readFileSync(file, 'utf8'), original + addition);
});
