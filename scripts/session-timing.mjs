import { constants } from 'node:fs';
import { lstat, open, realpath } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { measuredFields, unsuccessfulRequest } from '../src/request-metrics.mjs';

const segment = /^[a-z0-9](?:[a-z0-9_-]|\.(?=[a-z0-9_-])){0,127}$/i;
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const tailBytes = 512 * 1024;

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
    for (const line of lines.reverse()) {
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
      return {
        usage, timing,
        ...(unsuccessful ? { unsuccessful } : {}),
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
