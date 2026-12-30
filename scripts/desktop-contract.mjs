import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { nativeControls } from './native-ui.mjs';
import { patchTerminalEntry } from './terminal-entry.mjs';

// Newer desktops run KAP in a utility process. Follow only the engine's actual
// direct dependencies, never a coincidental route in swagger or bundled docs.
export function kapController(read, legacy) {
  const engine = read('engine.cjs');
  if (!engine) return legacy;
  const imports = (source, prefix) => [...new Set([...source.matchAll(/require\("\.\/([\w-]+\.cjs)"\)/g)]
    .map(match => match[1]).filter(name => name.startsWith(prefix)))];
  const hosts = imports(engine, 'engine-host-');
  if (hosts.length !== 1) throw new Error('Unrecognized KAP engine host');
  const modules = imports(read(hosts[0]), 'src-').map(read)
    .filter(source => /method:\x60(?:POST|PUT)\x60,path:\x60\/sessions\/\{session_id\}\/prompts/.test(source));
  if (modules.length !== 1) throw new Error('Unrecognized KAP engine routes');
  return modules[0];
}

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
  const controller = kapController(name => files.out.files[name] && read(files.out.files[name]), read(controllers[0][1]));
  return { version: JSON.parse(read(files['package.json'])).version, controller,
    preload: files.out.files['preload.cjs'] ? read(files.out.files['preload.cjs']) : '' };
}

export function inspectResources(resources) {
  const { version, controller, preload } = application(readFileSync(join(resources, 'app.asar')));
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
  // A file path bridge alone doesn't imply that Sidebar handles directory drops.
  const folderDrop = preload.includes('getPathForFile') && ['getPathForFile', 'webkitGetAsEntry()?.isDirectory',
    'folderPaths', '"addWorkspacePaths",', 'onAddWorkspacePaths:', '"workspace_drop"']
    .every(token => main.includes(token)) && shared?.includes('.addWorkspace(') === true &&
    (main.includes('addWorkspaceByPath(') || (/\{addWorkspaceByPath:[\w$]+,createWorkspace:/.test(main) &&
      shared.includes('addWorkspaceByPath:')));
  const undo = ['conversation.undoTooltip', 'conversation.undoConfirm', 'undoTurnId', ':undo`,{turn_id:',
    'removed_turn_ids', 'loadComposerForEdit'].every(token => main.includes(token)) &&
    ['mainUndoTarget', '.undoSession(', '"turns.removed"', 'turn_ids'].every(token => shared?.includes(token)) &&
    /\.undo\([\w$]+\.turn_id\)/.test(controller) && controller.includes('removed_turn_ids:');
  const components = ['WorkspaceGroup', 'SessionRow', 'WorkspaceEditDialog', 'SessionListPanel', 'ConversationPane', 'ChatPane'];
  const stores = ['hosts', 'workspaces', 'sessions', 'sessionList', 'files', 'approvals', 'uiPreferences'];
  return { version, hash, method, accepted, refresh,
    sessionUi: components.every(name => main.includes(`__name:"${name}"`)) &&
      stores.every(name => shared?.includes(`"kimi.${name}"`)) && main.includes('turn_index'),
    transport: ['connectEvents(', 'applyHostRecords(', '/proxy', 'abortPrompt('].every(key => main.includes(key)) &&
      ['/api/v1/ws', 'new XMLHttpRequest', 'applySnapshot:'].every(key => shared?.includes(key)) && controller.includes('/healthz'),
    metrics: main.includes('composer-card') && shared?.includes('turn.ended') === true &&
      shared.includes('contextTokens') && shared.includes('contextLimit') &&
      controller.includes('step.end') && controller.includes('llmStreamDurationMs'),
    preview: ['dv-lines-wrap', 'td-body', 'fp-body'].every(key => main.includes(key)) && shared?.includes('__name:"Markdown"') === true,
    folderDrop, undo, cancel: main.includes('cancelSession(') && main.includes('}:cancel`') && controller.includes('include_background'),
    steer: controller.includes('method:`POST`,path:`/sessions/{session_id}/steer`'),
    terminal: preload.includes('createNativeTerminal') && Boolean(patchTerminalEntry(main)),
    tray: preload.includes('setTrayAttention'), workspace: controls?.workspaceViews ? 'accessor' :
      shared?.includes('workspacesView') ? 'store' : null, controls: Boolean(controls),
    composer: main.includes('ConversationPane') && main.includes('composer') };
}
