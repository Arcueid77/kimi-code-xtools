import { join } from 'node:path';
import { readJson, writeJson } from './update-state.mjs';
import { firstKinds, measuredFields, measurement, requestSpeed, timingFields, usageFields } from '../src/request-metrics.mjs';

const retention = 30 * 24 * 60 * 60_000;
const maximum = 5000;
const outcomes = new Set(['running', 'completed', 'failed', 'interrupted', 'unknown']);
const kinds = new Set(['turn', 'step', 'delivery', 'revert', 'receipt']);
const id = (value) => typeof value === 'string' && /^[\w.@:+/-]{1,200}$/.test(value);
const label = (value) => typeof value === 'string' ? value.replace(/[\x00-\x1f\x7f]/g, ' ').trim().slice(0, 100) || undefined : undefined;
const timingKinds = new Set(firstKinds);

function timing(value) {
  if (measurement(value?.value) === undefined) return undefined;
  const kind = timingKinds.has(value.kind) ? value.kind : 'legacy';
  return { value: value.value, kind, estimated: kind.startsWith('observed-') || value.estimated === true };
}

function modelTiming(value, kind) {
  if (requestSpeed(value, kind) === undefined) return undefined;
  return { value: value.value, kind, estimated: false, output: value.output };
}

function normalize(value) {
  if (!value || !kinds.has(value.kind) || ![value.account, value.session, value.agent, value.turn].every(id) ||
      (value.space !== undefined && !id(value.space)) || (value.device !== null && !id(value.device)) ||
      (value.kind === 'step' && (!Number.isSafeInteger(value.step) || value.step < 0))) return undefined;
  const { account, space, device, session, agent, kind, turn } = value;
  const usage = measuredFields(value.usage, usageFields);
  const requestedModel = label(value.requestedModel), returnedModel = label(value.returnedModel);
  return {
    account, space, device, session, agent, kind, turn, step: kind === 'step' ? value.step : undefined,
    deviceName: label(value.deviceName), project: label(value.project), model: label(value.model),
    ...(requestedModel && returnedModel ? { requestedModel, returnedModel } : {}),
    at: measurement(value.at), end: measurement(value.end), outcome: outcomes.has(value.outcome) ? value.outcome : undefined,
    reason: id(value.reason) ? value.reason : undefined,
    errorCode: id(value.error?.code) ? value.error.code : undefined, http: Number.isInteger(value.error?.http) ? value.error.http : undefined,
    first: timing(value.first), sentFirst: timing(value.sentFirst),
    stream: modelTiming(value.stream, 'attempt-stream'), attempt: modelTiming(value.attempt, 'attempt-total'),
    timings: measuredFields(value.timings, timingFields), usage,
    usageSources: Object.fromEntries(Object.keys(usage).flatMap((key) => ['debug', 'step'].includes(value.usageSources?.[key])
      ? [[key, value.usageSources[key]]] : [])),
    observedStart: value.observedStart === true || undefined, lateAttach: value.lateAttach === true || undefined,
    compacted: value.compacted === true || undefined,
    compactionCount: Number.isSafeInteger(value.compactionCount) && value.compactionCount > 0 && value.compactionCount <= 1024
      ? value.compactionCount : undefined,
  };
}

const scopeKey = ({ account, space }) => JSON.stringify([account, space ?? null]);
const turnKey = ({ account, space, device, session, agent, turn }) => JSON.stringify([account, space, device, session, agent, turn]);
const recordKey = (row) => JSON.stringify([turnKey(row), row.kind, row.step]);
const defined = (object) => Object.fromEntries(Object.entries(object).filter(([, value]) => value !== undefined));
const better = (left, right) => {
  if (!right) return left;
  if (left && ((!left.estimated && (left.kind === right.kind || left.kind !== 'legacy') && right.estimated) ||
      (left.kind !== 'legacy' && right.kind === 'legacy'))) return left;
  return right;
};

function merge(previous, next, now, replay) {
  const hasResult = previous?.outcome && !['running', 'unknown'].includes(previous.outcome);
  const outcome = hasResult && ['running', 'unknown'].includes(next.outcome) ? previous.outcome : next.outcome ?? previous?.outcome;
  const usage = { ...previous?.usage, ...next.usage };
  const usageSources = { ...previous?.usageSources, ...next.usageSources };
  for (const key of Object.keys(next.usage)) {
    if (previous?.usageSources?.[key] === 'debug' && next.usageSources[key] !== 'debug') {
      usage[key] = previous.usage[key];
      usageSources[key] = 'debug';
    }
  }
  const record = { ...previous, ...defined(next), outcome, usage, usageSources,
    provenance: previous?.provenance === 'live' || !replay ? 'live' : 'replay', recordedAt: previous?.recordedAt ?? now,
    timings: { ...previous?.timings, ...next.timings }, first: better(previous?.first, next.first),
    sentFirst: better(previous?.sentFirst, next.sentFirst), stream: next.stream ?? previous?.stream,
    attempt: next.stream ? next.attempt : previous?.attempt,
  };
  return JSON.stringify(record) === JSON.stringify(previous) ? previous : { ...record, updatedAt: now };
}

