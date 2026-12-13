import { constants } from 'node:fs';
import { lstat, open, realpath } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { measuredFields, unsuccessfulRequest } from '../src/request-metrics.mjs';

const segment = /^[a-z0-9](?:[a-z0-9_-]|\.(?=[a-z0-9_-])){0,127}$/i;
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const tailBytes = 512 * 1024;

// A historical step.end only describes receipt. Cross-check the same request's
// recorded content blocks before using that interval for the composer.
function recordedSpan(lines, endIndex, end) {
  const { event, time } = end;
  if (event.finishReason !== 'end_turn' || event.turnId == null || !Number.isFinite(time) ||
      !Number.isFinite(event.llmStreamDurationMs) || event.llmStreamDurationMs < 750 ||
      !Number.isFinite(event.llmFirstTokenLatencyMs) || event.llmFirstTokenLatencyMs < 0) return;
  let first, last, nextBlock;
  for (let i = endIndex - 1; i >= 0; i--) {
    if (!lines[i].includes(event.uuid)) continue;
    let record;
    try { record = JSON.parse(lines[i]); } catch { return; }
    if (record?.type !== 'context.append_loop_event' || record.agentId !== 'main') continue;
    const part = record.event;
    if (part?.stepUuid !== event.uuid && part?.uuid !== event.uuid) continue;
    if (part.turnId !== event.turnId || part.step !== event.step) return;
    if (part.type === 'step.begin' && part.uuid === event.uuid) {
      if (nextBlock !== 0 || first === undefined || !Number.isFinite(record.time) ||
          first < record.time || Math.abs(first - record.time - event.llmFirstTokenLatencyMs) > 250 ||
          Math.abs(time - last) > 250) return;
      return last - first;
    }
    if (part.type !== 'content.part' || part.stepUuid !== event.uuid ||
        !Number.isSafeInteger(part.block) || (nextBlock !== undefined && part.block !== nextBlock - 1)) return;
    nextBlock = part.block;
    const { startedAt, durationMs, part: content } = part;
    const text = content?.type === 'think' ? content.think : content?.type === 'text' ? content.text : undefined;
    if (typeof text !== 'string') return;
    if (!text) continue;
    if (!Number.isFinite(startedAt) || !Number.isFinite(durationMs) || durationMs < 0 ||
        (first !== undefined && (first - startedAt < 100 || Math.abs(first - startedAt - durationMs) > 100))) return;
    last ??= startedAt + durationMs;
    first = startedAt;
  }
}

export async function readSessionTiming(home, { workspace, session, request, step }) {
  if (!segment.test(workspace ?? '') || !segment.test(session ?? '') || !uuid.test(request ?? '') ||
      !Number.isSafeInteger(step) || step < 1 || /^[\\/]{2}/.test(home)) return null;

  let handle;
  try {
    const root = await realpath(home);
    if (/^[\\/]{2}/.test(root)) return null;
    const file = join(root, 'sessions', workspace, session, 'agents', 'main', 'wire.jsonl');
    const before = await lstat(file, { bigint: true });
    if (!before.isFile() || before.nlink !== 1n || relative(file, await realpath(file)) !== '') return null;
    handle = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    const after = await handle.stat({ bigint: true });
    if (!after.isFile() || after.dev !== before.dev || after.ino !== before.ino || after.nlink !== 1n ||
        relative(file, await realpath(file)) !== '') return null;

    // Keep the read bounded to the recent history of the selected session.
    const size = Number(after.size);
    if (!Number.isSafeInteger(size) || size < 1) return null;
    const buffer = Buffer.alloc(Math.min(size, tailBytes));
    const offset = size - buffer.length;
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, offset);
    const lines = buffer.toString('utf8', 0, bytesRead).split('\n');
    lines.pop(); // Skip a potentially incomplete record at the current end of the file.
    if (offset) lines.shift();
    for (let index = lines.length - 1; index >= 0; index--) {
      const line = lines[index];
      if (!line.includes(request) || !line.includes('"step.end"')) continue;
      let record;
      try { record = JSON.parse(line); } catch { continue; }
      const event = record?.event;
      if (record?.type !== 'context.append_loop_event' || record.agentId !== 'main' ||
          event?.type !== 'step.end' || event.uuid !== request || event.step !== step) continue;
      const output = event.usage?.output;
      const usage = Number.isSafeInteger(output) && output >= 0 ? { output } : {};
      const timing = measuredFields({
        first_token_ms: event.llmFirstTokenLatencyMs,
        server_first_token_ms: event.llmServerFirstTokenMs,
      }, ['first_token_ms', 'server_first_token_ms']);
      const unsuccessful = unsuccessfulRequest({ finish_reason: event.finishReason });
      if (usage.output === undefined && !Object.keys(timing).length && !unsuccessful) return null;
      // This interval measures receipt. The renderer corroborates it against the observed request.
      const streamMs = event.llmStreamDurationMs;
      const contentSpanMs = !unsuccessful && usage.output > 0 ? recordedSpan(lines, index, record) : undefined;
      return {
        usage, timing,
        ...(unsuccessful ? { unsuccessful } : {}),
        ...(contentSpanMs > 0 ? { contentSpanMs } : {}),
        ...(!unsuccessful && usage.output > 0 && Number.isFinite(streamMs) && streamMs > 0 ? { receivedStreamMs: streamMs } : {}),
      };
    }
  } catch (error) {
    if (!['ENOENT', 'ENOTDIR', 'EACCES', 'EPERM', 'ELOOP'].includes(error.code)) throw error;
  } finally {
    await handle?.close();
  }
  return null;
}
