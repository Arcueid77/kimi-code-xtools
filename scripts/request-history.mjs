import { join } from 'node:path';
import { readJson, writeJson } from './update-state.mjs';

const retention = 30 * 24 * 60 * 60_000;
const maximum = 5000;
const outcomes = new Set(['running', 'completed', 'failed', 'interrupted', 'unknown']);
const kinds = new Set(['turn', 'step', 'delivery', 'revert']);
const fields = ['input_other', 'input_cache_creation', 'input_cache_read', 'output'];
const id = (value) => typeof value === 'string' && /^[\w.@:+/-]{1,200}$/.test(value);
const label = (value) => typeof value === 'string' ? value.replace(/[\x00-\x1f\x7f]/g, ' ').trim().slice(0, 100) || undefined : undefined;
const number = (value) => Number.isFinite(value) && value >= 0 ? value : undefined;
const timing = (value) => number(value?.value) === undefined ? undefined : { value: value.value, estimated: value.estimated === true };

function normalize(value) {
  if (!value || !kinds.has(value.kind) || ![value.account, value.session, value.agent, value.turn].every(id) ||
      (value.space !== undefined && !id(value.space)) || (value.device !== null && !id(value.device)) ||
      (value.kind === 'step' && (!Number.isSafeInteger(value.step) || value.step < 0))) return undefined;
  const { account, space, device, session, agent, kind, turn } = value;
  return {
    account, space, device, session, agent, kind, turn, step: kind === 'step' ? value.step : undefined,
    deviceName: label(value.deviceName), project: label(value.project), model: label(value.model),
    at: number(value.at), end: number(value.end), outcome: outcomes.has(value.outcome) ? value.outcome : undefined,
    reason: id(value.reason) ? value.reason : undefined,
    errorCode: id(value.error?.code) ? value.error.code : undefined, http: Number.isInteger(value.error?.http) ? value.error.http : undefined,
    first: timing(value.first), stream: timing(value.stream),
    usage: Object.fromEntries(fields.flatMap((key) => number(value.usage?.[key]) === undefined ? [] : [[key, value.usage[key]]])),
  };
}

const turnKey = ({ account, space, device, session, agent, turn }) => JSON.stringify([account, space, device, session, agent, turn]);
const recordKey = (row) => JSON.stringify([turnKey(row), row.kind, row.step]);
const defined = (object) => Object.fromEntries(Object.entries(object).filter(([, value]) => value !== undefined));
const better = (left, right) => left && !left.estimated && right?.estimated ? left : right ?? left;

function merge(previous, next, now) {
  const hasResult = previous?.outcome && !['running', 'unknown'].includes(previous.outcome);
  const outcome = hasResult && ['running', 'unknown'].includes(next.outcome) ? previous.outcome : next.outcome ?? previous?.outcome;
  const usage = { ...previous?.usage, ...next.usage };
  return { ...previous, ...defined(next), outcome, usage, recordedAt: previous?.recordedAt ?? now,
    first: better(previous?.first, next.first), stream: better(previous?.stream, next.stream) };
}

export function createRequestHistory(base, now = Date.now) {
  const path = join(base, 'requests.json');
  let queue = Promise.resolve();
  let rows;
  let loading;

  async function load() {
    if (rows) return rows;
    loading ??= readJson(path).then((saved) => {
      if (saved && (saved.version !== 1 || !Array.isArray(saved.rows))) throw new Error('request-history-unavailable');
      return (rows = new Map((saved?.rows ?? []).map((row) => [recordKey(row), row])));
    }).finally(() => { loading = undefined; });
    return loading;
  }

  function append(values) {
    if (!Array.isArray(values) || values.length > 100) throw new Error('invalid-request-records');
    const task = queue.then(async () => {
      const current = await load();
      const next = new Map(current);
      const turns = new Set([...next.values()].filter((row) => row.kind !== 'delivery').map(turnKey));
      const time = now();
      for (const input of values) {
        const row = normalize(input);
        if (!row) continue;
        const key = turnKey(row);
        if (row.kind === 'revert') {
          for (const [entry, value] of next) if (turnKey(value) === key && value.kind !== 'delivery') next.set(entry, { ...value, reverted: true });
          continue;
        }
        if (input.replay === true && !turns.has(key)) continue;
        if (row.kind !== 'delivery') turns.add(key);
        const entry = recordKey(row);
        next.set(entry, merge(next.get(entry), row, time));
      }
      const retained = [...next.values()].filter((row) => (row.at ?? row.recordedAt) >= time - retention)
        .sort((a, b) => (b.at ?? b.recordedAt) - (a.at ?? a.recordedAt)).slice(0, maximum);
      if (JSON.stringify(retained) === JSON.stringify([...current.values()])) return;
      await writeJson(path, { version: 1, rows: retained });
      rows = new Map(retained.map((row) => [recordKey(row), row]));
    });
    queue = task.catch(() => {});
    return task;
  }

  return {
    append, pending: () => queue,
    async read(account, space) {
      const saved = await load();
      const scope = [...saved.values()].filter((row) => row.account === account && row.space === space &&
        (row.at ?? row.recordedAt) >= now() - retention);
      const steps = new Set(scope.filter((row) => row.kind === 'step').map(turnKey));
      return scope.filter((row) => row.kind !== 'turn' || (!steps.has(turnKey(row)) && row.outcome !== 'completed'));
    },
  };
}
