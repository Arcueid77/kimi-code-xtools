import assert from 'node:assert/strict';
import { lstat, mkdir, mkdtemp, readdir, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { startControlHost } from '../scripts/control-host.mjs';
import { saveFeatures, setSafeMode } from '../scripts/feature-settings.mjs';
import { applyKimiConfigRepair, ConfigRepairError, inspectKimiConfig, inspectLoopControlToml, repairLoopControlToml } from '../scripts/kimi-config-repair.mjs';
import { bridgeRequest, readHelperEndpoint } from '../scripts/update-state.mjs';
import { createConfigRepair, dismissMatchingConfigWarnings, promptedStartupKey } from '../src/config-repair.mjs';
import { featurePreset, normalizeFeatures } from '../src/feature-config.mjs';
import { createScope } from '../src/feature-manager.mjs';

async function tempDir(context, prefix = 'xtools-config-repair-') {
  const path = await mkdtemp(join(await realpath(tmpdir()), prefix));
  context.after(async () => {
    if (await realpath(path).catch(() => null) === path) {
      await rm(path, { recursive: true, force: true });
    }
  });
  return path;
}

function domFixture({ locale = 'zh', sessionStorageMap = new Map(), warnings = [] } = {}) {
  const listeners = new Map();
  const makeNode = (tag) => {
    const children = [];
    const nodeListeners = new Map();
    const attrs = new Map();
    const node = {
      tagName: tag.toUpperCase(),
      children,
      dataset: {},
      className: '',
      hidden: false,
      disabled: false,
      autofocus: false,
      open: false,
      textContent: '',
      isConnected: false,
      append(...items) {
        for (const item of items) {
          children.push(item);
          if (item && typeof item === 'object') item.isConnected = true;
        }
      },
      remove() {
        node.isConnected = false;
        node.open = false;
        const idx = body.children.indexOf(node);
        if (idx !== -1) body.children.splice(idx, 1);
      },
      setAttribute(name, value) { attrs.set(name, String(value)); },
      getAttribute(name) { return attrs.get(name) ?? null; },
      addEventListener(type, fn) {
        const list = nodeListeners.get(type) ?? [];
        list.push(fn);
        nodeListeners.set(type, list);
      },
      dispatchEvent(event) {
        for (const fn of nodeListeners.get(event.type) ?? []) fn(event);
      },
      click() {
        node.dispatchEvent({ type: 'click', preventDefault() {} });
      },
      focus() { node.focused = true; },
      showModal() {
        if (body.children.some((item) => item.tagName === 'DIALOG' && item.open)) {
          throw new Error('modal-already-open');
        }
        node.open = true;
      },
      close() { node.open = false; },
      querySelector(selector) {
        const match = selector.match(/^\[data-action="([^"]+)"\]$/);
        if (!match) return null;
        const queue = [...children];
        while (queue.length) {
          const item = queue.shift();
          if (item?.dataset?.action === match[1]) return item;
          if (Array.isArray(item?.children)) queue.unshift(...item.children);
        }
        return null;
      },
    };
    return node;
  };
  const body = makeNode('body');
  body.isConnected = true;
  const document = {
    body,
    documentElement: body,
    createElement: makeNode,
    querySelector(selector) {
      if (selector === 'dialog[open]') return body.children.find((item) => item.tagName === 'DIALOG' && item.open) ?? null;
      return null;
    },
  };
  const window = {
    document,
    setTimeout,
    clearTimeout,
    sessionStorage: {
      getItem: (key) => sessionStorageMap.get(key) ?? null,
      setItem: (key, value) => sessionStorageMap.set(key, String(value)),
    },
    addEventListener(type, fn) { listeners.set(type, fn); },
  };
  const warningsStore = {
    warnings: [...warnings],
    dismissWarning(item) {
      const idx = warningsStore.warnings.indexOf(item);
      if (idx !== -1) warningsStore.warnings.splice(idx, 1);
    },
  };
  return { window, document, body, warningsStore, language: () => locale };
}

test('TOML inspection and repair rename deprecated loop_control keys while preserving comments, formatting, and unrelated sections', () => {
  const input = [
    '# Header comment',
    'default_model = "kimi-code/k3.1-pro"',
    'note = """',
    '[loop_control]',
    'max_retries_per_step = 99',
    '"""',
    '',
    '[other_section]',
    'max_retries_per_step = 7',
    '',
    '[loop_control] # inline section note',
    '# retries comment',
    'max_retries_per_step = 3 # keep this comment',
    'max_steps_per_run = 1000',
    'reserved_context_size = 50000',
    '',
  ].join('\r\n');

  const inspected = inspectLoopControlToml(input);
  assert.equal(inspected.found, true);
  assert.deepEqual(inspected.issues, [
    { section: 'loop_control', key: 'max_retries_per_step', replacement: 'max_attempts_per_step', action: 'rename', valuePreview: '3', line: 13 },
    { section: 'loop_control', key: 'max_steps_per_run', replacement: 'max_steps_per_turn', action: 'rename', valuePreview: '1000', line: 14 },
  ]);

  const repaired = repairLoopControlToml(input);
  assert.equal(repaired.changed, true);
  assert.equal(repaired.changes.length, 2);
  assert.ok(repaired.text.includes('\r\n'));
  assert.match(repaired.text, /\[other_section\]\r\nmax_retries_per_step = 7/);
  assert.match(repaired.text, /\[loop_control\] # inline section note\r\n# retries comment\r\nmax_attempts_per_step = 3 # keep this comment\r\nmax_steps_per_turn = 1000\r\nreserved_context_size = 50000/);
  assert.match(repaired.text, /note = """\r\n\[loop_control\]\r\nmax_retries_per_step = 99\r\n"""/);
  assert.equal(inspectLoopControlToml(repaired.text).found, false);
});

test('TOML repair removes redundant deprecated keys when replacement already exists and supports dotted/inline forms', () => {
  const redundant = [
    '[loop_control]',
    'max_attempts_per_step = 5',
    'max_retries_per_step = 3',
    'max_steps_per_turn = 500',
    'max_steps_per_run = 1000',
  ].join('\n');
  const repairedRedundant = repairLoopControlToml(redundant);
  assert.equal(repairedRedundant.text, '[loop_control]\nmax_attempts_per_step = 5\nmax_steps_per_turn = 500\n');
  assert.deepEqual(repairedRedundant.changes.map((c) => c.action), ['remove', 'remove']);

  const dotted = 'loop_control.max_retries_per_step = 4\n';
  assert.equal(repairLoopControlToml(dotted).text, 'loop_control.max_attempts_per_step = 4\n');

  const inline = 'loop_control = { max_retries_per_step = 2, reserved_context_size = 50000 }\n';
  assert.equal(repairLoopControlToml(inline).text, 'loop_control = { max_attempts_per_step = 2, reserved_context_size = 50000 }\n');

  const broken = '[loop_control\nmax_retries_per_step = 3\n';
  assert.equal(inspectLoopControlToml(broken).unsupportedReason, 'invalid-toml-syntax');
  assert.throws(() => repairLoopControlToml(broken), ConfigRepairError);
});

test('disk inspection and repair back up config.toml with unique timestamps, reject symlinks, and handle missing files', async (context) => {
  const dir = await tempDir(context);
  const missing = await inspectKimiConfig({ configDir: dir });
  assert.deepEqual(missing, { exists: false, configPath: join(dir, 'config.toml'), found: false, issues: [] });

  const original = '[loop_control]\nmax_retries_per_step = 3\n';
  const configPath = join(dir, 'config.toml');
  await writeFile(configPath, original, 'utf8');

  const fixedTime = () => new Date(2026, 11, 12, 19, 40, 5);
  const first = await applyKimiConfigRepair({ configDir: dir, now: fixedTime });
  assert.equal(first.repaired, true);
  assert.equal(first.backupPath, join(dir, 'config.toml.20261212-194005.bak'));
  assert.equal(await readFile(first.backupPath, 'utf8'), original);
  assert.equal(await readFile(configPath, 'utf8'), '[loop_control]\nmax_attempts_per_step = 3\n');

  // Re-introduce deprecated key within the same second to verify existing backup is never overwritten.
  const secondOriginal = '[loop_control]\nmax_retries_per_step = 6\n';
  await writeFile(configPath, secondOriginal, 'utf8');
  const second = await applyKimiConfigRepair({ configDir: dir, now: fixedTime });
  assert.equal(second.backupPath, join(dir, 'config.toml.20261212-194005-1.bak'));
  assert.equal(await readFile(first.backupPath, 'utf8'), original);
  assert.equal(await readFile(second.backupPath, 'utf8'), secondOriginal);

  const entries = await readdir(dir);
  assert.ok(entries.includes('config.toml.20261212-194005.bak'));
  assert.ok(entries.includes('config.toml.20261212-194005-1.bak'));

  const symlinkDir = await tempDir(context, 'xtools-symlink-');
  const target = join(symlinkDir, 'outside.toml');
  await writeFile(target, original, 'utf8');
  const linkPath = join(symlinkDir, 'config.toml');
  let symlinkCreated = false;
  try {
    await symlink(target, linkPath);
    symlinkCreated = (await lstat(linkPath)).isSymbolicLink();
  } catch {
    // Windows without Developer Mode / admin cannot create file symlinks; skip only the symlink assertion when unsupported.
  }
  if (symlinkCreated) {
    const blocked = await inspectKimiConfig({ configDir: symlinkDir });
    assert.equal(blocked.error, 'unsafe-config-file');
    await assert.rejects(applyKimiConfigRepair({ configDir: symlinkDir }), { code: 'unsafe-config-file' });
  }
});

test('control-host config-repair routes enforce authentication, feature toggle, and safe mode', async (context) => {
  const stateDir = await tempDir(context, 'xtools-host-state-');
  const configHome = await tempDir(context, 'xtools-kimi-home-');
  await writeFile(join(configHome, 'config.toml'), '[loop_control]\nmax_retries_per_step = 3\n', 'utf8');

  const service = await startControlHost({ stateDir, configHome, monitorUpdates: false });
  assert.ok(service);
  context.after(() => service.close());
  const endpoint = await readHelperEndpoint(stateDir);

  const anon = await fetch(`http://127.0.0.1:${endpoint.port}/config-repair/inspect`);
  assert.ok(anon.status >= 400);

  const fingerprint = await (await bridgeRequest(endpoint, '/config-revision')).json();
  assert.deepEqual(Object.keys(fingerprint), ['revision']);
  const inspected = await (await bridgeRequest(endpoint, '/config-repair/inspect')).json();
  assert.equal(fingerprint.revision, inspected.revision);
  assert.equal(inspected.found, true);
  assert.equal(inspected.issues[0].key, 'max_retries_per_step');

  assert.equal((await bridgeRequest(endpoint, '/config-repair/apply', 'POST')).status, 409);
  const applied = await (await fetch(`http://127.0.0.1:${endpoint.port}/config-repair/apply`, {
    method: 'POST', headers: { authorization: 'Bearer ' + endpoint.secret, origin: 'app://renderer' },
    body: JSON.stringify({ revision: inspected.revision }),
  })).json();
  assert.equal(applied.repaired, true);
  assert.equal((await (await bridgeRequest(endpoint, '/config-repair/inspect')).json()).found, false);

  const current = featurePreset('standard');
  await saveFeatures(stateDir, { ...current, features: { ...current.features, 'settings.config-repair': 'off' } });
  const offScope = await service.close();
  assert.equal(offScope, undefined);

  const serviceOff = await startControlHost({ stateDir, configHome, monitorUpdates: false });
  context.after(() => serviceOff.close());
  const endpointOff = await readHelperEndpoint(stateDir);
  assert.equal((await bridgeRequest(endpointOff, '/config-repair/inspect')).status, 403);
  assert.equal((await bridgeRequest(endpointOff, '/config-repair/apply', 'POST')).status, 403);

  await setSafeMode(stateDir, true);
  assert.deepEqual(await (await bridgeRequest(endpointOff, '/config-repair/inspect')).json(), { safe: true });
});

test('UI prompts at most once per startup, supports cancel and reload, confirms repair, and dismisses matching warnings', async () => {
  const sessionStorageMap = new Map();
  let inspectCalls = 0;
  let applyCalls = 0;
  let diskFixed = false;
  const matchingWarning = { message: "[loop_control] 'max_retries_per_step' is deprecated and no longer used; rename it to 'max_attempts_per_step'." };
  const otherWarning = { message: '[providers] custom warning stays' };

  const fixture1 = domFixture({ sessionStorageMap, warnings: [matchingWarning, otherWarning] });
  const repair1 = createConfigRepair(fixture1.window, fixture1.body, {
    language: fixture1.language,
    warningsStore: () => fixture1.warningsStore,
    retryDelays: [],
    async inspect() {
      inspectCalls += 1;
      return diskFixed
        ? { exists: true, found: false, issues: [] }
        : {
          exists: true,
          configPath: 'C:/Users/Test/.kimi-code/config.toml',
          found: true,
          issues: [{ section: 'loop_control', key: 'max_retries_per_step', replacement: 'max_attempts_per_step', action: 'rename', valuePreview: '3' }],
        };
    },
    async apply() {
      applyCalls += 1;
      diskFixed = true;
      return { repaired: true, backupPath: 'C:/Users/Test/.kimi-code/config.toml.20261212-194000.bak', changes: [{ key: 'max_retries_per_step' }] };
    },
  });

  const scope1 = createScope();
  repair1.start(scope1);
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(inspectCalls, 1);
  assert.equal(sessionStorageMap.get(promptedStartupKey), '1');
  const firstDialog = fixture1.body.children.find((node) => node.tagName === 'DIALOG');
  assert.ok(firstDialog?.open);

  // User cancels without fixing.
  firstDialog.querySelector('[data-action="cancel"]').click();
  assert.equal(applyCalls, 0);
  assert.equal(firstDialog.open, false);

  // Simulated page reload / feature restart in the SAME startup must NOT pop up again.
  const fixtureReloaded = domFixture({ sessionStorageMap, warnings: [matchingWarning, otherWarning] });
  const repairReloaded = createConfigRepair(fixtureReloaded.window, fixtureReloaded.body, {
    language: fixtureReloaded.language,
    warningsStore: () => fixtureReloaded.warningsStore,
    retryDelays: [],
    async inspect() {
      inspectCalls += 1;
      return { exists: true, found: true, issues: [{ section: 'loop_control', key: 'max_retries_per_step', replacement: 'max_attempts_per_step', action: 'rename', valuePreview: '3' }] };
    },
    async apply() {
      applyCalls += 1;
      return { repaired: true };
    },
  });
  const scopeReloaded = createScope();
  repairReloaded.start(scopeReloaded);
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(inspectCalls, 1);
  assert.equal(fixtureReloaded.body.children.length, 0);
  await scope1.dispose();
  await scopeReloaded.dispose();

  // New startup (fresh sessionStorage) pops up once and applies repair on confirmation.
  const freshStorage = new Map();
  const fixture2 = domFixture({ sessionStorageMap: freshStorage, warnings: [matchingWarning, otherWarning] });
  const repair2 = createConfigRepair(fixture2.window, fixture2.body, {
    language: fixture2.language,
    warningsStore: () => fixture2.warningsStore,
    retryDelays: [],
    async inspect() {
      inspectCalls += 1;
      return {
        exists: true,
        configPath: 'C:/Users/Test/.kimi-code/config.toml',
        found: true,
        issues: [{ section: 'loop_control', key: 'max_retries_per_step', replacement: 'max_attempts_per_step', action: 'rename', valuePreview: '3' }],
      };
    },
    async apply() {
      applyCalls += 1;
      diskFixed = true;
      return {
        repaired: true,
        backupPath: 'C:/Users/Test/.kimi-code/config.toml.20261212-194000.bak',
        changes: [{ key: 'max_retries_per_step' }],
      };
    },
  });
  const scope2 = createScope();
  repair2.start(scope2);
  await new Promise((resolve) => setTimeout(resolve, 20));
  const secondDialog = fixture2.body.children.find((node) => node.tagName === 'DIALOG');
  assert.ok(secondDialog?.open);
  secondDialog.querySelector('[data-action="confirm"]').click();
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(applyCalls, 1);
  assert.equal(diskFixed, true);
  assert.deepEqual(fixture2.warningsStore.warnings, [otherWarning]);
  assert.equal(secondDialog.querySelector('[data-action="done"]').hidden, false);
  secondDialog.querySelector('[data-action="done"]').click();
  assert.equal(secondDialog.open, false);
  await scope2.dispose();
});

test('dismissMatchingConfigWarnings leaves unrelated warnings untouched and feature presets enable config repair by default', () => {
  const warnings = [
    { message: "[loop_control] 'max_retries_per_step' is deprecated" },
    { message: '[providers] unrelated' },
  ];
  const store = {
    warnings,
    dismissWarning(item) {
      const idx = warnings.indexOf(item);
      if (idx !== -1) warnings.splice(idx, 1);
    },
  };
  assert.equal(dismissMatchingConfigWarnings(store, ['max_retries_per_step']), 1);
  assert.deepEqual(warnings, [{ message: '[providers] unrelated' }]);

  assert.equal(featurePreset('standard').features['settings.config-repair'], 'auto');
  assert.equal(featurePreset('compatible').features['settings.config-repair'], 'auto');
  assert.equal(featurePreset('full').features['settings.config-repair'], 'on');
  const migrated = normalizeFeatures({ version: 1, profile: 'custom', features: { 'chat.standalone': 'on' } });
  assert.equal(migrated.features['settings.config-repair'], 'auto');
});

test('startup check retries transient errors, handles repair failure cleanly, and supports manual re-check after dismissal', async () => {
  const sessionStorageMap = new Map();
  let inspectAttempts = 0;
  let shouldFailApply = true;
  const warning = { message: "[loop_control] 'max_retries_per_step' is deprecated" };
  const fixture = domFixture({ sessionStorageMap, warnings: [warning] });
  const repair = createConfigRepair(fixture.window, fixture.body, {
    language: fixture.language,
    warningsStore: () => fixture.warningsStore,
    retryDelays: [5, 5],
    async inspect() {
      inspectAttempts += 1;
      if (inspectAttempts === 1) throw new Error('bridge-unavailable');
      return {
        exists: true,
        configPath: 'C:/Users/Test/.kimi-code/config.toml',
        found: true,
        issues: [{ section: 'loop_control', key: 'max_retries_per_step', replacement: 'max_attempts_per_step', action: 'rename', valuePreview: '3' }],
      };
    },
    async apply() {
      if (shouldFailApply) throw new Error('unsafe-config-file');
      return { repaired: true, backupPath: 'C:/Users/Test/.kimi-code/config.toml.20261212-194500.bak', changes: [{ key: 'max_retries_per_step' }] };
    },
  });

  const scope = createScope();
  repair.start(scope);
  await new Promise((resolve) => setTimeout(resolve, 40));
  assert.equal(inspectAttempts, 2);
  let modal = fixture.body.children.find((node) => node.tagName === 'DIALOG');
  assert.ok(modal?.open);
  modal.querySelector('[data-action="cancel"]').click();
  assert.equal(modal.open, false);

  // Manual check can still open the modal even though startup already prompted once.
  shouldFailApply = true;
  await repair.checkManually();
  modal = fixture.body.children.find((node) => node.tagName === 'DIALOG');
  assert.ok(modal?.open);
  modal.querySelector('[data-action="confirm"]').click();
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(fixture.warningsStore.warnings.length, 1);
  assert.equal(modal.querySelector('[data-action="confirm"]').disabled, false);
  assert.match(repair.describe().mode, /error/);

  // Retrying confirmation after transient error succeeds.
  shouldFailApply = false;
  modal.querySelector('[data-action="confirm"]').click();
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(fixture.warningsStore.warnings.length, 0);
  assert.equal(repair.describe().mode, 'repaired');
  await scope.dispose();
});


test('independent TOML parse preserves escaped replacement keys and rejects invalid unrelated sections', () => {
  const escaped = '[loop_control]\nmax_steps_per_run=5\n"max_steps_per_t\\u0075rn"=10\n';
  const result = repairLoopControlToml(escaped);
  assert.equal(result.text, '[loop_control]\n"max_steps_per_t\\u0075rn"=10\n');
  assert.equal(result.changes[0].action, 'remove');
  assert.throws(() => repairLoopControlToml(escaped + '[other]\na=1\na=2\n'), ConfigRepairError);
});

test('repair cannot silently apply a stale plan or overwrite an edit during backup', async context => {
  const configDir = await tempDir(context);
  const file = join(configDir, 'config.toml');
  await writeFile(file, '[loop_control]\nmax_steps_per_run=3');
  const { revision } = await inspectKimiConfig({ configDir });
  await writeFile(file, '[loop_control]\nmax_steps_per_run=4');
  assert.equal((await applyKimiConfigRepair({ configDir, revision })).reviewRequired, true);
  assert.deepEqual(await readdir(configDir), ['config.toml']);
  const next = await inspectKimiConfig({ configDir });
  const { writeFileSync } = await import('node:fs');
  const conflict = await applyKimiConfigRepair({ configDir, revision: next.revision, now() {
    writeFileSync(file, '[loop_control]\nmax_steps_per_turn=9');
    return new Date();
  } });
  assert.equal(conflict.reviewRequired, true);
  assert.equal((await applyKimiConfigRepair({ configDir, revision })).repaired, false);
  assert.equal(await readFile(file, 'utf8'), '[loop_control]\nmax_steps_per_turn=9');
  await rm(file);
  assert.equal((await applyKimiConfigRepair({ configDir, revision })).exists, false);
});

test('no-op repair keeps native warnings, changed plans require another click', async () => {
  for (const result of [{ exists: false }, { exists: true }, { reviewRequired: true }]) {
    const fixture = domFixture({ warnings: [{ message: '[loop_control] max_steps_per_run is deprecated' }] });
    const scope = createScope();
    let reads = 0;
    const repair = createConfigRepair(fixture.window, fixture.body, {
      language: fixture.language, warningsStore: () => fixture.warningsStore,
      async inspect() { return { found: true, revision: ++reads, issues: [{ key: 'max_steps_per_run', action: 'rename' }] }; },
      async apply(_, revision) { assert.equal(revision, 1); return { repaired: false, ...result }; },
    });
    repair.start(scope);
    await new Promise(resolve => setTimeout(resolve, 15));
    const modal = fixture.body.children.find(n => n.open);
    modal.querySelector('[data-action="confirm"]').click();
    await new Promise(resolve => setTimeout(resolve, 10));
    assert.equal(reads, result.reviewRequired ? 2 : 1);
    assert.equal(repair.describe().mode, result.reviewRequired ? 'issues' : 'clean');
    assert.equal(fixture.warningsStore.warnings.length, 1);
    await scope.dispose();
  }
});
