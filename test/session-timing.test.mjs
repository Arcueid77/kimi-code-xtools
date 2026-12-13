import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { startControlHost } from '../scripts/control-host.mjs';
import { featurePreset, setFeatureMode } from '../src/feature-config.mjs';
import { saveFeatures, setSafeMode } from '../scripts/feature-settings.mjs';
import { readSessionTiming } from '../scripts/session-timing.mjs';
import { bridgeRequest, readHelperEndpoint } from '../scripts/update-state.mjs';

const selection = { workspace: 'wm_local.fixture', session: 'session_fixture',
  request: '07c5b1d6-fdf5-4bd0-962f-0db9616fc5ea', step: 1 };
const other = 'ef095139-2be7-449d-be58-3ccc1ee9cb52';
const timing = { usage: { output: 100 }, timing: { first_token_ms: 110 }, receivedStreamMs: 2_000 };

function event(fields = {}, agentId = 'main') {
  return JSON.stringify({ type: 'context.append_loop_event', agentId, event: {
    type: 'step.end', uuid: selection.request, step: selection.step, usage: { output: 100 },
    llmStreamDurationMs: 2_000, llmFirstTokenLatencyMs: 110, ...fields,
  } }) + '\n';
}

async function fixture(context) {
  const home = await mkdtemp(join(tmpdir(), 'xtools-session-timing-'));
  context.after(() => rm(home, { recursive: true, force: true }));
  const wire = join(home, 'sessions', selection.workspace, selection.session, 'agents', 'main', 'wire.jsonl');
  await mkdir(dirname(wire), { recursive: true });
  return { home, wire };
}

test('reads a bounded, numeric sample from one matching local main-agent request', async (context) => {
  const { home, wire } = await fixture(context);
  const text = [
    event(),
    JSON.stringify({ type: 'turn.prompt', content: 'fixture'.repeat(90_000) }) + '\n',
    event({ usage: { output: 100, inputOther: 1 }, privateField: 'private text' }),
    event({ uuid: other, llmStreamDurationMs: 99 }),
    event({ step: 2, llmStreamDurationMs: 120 }),
    event({ llmStreamDurationMs: 130 }, 'worker'),
    event({ llmStreamDurationMs: 1 }).trimEnd(),
  ].join('');
  await writeFile(wire, text);
  assert.deepEqual(await readSessionTiming(home, selection), timing);
  assert.equal(await readSessionTiming(home, { ...selection, session: 'session_other' }), null);
  assert.equal(await readFile(wire, 'utf8'), text);
});

test('retains output and first response independently and rejects paths outside the selected session', async (context) => {
  const { home, wire } = await fixture(context);
  await writeFile(wire, event({ llmStreamDurationMs: undefined }) + event({ uuid: other, usage: undefined }));
  assert.deepEqual(await readSessionTiming(home, selection), { usage: { output: 100 }, timing: { first_token_ms: 110 } });
  await writeFile(wire, event({ usage: undefined, llmStreamDurationMs: 202 }));
  assert.deepEqual(await readSessionTiming(home, selection), { usage: {}, timing: { first_token_ms: 110 } });
  assert.equal(await readSessionTiming(home, { ...selection, workspace: '../other' }), null);
  assert.equal(await readSessionTiming(home, { ...selection, workspace: selection.workspace + '.' }), null);
  await writeFile(wire, event());
  const alias = join(home, 'sessions', 'wm_link');
  await symlink(join(home, 'sessions', selection.workspace), alias, 'junction');
  assert.equal(await readSessionTiming(home, { ...selection, workspace: 'wm_link' }), null);
});