export function createRequestHistory(base, now = Date.now) {
  const path = join(base, 'requests.json');
  let queue = Promise.resolve();
  let rows;
  let loading;
  let scopes;
  const writeErrors = new Set();
  const receipts = new Map();

  async function load() {
    if (rows) return rows;
    loading ??= readJson(path).then((saved) => {
      if (saved && (saved.version !== 1 || !Array.isArray(saved.rows))) throw new Error('request-history-unavailable');
      scopes = new Map(Array.isArray(saved?.scopes) ? saved.scopes : []);
      return (rows = new Map((saved?.rows ?? []).map((row) => [recordKey(row), row])));
    }).finally(() => { loading = undefined; });
    return loading;
  }

  function append(values) {
    if (!Array.isArray(values) || values.length > 100) throw new Error('invalid-request-records');
    const batch = values.flatMap((input) => {
      const row = normalize(input);
      return row ? [{ row, replay: input.replay === true }] : [];
    });
    const touched = new Set(batch.map(({ row }) => scopeKey(row)));
    const task = queue.then(async () => {
      const current = await load();
      const next = new Map(current);
      const metadata = new Map(scopes);
      const turns = new Set([...next.values()].filter((row) => row.kind !== 'delivery').map(turnKey));
      const time = now();
      for (const { row, replay } of batch) {
        const key = turnKey(row);
        if (row.kind === 'receipt') {
          const entry = recordKey({ ...row, kind: 'delivery' });
          const existing = next.get(entry);
          if (existing?.outcome === 'unknown') next.set(entry, { ...existing, outcome: 'completed', confirmedAt: row.at ?? time, updatedAt: time });
          receipts.set(entry, row.at ?? time);
          if (receipts.size > 256) receipts.delete(receipts.keys().next().value);
          continue;
        }
        if (row.kind === 'revert') {
          for (const [entry, value] of next) if (turnKey(value) === key && value.kind !== 'delivery') next.set(entry, { ...value, reverted: true });
          continue;
        }
        if (replay && !turns.has(key)) continue;
        if (row.kind !== 'delivery') turns.add(key);
        const entry = recordKey(row);
        if (row.kind === 'delivery' && row.outcome === 'unknown' && receipts.has(entry)) {
          row.outcome = 'completed';
          row.confirmedAt = receipts.get(entry);
        }
        const parent = next.get(recordKey({ ...row, kind: 'turn', step: undefined }));
        if (parent?.reverted) row.reverted = true;
        if (parent?.observedStart) row.observedStart = true;
        const identity = scopeKey(row);
        if (!metadata.has(identity) && !replay) metadata.set(identity, { startedAt: time });
        next.set(entry, merge(next.get(entry), row, time, replay));
      }
      const sorted = [...next.values()].sort((a, b) => (b.at ?? b.recordedAt) - (a.at ?? a.recordedAt));
      const retained = [];
      for (const row of sorted) {
        const expired = (row.at ?? row.recordedAt) < time - retention;
        if (!expired && retained.length < maximum) { retained.push(row); continue; }
        const key = scopeKey(row);
        const info = metadata.get(key) ?? {};
        const reason = expired ? 'expired' : 'evicted';
        metadata.set(key, { ...info, [reason]: (info[reason] ?? 0) + 1 });
      }
      if (JSON.stringify(retained) !== JSON.stringify([...current.values()]) ||
          JSON.stringify([...metadata]) !== JSON.stringify([...scopes])) {
        await writeJson(path, { version: 1, rows: retained, scopes: [...metadata] });
        rows = new Map(retained.map((row) => [recordKey(row), row]));
        scopes = metadata;
      }
      for (const key of touched) writeErrors.delete(key);
    }).catch((error) => {
      for (const key of touched) writeErrors.add(key);
      throw error;
    });
    queue = task.catch(() => {});
    return task;
  }

  async function readDetails(account, space) {
    const saved = await load();
    const cutoff = now() - retention;
    const scope = [...saved.values()].filter((row) => row.account === account && row.space === space && (row.at ?? row.recordedAt) >= cutoff);
    const key = scopeKey({ account, space });
    // The request list hides parent turns that have steps. Carry the turn's
    // distinct event count once, preferring a step that actually compacted.
    const steps = new Map();
    for (const row of scope) if (row.kind === 'step') {
      const key = turnKey(row);
      if (!steps.has(key) || row.compacted) steps.set(key, row);
    }
    const parents = new Map(scope.filter((row) => row.kind === 'turn').map((row) => [turnKey(row), row]));
    return {
      rows: scope.filter((row) => row.kind !== 'turn' || (!steps.has(turnKey(row)) && row.outcome !== 'completed')).map((row) => ({
        ...row, first: timing(row.first), sentFirst: timing(row.sentFirst),
        compactionCount: steps.get(turnKey(row)) === row ? parents.get(turnKey(row))?.compactionCount ?? row.compactionCount : row.compactionCount,
        stream: modelTiming(row.stream, 'attempt-stream'), attempt: modelTiming(row.attempt, 'attempt-total'),
        provenance: row.provenance ?? 'legacy', observedStart: row.observedStart ?? parents.get(turnKey(row))?.observedStart,
      })),
      coverage: {
        ...scopes.get(key), oldestAt: scope.length ? Math.min(...scope.map((row) => row.at ?? row.recordedAt)) : undefined,
        cutoff, maximum, writeFailed: writeErrors.has(key),
      },
    };
  }

  return {
    append, pending: () => queue, readDetails,
    read: async (account, space) => (await readDetails(account, space)).rows,
  };
}
