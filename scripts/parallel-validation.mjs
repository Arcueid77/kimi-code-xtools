// Discovery is read-only. Only a confirmed run may execute a plan, and only in
// an isolated directory. Language hints select useful checks, never editable files.
import { execFile } from 'node:child_process';
import { constants } from 'node:fs';
import { access, lstat, realpath } from 'node:fs/promises';
import { delimiter, dirname, isAbsolute, join } from 'node:path';
import { promisify } from 'node:util';
import { containsSecrets, redactSecrets } from '../src/secret-redaction.mjs';
import { check, checkedRoot, file, hash, location, safeName } from './parallel-files.mjs';
import { children } from './parallel-source.mjs';

const run = promisify(execFile);
const windows = process.platform === 'win32';
const presets = new Map([
  ['node', ['node', '--test', '--test-concurrency=1']],
  ['python', ['python', '-B', '-m', 'unittest', 'discover']],
  ['go', ['go', 'test', './...']],
  ['rust', ['cargo', 'test', '--offline']],
]);
export const legacyCheck = id => presets.has(id);
export function testEvidence(preset, output) {
  if (preset === 'node') return /(?:#|ℹ)\s+pass\s+[1-9]\d*/.test(output);
  if (preset === 'python') return /Ran [1-9]\d* tests? /.test(output);
  if (preset === 'pytest') return /\b[1-9]\d* passed\b/.test(output);
  if (preset === 'go') return /^ok\s/m.test(output);
  if (preset === 'rust') return /test result: ok\. [1-9]\d* passed/.test(output);
  return true;
}

export function parseCommand(value) {
  check(typeof value === 'string' && value.trim() && value.length <= 2048 && !/[\x00-\x1f]/.test(value), 'command');
  check(!containsSecrets(value), 'sensitive');
  const argv = [];
  let word = '', quote = '';
  for (const char of value.trim() + ' ') {
    if (quote) {
      if (char === quote) quote = '';
      else word += char;
    } else if (char === '"' || char === "'") quote = char;
    else if (char === ' ') { if (word) argv.push(word); word = ''; }
    else { check(!/[;&|<>$\x60]/.test(char), 'command'); word += char; }
  }
  check(!quote && argv.length > 0 && argv.length <= 96, 'command');
  check(!/^(?:cmd(?:\.exe)?|powershell(?:\.exe)?|pwsh(?:\.exe)?|sh|bash)$/i.test(argv[0]), 'command');
  return argv;
}

const executable = async path => {
  try {
    await access(path, constants.X_OK);
    return (await lstat(await realpath(path))).isFile();
  } catch { return false; }
};
async function resolveTool(name, cwd) {
  if (name === 'node') return [process.execPath];
  const paths = (process.env.PATH ?? '').split(delimiter).filter(isAbsolute);
  if (isAbsolute(name)) {
    check(!/^[\\/]{2}/.test(name), 'command');
    return await executable(name) ? [name] : null;
  }
  if (/[\\/]/.test(name)) {
    const path = await location(cwd, safeName(name.replaceAll('\\', '/').replace(/^\.\//, '')));
    check(!/\.cmd$|\.bat$/i.test(path), 'command');
    return await executable(path) && !(await lstat(path)).isSymbolicLink() ? [path] : null;
  }
  check(/^[a-zA-Z0-9_.+-]+$/.test(name), 'command');
  const names = name === 'python' && !windows ? ['python3', 'python'] : [name];
  for (const program of names) for (const dir of paths) {
    if (windows && /[\\/]WindowsApps$/i.test(dir)) continue;
    const exe = join(dir, windows && !program.endsWith('.exe') ? program + '.exe' : program);
    if (await executable(exe)) return [exe];
    // Avoid invoking Windows .cmd through a shell or concatenating user arguments.
    const bin = { npm: 'npm/bin/npm-cli.js', pnpm: 'pnpm/bin/pnpm.cjs', yarn: 'yarn/bin/yarn.js',
      tsc: 'typescript/bin/tsc' }[program];
    if (windows && typeof bin === 'string') {
      const cli = join(dir, 'node_modules', bin);
      if (await executable(cli)) return [process.execPath, cli];
    }
  }
  return null;
}

const commandText = argv => argv.map(s => /\s/.test(s) ? JSON.stringify(s) : s).join(' ');
const standard = /^(?:type[-:]?check|check|lint|test|build)(?::ci)?$/;
const managers = [['pnpm-lock.yaml', 'pnpm'], ['yarn.lock', 'yarn'], ['bun.lock', 'bun'], ['bun.lockb', 'bun'], ['package-lock.json', 'npm']];
const scriptHash = (pkg, key) => hash(JSON.stringify(['pre' + key, key, 'post' + key].map(k => pkg?.scripts?.[k])));

export function testKind([tool, ...args]) {
  if (tool === 'node' && args.includes('--test')) return 'node';
  if (tool === 'pytest') return 'pytest';
  if (/^python3?$/.test(tool) && args.includes('-m')) {
    const module = args[args.indexOf('-m') + 1];
    if (module === 'unittest') return 'python';
    if (module === 'pytest') return 'pytest';
  }
  if (args[0] === 'test' && (tool === 'go' || tool === 'cargo')) return tool === 'go' ? 'go' : 'rust';
}
async function metadata(root, path) {
  try { return (await file(root, path, 512 * 1024))?.data.toString('utf8').replace(/^\uFEFF/, ''); }
  catch { return undefined; }
}

// Providers emit argv and a relative working directory. Add project-specific
// conventions here without modifying the queue, review logic or file selection.
async function javascript({ names, read, add, manager, path }) {
  let pkg;
  try { pkg = JSON.parse(await read('package.json')); } catch {}
  const declared = pkg?.packageManager?.split?.('@')[0];
  const pm = ['npm','yarn','pnpm','bun'].includes(declared) ? declared :
    managers.find(([lock]) => names.has(lock))?.[1] ?? manager;
  const scripts = Object.entries(pkg?.scripts ?? {}).filter(([key, text]) =>
    /^[a-zA-Z0-9_][\w:.-]{0,79}$/.test(key) && typeof text === 'string' && text.trim() && !containsSecrets(text));
  const hasChecks = scripts.some(([key]) => standard.test(key) && key !== 'build');
  for (const [key, text] of scripts) {
    const auto = standard.test(key) && !(hasChecks && key === 'build') && !/no test specified/i.test(text);
    const evidence = testKind(text.trim().split(/\s+/));
    const tool = text.match(/^\s*([\w.-]+)\b/)?.[1];
    const dependency = tool && (tool === 'tsc' || Object.hasOwn(pkg?.devDependencies ?? {}, tool) ||
      Object.hasOwn(pkg?.dependencies ?? {}, tool)) ? tool : undefined;
    add([pm,'run',key], { auto, script: true, evidence, dependency, definition: scriptHash(pkg, key), requires: path('package.json') });
  }
  if (!hasChecks && !scripts.some(([k]) => k === 'build') && names.has('tsconfig.json')) {
    add(['tsc','--noEmit'], { requires: path('tsconfig.json') });
  }
  if (!hasChecks && [...names].some(n => /\.test\.[cm]?js$/.test(n))) add(presets.get('node'), { evidence: 'node' });
  return pm;
}

async function conventional({ names, directories, read, add, path, at, parentPython }) {
  if (names.has('go.mod')) add(presets.get('go'), { evidence: 'go', requires: path('go.mod') });
  if (names.has('Cargo.toml')) add(presets.get('rust'), { evidence: 'rust', requires: path('Cargo.toml') });
  const py = names.has('pyproject.toml') || names.has('pytest.ini') || names.has('setup.py') ||
    [...names].some(n => /^(?:test.*|.+_test)\.py$/.test(n));
  if (py && !parentPython) {
    const pytest = names.has('pytest.ini') || /pytest/.test((await read('pyproject.toml') ?? '') + (await read('requirements.txt') ?? '')) ||
      [...names].some(n => /_test\.py$/.test(n));
    const subdir = !pytest && ![...names].some(n => /^test.*\.py$/.test(n)) && directories.has('tests');
    add(pytest ? ['python','-B','-m','pytest','-q'] : subdir ? [...presets.get('python'), '-s', 'tests'] :
      presets.get('python'), { evidence: pytest ? 'pytest' : 'python' });
  }
  if (names.has('Makefile')) {
    const source = await read('Makefile');
    for (const target of ['test','check','lint','build']) {
      if (new RegExp('^' + target + '\\s*:', 'm').test(source)) {
        add(['make',target], { script: true, requires: path('Makefile'), definition: hash(source) });
      }
    }
  }
  if (names.has('CMakePresets.json')) {
    let presets;
    const source = await read('CMakePresets.json');
    try { presets = JSON.parse(source); } catch {}
    for (const preset of Array.isArray(presets?.buildPresets) ? presets.buildPresets : []) {
      if (!preset?.hidden && typeof preset?.name === 'string' && /^[\w.-]+$/.test(preset.name)) {
        add(['cmake','--build','--preset',preset.name], { script: true, auto: false, definition: hash(source), requires: path('CMakePresets.json') });
      }
    }
  }
  const lua = [...names].filter(n => n.endsWith('.lua')).sort();
  for (let at = 0; at < lua.length; at += 64) {
    const batch = lua.slice(at, at + 64);
    add(['luac', '-p', ...batch.map(s => './' + s)], { inputs: batch.map(path) });
  }
  for (const name of ['check','validate','verify','test','build','check.sh','test.sh','verify.sh','validate.sh']) {
    if (names.has(name) && /(?:^|\/)scripts$/.test(at)) {
      const source = await read(name);
      if (source) add(['./' + name], { auto: false, script: true, definition: hash(source), requires: path(name) });
    }
  }
  return parentPython || py;
}

export async function discoverValidation(root, { resolve = resolveTool } = {}) {
  await checkedRoot(root);
  const checks = [], tools = new Map();
  const queue = [{ at: '', manager: 'npm', parentPython: false }];
  let truncated = false;
  for (let i = 0; i < queue.length; i++) {
    if (i >= 192 || checks.length >= 96) { truncated = true; break; }
    const { at, manager, parentPython } = queue[i];
    const entries = await children(root, at, 2048).catch(() => []);
    if (entries.length === 2048) truncated = true;
    const names = new Set(entries.filter(e => !e.directory).map(e => e.name.split('/').at(-1)));
    const path = name => at ? at + '/' + name : name;
    function add(argv, { auto = true, ...fields } = {}) {
      if (checks.length >= 96) { truncated = true; return; }
      const command = commandText(argv);
      const id = hash(JSON.stringify([at, argv, fields.definition])).slice(0, 20);
      checks.push({ id, at, command, argv, auto, ...fields });
    }
    const directories = new Set(entries.filter(e => e.directory).map(e => e.name.split('/').at(-1)));
    const info = { names, directories, at, read: name => names.has(name) ? metadata(root, path(name)) : undefined,
      path, add, manager, parentPython };
    const next = await javascript(info);
    const python = await conventional(info);
    if (at.split('/').length < 7) for (const entry of entries) {
      if (entry.directory && !/(^|\/)(?:dist|build|target|out|coverage|\.cache|\.next)$/.test(entry.name)) {
        queue.push({ at: entry.name, manager: next, parentPython: python });
      }
    }
  }
  for (const plan of checks) {
    for (const name of [plan.argv[0], plan.dependency].filter(Boolean)) {
      const key = name.startsWith('./') ? plan.at + '/' + name : name;
      if (!tools.has(key)) tools.set(key, await resolve(name, join(root, plan.at)).catch(() => null));
      if (!tools.get(key)) { plan.missing = name; break; }
    }
  }
  return { checks, truncated };
}

export function selectedChecks(config, catalog) {
  if (config.test === 'static') return [];
  if (config.test === 'custom') {
    const argv = parseCommand(config.command);
    return [{ at: config.cwd || '', argv, command: commandText(argv), evidence: testKind(argv) }];
  }
  if (legacyCheck(config.test)) return config.test;
  if (config.test === 'script') {
    const plan = catalog.checks.find(c => c.script && c.id === config.script);
    check(plan, 'stale');
    return [plan];
  }
  const plans = catalog.checks.filter(c => c.auto);
  if (config.checkIds) check(JSON.stringify(config.checkIds) === JSON.stringify(plans.map(c => c.id)), 'stale');
  return plans;
}

const unavailable = (command, reason) => ({ passed: false, kind: 'static', unverified: true, command, log: '', reason });
async function execute(root, plan, signal, strict) {
  const { at, argv, evidence } = plan;
  const command = at ? '[' + at + '] ' + plan.command : plan.command;
  signal.throwIfAborted();
  if (plan.missing) return unavailable(command, 'missing-tool');
  for (const name of plan.inputs ?? []) if (!await file(root, name)) return unavailable(command, 'missing-files');
  if (plan.requires && !await file(root, plan.requires)) return unavailable(command, 'missing-files');
  if (plan.definition) {
    const text = await metadata(root, plan.requires);
    let actual;
    if (argv[1] === 'run') {
      try { actual = scriptHash(JSON.parse(text), argv[2]); } catch {}
    } else if (text) actual = hash(text);
    check(actual === plan.definition, 'check-changed');
  }
  const cwd = at ? await location(root, at) : root;
  if (!await lstat(cwd).catch(() => null)) return unavailable(command, 'missing-files');
  await checkedRoot(cwd);
  const tool = await resolveTool(argv[0], cwd);
  if (!tool) return unavailable(command, 'missing-tool');
  const env = { CI: '1', GIT_OPTIONAL_LOCKS: '0', npm_config_offline: 'true', npm_config_audit: 'false',
    GOTOOLCHAIN: 'local', GOPROXY: 'off', PYTHONDONTWRITEBYTECODE: '1' };
  for (const key of ['PATH','SystemRoot','ComSpec','PATHEXT','TEMP','TMP','TMPDIR','LANG','LC_ALL','HOME','USERPROFILE']) {
    if (process.env[key]) env[key] = process.env[key];
  }
  const start = Date.now();
  let result, passed = false;
  try {
    result = await run(tool[0], [...tool.slice(1), ...argv.slice(1)], {
      cwd, env, signal, windowsHide: true, timeout: 120000, maxBuffer: 1024 * 1024,
    });
    const output = result.stdout + '\n' + result.stderr;
    passed = testEvidence(evidence, output);
    if (!passed && !strict) return unavailable(command, 'no-tests');
  } catch (error) {
    signal.throwIfAborted();
    if (error.code === 'ENOENT' || (evidence === 'pytest' && /No module named pytest\b/.test(error.stderr))) {
      return unavailable(command, 'missing-tool');
    }
    if (evidence === 'pytest' && error.code === 5 && /no tests ran/.test(error.stdout)) return unavailable(command, 'no-tests');
    result = error;
  }
  signal.throwIfAborted();
  const log = redactSecrets([result.stdout, result.stderr, result.code].filter(Boolean).join('\n')).slice(-3000);
  return { passed, command, log, ms: Date.now() - start, kind: 'command' };
}

export async function validateCode(root, preset, signal) {
  if (typeof preset === 'string' && legacyCheck(preset)) {
    const argv = presets.get(preset);
    return execute(root, { at: '', argv, command: commandText(argv), evidence: preset }, signal, true);
  }
  if (!Array.isArray(preset) || !preset.length) return unavailable('Diff', 'static');
  const results = [];
  for (const plan of preset) {
    signal.throwIfAborted();
    const result = await execute(root, plan, signal, false);
    results.push(result);
    if (!result.passed && !result.unverified) break;
  }
  const failed = results.some(r => !r.passed && !r.unverified);
  const unverified = !failed && results.some(r => r.unverified);
  return { passed: !failed && !unverified, unverified, kind: unverified ? 'static' : 'command',
    reason: results.find(r => r.unverified)?.reason, command: results.map(r => r.command).join('\n'),
    log: results.filter(r => r.log).map(r => r.log).join('\n').slice(-4000),
    ms: results.reduce((n, r) => n + (r.ms ?? 0), 0),
    checks: results.map(({ log, ...result }) => result) };
}