test('only complete same-request main-agent content timing corroborates a local historical reply', async (context) => {
  const { home, wire } = await fixture(context);
  const line = (time, fields) => JSON.stringify({ type: 'context.append_loop_event', agentId: 'main', time,
    event: { turnId: 9, step: selection.step, ...fields } }) + '\n';
  const begin = line(1_000, { type: 'step.begin', uuid: selection.request });
  const part = { type: 'content.part', stepUuid: selection.request };
  const first = { ...part, block: 0, startedAt: 1_110, durationMs: 800, part: { type: 'think', think: 'fixture' } };
  const last = { ...part, block: 1, startedAt: 1_910, durationMs: 1_200, part: { type: 'text', text: 'private' } };
  const end = line(3_125, { type: 'step.end', uuid: selection.request, finishReason: 'end_turn',
    usage: { output: 100 }, llmStreamDurationMs: 2_000, llmFirstTokenLatencyMs: 110 });
  const blocks = (a, b) => line(1_910, a) + line(3_110, b);
  for (const body of [blocks(first, last), line(3_110, { ...last, block: 0, startedAt: 1_110, durationMs: 2_000 }),
    blocks({ ...first, durationMs: 0, part: { type: 'think', think: '' } }, { ...last, startedAt: 1_110, durationMs: 2_000 })]) {
    await writeFile(wire, begin + body + end);
    assert.deepEqual(await readSessionTiming(home, selection), { ...timing, contentSpanMs: 2_000 });
  }
  for (const malformed of [line(3_110, last), blocks({ ...first, stepUuid: other }, last),
    blocks(first, { ...last, turnId: 8 }), blocks(first, { ...last, block: 2 }),
    blocks(first, { ...last, startedAt: 1_120, durationMs: 1_990 }), blocks(first, { ...last, durationMs: 100 }),
    blocks(first, { ...last, part: { type: 'tool_call' } }), blocks({ ...first, durationMs: 200 }, last)]) {
    await writeFile(wire, begin + malformed + end);
    assert.deepEqual(await readSessionTiming(home, selection), timing);
  }
  await writeFile(wire, begin + 'x'.repeat(530_000) + '\n' + blocks(first, last) + end);
  assert.deepEqual(await readSessionTiming(home, selection), timing);
});

test('returns short receipt intervals as unverified candidates with their original output and first response', async (context) => {
  const { home, wire } = await fixture(context);
  for (const [output, receivedStreamMs] of [[516, 202], [497, 76]]) {
    await writeFile(wire, event({ usage: { output }, llmStreamDurationMs: receivedStreamMs, llmFirstTokenLatencyMs: 870 }));
    assert.deepEqual(await readSessionTiming(home, selection), { usage: { output }, timing: { first_token_ms: 870 }, receivedStreamMs });
  }
});

test('does not supply a speed interval for unsuccessful native requests', async (context) => {
  const { home, wire } = await fixture(context);
  for (const finishReason of ['error', 'interrupted']) {
    await writeFile(wire, event({ finishReason }));
    assert.deepEqual(await readSessionTiming(home, selection), { usage: { output: 100 },
      timing: { first_token_ms: 110 }, unsuccessful: true });
  }
});

test('the timing route follows renderer authentication, the generation switch and safe mode', async (context) => {
  const { home, wire } = await fixture(context);
  await writeFile(wire, event());
  const stateDir = join(home, 'xtools');
  const settings = featurePreset('standard');
  await saveFeatures(stateDir, setFeatureMode(settings, 'metrics.generation', 'off'));
  const service = await startControlHost({ stateDir, timingHome: home, monitorUpdates: false });
  try {
    const endpoint = await readHelperEndpoint(stateDir);
    const path = '/session-timing?' + new URLSearchParams(selection);
    assert.ok((await fetch('http://127.0.0.1:' + endpoint.port + path)).status >= 400);
    assert.equal((await bridgeRequest(endpoint, path)).status, 403);
    await fetch('http://127.0.0.1:' + endpoint.port + '/features', {
      method: 'POST', headers: { origin: 'app://renderer', authorization: 'Bearer ' + endpoint.secret, 'content-type': 'application/json' },
      body: JSON.stringify(setFeatureMode(settings, 'metrics.generation', 'on')),
    });
    assert.deepEqual(await (await bridgeRequest(endpoint, path)).json(), timing);
    await setSafeMode(stateDir, true);
    assert.deepEqual(await (await bridgeRequest(endpoint, path)).json(), { safe: true });
  } finally {
    await service.close();
  }
});
