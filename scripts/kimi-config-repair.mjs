import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { parse as parseToml } from 'smol-toml';
import { open, lstat, readFile, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { kimiDirectory } from './remote-auth.mjs';
import { writeAtomic } from './update-state.mjs';

export const deprecatedLoopControlKeys = [
  { section: 'loop_control', key: 'max_retries_per_step', replacement: 'max_attempts_per_step' },
  { section: 'loop_control', key: 'max_steps_per_run', replacement: 'max_steps_per_turn' },
];

const deprecationByKey = new Map(deprecatedLoopControlKeys.map((entry) => [entry.key, entry]));
const bareKeyChar = /^[A-Za-z0-9_-]$/;
const maxConfigBytes = 2 * 1024 * 1024;

export class ConfigRepairError extends Error {
  constructor(code, message = code) {
    super(message);
    this.code = code;
  }
}

function skipHorizontalSpace(text, index) {
  while (index < text.length && (text[index] === ' ' || text[index] === '\t')) index += 1;
  return index;
}

function lineBreakLength(text, index) {
  if (text[index] === '\r' && text[index + 1] === '\n') return 2;
  if (text[index] === '\n' || text[index] === '\r') return 1;
  return 0;
}

function findLineEnd(text, index) {
  while (index < text.length && text[index] !== '\n' && text[index] !== '\r') index += 1;
  return index;
}

function consumeQuoted(text, index) {
  const quote = text[index];
  const triple = text.slice(index, index + 3) === quote.repeat(3);
  const start = index;
  index += triple ? 3 : 1;
  if (quote === "'") {
    while (index < text.length) {
      if (!triple && (text[index] === '\r' || text[index] === '\n')) return { end: -1, unclosed: true };
      if (triple) {
        if (text.slice(index, index + 3) === "'''") {
          let extra = 0;
          while (extra < 2 && text[index + 3 + extra] === "'") extra += 1;
          return { end: index + 3 + extra, value: text.slice(start + 3, index + extra) };
        }
      } else if (text[index] === "'") {
        return { end: index + 1, value: text.slice(start + 1, index) };
      }
      index += 1;
    }
    return { end: -1, unclosed: true };
  }
  let decoded = '';
  while (index < text.length) {
    const ch = text[index];
    if (!triple && (ch === '\r' || ch === '\n')) return { end: -1, unclosed: true };
    if (triple && text.slice(index, index + 3) === '"""') {
      let extra = 0;
      while (extra < 2 && text[index + 3 + extra] === '"') extra += 1;
      return { end: index + 3 + extra, value: decoded + '"'.repeat(extra) };
    }
    if (!triple && ch === '"') return { end: index + 1, value: decoded };
    if (ch === '\\') {
      if (index + 1 >= text.length) return { end: -1, unclosed: true };
      const next = text[index + 1];
      if (triple && (next === '\n' || next === '\r')) {
        index += 1 + lineBreakLength(text, index + 1);
        while (index < text.length && (text[index] === ' ' || text[index] === '\t' || text[index] === '\r' || text[index] === '\n')) index += 1;
        continue;
      }
      const escapeMap = { b: '\b', t: '\t', n: '\n', f: '\f', r: '\r', '"': '"', '\\': '\\' };
      if (Object.hasOwn(escapeMap, next)) {
        decoded += escapeMap[next];
        index += 2;
      } else {
        decoded += next;
        index += 2;
      }
      continue;
    }
    decoded += ch;
    index += 1;
  }
  return { end: -1, unclosed: true };
}

function parseKeySegment(text, index) {
  const ch = text[index];
  if (ch === '"' || ch === "'") {
    const start = index;
    const parsed = consumeQuoted(text, index);
    if (parsed.unclosed || parsed.value.includes('\n') || parsed.value.includes('\r')) return null;
    return { name: parsed.value, start, end: parsed.end };
  }
  if (!bareKeyChar.test(ch ?? '')) return null;
  const start = index;
  while (index < text.length && bareKeyChar.test(text[index])) index += 1;
  return { name: text.slice(start, index), start, end: index };
}

function parseKeyPath(text, index, stopChars) {
  const segments = [];
  let cursor = skipHorizontalSpace(text, index);
  const first = parseKeySegment(text, cursor);
  if (!first) return null;
  segments.push(first);
  cursor = skipHorizontalSpace(text, first.end);
  while (text[cursor] === '.') {
    cursor = skipHorizontalSpace(text, cursor + 1);
    const segment = parseKeySegment(text, cursor);
    if (!segment) return null;
    segments.push(segment);
    cursor = skipHorizontalSpace(text, segment.end);
  }
  if (!stopChars.includes(text[cursor] ?? '')) return null;
  return { segments, end: cursor };
}

function consumeTrailingLine(text, index) {
  let cursor = skipHorizontalSpace(text, index);
  if (text[cursor] === '#') cursor = findLineEnd(text, cursor);
  const br = lineBreakLength(text, cursor);
  if (cursor < text.length && br === 0) return { ok: false, end: cursor };
  return { ok: true, lineEnd: cursor, nextLine: cursor + br };
}

function consumeValue(text, index) {
  let cursor = skipHorizontalSpace(text, index);
  const valueStart = cursor;
  if (cursor >= text.length || text[cursor] === '#' || text[cursor] === '\r' || text[cursor] === '\n') {
    return { ok: false };
  }
  let bracketDepth = 0;
  let braceDepth = 0;
  let valueEnd = cursor;
  while (cursor < text.length) {
    const ch = text[cursor];
    if (ch === '"' || ch === "'") {
      const parsed = consumeQuoted(text, cursor);
      if (parsed.unclosed) return { ok: false };
      cursor = parsed.end;
      valueEnd = cursor;
      continue;
    }
    if (ch === '#') {
      cursor = findLineEnd(text, cursor);
      continue;
    }
    if (ch === '[') {
      bracketDepth += 1;
      cursor += 1;
      valueEnd = cursor;
      continue;
    }
    if (ch === ']') {
      if (bracketDepth === 0) return { ok: false };
      bracketDepth -= 1;
      cursor += 1;
      valueEnd = cursor;
      continue;
    }
    if (ch === '{') {
      braceDepth += 1;
      cursor += 1;
      valueEnd = cursor;
      continue;
    }
    if (ch === '}') {
      if (braceDepth === 0) return { ok: false };
      braceDepth -= 1;
      cursor += 1;
      valueEnd = cursor;
      continue;
    }
    if (ch === '\r' || ch === '\n') {
      if (bracketDepth === 0 && braceDepth === 0) {
        return {
          ok: true,
          valueText: text.slice(valueStart, valueEnd).trim(),
          lineEnd: cursor,
          nextLine: cursor + lineBreakLength(text, cursor),
        };
      }
      cursor += lineBreakLength(text, cursor);
      continue;
    }
    if (ch !== ' ' && ch !== '\t') valueEnd = cursor + 1;
    cursor += 1;
  }
  if (bracketDepth !== 0 || braceDepth !== 0) return { ok: false };
  return {
    ok: true,
    valueText: text.slice(valueStart, valueEnd).trim(),
    lineEnd: cursor,
    nextLine: cursor,
  };
}

function summarizeValue(valueText) {
  const singleLine = valueText.replace(/\s+/g, ' ').trim();
  return singleLine.length > 40 ? singleLine.slice(0, 39) + '…' : singleLine;
}

function parseInlineTableEntries(text, tableStart, tableEnd) {
  const entries = [];
  let cursor = skipHorizontalSpace(text, tableStart + 1);
  if (cursor < tableEnd && text[cursor] === '}') return { ok: true, entries };
  while (cursor < tableEnd) {
    const key = parseKeyPath(text, cursor, ['=']);
    if (!key) return { ok: false };
    cursor = skipHorizontalSpace(text, key.end + 1);
    const valStart = cursor;
    let depth = 0;
    let valEnd = cursor;
    while (cursor < tableEnd) {
      const ch = text[cursor];
      if (ch === '"' || ch === "'") {
        const parsed = consumeQuoted(text, cursor);
        if (parsed.unclosed) return { ok: false };
        cursor = parsed.end;
        valEnd = cursor;
        continue;
      }
      if (ch === '[' || ch === '{') {
        depth += 1;
        cursor += 1;
        valEnd = cursor;
        continue;
      }
      if (ch === ']' || (ch === '}' && depth > 0)) {
        depth -= 1;
        cursor += 1;
        valEnd = cursor;
        continue;
      }
      if (depth === 0 && (ch === ',' || ch === '}')) break;
      if (ch !== ' ' && ch !== '\t' && ch !== '\r' && ch !== '\n') valEnd = cursor + 1;
      cursor += 1;
    }
    if (depth !== 0 || cursor > tableEnd) return { ok: false };
    const valueText = text.slice(valStart, valEnd).trim();
    if (!valueText) return { ok: false };
    entries.push({
      segments: key.segments,
      entryStart: key.segments[0].start,
      entryEnd: cursor,
      trailingComma: text[cursor] === ',',
      valueText,
    });
    if (text[cursor] === ',') {
      cursor = skipHorizontalSpace(text, cursor + 1);
      if (text[cursor] === '}') break;
      continue;
    }
    if (text[cursor] === '}') break;
    return { ok: false };
  }
  return { ok: true, entries };
}

export function inspectLoopControlToml(source) {
  if (typeof source !== 'string') throw new ConfigRepairError('invalid-config-source');
  const bom = source.startsWith('\uFEFF') ? 1 : 0;
  let index = bom;
  let line = 1;
  let currentSection = '';
  let loopControlHeaders = 0;
  const entries = [];
  const presentKeys = new Set();
  const duplicateKeys = new Set();
  let unsupportedReason;

  const lineCountBefore = (from, to) => {
    let count = 0;
    for (let i = from; i < to; i += 1) {
      if (source[i] === '\r') {
        count += 1;
        if (source[i + 1] === '\n') i += 1;
      } else if (source[i] === '\n') {
        count += 1;
      }
    }
    return count;
  };

  while (index < source.length) {
    const lineStart = index;
    const cursor = skipHorizontalSpace(source, index);
    const ch = source[cursor];
    if (cursor >= source.length) break;
    if (ch === '\r' || ch === '\n' || ch === '#') {
      const lineEnd = findLineEnd(source, cursor);
      index = lineEnd + lineBreakLength(source, lineEnd);
      line += 1;
      continue;
    }
    if (ch === '[') {
      const arrayTable = source[cursor + 1] === '[';
      const keyStart = cursor + (arrayTable ? 2 : 1);
      const parsed = parseKeyPath(source, keyStart, [']']);
      if (!parsed || (arrayTable && source[parsed.end + 1] !== ']')) {
        unsupportedReason ??= 'invalid-toml-syntax';
        break;
      }
      const closeIdx = parsed.end + (arrayTable ? 2 : 1);
      const trail = consumeTrailingLine(source, closeIdx);
      if (!trail.ok) {
        unsupportedReason ??= 'invalid-toml-syntax';
        break;
      }
      currentSection = parsed.segments.map((item) => item.name).join('.');
      if (currentSection === 'loop_control') {
        if (arrayTable) unsupportedReason ??= 'unsupported-loop-control-format';
        loopControlHeaders += 1;
        if (loopControlHeaders > 1) unsupportedReason ??= 'duplicate-loop-control-table';
      }
      index = trail.nextLine;
      line += 1;
      continue;
    }

    const key = parseKeyPath(source, cursor, ['=']);
    if (!key) {
      unsupportedReason ??= 'invalid-toml-syntax';
      break;
    }
    const value = consumeValue(source, key.end + 1);
    if (!value.ok) {
      unsupportedReason ??= 'invalid-toml-syntax';
      break;
    }
    const statementStart = lineStart;
    const statementEnd = value.lineEnd;
    const nextLine = value.nextLine;
    const statementLine = line;
    line += lineCountBefore(lineStart, nextLine);
    index = nextLine;

    const fullPath = currentSection ? [currentSection, ...key.segments.map((item) => item.name)] : key.segments.map((item) => item.name);
    if (fullPath[0] !== 'loop_control') continue;

    if (fullPath.length === 1 && value.valueText.startsWith('{') && value.valueText.endsWith('}')) {
      const eqAfter = skipHorizontalSpace(source, key.end + 1);
      const table = parseInlineTableEntries(source, eqAfter, eqAfter + value.valueText.length);
      if (!table.ok) {
        unsupportedReason ??= 'unsupported-loop-control-format';
        continue;
      }
      for (const item of table.entries) {
        if (item.segments.length !== 1) {
          unsupportedReason ??= 'unsupported-loop-control-format';
          continue;
        }
        const name = item.segments[0].name;
        if (presentKeys.has(name)) duplicateKeys.add(name);
        presentKeys.add(name);
        if (deprecationByKey.has(name)) {
          entries.push({
            kind: 'inline',
            key: name,
            keyStart: item.segments[0].start,
            keyEnd: item.segments[0].end,
            entryStart: item.entryStart,
            entryEnd: item.entryEnd,
            trailingComma: item.trailingComma,
            tableStart: eqAfter,
            tableEnd: eqAfter + value.valueText.length,
            valueText: item.valueText,
            line: statementLine,
          });
        }
      }
      continue;
    }

    if (fullPath.length !== 2) {
      if (fullPath.length > 2 && deprecationByKey.has(fullPath.at(-1))) {
        unsupportedReason ??= 'unsupported-loop-control-format';
      }
      continue;
    }
    const targetSegment = currentSection === 'loop_control' ? key.segments[0] : key.segments[1];
    const name = targetSegment.name;
    if (presentKeys.has(name)) duplicateKeys.add(name);
    presentKeys.add(name);
    if (deprecationByKey.has(name)) {
      entries.push({
        kind: 'statement',
        key: name,
        keyStart: targetSegment.start,
        keyEnd: targetSegment.end,
        statementStart,
        statementEnd,
        nextLine,
        valueText: value.valueText,
        line: statementLine,
      });
    }
  }

  for (const keyName of duplicateKeys) {
    if (deprecationByKey.has(keyName) || [...deprecationByKey.values()].some((rule) => rule.replacement === keyName)) {
      unsupportedReason ??= 'duplicate-loop-control-key';
    }
  }

  const issues = entries.map((entry) => {
    const rule = deprecationByKey.get(entry.key);
    const hasReplacement = presentKeys.has(rule.replacement);
    return {
      section: rule.section,
      key: rule.key,
      replacement: rule.replacement,
      action: hasReplacement ? 'remove' : 'rename',
      valuePreview: summarizeValue(entry.valueText),
      line: entry.line,
    };
  });

  return {
    found: issues.length > 0,
    issues,
    entries,
    presentKeys: [...presentKeys],
    ...(unsupportedReason ? { unsupportedReason } : {}),
  };
}

function removeRangeForStatement(entry) {
  return {
    start: entry.statementStart,
    end: entry.nextLine > entry.statementEnd ? entry.nextLine : entry.statementEnd,
    replacement: '',
  };
}

// Preserve comments and formatting with span edits, then independently verify
// the complete TOML document, including quoted/escaped keys and other tables.
function verifiedDocument(text) {
  try {
    return parseToml(text.replace(/^\uFEFF/, ''), { integersAsBigInt: true });
  } catch {
    throw new ConfigRepairError('invalid-toml-syntax');
  }
}

function revisionOf(text) { return createHash('sha256').update(text).digest('hex'); }

export function repairLoopControlToml(source) {
  const inspection = inspectLoopControlToml(source);
  if (inspection.unsupportedReason) {
    throw new ConfigRepairError(inspection.unsupportedReason, 'Cannot safely auto-repair config.toml: ' + inspection.unsupportedReason);
  }
  if (!inspection.found) {
    return { changed: false, text: source, changes: [], issues: [] };
  }
  if (inspection.entries.some((entry) => entry.kind === 'inline')) {
    // Only rewrite inline tables when every action is a key rename; removing from comma-separated inline tables is rewritten via single-line rebuild.
    const inlineEntries = inspection.entries.filter((entry) => entry.kind === 'inline');
    const hasInlineRemove = inlineEntries.some((entry) => {
      const rule = deprecationByKey.get(entry.key);
      return inspection.presentKeys.includes(rule.replacement);
    });
    if (hasInlineRemove) {
      throw new ConfigRepairError('unsupported-loop-control-format', 'Cannot safely remove redundant keys from inline loop_control table');
    }
  }

  const expected = verifiedDocument(source);
  const section = expected.loop_control;
  if (!section || Array.isArray(section) || typeof section !== 'object') throw new ConfigRepairError('unsupported-loop-control-format');
  const present = new Set(Object.keys(section));
  const edits = [];
  const changes = [];
  for (const entry of inspection.entries) {
    const rule = deprecationByKey.get(entry.key);
    if (!Object.hasOwn(section, rule.key)) throw new ConfigRepairError('unsupported-loop-control-format');
    const action = present.has(rule.replacement) ? 'remove' : 'rename';
    if (action === 'rename') section[rule.replacement] = section[rule.key];
    delete section[rule.key];
    changes.push({
      section: rule.section,
      key: rule.key,
      replacement: rule.replacement,
      action,
      valuePreview: summarizeValue(entry.valueText),
      line: entry.line,
    });
    if (action === 'rename') {
      edits.push({ start: entry.keyStart, end: entry.keyEnd, replacement: rule.replacement });
    } else {
      edits.push(removeRangeForStatement(entry));
    }
  }

  edits.sort((left, right) => right.start - left.start || right.end - left.end);
  for (let i = 1; i < edits.length; i += 1) {
    if (edits[i - 1].start < edits[i].end) {
      throw new ConfigRepairError('overlapping-config-edits');
    }
  }

  let next = source;
  for (const edit of edits) {
    next = next.slice(0, edit.start) + edit.replacement + next.slice(edit.end);
  }

  const verified = inspectLoopControlToml(next);
  if (verified.unsupportedReason || verified.found || !isDeepStrictEqual(verifiedDocument(next), expected)) {
    throw new ConfigRepairError('config-repair-verification-failed');
  }
  return { changed: next !== source, text: next, changes, issues: [] };
}

function formatTimestamp(date) {
  const pad = (value) => String(value).padStart(2, '0');
  return [
    date.getFullYear(),
    pad(date.getMonth() + 1),
    pad(date.getDate()),
    '-',
    pad(date.getHours()),
    pad(date.getMinutes()),
    pad(date.getSeconds()),
  ].join('');
}

async function readSafeConfigFile(configDir, maxBytes = maxConfigBytes) {
  const configPath = join(configDir, 'config.toml');
  const dirInfo = await lstat(configDir).catch((error) => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
  if (!dirInfo) return { exists: false, configPath };
  if (dirInfo.isSymbolicLink() || !dirInfo.isDirectory()) {
    throw new ConfigRepairError('unsafe-config-file');
  }
  const info = await lstat(configPath).catch((error) => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
  if (!info) return { exists: false, configPath };
  if (info.isSymbolicLink() || !info.isFile() || info.size > maxBytes) {
    throw new ConfigRepairError('unsafe-config-file');
  }
  const [realDir, realFile] = await Promise.all([realpath(configDir), realpath(configPath)]);
  if (realFile !== join(realDir, 'config.toml')) {
    throw new ConfigRepairError('unsafe-config-file');
  }
  const text = await readFile(configPath, 'utf8');
  if (Buffer.byteLength(text, 'utf8') > maxBytes) {
    throw new ConfigRepairError('unsafe-config-file');
  }
  return { exists: true, configPath, text };
}

async function writeTimestampedBackup(configPath, content, date) {
  const stamp = formatTimestamp(date);
  for (let suffix = 0; suffix < 100; suffix += 1) {
    const candidate = `${configPath}.${stamp}${suffix === 0 ? '' : `-${suffix}`}.bak`;
    try {
      const handle = await open(candidate, 'wx', 0o600);
      try {
        await handle.writeFile(content, 'utf8');
      } finally {
        await handle.close();
      }
      return candidate;
    } catch (error) {
      if (error.code === 'EEXIST') continue;
      throw error;
    }
  }
  throw new ConfigRepairError('backup-creation-failed');
}

// Only expose a content fingerprint to the renderer. Skip repeated reads on focus.
export function configRevisionReader(configDir) {
  const file = join(configDir, 'config.toml');
  let cached;
  return async () => {
    const info = await lstat(file, { bigint: true }).catch(error => {
      if (error.code !== 'ENOENT') throw error;
    });
    if (!info) { cached = undefined; return 'missing'; }
    const stamp = [info.dev, info.ino, info.size, info.mtimeNs, info.ctimeNs].join('/');
    if (cached?.stamp === stamp) return cached.revision;
    const data = await readSafeConfigFile(configDir);
    if (!data.exists) return 'missing';
    parseToml(data.text);
    cached = { stamp, revision: revisionOf(data.text) };
    return cached.revision;
  };
}

export async function inspectKimiConfig({ configDir = kimiDirectory(), maxBytes = maxConfigBytes } = {}) {
  const configPath = join(configDir, 'config.toml');
  try {
    const file = await readSafeConfigFile(configDir, maxBytes);
    if (!file.exists) {
      return { exists: false, configPath, found: false, issues: [] };
    }
    const result = inspectLoopControlToml(file.text);
    const plan = result.found && !result.unsupportedReason ? repairLoopControlToml(file.text) : null;
    return {
      exists: true,
      revision: revisionOf(file.text),
      configPath: file.configPath,
      found: result.found,
      issues: plan?.changes ?? result.issues,
      ...(result.unsupportedReason ? { error: result.unsupportedReason } : {}),
    };
  } catch (error) {
    return {
      exists: true,
      configPath,
      found: false,
      issues: [],
      error: error instanceof ConfigRepairError ? error.code : 'config-read-failed',
    };
  }
}

export async function applyKimiConfigRepair({ configDir = kimiDirectory(), revision, now = () => new Date(), maxBytes = maxConfigBytes } = {}) {
  const file = await readSafeConfigFile(configDir, maxBytes);
  if (!file.exists) {
    return { exists: false, repaired: false, changed: false, configPath: file.configPath, changes: [], issues: [] };
  }
  const plan = repairLoopControlToml(file.text);
  if (!plan.changed) {
    return { exists: true, repaired: false, changed: false, configPath: file.configPath, changes: [], issues: [] };
  }
  if (revision !== undefined && revisionOf(file.text) !== revision) {
    return { exists: true, repaired: false, changed: false, reviewRequired: true };
  }
  const backupPath = await writeTimestampedBackup(file.configPath, file.text, now());
  try {
    await writeAtomic(file.configPath, plan.text, async () => {
      const current = await readSafeConfigFile(configDir, maxBytes);
      if (!current.exists || current.text !== file.text) throw new ConfigRepairError('config-changed');
    });
  } catch (error) {
    if (error.code !== 'config-changed') throw error;
    return { repaired: false, changed: false, reviewRequired: true };
  }
  return {
    exists: true,
    repaired: true,
    changed: true,
    configPath: file.configPath,
    backupPath,
    changes: plan.changes,
    issues: [],
  };
}
