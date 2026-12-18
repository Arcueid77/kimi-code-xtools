import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { nativeControls } from './native-ui.mjs';
import { patchTerminalEntry } from './terminal-entry.mjs';

// Inspect only the installed resources. Do not load modules from the app or run its installer.
function application(bytes) {
  const files = JSON.parse(bytes.toString('utf8', 16, 16 + bytes.readUInt32LE(12))).files;
  const start = 8 + bytes.readUInt32LE(4);
  const read = (item) => {
    const offset = start + Number(item?.offset);
    if (!Number.isSafeInteger(offset) || offset < start || !Number.isSafeInteger(item?.size) ||
        item.size < 1 || offset + item.size > bytes.length) throw new Error('Invalid app archive');
    return bytes.toString('utf8', offset, offset + item.size);
  };
  const controllers = Object.entries(files.out.files).filter(([name]) => /^controller-[\w-]+\.cjs$/.test(name));
  if (controllers.length !== 1) throw new Error('Unrecognized KAP controller');
  return { version: JSON.parse(read(files['package.json'])).version, controller: read(controllers[0][1]) };
}

export function inspectResources(resources) {
  const { version, controller } = application(readFileSync(join(resources, 'app.asar')));
  const assets = join(resources, 'desktop-dist', 'assets');
  const mains = readdirSync(assets).filter(name => /^main-[\w-]+\.js$/.test(name));
  if (mains.length !== 1) throw new Error('Unrecognized renderer entry');
  const main = readFileSync(join(assets, mains[0]), 'utf8');
  const hash = createHash('sha256').update(main).digest('hex');
  const controls = nativeControls(main, file => readFileSync(join(assets, file), 'utf8'));
  const shared = controls?.MenuItem && readFileSync(join(assets, controls.MenuItem.file), 'utf8');
  const start = main.indexOf('prompt:start');
  const send = start >= 0 ? main.slice(start, start + 500) : '';
  const method = send.includes('http.put(`/sessions/') && send.includes('/prompts/${') ? 'PUT' :
    send.includes('http.post(`/sessions/') && main.includes('submitPromptToPath(t,"prompts",') ? 'POST' : null;
  const accepted = [...new Set([...controller.matchAll(/method:`(PUT|POST)`,path:`\/sessions\/\{session_id\}\/prompts(?:\/\{prompt_id\})?`/g)]
    .map(row => row[1]))].sort();
  const refresh = controls?.deviceApi && shared?.includes('applyWorkspaceList') && shared.includes('removalCheckpoint')
    ? 'api' : shared?.includes('loadWorkspaces') ? 'store' : null;
  return { version, hash, method, accepted, refresh,
    steer: controller.includes('method:`POST`,path:`/sessions/{session_id}/steer`'),
    terminal: Boolean(patchTerminalEntry(main)), workspace: controls?.workspaceViews ? 'accessor' :
      shared?.includes('workspacesView') ? 'store' : null, controls: Boolean(controls),
    composer: main.includes('ConversationPane') && main.includes('composer') };
}
