import { execFile } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { nativeControls, nativeImports } from './native-ui.mjs';
import { desktopSupport } from '../src/compatibility.mjs';

// This test runs only for pinned archives. It imports native stores and controls,
// with a local fixture replacing the API bootstrap. It never starts the client.
async function exercise(manifest, boot) {
  const result = document.querySelector('#result');
  try {
    const { createFeatureRuntime } = await import('/src/feature-runtime.mjs');
    const { featurePreset } = await import('/src/feature-config.mjs');
    const { workspaceActionProbe, workspaceLoader } = await import('/src/workspace.mjs');
    const { dropItems, actions } = await import('/test-actions.js');
    const { remoteHost, remoteId } = await import('/src/remote-identity.mjs');
    const { createRemoteSidebar } = await import('/src/remote-sidebar.mjs');
    const native = await import('/assets/' + manifest.MenuItem.file);
    const app = document.querySelector('#app');
    // Use the pinned client's actual ProseMirror schema and DOM serializer.
    // Storage, pane transitions and KAP are synthetic. No live client requests.
    if (native.testSchema) {
      const { matchesHandoffDraft, importCliSession } = await import('/src/cli-import-session.mjs');
      const { createPatchManager } = await import('/src/patch-manager.mjs');
      const root = document.createElement('section');
      const composer = document.createElement('div');
      composer.className = 'composer';
      root.append(composer);
      app.append(root);
      const file = { kind: 'file', attId: 'draft-id', fileId: 'uploaded-id', name: 'session-handoff.md' };
      const doc = native.testSchema.nodeFromJSON({ type: 'doc', content: [
        { type: 'paragraph', content: [{ type: 'text', text: 'First' }] },
        { type: 'paragraph', content: [{ type: 'text', text: '中间' }] },
        { type: 'paragraph', content: [{ type: 'text', text: 'Last' }, { type: 'attachment', attrs: file }] },
      ] });
      const editor = new native.testEditorView(composer, { state: native.testEditorState.create({ doc }) });
      const stored = { version: 1, doc: doc.toJSON(), attachments: [{ ...file }], attachmentOrder: [file.attId] };
      const fixture = { localStorage: { getItem: key => key === 'kimi-web.draft-snapshot.fixture' ? JSON.stringify(stored) : null } };
      const valid = text => matchesHandoffDraft(fixture, 'fixture', { root, editor: editor.dom }, text, file);
      const text = 'First\n中间\nLast';
      if (!valid(text) || valid('First\nLast')) throw new Error('Native handoff document mismatch');
      stored.attachments[0].fileId = 'substitution';
      if (valid(text)) throw new Error('Accepted a different file with the same name');
      editor.destroy();

      let view, snapshot, writes = 0, requests = 0, clicks = 0;
      const transport = Object.assign(new EventTarget(), {
        Blob, FormData, console,
        location: { href: 'app://renderer/?kimi_origin=http://127.0.0.1:8123', pathname: '/' },
        localStorage: { getItem: key => key === 'kimi-web.draft-snapshot.fixture' ? JSON.stringify(snapshot) : null },
        async fetch() {
          requests++;
          return Response.json({ code: 0, data: { prompt_id: 'copy', submitted: true, accepted_as: 'turn' } });
        },
      });
      function mount(value) {
        view?.destroy();
        const box = document.createElement('div');
        box.className = 'composer';
        root.replaceChildren(box);
        const content = value ? [{ type: 'text', text: value }, { type: 'attachment', attrs: file }, { type: 'text', text: ' ' }] : [];
        const doc = native.testSchema.nodeFromJSON({ type: 'doc', content: [{ type: 'paragraph', content }] });
        view = new native.testEditorView(box, { state: native.testEditorState.create({ doc }) });
        root._vnode = { component: { type: { __name: 'ConversationPane' }, props: { sessionId: 'fixture' },
          subTree: { el: root }, exposed: {
            isComposerEmpty: () => !value,
            loadComposerForEdit(text, files) {
              if (files[0]?.fileId !== file.fileId) return false;
              writes++;
              mount(text);
              return true;
            },
          } } };
        if (!value) return;
        const send = document.createElement('button');
        send.className = 'send';
        send.disabled = true;
        send.onclick = () => {
          clicks++;
          void transport.fetch('http://127.0.0.1:8123/api/v1/sessions/fixture/prompts/copy', {
            method: 'PUT', body: JSON.stringify({ metadata: { kimi_code_composer: snapshot },
              content: [{ type: 'text', text: value }, { type: 'file', file_id: file.fileId }] }),
          });
        };
        box.append(send);
        setTimeout(() => { snapshot = { ...stored, doc: doc.toJSON(), attachments: [file] }; }, 25);
        setTimeout(() => { send.disabled = false; }, 80);
      }
      mount();
      const destination = { id: 'fixture', workspaceId: 'to', cwd: '/fixture' };
      const outcome = await importCliSession(transport, root, {
        prepared: { text, mode: 'attachment' }, sourceId: 'from', workspace: 'to', directory: destination.cwd,
        workspaces: { workspaces: [{ id: 'to', root: destination.cwd }] }, sessions: { sessions: [destination] },
        language: 'zh', sendImmediately: true, patches: createPatchManager(transport),
        activeSession: () => destination.id, showChat() {}, openSession(id) { transport.location.pathname = '/sessions/' + id; },
        nativeFetch: async url => Response.json({ code: 0, data: url.pathname.endsWith('/files')
          ? { id: file.fileId, name: file.name } : url.pathname.endsWith('/sessions')
            ? { id: destination.id, workspace_id: 'to', cwd: destination.cwd } : { path: destination.cwd } }),
      });
      if (outcome.status !== 'submitted' || writes !== 1 || clicks !== 1 || requests !== 1) {
        throw new Error('Remounted handoff mismatch ' + [outcome.status, writes, clicks, requests].join('/'));
      }
      view.destroy();
      root.remove();
    }
    const ws = native.testWorkspaces();
    const sessions = native.testSessions();
    const hosts = native.testHosts();
    app.__vue_app__ = { config: { globalProperties: { $pinia: native.testPinia } } };
    const hostId = remoteHost('account', 'device');
    const name = '.kimi-code-xtools-standalone';
    const local = { id: 'fixture', name, kind: 'implicit', root: 'C:/Users/fixture/' + name, additionalDirs: [], sessionCount: 2 };
    const remote = { ...local, id: remoteId(hostId, 'fixture'), hostId, root: '/home/user/' + name };
    ws.fsHome = 'C:/Users/fixture';
    ws.storedActiveWorkspaceId = local.id;
    const network = [window.fetch, window.WebSocket, window.XMLHttpRequest];
    const settings = featurePreset();
    for (const key of Object.keys(settings.features)) settings.features[key] = 'off';
    for (const key of ['metrics.generation', 'chat.reading-width', 'chat.standalone', 'chat.folder-drop']) settings.features[key] = 'on';
    const runtime = createFeatureRuntime(window, app, { ...boot, nativeUi: manifest }, settings);
    await runtime.nativeUi.load();
    // Run the original drop parser, KAP undo method and history reducer. Only
    // the Desktop file bridge, HTTP response and event are synthetic.
    const desktop = { getPathForFile: file => file.path };
    const folder = { kind: 'file', getAsFile: () => ({ path: local.root }), webkitGetAsEntry: () => ({ isDirectory: true }) };
    const file = { ...folder, webkitGetAsEntry: () => ({ isDirectory: false }) };
    const dropped = dropItems({ dataTransfer: { items: [folder, file, folder] } }, desktop.getPathForFile);
    if (dropped.folderPaths.join() !== local.root || dropped.files.length !== 1) throw new Error('Native drop mismatch');
    let writes = 0;
    actions.http = { post: async (path, body) => {
      if (path !== '/sessions/local%20fixture:undo' || body.turn_id !== 'B') throw new Error('Undo target mismatch');
      writes++;
      return { removed_turn_ids: ['B', 'C'] };
    } };
    const removed = await actions.undoSession('local fixture', 'B');
    const history = { turns: ['A', 'B', 'C'].map(turn_id => ({ turn_id })) };
    const after = native.testReduce(history, { type: 'turns.removed', turn_ids: removed });
    if (writes !== 1 || after.turns.length !== 1 || after.turns[0].turn_id !== 'A') throw new Error('Native undo mismatch');
    const reads = [];
    native.testInit({ ...actions, listWorkspaces: async () => [remote, local], listModels: async () => [],
      deviceApi: id => ({
        async getMeta() { reads.push([id, 'meta']); return { capabilities: {} }; },
        async getAuth() { reads.push([id, 'auth']); return { modelsReady: true }; },
      }),
    });
    const snapshot = async status => {
      hosts.applySnapshot([{ id: hostId, name: 'Demo', status, enabled: true }]);
      await Promise.resolve();
    };
    await snapshot('disconnected');
    if (reads.length) throw new Error('Read from an offline host');
    await snapshot('ready');
    await snapshot('ready');
    await snapshot('disconnected');
    await snapshot('ready');
    if (reads.some(([id]) => id !== hostId) || reads.map(([, name]) => name).sort().join() !== 'auth,auth,meta,meta') {
      throw new Error('Host probe or reconnect contract changed');
    }
    const context = { workspaces: ws, sessions, api: runtime.nativeUi.deviceApi, desktop, origin: location.origin };
    for (const action of ['chat.folder-drop', 'chat.rewind']) {
      const probe = workspaceActionProbe(action, { ...boot, nativeUi: manifest }, context);
      const expected = boot.reviewed ? 'superseded' : 'unsupported';
      if (probe.state !== expected) throw new Error(action + ' ' + probe.reason);
    }
    const load = workspaceLoader(ws, runtime.nativeUi);
    if (!load || typeof hosts.load !== 'function' || !runtime.nativeUi.available) throw new Error('Native controls or refresh missing');
    if (!ws.loadWorkspaces) {
      await load(() => true);
      if (!ws.workspaces.some(item => item.id === remote.id)) throw new Error('Lost remote project');
    }
    for (const lang of ['zh', 'en', 'zh']) {
      ws.workspaces = [{ ...local }, { ...remote }];
      document.documentElement.lang = lang;
      runtime.renderStandalone();
      const view = runtime.workspaceView();
      const project = view.items.find(x => x.id === local.id);
      document.querySelector('.ws-name').textContent = project.name;
      document.querySelector('.ui-menu-item__description').textContent = project.shortPath;
      runtime.renderStandalone();
      const menu = app.querySelector('.xtools-no-project');
      const label = lang === 'zh' ? '不关联项目' : 'No project';
      if (ws.workspaces.some(item => item.name !== (lang === 'zh' ? '无项目会话' : 'No project')) ||
          menu?.getAttribute('aria-pressed') !== 'true' || menu.textContent.trim() !== label ||
          app.querySelector('.xtools-standalone-label')?.textContent !== label ||
          view.activeId !== local.id || view.ordered?.length !== 2) throw new Error('Project selection failed for ' + lang);
    }
    // Exercise the native button/field components against a collapsed host.
    // Keep the picker independent from the native SSH and local defaults.
    app.__vue_app__._context = { provides: {} };
    if (boot.icons) {
      const icons = await import('/assets/' + manifest.Icon.file);
      app.__vue_app__._context.provides[icons[boot.icons.key]] = name => icons[boot.icons.lookup](name)?.component;
    }
    for (const href of ['/native.css', '/src/styles.css']) {
      const styles = document.createElement('link');
      styles.rel = 'stylesheet';
      styles.href = href;
      await new Promise((resolve, reject) => {
        styles.onload = resolve;
        styles.onerror = () => reject(new Error('Cannot load ' + href));
        document.head.append(styles);
      });
    }
    const panel = document.createElement('div');
    panel.className = 'session-list-panel';
    const list = document.createElement('div');
    list.className = 'sessions';
    panel.append(list);
    app.append(panel);
    // Inspect every feature, including those disabled by default, without
    // starting them. Keep the real Pinia stores and component implementations.
    for (const load of [native.testFiles, native.testAuth, native.testSessionViews, native.testModels]) load();
    if (boot.tray && manifest.sessionViews) {
      const { trayCounts, trayInput } = await import('/src/tray-attention.mjs');
      const projection = runtime.nativeUi.sessionViews;
      const previous = sessions.sessions;
      const updatedAt = '2026-01-01T12:00:00.000Z';
      const remoteChat = remoteId(hostId, 'pending');
      const recent = { id: 'tray-test', title: 'Recent', workspaceId: local.id, cwd: local.root, updatedAt };
      try {
        sessions.sessions = [recent, { ...recent, id: remoteChat, title: 'Review', hostId,
          workspaceId: remote.id, cwd: remote.root, pendingInteraction: 'approval' }];
        const input = trayInput(key => native.testPinia._s.get(key), projection, runtime.workspaceView().items);
        const data = trayCounts(...input, [{ hostId, name: 'Demo', status: 'ready', rows: [
          { id: remoteChat, kind: 'approval', title: 'Review', at: Date.parse(updatedAt) },
        ] }]);
        if (data.recentItems.length !== 1 || data.recentItems[0].sessionId !== recent.id ||
            data.recentItems[0].workspaceName !== '无项目会话' || data.recentItems[0].updatedAt !== updatedAt ||
            data.approvals !== 1 || data.items[0]?.sessionId !== remoteChat || !data.items[0].title.includes('Demo')) {
          throw new Error('Native tray projection mismatch: ' + JSON.stringify(data));
        }
      } finally { sessions.sessions = previous; }
    }
    if (native.testSchema) {
      const { localQueue, installQuotaContinue } = await import('/src/quota-continue.mjs');
      const prompt = native.testPrompt();
      const approvals = native.testApprovals();
      const connection = native.testConnection();
      if (localQueue('fixture', prompt, approvals) !== 'empty' || typeof connection.connected !== 'boolean' ||
          !Number.isSafeInteger(connection.connectionGeneration)) throw new Error('Unverified continuation queue or connection');
      // Chromium may produce a trusted change event for an untrusted click. Never arm via script.
      const scope = (await import('/src/feature-manager.mjs')).createScope();
      const pane = document.createElement('section');
      pane.innerHTML = '<div class="composer"><div class="ProseMirror" contenteditable="true"></div></div>';
      app.append(pane);
      pane._vnode = { component: { type: { __name: 'ConversationPane' }, props: { sessionId: 'fixture' },
        subTree: { el: pane }, exposed: { isComposerEmpty: () => true, loadComposerForEdit: () => false } } };
      const row = { id: 'fixture', lastTurnReason: 'failed', pendingInteraction: 'none' };
      const stores = { 'kimi.sessions': { activeSessionId: row.id, sessions: [row] }, 'kimi.prompt': prompt,
        'kimi.approvals': approvals, 'kimi.connection': connection };
      window.history.replaceState({}, '', '/sessions/fixture');
      const draw = installQuotaContinue(window, pane, { scope, store: key => stores[key], remote: {},
        identity: () => ({ account: 'mock' }), language: () => document.documentElement.lang, workspaceOpen: () => false });
      draw();
      draw();
      const input = pane.querySelector('.xtools-quota-continue input');
      if (!input || input.checked || input.disabled || pane.querySelectorAll('.xtools-quota-continue').length !== 1) {
        throw new Error('Continuation must be opt-in and mounted once');
      }
      input.click();
      if (input.checked) throw new Error('Synthetic quota activation');
      row.pendingInteraction = 'approval';
      draw();
      if (input.isConnected) throw new Error('Quota control visible during approval');
      await scope.dispose();
      pane.remove();
      window.history.replaceState({}, '', '/');
    }
    const desktopApi = { ...desktop };
    if (boot.terminal) desktopApi.createNativeTerminal = () => {};
    if (boot.tray) desktopApi.setTrayAttention = () => {};
    let simulateDesktop = false;
    const probeWindow = new Proxy(window, {
      get(target, key) {
        if (key === 'kimiDesktop') return desktopApi;
        if (['clearTimeout', 'setTimeout', 'setInterval', 'clearInterval', 'requestAnimationFrame', 'cancelAnimationFrame',
          'getComputedStyle', 'addEventListener', 'removeEventListener'].includes(key)) return target[key].bind(target);
        if (key === 'location' && simulateDesktop) return { href: 'app://renderer/?kimi_origin=http://127.0.0.1' };
        return target[key];
      },
    });
    const catalog = createFeatureRuntime(probeWindow, app, { ...boot, nativeUi: manifest }, settings);
    await catalog.nativeUi.load();
    simulateDesktop = true;
    catalog.control.workflowStatus = async () => ({ secure: true });
    for (const id of Object.keys(settings.features)) {
      const result = await catalog.implementations[id].probe();
      const workspaceAction = id === 'chat.rewind' || id === 'chat.folder-drop';
      const expected = id === 'chat.parallel' && !(boot.reviewed && /^1\.(?:[89]|[1-9]\d)\./.test(boot.desktopVersion)) ? 'unsupported'
        : workspaceAction ? (boot.reviewed ? 'superseded' : 'unsupported')
        : id === 'remote.core' ? 'degraded' : 'supported';
      if (result.state !== expected || (id === 'remote.core' && result.reason !== 'waiting-for-bridge')) {
        throw new Error(id + ' probe: ' + result.state + ' ' + result.reason);
      }
    }
    await catalog.close();
    const otherHost = remoteHost('account', 'other');
    const devices = [{ id: 'device', name: 'Demo', hostId, selected: true, status: 'online' },
      { id: 'other', name: 'Other', hostId: otherHost, selected: true, status: 'online' }];
    // A reactive fixture for SessionListPanel's per-project state. The controls
    // must update even when a native project changes without a sidebar repaint.
    const h = (await import('/assets/' + manifest.vnode.file))[manifest.vnode.symbol];
    const createApp = (await import('/assets/' + manifest.createApp.file))[manifest.createApp.symbol];
    const sibling = { ...remote, id: remoteId(hostId, 'another') };
    const other = { ...remote, id: remoteId(otherHost, 'fixture'), hostId: otherHost };
    const WorkspaceGroup = {
      __name: 'WorkspaceGroup', props: ['group', 'isCollapsed'], emits: ['groupClick'],
      render() {
        const { id, name } = this.group.workspace;
        return h('div', { class: 'group' }, [h('div', { class: ['gh', { collapsed: this.isCollapsed(id) }],
          onClick: e => this.$emit('groupClick', id, e) }, name)]);
      },
    };
    const nativePanel = createApp({
      data: () => ({ closed: new Set([sibling.id, local.id]) }),
      render() {
        return [local, remote, other, sibling].map(workspace => h('div', { 'data-ws-id': workspace.id, key: workspace.id },
          [h(WorkspaceGroup, { group: { workspace }, isCollapsed: id => this.closed.has(id),
            onGroupClick: id => this.closed.has(id) ? this.closed.delete(id) : this.closed.add(id) })]));
      },
    });
    const projects = nativePanel.mount(list);
    let added;
    let located;
    const browsed = [];
    const adapter = {
      describe: () => ({ devices, snapshots: new Map(), inventory: { account: 'account' } }),
      projectBrowser: (host) => ({
        async browse(path = '/home') {
          browsed.push([host, path]);
          return { path, entries: path === '/home' ? [{ name: 'Demo', path: '/home/Demo' }] : [] };
        },
        async add(path) { added = [host, path]; return remote.id; },
      }),
    };
    app._vnode = { component: { type: { __name: 'SessionListPanel' }, subTree: list._vnode,
      exposed: { locateWorkspace(id) { located = id; } } } };
    const sidebar = createRemoteSidebar(adapter, {
      nativeUi: runtime.nativeUi, language: () => document.documentElement.lang, activeSession: () => undefined,
      schedule: () => sidebar.render(app), store: (id) => id === 'kimi.workspaces' ? ws : undefined,
    });
    const tick = () => new Promise((resolve) => setTimeout(resolve, 16));
    sidebar.render(app);
    await tick();
    const heading = list.querySelector('[data-xtools-host]');
    const line = heading.closest('.xtools-rc-host-line');
    line.style.inlineSize = '218px';
    const toggle = line.querySelector('.xtools-rc-toggle-projects');
    if (!toggle?.getAttribute('aria-label')?.includes('折叠全部项目会话 · Demo') ||
        (boot.icons && !toggle.querySelector('svg')) || toggle.nextElementSibling !== line.querySelector('.xtools-rc-new-project') ||
        line.scrollWidth > line.clientWidth + 1) throw new Error('Host toggle missing or misplaced');
    toggle.focus();
    toggle.click();
    await tick();
    if (!projects.closed.has(remote.id) || !projects.closed.has(sibling.id) || !projects.closed.has(local.id) ||
        projects.closed.has(other.id) || heading.getAttribute('aria-expanded') !== 'true' ||
        !toggle.getAttribute('aria-label').includes('展开全部项目会话') || document.activeElement !== toggle) {
      throw new Error('Host collapse changed another group or lost focus');
    }
    document.documentElement.lang = 'en';
    sidebar.render(app);
    await tick();
    if (!toggle.getAttribute('aria-label').includes('Expand all projects')) throw new Error('Missing English expand label');
    toggle.click();
    await tick();
    if (projects.closed.size !== 1 || !projects.closed.has(local.id) ||
        !toggle.getAttribute('aria-label').includes('Collapse all projects')) throw new Error('Host expand scope mismatch');
    for (const row of list.querySelectorAll('[data-xtools-rc-host-row="' + hostId + '"] .gh')) row.click();
    await tick();
    if (!toggle.getAttribute('aria-label').includes('Expand all projects')) throw new Error('Stale project toggle');
    heading.click();
    await tick();
    if (line.querySelector('.xtools-rc-toggle-projects')) throw new Error('Project toggle exposed on hidden rows');
    for (const lang of ['zh', 'en']) {
      document.documentElement.lang = lang;
      sidebar.render(app);
      await tick();
      const button = list.querySelector('.xtools-rc-new-project');
      if (!button.getAttribute('aria-label')?.includes(lang === 'zh' ? '新建项目' : 'New project')) throw new Error('Missing project label');
      button.click();
      await tick();
      const dialog = document.querySelector('.xtools-rc-project-dialog[open]');
      if (!dialog?.querySelector('h2').textContent.includes('Demo') || heading.getAttribute('aria-expanded') !== 'false') {
        throw new Error('Remote project picker changed the wrong state');
      }
      dialog.querySelector('.xtools-rc-folders button').click();
      await tick();
      if (dialog.querySelector('input').value !== '/home/Demo') throw new Error('Remote directory navigation failed');
      if (lang === 'zh') {
        const field = dialog.querySelector('input');
        const count = browsed.length;
        field.value = '/home';
        field.dispatchEvent(new Event('input', { bubbles: true }));
        await tick();
        field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
        await tick();
        if (browsed.length !== count + 1 || browsed[count][0] !== hostId || browsed[count][1] !== '/home' ||
            !dialog.querySelector('.xtools-rc-folders button')) throw new Error('Native path input did not browse once on Enter');
      }
      dialog.querySelector(lang === 'zh' ? 'footer button:first-child' : 'footer button:last-child').click();
      await tick();
      if (dialog.isConnected || (lang === 'zh' && added)) throw new Error('Remote picker did not close cleanly');
    }
    if (added?.[0] !== hostId || added[1] !== '/home/Demo' || located !== remote.id || heading.getAttribute('aria-expanded') !== 'true') {
      throw new Error('Remote project was not revealed on its host');
    }
    sidebar.dispose(app);
    nativePanel.unmount();

    // Real native buttons and switches, without loading any user settings.
    const shell = document.createElement('div');
    shell.className = 'app-shell';
    shell.innerHTML = '<div class="app" style="display:block"></div>';
    app.append(shell);
    for (const [lang, theme, width] of [['en', 'light', 352], ['zh', 'dark', 960]]) {
      document.documentElement.lang = lang;
      document.documentElement.dataset.colorScheme = theme;
      shell.firstChild.style.width = width + 'px';
      for (const view of ['settings', 'features', 'diagnostics']) {
        runtime.workspacePage.show(view);
        await tick();
        const page = shell.querySelector('.xtools-workspace');
        const selected = page.querySelector('nav [aria-current="page"]');
        if (selected?.dataset.xtoolsView !== view || !selected.classList.contains('ui-button--md') ||
            page.scrollWidth > page.clientWidth + 1) throw new Error('Workspace navigation or overflow: ' + view + ' ' + lang);
        if (view === 'settings' && runtime.nativeUi.has('Switch') &&
            !page.querySelector('#xtools-workflow-field-compact')?.parentElement.querySelector('button.ui-switch')) {
          throw new Error('Missing native compact switch');
        }
        if (view === 'features') {
          const preset = page.querySelector('.xtools-feature-actions select');
          const labels = lang === 'zh' ? '推荐|本机增强|自定义' : 'Recommended|Local only|Custom';
          if ([...preset.options].map(o => o.text).join('|') !== labels) throw new Error('Unexpected presets: ' + lang);
          const search = page.querySelector('.xtools-feature-search input');
          if (!search.placeholder || parseFloat(getComputedStyle(search).paddingInlineStart) < 32) throw new Error('Search icon overlap');
          search.value = 'chat.advisor';
          search.dispatchEvent(new Event('input'));
          if (!page.querySelector('[data-xtools-feature="chat.advisor"]').getClientRects().length) throw new Error('Feature search hid the requested control');
          search.value = '';
          search.dispatchEvent(new Event('input'));
        }
      }
    }
    runtime.workspacePage.dispose();

    // Opt in with the real Quick start button. Only local history should start.
    for (const [lang, label] of [['zh', '开启并搜索'], ['en', 'Enable and search']]) {
      document.documentElement.lang = lang;
      const clean = featurePreset();
      for (const key in clean.features) clean.features[key] = 'off';
      const start = createFeatureRuntime(probeWindow, app, { ...boot, nativeUi: manifest }, clean);
      await start.nativeUi.load();
      let saved;
      start.control.save = async value => ({ settings: saved = value });
      start.control.settings = async () => ({ settings: saved ?? clean });
      start.workspacePage.show('overview');
      await tick();
      const shortcut = shell.querySelector('[data-action="parallel-settings"]');
      if (shortcut?.textContent.trim() !== (lang === 'zh' ? '设置并行实现' : 'Parallel settings')) {
        throw new Error('Missing Parallel settings shortcut: ' + lang);
      }
      shortcut.click();
      await tick();
      const mode = document.activeElement;
      if (!mode?.matches('select.xtools-feature-select') || mode.value !== 'off' ||
          mode.getAttribute('aria-label') !== (lang === 'zh' ? '并行实现' : 'Parallel') ||
          !mode.getClientRects().length || saved) throw new Error('Parallel shortcut must only focus its setting');
      start.workspacePage.show('overview');
      await tick();
      const enable = shell.querySelector('[data-guide="local-search"]');
      if (enable?.textContent.trim() !== label || saved) throw new Error('Missing search opt-in: ' + lang);
      enable.click();
      await tick();
      const input = shell.querySelector('[data-xtools-section="local-search"] input');
      if (Object.values(saved?.features ?? {}).filter(mode => mode !== 'off').length !== 1 ||
          !start.manager.active('chat.full-search') || !input?.getClientRects().length || document.activeElement !== input) {
        throw new Error('Quick start did not enable and focus local search: ' + lang);
      }
      start.workspacePage.dispose();
      await start.close();
    }
    shell.remove();

    const { createScope } = await import('/src/feature-manager.mjs');
    const { installPreviewTools } = await import('/src/preview-tools.mjs');
    const findScope = createScope();
    const preview = document.createElement('div');
    preview.className = 'global-preview open';
    preview.innerHTML = '<div class="pt-body"><div class="td panel-file-head" style="width:220px">' +
      '<div class="panel-file-head-actions"></div><div class="td-body" data-file-path="demo">' +
      '<span class="hl-text">demo</span></div></div></div>';
    app.append(preview);
    const find = installPreviewTools(window, app, { nativeUi: runtime.nativeUi, scope: findScope,
      language: () => document.documentElement.lang, activeSession: () => 'demo' });
    find();
    preview.querySelector('.xtools-preview-trigger button').click();
    await tick();
    const searchBar = preview.querySelector('.xtools-preview-find');
    const findActions = [...searchBar.querySelectorAll('button')];
    if (findActions.length !== 3 || findActions.some(el => !el.getAttribute('aria-label')) ||
        searchBar.scrollWidth > searchBar.clientWidth || searchBar.querySelector('input').clientWidth < 100) {
      throw new Error('Narrow diff controls');
    }
    findActions.at(-1).click();
    await tick();
    if (!searchBar.hidden || !document.activeElement.closest('.xtools-preview-trigger')) throw new Error('Diff focus restore');
    await findScope.dispose();
    preview.remove();
    // Exercise the composer slot against the client stylesheet. No live session or model.
    {
      const { createTpsStrip, generationReadout } = await import('/src/tps-strip.mjs');
      const metrics = createScope();
      const dock = document.createElement('div');
      dock.innerHTML = '<div class="sc-composer"><div class="composer"><div class="composer-card"></div></div></div>' +
        '<div class="composer"><div class="composer-card"><div class="toolbar-right">' +
        '<button class="ctx-group" aria-haspopup="dialog"></button></div></div><div class="composer-footer"></div></div>';
      dock.style.cssText = 'position:fixed;left:10px;bottom:20px;width:720px';
      app.append(dock);
      const main = dock.lastElementChild;
      const render = createTpsStrip(dock, metrics);
      const sample = { tps: 50, streamMs: 2000, tokens: 100, firstTokenMs: 3500, cacheHitRate: 0 };
      const meter = { history: () => [sample], live: () => undefined, running: () => false };
      const update = lang => render({ ...generationReadout(meter, 'active', lang),
        contextTokens: 27136, contextLimit: 1048576 }, lang);
      update('zh');
      update('zh');
      const strip = main.querySelector('.composer-card + .xtools-tps');
      if (!strip || !strip.nextElementSibling.matches('.composer-footer') || dock.querySelectorAll('.xtools-tps').length !== 1 ||
          [...strip.querySelectorAll('[data-field]')].map(el => el.textContent).join('|') !== 'TTFT 3.5s|50 tok/s|26.5K|缓存命中 0%' ||
          Math.abs(strip.getBoundingClientRect().left + strip.clientWidth / 2 - 370) > 1) throw new Error('Composer metric placement');
      const pin = strip.querySelector('[data-icon="time"]');
      const tooltip = strip.querySelector('[role="tooltip"]');
      pin.focus();
      pin.click();
      if (getComputedStyle(tooltip).visibility !== 'visible' || !tooltip.textContent.includes('50 TPS')) throw new Error('TPS detail');
      // A visible tooltip can still be painted behind the new-chat card.
      // Sample their actual overlap, temporarily enabling pointer hit testing.
      const inputCard = main.firstElementChild;
      inputCard.style.height = '140px';
      tooltip.style.pointerEvents = 'auto';
      for (const draft of [false, true]) {
        main.classList.toggle('empty-composer', draft);
        if (draft && boot.emptyComposerScope) main.setAttribute(boot.emptyComposerScope, '');
        const tip = tooltip.getBoundingClientRect();
        const box = inputCard.getBoundingClientRect();
        const x = tip.left + tip.width / 2;
        const top = Math.max(tip.top, box.top), bottom = Math.min(tip.bottom, box.bottom);
        if (bottom <= top || !tooltip.contains(document.elementFromPoint(x, (top + bottom) / 2))) {
          throw new Error('TPS tooltip behind ' + (draft ? 'new chat' : 'chat') + ' card: ' +
            getComputedStyle(tooltip).zIndex + '/' + getComputedStyle(inputCard).zIndex);
        }
      }
      tooltip.style.removeProperty('pointer-events');
      if (getComputedStyle(tooltip).pointerEvents !== 'none') throw new Error('TPS tooltip blocks editor');
      pin.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      if (getComputedStyle(tooltip).visibility !== 'hidden') throw new Error('TPS dismiss');
      let opens = 0;
      main.querySelector('.ctx-group').onclick = () => opens++;
      strip.querySelector('[data-icon="database"]').click();
      if (opens !== 1) throw new Error('Native context inspector');
      main.firstElementChild.replaceWith(main.firstElementChild.cloneNode(false));
      dock.style.width = '254px';
      update('en');
      if (main.querySelector('.composer-card + .xtools-tps') !== strip || !strip.querySelector('[data-icon="database"]').disabled ||
          !strip.textContent.includes('Cache hit 0%')) throw new Error('Native ring fallback or metric localization');
      if (strip.scrollWidth > main.clientWidth + 1) throw new Error('Narrow metrics ' +
        [strip.scrollWidth, strip.clientWidth, main.clientWidth, tooltip.clientWidth].join('/'));
      await metrics.dispose();
      if (dock.querySelector('.xtools-tps')) throw new Error('Residual TPS strip');
      dock.remove();
    }
    // Recreate the feature manager on the same document and Pinia instance.
    for (const instance of [runtime, null]) {
      const active = instance ?? createFeatureRuntime(window, app, { ...boot, nativeUi: manifest }, settings);
      await active.nativeUi.load();
      await active.manager.reconcile();
      active.renderStandalone();
      if (!app.hasAttribute('data-xtools-wide-reader') || app.querySelectorAll('.xtools-no-project').length !== 1 ||
          window.WebSocket === network[1]) throw new Error('Missing or duplicate hot mount');
      await active.close();
      if (app.hasAttribute('data-xtools-wide-reader') || app.querySelector('.xtools-no-project') ||
          [window.fetch, window.WebSocket, window.XMLHttpRequest].some((fn, i) => fn !== network[i])) {
        throw new Error('Residual UI or network hook');
      }
    }
    // Exercise real form validation and the Fetch observer without contacting
    // an account, session or provider. Only a new main prompt may start a review.
    const { mountAdvisors } = await import('/src/advisor-panel.mjs');
    const { createPatchManager } = await import('/src/patch-manager.mjs');
    const scope = createScope();
    const composer = document.createElement('div');
    composer.className = 'composer';
    composer.style.cssText = 'position:fixed;bottom:12px;right:12px';
    composer.innerHTML = '<div class="ProseMirror" contenteditable="true"></div><div class="toolbar-right"><button class="send">Send</button></div>';
    const sideComposer = document.createElement('div');
    sideComposer.className = 'sc-composer';
    sideComposer.append(composer.cloneNode(true));
    app.append(sideComposer);
    app.append(composer);
    if (boot.reviewed && !/^1\.[67]\./.test(boot.desktopVersion)) {
      // A background reload can suspend both the first animation frame and resize notifications.
      const background = new Proxy(probeWindow, {
        get(target, key) {
          if (key === 'requestAnimationFrame') return () => 1;
          if (key === 'cancelAnimationFrame') return () => {};
          if (key === 'ResizeObserver') return undefined;
          if (key === 'location') return new URL(target.location.href);
          return target[key];
        },
      });
      const defaults = featurePreset();
      if (defaults.features['chat.parallel'] !== 'off') throw new Error('Parallel must require opt-in');
      for (const id in defaults.features) defaults.features[id] = id === 'chat.parallel' ? 'on' : 'off';
      const resumed = createFeatureRuntime(background, app, { ...boot, nativeUi: manifest }, defaults);
      await resumed.nativeUi.load();
      let evidence, reads = 0, requests = 0;
      resumed.control.requestIdentity = async () => ({ account: 'account' });
      resumed.control.settings = async () => ({ settings: defaults });
      resumed.control.report = async data => { evidence = data.features['chat.parallel'].evidence; };
      resumed.control.parallel = async ({ action }) => {
        if (action === 'recent') { reads++; return { runs: [] }; }
        requests++;
      };
      resumed.start();
      await tick();
      if (evidence !== 'parallel-trigger-visible' || !composer.querySelector('.xtools-parallel-trigger') || requests || reads > 1) {
        throw new Error('Parallel unavailable after background reload: ' + evidence);
      }
      await resumed.close();
      if (app.querySelector('.xtools-parallel-trigger')) throw new Error('Residual Parallel entry');
      const { mountParallel } = await import('/src/parallel-panel.mjs');
      // 1.9 projects omit kind in the Vue projection. An empty parent is
      // missing from has_prompt lists while old candidate sessions are not.
      {
        const runScope = createScope();
        const runId = crypto.randomUUID(), copyId = crypto.randomUUID();
        const parent = 'session_origin', child = 'session_child';
        const run = { id: runId, parent, workspace: 'home', task: 'Review rendering performance in the project',
          created: 200, count: 2, phase: 'failed', error: 'unknown', children: [
            { id: copyId, label: 'A', model: 'model-with-long-name-for-small-panels', session: child, copy: true, state: 'unknown' },
            { id: crypto.randomUUID(), label: 'B', model: 'model', state: 'passed' },
          ] };
        const main = { id: 'home', kind: 'implicit', name: 'No project', root: '/home/demo' };
        const scratch = { id: 'copy', kind: 'implicit', name: copyId, sessionCount: 1,
          root: '/home/.kimi-xtools-parallel/' + runId + '/' + copyId };
        const entry = { id: child, title: 'Parallel · A · ' + runId.slice(0, 8), workspaceId: scratch.id };
        const workspaces = [main, scratch];
        const ordered = workspaces.map(({ kind, ...w }) => ({ ...w, shortPath: w.root }));
        const option = document.createElement('button');
        option.className = 'ws-row';
        option.dataset.xtoolsWorkspace = scratch.id;
        app.querySelector('.ws-list').append(option);
        const group = {
          __name: 'WorkspaceGroup', props: ['group', 'visibleLimit'], emits: ['expand'],
          render() {
            return h('div', { class: 'group' }, [
              h('div', { class: 'gh' }, this.group.workspace.name),
              h('div', { class: 'group-sessions' }, [...this.group.sessions.slice(0, this.group.limit).map(s =>
                h('div', { key: s.id, 'data-session-id': s.id, class: s.id === active ? 'se on' : 'se' }, [h('div', { class: 'row-main' }, [
                  h('span', { class: 'lead' }), h('div', { class: 'left' }, [h('span', { class: 't' }, s.title)]),
                ])])), this.group.hasMore && h('div', { class: 'show-more-row' }, 'More')]),
            ]);
          },
        };
        const tree = createApp({
          data: () => ({ replace: 0, withParent: false, title: 'Parallel', limit: 5, olderAt: 100, paged: false, more: true }),
          render() {
            const rows = [{ id: 'new', title: 'New', updatedAt: 300 },
              ...(this.withParent ? [{ id: parent, title: this.title, updatedAt: run.created }] : []),
              { id: 'old', title: 'Old', updatedAt: this.olderAt }];
            return ordered.map(workspace => h('div', { key: workspace.id + this.replace, 'data-ws-id': workspace.id }, [
              h(group, { visibleLimit: id => this.paged && id === main.id && this.limit > 2 ? this.limit : undefined,
                onExpand: () => { this.limit += 2; },
                group: { workspace, limit: this.limit, initialCount: this.paged ? 2 : 5, hasMore: workspace.id !== 'copy' && this.more && this.paged,
                  sessions: workspace.id === 'copy' ? [entry] :
                rows.sort((a, b) => b.updatedAt - a.updatedAt) } }),
            ]));
          },
        });
        let account = 'fixture', active = child, loads = 0, writes = 0, sortable = false;
        const model = tree.mount(list);
        const old = app._vnode;
        app._vnode = list._vnode;
        const orderInList = () => [...list.querySelectorAll('[data-ws-id="home"] [data-session-id]')].map(n => n.dataset.sessionId).join(',');
        const panel = mountParallel(window, app, {
          scope: runScope, language: () => document.documentElement.lang,
          historyContext: () => ({ profile: account, hosts: [] }),
          sidebarContext: () => ({ workspaces, ordered, sessions: [entry], active, sortable }),
          context: () => ({ key: account + active, session: active, defaults: account }),
          changed: () => panel.paint(),
          request: async ({ action, profile }) => {
            if (action === 'recent') { loads++; return { runs: profile === 'fixture' ? [run] : [] }; }
            if (action !== 'status') writes++;
            return { job: null };
          },
        });
        panel.paint();
        await tick();
        for (const [locale, theme, width] of [['zh', 'dark', 264], ['en', 'light', 170]]) {
          document.documentElement.lang = locale;
          document.documentElement.dataset.colorScheme = theme;
          list.style.width = width + 'px';
          model.replace++;
          await tick();
          panel.paint();
          panel.paint();
          const task = list.querySelector('.xtools-run-main');
          if (orderInList() !== 'new,' + parent + ',old' || list.querySelectorAll('.xtools-run-icon').length !== 1 ||
              list.querySelectorAll('.xtools-run-main').length !== 1 || task.scrollWidth > task.clientWidth + 1 ||
              !task.textContent.includes(run.task) || !task.hasAttribute('aria-current') ||
              app.querySelector('.xtools-run-child, .xtools-run-history, .xtools-run-badge, .xtools-run-toggle') ||
              !list.querySelector('[data-ws-id="copy"][data-xtools-parallel-copy]') ||
              !option.hasAttribute('data-xtools-parallel-copy') ||
              !composer.querySelector('.xtools-parallel-trigger').title.includes(locale === 'zh' ? '返回' : 'Back')) {
            throw new Error('Missing parallel parent, recovery link or copy filtering');
          }
        }
        model.olderAt = 400;
        model.paged = true;
        model.limit = 2;
        await tick();
        panel.paint();
        const pageIds = () => [...list.querySelectorAll('[data-ws-id="home"] [data-session-id]')]
          .filter(n => getComputedStyle(n).display !== 'none').map(n => n.dataset.sessionId).join(',');
        if (pageIds() !== 'old,new' || list.querySelector('.xtools-run-more')) throw new Error('Empty parent bypassed first page');
        model.more = false;
        await tick();
        panel.paint();
        if (pageIds() !== 'old,new' || !list.querySelector('.xtools-run-more')) throw new Error('Last page lost access to parent');
        model.limit = 4;
        await tick();
        panel.paint();
        if (pageIds() !== 'old,new,' + parent || list.querySelector('.xtools-run-more')) throw new Error('Expand did not reveal parent');
        model.limit = 2;
        model.olderAt = 100;
        await tick();
        panel.paint();
        if (pageIds() !== 'new,' + parent) throw new Error('A parent in the current page needs one regular slot');
        model.paged = false;
        model.limit = 5;
        model.olderAt = 400;
        await tick();
        panel.paint();
        if (pageIds() !== 'old,new,' + parent || list.querySelector('[data-xtools-page-overflow]')) {
          throw new Error('Empty parallel parent ignored recent activity or displaced pagination');
        }
        model.olderAt = 100;
        await tick();
        const { installSessionOrder } = await import('/src/sidebar-tools.mjs');
        const storage = new Map();
        const orderScope = createScope();
        const orderWindow = new EventTarget();
        orderWindow.localStorage = { getItem: k => storage.get(k), setItem: (k, v) => storage.set(k, v) };
        const sort = installSessionOrder(orderWindow, app, {
          scope: orderScope, nativeUi: { available: false }, changed() {}, language: () => 'en',
        });
        sortable = true;
        panel.paint();
        sort();
        if (orderInList() !== 'new,' + parent + ',old') throw new Error('Automatic order disagrees with manual ordering enabled');
        const mainButton = list.querySelector('.xtools-run-main');
        mainButton.focus();
        mainButton.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, altKey: true, key: 'ArrowDown' }));
        sort();
        if (orderInList() !== 'new,old,' + parent || !storage.size || document.activeElement !== mainButton) {
          throw new Error('Parallel parent keyboard ordering failed');
        }
        model.replace++;
        await tick();
        panel.paint();
        sort();
        if (orderInList() !== 'new,old,' + parent) throw new Error('Parallel order lost on group replacement');
        model.paged = true;
        model.limit = 2;
        await tick();
        panel.paint();
        sort();
        if (pageIds() !== 'new,old') throw new Error('Saved manual position bypassed native page size');
        model.paged = false;
        model.limit = 5;
        active = parent;
        model.withParent = true;
        await tick();
        panel.paint();
        sort();
        await tick();
        panel.paint();
        if (orderInList() !== 'new,old,' + parent || !list.querySelector('.se.on .lead > .xtools-run-icon') ||
            list.querySelector('.xtools-run-main') || list.querySelectorAll('.xtools-run-alias').length !== 1 ||
            list.querySelector('.xtools-run-alias')?.textContent !== run.task || loads !== 1) {
          throw new Error('Duplicate native parallel parent or background requests');
        }
        await orderScope.dispose();
        sortable = false;
        model.title = 'My report';
        model.replace++;
        await tick();
        panel.paint();
        panel.paint();
        if (list.querySelectorAll('.xtools-run-icon').length !== 1 || list.querySelector('.xtools-run-alias') ||
            list.querySelector('.se.on .left .t')?.textContent !== 'My report') throw new Error('Native parallel icon depends on title alias');
        active = 'new';
        model.limit = 1;
        await tick();
        panel.paint();
        if (orderInList() !== 'new' || list.querySelector('.xtools-run-icon')) throw new Error('Off-page parallel parent was pinned');
        model.limit = 5;
        model.title = 'Parallel';
        await tick();
        panel.paint();
        account = 'another';
        panel.paint();
        if (list.querySelector('.xtools-run-icon, .xtools-run-alias, [data-xtools-parallel-copy]')) throw new Error('Parallel leaked on account switch');
        account = 'fixture';
        panel.paint();
        await tick();
        if (!list.querySelector('.xtools-run-alias')) throw new Error('Parallel not restored');
        await runScope.dispose();
        if (list.querySelector('.xtools-run-icon, .xtools-run-alias, .xtools-run-main, [data-xtools-parallel-copy]') ||
            option.hasAttribute('data-xtools-parallel-copy') || writes) throw new Error('Parallel residual rows or unexpected action');
        tree.unmount();
        list.style.removeProperty('width');
        option.remove();
        app._vnode = old;
      }
      const parallelScope = createScope();
      const savedTree = app._vnode;
      const preview = document.createElement('aside');
      preview.className = 'global-preview';
      preview.innerHTML = '<div class="pt-shell" style="display:flex;flex-direction:column;width:308px;height:510px">' +
        '<div><button class="ptb-tab-main">File</button><span class="ptb-tail"></span></div>' +
        '<div class="pt-body"><textarea>Draft</textarea></div></div>';
      const previewShell = preview.firstElementChild;
      const tabs = {
        panelTabs: { value: [] }, activeTab: { value: undefined }, activeTabId: { value: undefined }, panelVisible: { value: false },
        showPanel() { this.panelVisible.value = true; preview.classList.add('open'); },
        hidePanel() { this.panelVisible.value = false; preview.classList.remove('open'); },
      };
      app.append(preview);
      app._vnode = { children: [savedTree, { component: { type: { __name: 'PanelTabs' }, props: { panel: tabs },
        subTree: { type: 'aside', el: preview } } }] };
      const runPane = () => previewShell.querySelector(':scope > .xtools-parallel-sidebar');
      const runToggle = () => previewShell.querySelector('.ptb-tail .xtools-parallel-toggle');
      let target = { session: 'session_fixture', key: 'account/fixture' }, job, sends = 0;
      let directoryReads = 0;
      const current = () => document.documentElement.lang;
      const parallel = mountParallel(window, app, {
        scope: parallelScope, context: () => target, language: current, nativeUi: runtime.nativeUi,
        historyContext: () => ({ profile: 'fixture', hosts: [{ id: hostId, online: true, name: 'Office' }] }),
        listFiles() { directoryReads++; throw new Error('Unexpected directory read'); },
        createParent() { sends++; },
        request: async ({ action, host, parent }) => {
          if (action === 'recent') return { runs: [
            { parent: 'session_parent', created: 1, task: 'Local report', phase: 'failed', used: 2, error: 'unknown' },
            { parent: remoteId(hostId, 'session_parent'), host: hostId, created: 1, task: 'Remote report', phase: 'failed', used: 0 },
          ] };
          if (host !== target.host || parent !== target.session) throw new Error('Wrong Parallel device');
          if (action === 'status') return { job };
          if (action === 'catalog') return { idle: true, host, git: false, root: host ? '/srv/sample' : 'C:/sample',
            workspace: host ? remoteId(host, 'sample') : 'sample',
            checks: host ? [] : [{ at: 'apps/web', id: 'test-fixture', auto: true, script: true, command: 'npm run test' }],
            models: [{ id: 'model', label: 'A', provider: 'Local' }] };
          sends++;
        },
      });
      const editor = composer.querySelector('.ProseMirror');
      editor.textContent = 'Task draft';
      for (const lang of ['zh', 'en']) {
        document.documentElement.lang = lang;
        target = undefined;
        parallel.paint();
        await parallel.openHistory();
        await tick();
        const history = document.querySelector('dialog.xtools-parallel[open]');
        history.style.width = '330px';
        const rows = history.querySelectorAll('.xtools-parallel-row');
        if (rows.length !== 2 || !rows[0].textContent.includes(lang === 'zh' ? '待核对' : 'Check receipts') ||
            !rows[1].textContent.includes('Office') || history.scrollWidth > history.clientWidth + 1 || sends) {
          throw new Error('Missing Parallel history outside a session');
        }
        history.close();
        await tick();
      }
      for (const project of [{ id: local.id, root: local.root }, { host: hostId, id: remote.id, root: remote.root }]) {
        target = { project, host: project.host, key: 'draft/' + project.id };
        parallel.paint();
        parallel.paint();
        const entry = composer.querySelector('.xtools-parallel-trigger');
        if (!entry || entry !== composer.querySelector('.toolbar-right').firstElementChild ||
            app.querySelectorAll('.xtools-parallel-trigger').length !== 1) throw new Error('Missing Parallel in new chat');
        await parallel.open();
        await tick();
        const setup = document.querySelector('dialog.xtools-parallel[open]');
        if (!setup?.textContent.includes(project.root) || setup.getAttribute('closedby') !== 'any' || sends) throw new Error('Parallel draft target mismatch');
        setup.close();
        await tick();
      }
      target = { session: 'session_fixture', key: 'account/fixture' };
      for (const lang of ['zh', 'en']) {
        document.documentElement.lang = lang;
        composer.style.width = lang === 'zh' ? '330px' : '720px';
        parallel.paint();
        parallel.paint();
        await tick();
        const entries = app.querySelectorAll('.xtools-parallel-trigger');
        if (entries.length !== 1 || !composer.contains(entries[0]) ||
            !entries[0].ariaLabel.includes(lang === 'zh' ? '并行' : 'Parallel')) throw new Error('Parallel trigger or scope mismatch');
        await parallel.open();
        await tick();
        const panel = document.querySelector('dialog.xtools-parallel[open]');
        panel.style.width = '330px';
        if (!panel.querySelector('textarea').value.includes('Task draft') ||
            !panel.querySelector('.xtools-native-control button') || panel.scrollWidth > panel.clientWidth + 1) {
          throw new Error('Parallel form, draft or native control mismatch');
        }
        const advanced = panel.querySelector('.xtools-parallel-advanced');
        const validation = panel.querySelector('option[value="custom"]')?.parentElement;
        const plan = panel.querySelector('.xtools-parallel-plan');
        if (!advanced || advanced.open || validation?.value !== 'auto' || !plan?.textContent.includes('apps/web · npm run test') ||
            !validation.querySelector('option[value="script"]')) throw new Error('Missing Parallel recommendations');
        validation.value = 'custom';
        validation.dispatchEvent(new Event('change'));
        advanced.open = true;
        await tick();
        if (!panel.querySelector('input[type=text]')?.getClientRects().length || panel.scrollWidth > panel.clientWidth + 1) {
          throw new Error('Custom validation not available in the narrow Parallel form');
        }
        validation.value = 'static';
        validation.dispatchEvent(new Event('change'));
        if (!/未验证|unverified/.test(plan.textContent) || panel.querySelector('input[type=text]').getClientRects().length) {
          throw new Error('Static Parallel review needs an unverified label');
        }
        panel.querySelector('.xtools-native-control button').click();
        panel.close();
        await tick();
      }
      job = { phase: 'ready', task: 'Task', candidates: [{ label: 'A', state: 'passed', model: 'Local' }],
        history: [], final: { label: 'Final', state: 'passed', diff: 'code' } };
      target = { key: 'account/next', session: 'session_next' };
      parallel.paint();
      await tick();
      parallel.paint();
      if (!runPane() || !tabs.panelVisible.value || !runToggle() || composer.querySelector('.xtools-parallel-card') ||
          previewShell.querySelectorAll('.xtools-parallel-sidebar').length !== 1) throw new Error('Parallel dock not restored');
      const { advisorSidebar } = await import('/src/advisor-sidebar.mjs');
      const other = advisorSidebar(window, app, parallelScope, { open() {}, close() {}, schedule() {} });
      other.sync(true, 'Advisor');
      if (other.reveal(true) || !runPane() || !other.reveal(false) || runPane()) throw new Error('Parallel dock was not exclusive');
      runToggle().click();
      if (!runPane() || other.active || !tabs.panelVisible.value) throw new Error('Could not switch from Advisor to Parallel');
      runPane().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
      parallel.paint();
      if (runPane() || tabs.panelVisible.value) throw new Error('Parallel reopened after closing');
      tabs.showPanel();
      tabs.activeTab.value = { type: 'file', id: 'existing' };
      tabs.panelTabs.value = [tabs.activeTab.value];
      tabs.activeTabId.value = 'existing';
      target = { key: 'account/existing', session: 'session_existing' };
      parallel.paint();
      await tick();
      if (runPane() || !runToggle()) throw new Error('Parallel took over existing file preview');
      runToggle().click();
      if (!runPane()) throw new Error('Parallel cannot open above active file preview');
      previewShell.querySelector('.ptb-tab-main').click();
      parallel.paint();
      if (runPane() || !tabs.panelVisible.value || previewShell.querySelector('textarea').value !== 'Draft') {
        throw new Error('Parallel did not restore original tab');
      }
      tabs.activeTab.value = { type: 'browser' };
      parallel.paint();
      if (runToggle() || runPane()) throw new Error('Parallel overlapped browser view');
      tabs.activeTab.value = tabs.activeTabId.value = undefined;
      tabs.panelTabs.value = [];
      tabs.hidePanel();
      target = { ...target, host: 'remote' };
      parallel.paint();
      if (runPane() || runToggle() || app.querySelector('.xtools-parallel-card, .xtools-parallel-trigger') || sends) throw new Error('Parallel leaked across hosts');
      const remoteJob = { ...job, host: hostId };
      for (const lang of ['zh', 'en']) {
        document.documentElement.lang = lang;
        job = undefined;
        target = { session: remoteId(hostId, 'session_next'), key: 'office/' + lang, host: hostId, name: 'Office' };
        parallel.paint();
        await tick();
        await parallel.open();
        await tick();
        const panel = document.querySelector('dialog.xtools-parallel[open]');
        if (!panel?.textContent.includes('Office · /srv/sample') || !panel.querySelector('option[value="diff"]') ||
            panel.querySelector('option[value="git"]') || panel.scrollWidth > panel.clientWidth + 1) {
          throw new Error('Remote Parallel project, isolation or narrow layout mismatch');
        }
        const files = panel.querySelector('.xtools-parallel-files');
        const mode = panel.querySelector('option[value="patch"]').parentElement;
        const consent = panel.querySelector('.xtools-parallel-consent input');
        const count = panel.querySelector('.xtools-parallel-sizes input[value="4"]');
        const hint = panel.querySelector('.xtools-parallel-plan');
        const body = panel.querySelector('.xtools-parallel-body');
        if (mode.value !== 'auto' || !files.hidden || consent.checked ||
            panel.querySelectorAll('.xtools-parallel-agent:not([hidden])').length !== 2 ||
            panel.querySelector('.xtools-parallel-settings details[open]')) throw new Error('Parallel defaults not compact');
        consent.checked = true;
        count.checked = true;
        count.dispatchEvent(new Event('input', { bubbles: true }));
        if (consent.checked || panel.querySelectorAll('.xtools-parallel-agent:not([hidden])').length !== 4) {
          throw new Error('Parallel count did not reset consent');
        }
        mode.value = 'patch';
        mode.dispatchEvent(new Event('change'));
        panel.style.maxHeight = '430px';
        for (const width of [330, 574]) {
          panel.style.width = width + 'px';
          await tick();
          if (files.hidden || !files.querySelector('button').getClientRects().length ||
              !hint.clientHeight || hint.clientHeight + 1 < hint.scrollHeight || body.scrollWidth > body.clientWidth + 1 ||
              body.scrollHeight <= body.clientHeight || !/未验证|unverified/.test(hint.textContent)) {
            throw new Error('Parallel layout ' + [width, files.hidden, files.querySelector('button').hidden,
              hint.clientHeight, hint.scrollHeight, body.scrollWidth, body.clientWidth, body.scrollHeight, body.clientHeight].join('/'));
          }
        }
        panel.style.maxHeight = '';
        panel.style.width = '330px';
        // A synthetic click cannot request a local or remote directory listing.
        files.querySelector('button').click();
        consent.checked = true;
        const input = files.querySelector('textarea');
        input.value = 'src/a.ts';
        input.dispatchEvent(new Event('input', { bubbles: true }));
        if (directoryReads || consent.checked || !files.textContent.includes('1 / 24')) {
          throw new Error('Parallel file selection mismatch');
        }
        mode.value = 'auto';
        mode.dispatchEvent(new Event('change'));
        if (!files.hidden || sends) throw new Error('File scope leaked into automatic selection');
        panel.close();
        await tick();
        job = remoteJob;
        await parallel.open();
        await tick();
        const labels = [...panel.querySelectorAll('button')].map(button => button.textContent.trim());
        if (!labels.includes(lang === 'zh' ? '下载补丁' : 'Download patch') ||
            !labels.includes(lang === 'zh' ? '交给远端新会话' : 'Hand off to remote chat') ||
            labels.some(label => /查看并应用|Review and apply/.test(label)) || sends) throw new Error('Remote write-back controls leaked');
        panel.close();
        await tick();
        for (const ready of [false, true]) {
          const call = ready ? (lang === 'zh' ? '继续评审' : 'Continue to review') :
            (lang === 'zh' ? '核对原请求' : 'Check original requests');
          job = { phase: ready ? 'awaiting-review' : 'failed', error: ready ? undefined : 'unknown',
            task: 'Compare two reports', used: 2, calls: 12, total: 34, history: [], root: 'C:/sample',
            candidates: ['A', 'B'].map(label => ({ label, state: ready ? 'unverified' : 'unknown',
              model: 'A very long model name '.repeat(8), error: ready ? undefined : 'unknown', session: 'session_' + label })) };
          target = { session: 'session_recover', key: lang + '/' + ready };
          parallel.paint();
          await tick();
          previewShell.style.width = lang === 'zh' ? '315px' : '240px';
          const dock = runPane();
          if (!dock || !dock.querySelector('.xtools-parallel-quick')?.textContent.includes(call) ||
              dock.querySelectorAll('.xtools-parallel-error').length !== Number(!ready) ||
              dock.querySelectorAll('.xtools-parallel-chat').length !== 2 ||
              [dock, dock.querySelector('.xtools-parallel-compact')].some(n => n.scrollWidth > n.clientWidth + 1) ||
              composer.querySelector('.xtools-parallel-card')) {
            throw new Error('Missing Parallel recovery action or duplicate error');
          }
          await parallel.open();
          panel.style.width = '330px';
          await tick();
          const body = panel.querySelector('.xtools-parallel-body');
          if (body.scrollWidth > body.clientWidth + 1 || !panel.querySelector('footer').textContent.includes(call) ||
              panel.querySelectorAll('.xtools-parallel-row').length !== 2 || sends) throw new Error('Parallel recovery layout or dispatch');
          panel.close();
          await tick();
        }
        job = { phase: 'failed', error: 'timeout', canSynthesize: true, merge: 'auto', minutes: 30,
          task: 'Report', used: 8, calls: 12, total: 40, history: [], root: 'C:/sample',
          candidates: ['A', 'B'].map(label => ({ id: label, label, model: 'test', state: 'unverified' })),
          judge: { id: 'judge', label: 'Review', model: 'test', state: 'passed' },
          final: { id: 'final', label: 'Final', model: 'test', state: 'failed', error: 'timeout' },
          selected: 'A', verdict: { winner: 'A', reason: 'Score', borrow: 'Reuse B tests' } };
        target = { session: 'session_timeout', key: lang + '/timeout' };
        parallel.paint();
        await tick();
        await parallel.open();
        await tick();
        const merge = lang === 'zh' ? '重新综合' : 'Synthesize again';
        const use = lang === 'zh' ? '采用 ' : 'Use ';
        const actions = [...panel.querySelectorAll('button')].map(button => button.textContent.trim());
        if (![merge, use + 'A', use + 'B'].every(label => actions.includes(label)) ||
            !runPane()?.querySelector('.xtools-parallel-quick')?.textContent.includes(merge) ||
            panel.scrollWidth > panel.clientWidth + 1 || sends) throw new Error('Missing synthesis or choice after timeout');
        panel.close();
        await tick();
        job = remoteJob;
      }
      await parallelScope.dispose();
      if (runPane() || runToggle() || previewShell.hasAttribute('data-xtools-parallel') || tabs.panelVisible.value) {
        throw new Error('Parallel left the right pane open on disposal');
      }
      preview.remove();
      app._vnode = savedTree;
      if (document.querySelector('dialog.xtools-parallel') || editor.textContent !== 'Task draft') throw new Error('Parallel leaked UI or changed draft');
      editor.textContent = '';
      composer.style.removeProperty('width');
      document.documentElement.lang = 'zh';
    }
    const { installPromptSnippets } = await import('/src/prompt-snippets.mjs');
    const leftToolbar = document.createElement('div');
    leftToolbar.className = 'toolbar-left';
    composer.append(leftToolbar);
    const promptScope = createScope();
    let snippets = [{ id: 'test', title: 'Review', content: 'Check the layout' }];
    const paint = installPromptSnippets(window, app, {
      scope: promptScope, language: () => document.documentElement.lang, context: () => 'fixture',
      library: { list: () => snippets, replace: items => { snippets = items; } },
    });
    paint();
    const openPrompts = leftToolbar.querySelector('.xtools-prompt-trigger');
    for (const lang of ['zh', 'en']) {
      document.documentElement.lang = lang;
      openPrompts.click();
      const dlg = document.querySelector('dialog.xtools-snippets[open]');
      const search = dlg.querySelector('input[type="search"]');
      if (document.activeElement !== search || !dlg.querySelector('[data-close]').getAttribute('aria-label') ||
          !dlg.querySelector('.xtools-snippet-insert small')?.innerText || dlg.scrollWidth > dlg.clientWidth) throw new Error('Snippet dialog');
      search.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown' }));
      if (!document.activeElement.matches('.xtools-snippet-insert')) throw new Error('Snippet keyboard focus');
      dlg.querySelector('li .xtools-icon-button').click();
      const remove = dlg.querySelector('[data-action="remove"]');
      remove.click();
      if (!snippets.length || remove.textContent !== (lang === 'zh' ? '确认删除' : 'Confirm deletion')) throw new Error('Snippet delete confirmation');
      dlg.querySelector('[data-close]').click();
      if (document.activeElement !== openPrompts || openPrompts.getAttribute('aria-expanded') !== 'false') throw new Error('Snippet focus restore');
    }
    await promptScope.dispose();
    if (openPrompts.isConnected || document.querySelector('.xtools-snippets')) throw new Error('Residual snippet UI');
    const submissions = [];
    const recent = new Map();
    let newChat = 'new-chat';
    const transport = { fetch: async (url, init) => {
      if (url.endsWith('/sessions')) return Response.json({ code: 0, data: { id: newChat } });
      submissions.push(JSON.parse(init.body));
      if (url.endsWith('/ask-only')) await delayedReceipt.promise;
      if (url.endsWith('/reject-once') && submissions.at(-1).content.length === 2 && !transport.rejected) {
        transport.rejected = true;
        return Response.json({ code: 40001 }, { status: 400 });
      }
      if (url.endsWith('/uncertain')) return Response.json({ code: 0, data: { prompt_id: 'different', status: 'running' } });
      if (submissions.at(-1).delivery === 'steer') {
        return Response.json({ code: 0, data: { prompt_id: url.split('/').at(-1), submitted: true, accepted_as: 'turn' } });
      }
      return Response.json({ code: 0, data: { prompt_id: url.split('/').at(-1), status: 'running' } });
    } };
    const savedFetch = transport.fetch;
    let advisorPrompt, closed = 0, kapCalls = 0;
    let asking, delayedReceipt, sidePrompt, streaming = false;
    const tracking = [];
    const fixtureKap = async (path, options) => {
      kapCalls++;
      if (path.endsWith('/agents/main/turns?page_size=12')) return { turns: recent.get(path.split('/')[2]) ?? [] };
      if (path === '/meta') return { capabilities: { agent_close: true } };
      if (path === '/models') return { items: [
        { model: 'review', display_name: 'Reviewer', provider: 'managed:kimi-code', support_efforts: ['high'] },
        { model: 'a', display_name: 'Twin', provider: 'alpha' },
        { model: 'b', display_name: 'Twin', provider: 'beta' },
        { model: 'c', display_name: 'Twin', provider: 'beta' },
        { model: 'long', display_name: 'Long model label that will not fit in a compact picker', provider: 'alpha' },
      ] };
      if (path.endsWith(':btw')) {
        if (asking && path !== '/sessions/existing-a:btw') throw new Error('Advisor switched chats');
        return { agent_id: 'agent-1' };
      }
      if (path.endsWith('/agent-1:close')) { closed++; return { closed: true }; }
      if (options.body?.agent_id === 'agent-1' && options.body.model === 'review') {
        advisorPrompt = options.body.prompt_id ?? path.split('/').at(-1);
        sidePrompt = options.body.content[0].text;
        if (asking) await asking.promise;
        return { prompt_id: advisorPrompt, status: 'running' };
      }
      if (!path.includes('/turns?')) throw new Error('Unexpected advisor write');
      const side = path.includes('/agent-1/');
      if (side && streaming) return { turns: [{ turn_id: 'one', status: 'running', items: [
        { type: 'user_message', prompt_ids: [advisorPrompt] },
        { type: 'reasoning', text: 'hidden' },
        { type: 'assistant_message', item_id: 'answer', text: 'XTOOLS_REVISE\nPartial <b>text</b>' },
      ] }] };
      return { turns: [{ turn_id: 'one', status: 'ended', outcome: 'completed',
        usage: { input_other: 10, input_cache_creation: 1, input_cache_read: 4, output: 7 }, items: [
        { type: 'user_message', prompt_ids: [side ? advisorPrompt : asking ? 'ask-only' : 'primary'] },
        { type: 'assistant_message', item_id: 'answer', text: side ? 'XTOOLS_REVISE\nCheck <b>text</b>' :
          asking ? '[[XT_ADVISOR]] Is there a missing case?' : 'done' },
      ] }] };
    };
    let hostReady = false, advisorSession = 'fixture';
    const remoteChat = remoteId(hostId, 'background');
    const hostTarget = (host, session) => hostReady && (!host || host === hostId)
      ? { session, host, key: session || host || 'local', defaults: host || 'local', version: boot.desktopVersion } : undefined;
    const advisors = mountAdvisors(window, app, {
      scope, patches: createPatchManager(transport), language: () => document.documentElement.lang,
      nativeUi: { replace: (...args) => advisorSession === 'legacy-settings' ? null : runtime.nativeUi.replace(...args) },
      modelStore: () => ({ providers: [{ id: 'alpha', displayName: 'Studio A' }] }),
      onTracking: enabled => tracking.push(enabled),
      hostTarget, context: () => hostTarget(advisorSession === remoteChat ? hostId : undefined, advisorSession),
      remote: (host, path, options) => {
        if (host !== hostId || !path.startsWith('/sessions/' + remoteChat + '/agents/main/turns?')) throw new Error('Unexpected remote request');
        return fixtureKap(path, options);
      },
      local: fixtureKap, origin: () => location.origin, schedule: () => queueMicrotask(advisors.paint),
    });
    advisors.paint();
    if (advisors.pickerReady || !composer.querySelector('.xtools-advisor-trigger:disabled + .send') ||
        sideComposer.querySelector('.xtools-advisor-trigger')) throw new Error('Expected an advisor in the main composer only');
    hostReady = true;
    const toolbar = composer.querySelector('.toolbar-right');
    toolbar.insertAdjacentHTML('afterbegin', '<button class="model-pill">Executor</button>');
    advisors.paint();
    const trigger = composer.querySelector('.model-pill + .xtools-advisor-trigger');
    const prompt = () => transport.fetch(location.origin + '/api/v1/sessions/fixture/prompts/primary', { method: 'PUT', body: '{}' });
    await prompt();
    if (!advisors.pickerReady || kapCalls || tracking.length || savedFetch !== transport.fetch || trigger?.dataset.enabled !== 'false' ||
        advisors.pickerEvidence !== 'picker-no-advisor') {
      throw new Error('Advisor should start with a visible, inactive picker only');
    }
    function chooseAdvisorOption(form, value) {
      const menu = form.querySelector('option[value="' + value + '"]').parentElement;
      menu.value = value;
      menu.dispatchEvent(new Event('change', { bubbles: true }));
    }
    function checkProvider(menu, source) {
      if (!menu.selectedOptions[0].text.endsWith(' · ' + source)) throw new Error('Missing advisor provider in option');
      if (!window.HTMLSelectedContentElement) return;
      const label = menu.querySelector('selectedcontent .xtools-advisor-provider');
      if (label?.textContent !== source || !label.clientWidth || label.getBoundingClientRect().right > menu.getBoundingClientRect().right + 1) {
        throw new Error('Missing or clipped advisor provider after selection');
      }
    }
    function checkFirstSelection(form, language) {
      const cost = form.querySelector('.xtools-advisor-forward-cost');
      const auto = form.querySelector('details input[type="checkbox"]');
      const consent = form.querySelector('.xtools-advisor-consent input');
      if (!form.querySelector('option[value="smart"]:checked') || !auto.checked ||
          !cost.getClientRects().length || !cost.textContent.includes(language === 'zh' ? '付费' : 'billable') ||
          !consent.required || consent.checked || !form.querySelector('[type="submit"]').disabled) {
        throw new Error('Missing on-demand defaults, cost disclosure or explicit consent in ' + language);
      }
    }
    function checkOnDemand(form, language) {
      chooseAdvisorOption(form, 'smart');
      const hint = form.querySelector('.xtools-advisor-hint');
      const button = form.querySelector('button[type="submit"]');
      const interval = form.querySelector('input[max="100"]');
      if (hint.hidden || !hint.textContent.includes(language === 'zh' ? '主动提问' : 'execution model') ||
          /\d/.test(hint.textContent) || !interval.disabled || !interval.parentElement.hidden ||
          button.textContent !== (language === 'zh' ? '保存并插入说明' : 'Save and insert instructions')) {
        throw new Error('On-demand advisor still shows a schedule or hides draft insertion');
      }
    }
    for (const [language, label] of [['zh', '不选顾问'], ['en', 'No advisor']]) {
      document.documentElement.lang = language;
      advisors.paint();
      trigger.click();
      await tick();
      const form = document.querySelector('.xtools-advisor-dialog[open] form');
      const model = form?.querySelector('select');
      if (model?.value !== '' || model.selectedOptions[0].text !== label || !trigger.title.includes(label) ||
          !form.querySelector('fieldset[disabled][hidden]') || !form.checkValidity() || advisors.tracking ||
          trigger.getAttribute('aria-expanded') !== 'true' ||
          (trigger.getBoundingClientRect().top >= 300 && form.closest('dialog').dataset.side !== 'above')) {
        throw new Error('Unexpected initial advisor selection for ' + language);
      }
      chooseAdvisorOption(form, 'long');
      checkProvider(model, 'Studio A');
      checkFirstSelection(form, language);
      if (!model.title.includes('alpha') || !form.querySelector('.xtools-advisor-consent').textContent.includes('Studio A')) {
        throw new Error('Advisor provider display name and ID do not match');
      }
      if (language === 'zh') {
        chooseAdvisorOption(form, 'review');
        checkOnDemand(form, language);
        form.closest('dialog').querySelector('header button').click();
      }
    }
    const config = document.querySelector('.xtools-advisor-dialog[open] form');
    const advanced = config.querySelector('.xtools-advisor-advanced');
    const permission = config.querySelector('.xtools-advisor-consent input');
    const choose = value => chooseAdvisorOption(config, value);
    choose('review');
    const picker = config.querySelector('select');
    checkProvider(picker, 'Kimi Code');
    if (picker.selectedOptions[0].text !== 'Reviewer · Kimi Code' || !picker.title.includes('managed:kimi-code') ||
        !permission.parentElement.textContent.includes('Kimi Code') || !permission.parentElement.querySelector('small') ||
        config.querySelectorAll('label.xtools-advisor-row').length !== 2 ||
        new Set([...picker.options].map(o => o.text)).size !== picker.options.length ||
        advanced.open || !advanced.querySelector('option[value="high"]') ||
        config.querySelectorAll('select:not(details select)').length !== 2) throw new Error('Complex or ambiguous advisor defaults');
    checkFirstSelection(config, 'en');
    const autoSend = advanced.querySelector('input[type="checkbox"]');
    permission.click();
    autoSend.click();
    if (permission.checked || !config.querySelector('.xtools-advisor-forward-cost').hidden ||
        !config.querySelector('[type="submit"]').disabled || advisors.tracking) {
      throw new Error('Disabling automatic feedback must update the warning and invalidate pending approval');
    }
    checkOnDemand(config, 'en');
    choose('steps');
    const every = advanced.querySelector('input[min="2"][max="100"]');
    if (every.disabled || every.parentElement.hidden) throw new Error('Missing step controls');
    every.value = '1';
    if (config.checkValidity() || !advanced.open) throw new Error('Invalid hidden limits should open advanced settings');
    every.value = '7';
    every.dispatchEvent(new Event('input', { bubbles: true }));
    if (!config.querySelector('fieldset > p').textContent.includes('7')) throw new Error('Stale advisor schedule hint');
    checkOnDemand(config, 'en');
    const extra = advanced.querySelector('option[value="b"]').parentElement;
    extra.value = 'b';
    extra.dispatchEvent(new Event('change', { bubbles: true }));
    checkProvider(extra, 'beta');
    if (!permission.parentElement.textContent.includes('beta') || !advanced.querySelector('summary').textContent.includes('Two advisors')) {
      throw new Error('Hidden second provider');
    }
    permission.click();
    extra.value = '';
    extra.dispatchEvent(new Event('change', { bubbles: true }));
    if (permission.checked) throw new Error('Provider changes must revoke consent');
    advanced.open = false;
    choose('finish');
    if (config.checkValidity()) throw new Error('Missing advisor consent');
    const hiddenControls = root => [...root.querySelectorAll('[hidden]')].every(el => getComputedStyle(el).display === 'none');
    if (!hiddenControls(config)) throw new Error('Inactive advisor settings are visible');
    permission.click();
    config.requestSubmit();
    await tick();
    if (advisorPrompt || !advisors.tracking || advisors.pickerEvidence !== 'advisor-selected' ||
        trigger.getAttribute('aria-expanded') !== 'false' || document.activeElement !== composer.querySelector('.ProseMirror')) {
      throw new Error('Unexpected advisor state on save');
    }
    // Structural fixture for Desktop's PanelTabs contract. The original tabs
    // and their DOM must survive both automatic and user-initiated viewing.
    const previousTree = app._vnode;
    const right = document.createElement('aside');
    right.className = 'global-preview open';
    right.innerHTML = '<div class="pt-shell" style="display:flex;flex-direction:column;width:310px;height:520px">' +
      '<div><button class="ptb-tab-main" aria-selected="true">File</button><span class="ptb-tail"></span></div>' +
      '<div class="pt-body"><textarea>Unsaved</textarea></div><div class="pfc-host"></div></div>';
    const fileDraft = right.querySelector('textarea');
    const fileTab = { id: 'file', type: 'file' };
    const controls = {
      panelTabs: { value: [fileTab] }, activeTab: { value: fileTab }, activeTabId: { value: 'file' }, panelVisible: { value: true },
      showPanel() { this.panelVisible.value = true; right.classList.add('open'); },
      hidePanel() { this.panelVisible.value = false; right.classList.remove('open'); },
    };
    function mountRight() {
      app.append(right);
      app._vnode = { children: [previousTree, { component: { type: { __name: 'PanelTabs' }, props: { panel: controls },
        subTree: { type: 'aside', el: right } } }] };
    }
    const dock = () => right.querySelector('.xtools-advisor-sidebar');
    const advisorToggle = () => right.querySelector('.ptb-tail .xtools-advisor-toggle');
    mountRight();
    await prompt();
    await new Promise(resolve => setTimeout(resolve, 900));
    if (!advisorToggle() || dock() || !controls.panelVisible.value || fileDraft.offsetWidth === 0) throw new Error('Advisor took over a native preview');
    right.remove();
    app._vnode = previousTree;
    advisors.paint();
    trigger.click();
    const advice = document.querySelector('.xtools-advisor-text');
    const input = document.querySelector('.xtools-advisor-dialog[open] .xtools-advisor-input');
    if (!input?.querySelector('textarea') || !input.querySelector('button[hidden]') ||
        !hiddenControls(input) || !document.querySelector('.xtools-advisor-models').textContent.includes('Reviewer · Kimi Code')) {
      throw new Error('Unexpected idle advisor controls or model label');
    }
    if (closed !== 1 || advice?.textContent !== 'Check <b>text</b>' || advice.childElementCount) {
      throw new Error('Advisor lifecycle mismatch');
    }
    const draft = composer.querySelector('.ProseMirror');
    draft.textContent = 'Review the patch';
    input.closest('dialog').querySelector('header .xtools-workflow-actions button').click();
    await tick();
    const onDemand = document.querySelector('.xtools-advisor-dialog[open] form');
    checkProvider(onDemand.querySelector('select'), 'Kimi Code');
    if (onDemand.querySelector('details input[type="checkbox"]').checked ||
        !onDemand.querySelector('option[value="finish"]:checked')) throw new Error('Changed an existing advisor preference');
    checkOnDemand(onDemand, 'en');
    const beforeInsert = kapCalls;
    onDemand.querySelector('.xtools-advisor-consent input').click();
    onDemand.requestSubmit();
    await tick();
    if (document.activeElement !== draft || !draft.textContent.startsWith('Review the patch') ||
        !draft.textContent.includes('[[XT_ADVISOR]]') || sideComposer.querySelector('.ProseMirror').textContent ||
        kapCalls !== beforeInsert) throw new Error('Advisor instructions must only append to the main draft');
    trigger.click();
    document.querySelector('.xtools-advisor-input .xtools-workflow-actions button').click();
    if (draft.textContent.split('[[XT_ADVISOR]]').length !== 2) throw new Error('Duplicate advisor instructions');
    advisors.open();
    await tick();
    const updated = document.querySelector('.xtools-advisor-dialog[open] form');
    const model = updated.querySelector('select');
    if (model.value !== 'review' || updated.closest('dialog').hasAttribute('data-side') || updated.querySelector('details').open) {
      throw new Error('Expected a compact, centered configuration from Features');
    }
    model.value = '';
    model.dispatchEvent(new Event('change', { bubbles: true }));
    if (!updated.checkValidity()) throw new Error('Opting out should not require consent');
    updated.requestSubmit();
    await tick();
    const before = kapCalls;
    advisors.reset();
    advisors.paint();
    await prompt();
    if (trigger.dataset.enabled !== 'false' || advisors.pickerEvidence !== 'picker-no-advisor' || advisors.tracking || savedFetch !== transport.fetch ||
        tracking.join() !== 'true,false' || before !== kapCalls) throw new Error('Advisor opt-out did not persist');
    draft.textContent = 'Leave this draft alone';
    trigger.click();
    await tick();
    const defaults = document.querySelector('.xtools-advisor-dialog[open] form');
    chooseAdvisorOption(defaults, 'review');
    if (defaults.querySelector('details input[type="checkbox"]').checked ||
        !defaults.querySelector('option[value="manual"]:checked')) throw new Error('Replaced a saved opt-out with first-run defaults');
    checkOnDemand(defaults, 'en');
    const destinationButtons = form => form.querySelectorAll('.xtools-advisor-destination button');
    const [, remember] = destinationButtons(defaults);
    remember.click();
    if (defaults.querySelector('[type="submit"]').textContent !== 'Save as host default' ||
        !defaults.querySelector('.xtools-advisor-hint').textContent.includes('compaction')) throw new Error('Missing host guide opt-in');
    defaults.querySelector('.xtools-advisor-consent input').click();
    defaults.requestSubmit();
    await tick();
    if (draft.textContent !== 'Leave this draft alone' || !composer.querySelector('.xtools-advisor-guide')) {
      throw new Error('Host instructions must not rewrite the composer');
    }
    const landing = () => { advisorSession = undefined; advisors.paint(); };
    const create = async () => {
      const reply = await transport.fetch(location.origin + '/api/v1/sessions', { method: 'POST', body: '{}' });
      advisorSession = (await reply.json()).data.id;
    };
    const send = async (id, steer = false) => {
      const body = { content: [{ type: 'text', text: draft.textContent }], metadata: { display_text: draft.textContent } };
      if (steer) {
        body.delivery = 'steer';
        body.metadata.kimi_code_composer = { version: 1, doc: { type: 'doc' }, attachments: [] };
      }
      const proxy = advisorSession === remoteChat ? '/hosts/' + hostId + '/proxy/api/v1' : '';
      await transport.fetch(location.origin + '/api/v1' + proxy + '/sessions/' + advisorSession + '/prompts/' + id,
        { method: 'PUT', body: JSON.stringify(body) });
      await tick();
      const submitted = submissions.at(-1);
      if (submitted.metadata.display_text !== draft.textContent || submitted.content[0].text !== draft.textContent) {
        throw new Error('Changed user text');
      }
      return submitted.content.length;
    };
    composer.style.width = '298px';
    const guide = () => composer.querySelector('.xtools-advisor-guide');
    const resume = async session => { advisorSession = session; advisors.paint(); await tick(); };
    const checkState = (expected, enabled = false) => {
      if (trigger.dataset.state !== expected || trigger.dataset.enabled !== String(enabled) ||
          trigger.getAttribute('aria-label') !== trigger.title) {
        throw new Error('Expected advisor ' + expected + ', found ' + trigger.dataset.state + ' / ' + trigger.dataset.enabled);
      }
    };
    for (const [language, label] of [['zh', '顾问说明待发送'], ['en', 'instructions pending']]) {
      document.documentElement.lang = language;
      await resume('existing-a');
      checkState('pending');
      if (!trigger.title.includes(label) || !guide() || guide().scrollWidth > guide().clientWidth) throw new Error('Missing inherited state');
    }
    if (await send('continue') !== 2 || guide()) throw new Error('Missing inherited advisor instructions');
    checkState('active', true);
    if (!trigger.title.includes('On-demand advisor active') || await send('continue-again') !== 1) throw new Error('Repeated guide');
    const { advisorSettings } = await import('/src/advisor.mjs');
    const prefs = advisorSettings(window.localStorage);
    prefs.write(hostId, prefs.read('local'), undefined, true);
    await resume(remoteChat);
    checkState('pending');
    if (await send('background-1', true) !== 2 || guide()) throw new Error('Remote steer left instructions pending');
    checkState('active', true);
    if (await send('background-2', true) !== 1) throw new Error('Repeated guide during background activity');
    await resume('existing-b');
    checkState('pending');
    guide().querySelector('button').click();
    await tick();
    checkState('skipped');
    await resume('existing-a');
    checkState('active', true);
    advisors.reset();
    await resume('existing-a');
    if (await send('after-reset') !== 1) throw new Error('Identity refresh discarded the delivery receipt');
    await resume('existing-b');
    checkState('skipped');
    if (guide() || await send('cancelled') !== 1) throw new Error('Rearmed a cancelled guide');
    await resume('existing-c');
    if (await send('reject-once') !== 2) throw new Error('Missing initial attempt');
    checkState('pending');
    if (await send('reject-once') !== 2 || await send('after-retry') !== 1) throw new Error('Invalid advisor retry');
    checkState('active', true);
    await resume('existing-d');
    await send('uncertain');
    checkState('uncertain');
    guide().querySelector('.xtools-workspace-button').click();
    await tick();
    checkState('pending');
    if (await send('user-retry') !== 2) throw new Error('Explicit resend did not attach the guide');
    const savedGuide = submissions.at(-1).content.at(-1).text;
    const user = { type: 'user_message', prompt_ids: ['restored'], text: savedGuide };
    recent.set('from-history', [{ turn_id: 'old', items: [user] }]);
    advisorSession = 'from-history';
    advisors.paint();
    if (await send('immediate') !== 1) throw new Error('First message raced history recovery');
    checkState('active', true);
    await resume('existing-a');
    recent.get('from-history')[0].items.push({ type: 'system', kind: 'compaction', item_id: 'missed' });
    await resume('from-history');
    checkState('pending');
    if (!guide()?.innerText.includes('Context compacted') || await send('restored-once') !== 2 ||
        await send('normal') !== 1 || closed !== 1) throw new Error('Resume after missed compaction failed');
    landing();
    for (const [lang, label] of [['zh', '首条消息'], ['en', 'first message']]) {
      document.documentElement.lang = lang;
      advisors.paint();
      const row = guide();
      row.querySelector('summary').click();
      if (!row.querySelector('summary').innerText.includes(label) || !row.querySelector('p').innerText.includes('[[XT_ADVISOR]]') ||
          !row.querySelector('button[aria-label]') || row.scrollWidth > row.clientWidth ||
          sideComposer.querySelector('.xtools-advisor-guide')) throw new Error('Guide preview or locale mismatch');
    }
    await create();
    if (await send('first') !== 2 || guide() || await send('second') !== 1) throw new Error('Expected a single initial guide');
    const compact = JSON.stringify({ session_id: advisorSession, agent_id: 'main', payload: {
      type: 'item.ended', turn_id: 't', item: { type: 'system', kind: 'compaction', item_id: 'c' },
    } });
    advisors.observe(compact);
    await tick();
    if (!guide()?.innerText.includes('Context compacted') || await send('third') !== 2) throw new Error('Missing restored guide');
    advisors.observe(compact);
    if (await send('fourth') !== 1) throw new Error('Unexpected repeated guide');
    landing();
    guide().querySelector('button').click();
    await tick();
    if (guide() || document.activeElement !== draft) throw new Error('Guide dismissal lost the draft or focus');
    newChat = 'skipped-chat';
    await create();
    if (await send('skip') !== 1 || draft.textContent !== 'Leave this draft alone' || closed !== 1) {
      throw new Error('Cancelled guide, draft or manual feedback mismatch');
    }
    await resume('existing-a');
    checkState('active', true);
    const sentBefore = submissions.length;
    asking = Promise.withResolvers();
    delayedReceipt = Promise.withResolvers();
    const askingPrompt = send('ask-only');
    landing();
    delayedReceipt.resolve();
    await askingPrompt;
    await resume('existing-b');
    await new Promise(resolve => setTimeout(resolve, 400));
    checkState('skipped');
    if (!advisors.busy || composer.querySelector('.xtools-advisor-text')) throw new Error('Lost background advisor');
    mountRight();
    controls.hidePanel();
    draft.focus();
    await resume('existing-a');
    checkState('consulting', true);
    if (!trigger.title.includes('Consulting advisor')) throw new Error('Missing consulting status');
    const advisorPanel = dock();
    if (!advisorPanel || !controls.panelVisible.value || fileDraft.offsetWidth || document.activeElement !== draft ||
        document.querySelector('dialog:modal') || advisorToggle()?.getAttribute('aria-pressed') !== 'true') {
      throw new Error('Expected an automatic non-modal advisor view without stealing focus');
    }
    advisorToggle().click();
    advisors.paint();
    if (dock() || controls.panelVisible.value || !advisors.busy) throw new Error('Advisor reopened or interrupted the consultation');
    trigger.click();
    right.querySelector('.ptb-tab-main').click();
    advisors.paint();
    if (dock() || !controls.panelVisible.value || !fileDraft.offsetWidth || fileDraft.value !== 'Unsaved' ||
        controls.panelTabs.value[0] !== fileTab || controls.activeTabId.value !== 'file') throw new Error('Native preview lost its state');
    advisorToggle().click();
    if (advisorPanel !== dock()) throw new Error('Toolbar failed to reopen advisor');
    const replyPreview = () => advisorPanel.querySelector('.xtools-advisor-records .xtools-advisor-text');
    for (const [lang, label] of [['zh', '执行模型提问'], ['en', 'Execution model’s question']]) {
      document.documentElement.lang = lang;
      advisors.paint();
      const request = advisorPanel.querySelector('.xtools-advisor-question');
      if (request?.querySelector('strong')?.textContent !== label ||
          request.querySelector('div').textContent !== 'Is there a missing case?' ||
          request.querySelector('.xtools-advisor-original > div')?.textContent !== sidePrompt) {
        throw new Error('Invalid advisor request preview: ' + lang);
      }
      if (!replyPreview()?.classList.contains('is-waiting') || advisorPanel.innerText.includes('0 Token')) {
        throw new Error('Expected pending advisor reply and usage');
      }
      const list = advisorPanel.querySelector('.xtools-advisor-records');
      if (!list.clientHeight || list.scrollWidth > list.clientWidth + 1 || advisorPanel.scrollWidth > advisorPanel.clientWidth + 1 ||
          advisorPanel.clientWidth > 310 || advisorToggle().title !== (lang === 'zh' ? '顾问' : 'Advisor')) {
        throw new Error('Narrow advisor sidebar overflow or wrong label: ' + lang);
      }
    }
    const fullPrompt = advisorPanel.querySelector('.xtools-advisor-original');
    fullPrompt.querySelector('summary').click();
    streaming = true;
    asking.resolve();
    await new Promise(resolve => setTimeout(resolve, 300));
    advisors.paint();
    if (replyPreview()?.textContent !== 'Partial <b>text</b>' || replyPreview().childElementCount ||
        !fullPrompt.isConnected || !fullPrompt.open || advisorPanel.querySelector('.xtools-advisor-records button') ||
        advisorPanel.innerText.includes('hidden') || advisorPanel.scrollWidth > advisorPanel.clientWidth + 1) throw new Error('Unsafe live preview');
    streaming = false;
    landing();
    if (dock() || advisorToggle() || !controls.panelVisible.value || !fileDraft.offsetWidth) throw new Error('Leaked advisor across chats');
    await new Promise(resolve => setTimeout(resolve, 400));
    await resume('existing-a');
    checkState('active', true);
    for (const [lang, label] of [['zh', '顾问意见待转交'], ['en', 'Advice ready to send']]) {
      document.documentElement.lang = lang;
      advisors.paint();
      const banner = composer.querySelector('.xtools-advisor-strip:not(.xtools-advisor-guide)');
      if (!banner?.innerText.includes(label) || banner.scrollWidth > banner.clientWidth) throw new Error('Missing pending handoff');
    }
    composer.querySelector('.xtools-advisor-strip:not(.xtools-advisor-guide) button').click();
    if (replyPreview()?.textContent !== 'Check <b>text</b>' || replyPreview().hasAttribute('data-preview') ||
        dock() !== advisorPanel || !advisorPanel.innerText.includes('Input 15 · Output 7 Token')) throw new Error('Lost background record or usage');
    controls.activeTabId.value = 'diff';
    advisors.paint();
    if (dock() || !controls.panelVisible.value) throw new Error('Advisor obscured a new native tab');
    controls.activeTab.value = { type: 'browser' };
    advisors.paint();
    trigger.click();
    const fallback = document.querySelector('.xtools-advisor-dialog:modal');
    if (dock() || advisorToggle() || !fallback) throw new Error('Expected modal fallback for native browser view');
    fallback.querySelector('header .xtools-icon-button').click();
    controls.activeTab.value = fileTab;
    controls.activeTabId.value = 'file';
    advisors.paint();
    trigger.click();
    fileTab.payload = { path: 'another.txt' };
    advisors.paint();
    if (dock() || !controls.panelVisible.value) throw new Error('Advisor obscured a reused native file tab');
    trigger.click();
    controls.hidePanel();
    await tick();
    if (dock() || controls.panelVisible.value) throw new Error('Native hide did not dismiss advisor');
    trigger.click();
    dock().querySelector('textarea').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    if (dock() || controls.panelVisible.value || document.activeElement !== trigger) throw new Error('Unexpected sidebar Escape behavior');
    const advisorBanner = () => composer.querySelector('.xtools-advisor-strip:not(.xtools-advisor-guide)');
    const dismissNotice = () => advisorBanner().querySelector('.xtools-icon-button').click();
    const original = { turn_id: 'one', status: 'ended', outcome: 'completed', items: [
      { type: 'user_message', prompt_ids: ['ask-only'] },
      { type: 'assistant_message', item_id: 'answer', text: '[[XT_ADVISOR]] Is there a missing case?' },
    ] };
    const task = { turn_id: 'task', status: 'ended', outcome: 'completed', items: [{ type: 'notification' }] };
    recent.set('existing-a', [original, task]);
    dismissNotice();
    await resume('existing-b');
    document.documentElement.lang = 'zh';
    await resume('existing-a');
    if (advisorBanner() || !trigger.title.includes('顾问意见待转交')) throw new Error('Dismissed handoff reappeared or task changed owner');
    await resume('existing-b');
    recent.set('existing-a', [original, { turn_id: 'new', status: 'running',
      items: [{ type: 'user_message', prompt_ids: ['other-user-input'] }] }, task]);
    await resume('existing-a');
    if (!advisorBanner()?.innerText.includes('建议已过期') || trigger.title.includes('顾问意见待转交')) {
      throw new Error('A new expiration event must replace the dismissed handoff');
    }
    trigger.click();
    if (dock().querySelectorAll('.xtools-advisor-records button').length !== 1 ||
        !dock().querySelector('[data-verdict="expired"]')) throw new Error('Expired advice still offers handoff');
    trigger.click();
    dismissNotice();
    await resume('existing-b');
    document.documentElement.lang = 'en';
    await resume('existing-a');
    if (advisorBanner()) throw new Error('Dismissed expiry returned after navigation');
    recent.set('prior-question', [{ turn_id: 'old', status: 'ended', outcome: 'completed', items: [
      user, { type: 'assistant_message', item_id: 'older', text: '[[XT_ADVISOR]] Check the previous result' },
    ] }]);
    await resume('prior-question');
    for (const [lang, label] of [['zh', '重新咨询'], ['en', 'Ask again']]) {
      document.documentElement.lang = lang;
      advisors.paint();
      const retry = composer.querySelector('[data-advisor-retry="review"]');
      if (retry?.innerText !== label || retry.parentNode.scrollWidth > retry.parentNode.clientWidth) {
        throw new Error('Missing retry or overflow: ' + lang);
      }
    }
    trigger.click();
    if (!dock()?.querySelector('[data-advisor-retry="review"]')) throw new Error('Missing review retry');
    if (closed !== 2 || submissions.length !== sentBefore + 1) throw new Error('Unexpected automatic consultation or feedback');
    trigger.click();
    const preset = {
      primary: { id: 'review', provider: 'managed:kimi-code', role: 'quality', effort: 'high' },
      second: { id: 'b', provider: 'beta', role: 'security' },
      mode: 'steps', forward: true, every: 9, seconds: 88, timeout: 55, calls: 6, tokens: 1350,
    };
    const refreshPrefs = async () => {
      window.dispatchEvent(new StorageEvent('storage', { key: prefs.key }));
      advisors.paint();
      await tick();
    };
    async function openSettings(expected) {
      if (!advisors.open()) throw new Error('Missing advisor settings');
      await tick();
      const dialog = document.querySelector('.xtools-advisor-dialog[open]');
      dialog.style.width = '320px';
      const form = dialog.querySelector('form');
      const source = dialog.querySelector('.xtools-advisor-source');
      if (source?.dataset.source !== expected || !trigger.title.includes(source.firstElementChild.textContent)) {
        throw new Error('Advisor source mismatch: ' + expected + ' / ' + trigger.title);
      }
      const save = form.querySelector('button[type="submit"]');
      const permission = form.querySelector('.xtools-advisor-consent input');
      const [chatOnly, remember] = destinationButtons(form);
      const selected = el => el?.matches('[aria-selected="true"],[aria-pressed="true"]');
      if (!selected(chatOnly) || selected(remember) || !save.disabled ||
          !!form.querySelector('.xtools-advisor-destination .ui-seg') !==
            (advisorSession !== 'legacy-settings' && runtime.nativeUi.has('SegmentedControl'))) {
        throw new Error('Pristine form can overwrite settings or lost its destination control');
      }
      const advanced = form.querySelector('details');
      advanced.open = true;
      if (dialog.scrollWidth > dialog.clientWidth + 1) throw new Error('Narrow advisor configuration overflow');
      return { form, source, save, permission, remember, chatOnly, forward: advanced.querySelector('input[type="checkbox"]'),
        timeout: advanced.querySelector('input[max="300"]') };
    }
    const setNumber = (input, value) => {
      input.value = value;
      input.dispatchEvent(new Event('input', { bubbles: true }));
    };
    prefs.write('local', preset, undefined, true);
    await refreshPrefs();
    for (const lang of ['zh', 'en']) {
      document.documentElement.lang = lang;
      document.documentElement.dataset.colorScheme = lang === 'zh' ? 'dark' : 'light';
      const session = 'settings-' + lang;
      await resume(session);
      checkState('configured', true);
      trigger.click();
      const sidebar = dock();
      sidebar.querySelector('header .xtools-workflow-actions button').click();
      await tick();
      const source = sidebar.querySelector('.xtools-advisor-source');
      const clear = source.querySelector('.xtools-advisor-clear');
      const scopeRow = sidebar.querySelector('.xtools-advisor-actions');
      if (!clear?.getAttribute('aria-label') || sidebar.querySelector('.xtools-advisor-grant')?.dataset.state !== 'granted' ||
          !scopeRow.contains(sidebar.querySelector('button[type="submit"]'))) throw new Error('Missing advisor settings actions');
      for (const width of [681, 320, 280]) {
        sidebar.parentElement.style.width = width + 'px';
        for (const advanced of [false, true]) {
          sidebar.querySelector('details').open = advanced;
          if (sidebar.scrollWidth > sidebar.clientWidth + 1 || scopeRow.scrollWidth > scopeRow.clientWidth + 1) {
            throw new Error('Advisor sidebar overflow at ' + width + 'px in ' + lang);
          }
        }
      }
      clear.click();
      if (!source.hasAttribute('data-confirm') || !prefs.read('local').primary) throw new Error('Cleared default without confirmation');
      source.querySelector('button').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
      if (dock() !== sidebar || !source.contains(clear) || !prefs.read('local').primary) throw new Error('Cannot cancel clearing defaults');
      sidebar.querySelector('header .xtools-icon-button').click();
      if (dock() || controls.panelVisible.value || scopeRow.querySelector('.ui-seg')) throw new Error('Leaked advisor settings');
      const inherited = await openSettings('inherited');
      const { form, permission, remember, forward, timeout, save } = inherited;
      if (!permission.checked || !forward.checked || timeout.value !== '55' ||
          [...form.querySelectorAll('input[type=number]')].map(el => el.value).join() !== '9,88,6,55,1350' ||
          !['review', 'quality', 'high', 'steps', 'b', 'security'].every(id => form.querySelector('option[value="' + id + '"]:checked'))) {
        throw new Error('Incomplete inherited settings');
      }
      form.requestSubmit();
      if (!form.isConnected || prefs.resolve(session, 'local').source !== 'inherited') throw new Error('No-op submit wrote an override');
      setNumber(timeout, 42);
      if (save.disabled || !permission.checked) throw new Error('Timeout lost consent');
      setNumber(timeout, 55);
      if (!save.disabled) throw new Error('Reverting a change must restore disabled Save');
      forward.click();
      if (permission.checked || !save.disabled) throw new Error('Forwarding change kept permission');
      forward.click();
      chooseAdvisorOption(form, 'architecture');
      if (!permission.checked || save.disabled) throw new Error('Changing review focus lost consent');
      const second = form.querySelector('details .xtools-advisor-model');
      second.value = 'c';
      second.dispatchEvent(new Event('change', { bubbles: true }));
      if (permission.checked || !save.disabled) throw new Error('Same-provider model swap kept consent');
      permission.click();
      remember.click();
      if (permission.checked) throw new Error('A new chat grant expanded to host scope');
      inherited.chatOnly.click();
      second.value = 'b';
      second.dispatchEvent(new Event('change', { bubbles: true }));
      setNumber(timeout, 42);
      form.requestSubmit();
      await tick();
      if (prefs.read('local').timeout !== 55 || prefs.read(session, 'local').timeout !== 42) throw new Error('Chat changed host defaults');
      const chat = await openSettings('sessionOnly');
      chat.remember.click();
      if (chat.permission.checked || !chat.save.disabled) throw new Error('Promotion must require host permission');
      chat.permission.click();
      chat.form.requestSubmit();
      await tick();
      if (prefs.read('local').timeout !== 42 || prefs.resolve(session, 'local').source !== 'inherited') {
        throw new Error('Promoted chat stopped following defaults');
      }
      prefs.write('local', preset, undefined, true);
      await refreshPrefs();
      const changed = await openSettings('inherited');
      if (changed.timeout.value !== '55' || !changed.permission.checked) throw new Error('Default update did not propagate');
      changed.permission.click();
      if (changed.save.disabled || changed.form.querySelector('.xtools-advisor-grant').dataset.state !== 'revoking') {
        throw new Error('Missing permission revocation');
      }
      changed.form.requestSubmit();
      await tick();
      checkState('revoked');
      if (advisors.pickerEvidence !== 'advisor-revoked') throw new Error('Revoked advisor appears active in diagnostics');
      if (prefs.read(session, 'local').primary || !prefs.read('local').primary) throw new Error('Revocation scope mismatch');
      const paused = await openSettings('sessionOnly');
      if (paused.permission.checked || paused.timeout.value !== '55') throw new Error('Revoked values not preserved');
      paused.source.querySelector('button').click();
      await tick();
      checkState('configured', true);
      if (prefs.resolve(session, 'local').source !== 'inherited') throw new Error('Could not restore host defaults');

      // New chat opens an anchored host editor, not the current-chat sidebar.
      landing();
      trigger.click();
      await tick();
      const popup = document.querySelector('dialog.xtools-advisor-dialog[data-defaults][open]');
      const body = popup.querySelector('.xtools-advisor-scroll');
      const footer = popup.querySelector('.xtools-advisor-actions');
      const submit = footer.querySelector('[type="submit"]');
      const reset = footer.querySelector('.xtools-advisor-clear');
      if (popup.querySelector('.xtools-advisor-destination') || !popup.querySelector('[data-source="hostDefault"] small') ||
          !submit.disabled || !reset?.getAttribute('aria-label') || !body.querySelector('.xtools-advisor-consent input').checked) {
        throw new Error('Incorrect host settings in the new-chat popover');
      }
      popup.style.width = lang === 'zh' ? '416px' : '300px';
      window.dispatchEvent(new Event('resize'));
      body.querySelector('details').open = true;
      const edge = popup.getBoundingClientRect();
      const button = trigger.getBoundingClientRect();
      if (edge.left < 0 || edge.right > innerWidth + 1 || edge.top < 0 || edge.bottom > innerHeight + 1 ||
          (button.top >= 300 && (popup.dataset.side !== 'above' || Math.abs(edge.bottom - button.top + 8) > 1))) {
        throw new Error('New-chat advisor popover lost its anchor in ' + lang);
      }
      const top = footer.getBoundingClientRect().top;
      body.scrollTop = body.scrollHeight;
      if (!body.scrollTop || body.clientHeight < 60 || footer.getBoundingClientRect().top !== top ||
          body.getBoundingClientRect().bottom > top + 1 || footer.getBoundingClientRect().bottom > edge.bottom + 1 ||
          [popup, body, footer].some(el => el.scrollWidth > el.clientWidth + 1)) {
        throw new Error('Unreachable advisor fields or actions in ' + lang);
      }
      setNumber(body.querySelector('input[max="300"]'), 42);
      reset.click();
      if (!footer.querySelector('[role="alert"]') || !footer.querySelector('.xtools-danger') || !prefs.read('local').primary) {
        throw new Error('Missing host reset confirmation');
      }
      document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
      if (!footer.contains(submit) || submit.disabled || prefs.read('local').timeout !== 55) throw new Error('Lost pending edit on cancel');
      submit.click();
      await tick();
      if (popup.open || prefs.read(session, 'local').timeout !== 42 || prefs.resolve(session, 'local').source !== 'inherited') {
        throw new Error('New-chat settings did not update the host default');
      }
      prefs.write('local', preset, undefined, true);
      await refreshPrefs();
    }
    const entries = JSON.parse(localStorage.getItem(prefs.key));
    entries.push({ key: 'legacy-settings', settings: preset });
    localStorage.setItem(prefs.key, JSON.stringify(entries));
    await resume('legacy-settings');
    checkState('needsConsent');
    if (advisors.pickerEvidence !== 'advisor-needs-consent') throw new Error('Missing consent status in diagnostics');
    const legacy = await openSettings('sessionOnly');
    if (legacy.permission.checked || !legacy.forward.checked) throw new Error('Legacy consent was assumed or choices lost');
    legacy.permission.click();
    legacy.form.requestSubmit();
    await tick();
    checkState('configured', true);
    const saved = await openSettings('sessionOnly');
    if (!saved.permission.checked || closed !== 2 || submissions.length !== sentBefore + 1) {
      throw new Error('Consent not persisted or unexpected review on settings change');
    }
    saved.source.querySelector('.xtools-advisor-clear').click();
    saved.source.querySelector('.xtools-danger').click();
    await tick();
    if (prefs.read('local').primary || !prefs.read('legacy-settings').primary) throw new Error('Clear affected the wrong settings');
    landing();
    trigger.click();
    await tick();
    const fresh = document.querySelector('dialog[data-defaults][open] form');
    chooseAdvisorOption(fresh, 'review');
    checkFirstSelection(fresh, 'en');
    const beforeSave = kapCalls;
    fresh.requestSubmit();
    if (prefs.read('local').primary || !fresh.isConnected) throw new Error('Saved a fresh host without approval');
    fresh.querySelector('.xtools-advisor-consent input').click();
    fresh.requestSubmit();
    await tick();
    const inherited = prefs.read('unconfigured', 'local');
    if (inherited.mode !== 'smart' || !inherited.forward || !inherited.autoInstructions ||
        prefs.read('legacy-settings', 'local').mode !== 'steps' || kapCalls !== beforeSave || submissions.length !== sentBefore + 1) {
      throw new Error('New host defaults failed to persist, overwrote an override or triggered a request');
    }
    await scope.dispose();
    if (document.querySelector('.xtools-advisor-trigger, .xtools-advisor-dialog, .xtools-advisor-strip, .xtools-advisor-toggle, [data-xtools-advisor]') ||
        controls.panelVisible.value ||
        savedFetch !== transport.fetch) throw new Error('Residual advisor UI or hook');
    result.textContent = 'passed';
  } catch (error) { result.textContent = error.stack || error.message; }
}

export function nativeStoreAccessor(source, name) {
  const symbol = source.match(new RegExp('([\\w$]+)=[\\w$]+\\("kimi\\.' + name + '"'))?.[1];
  // A minified identifier can contain a literal $ (e.g. $se for kimi.models).
  const accessor = symbol && source.match(new RegExp('function ([\\w$]+)\\(\\)\\{return ' +
    symbol.replaceAll('$', '\\$') + '\\(([\\w$]+)\\)\\}'));
  if (!accessor) throw new Error('Native store accessor changed: kimi.' + name);
  return accessor;
}

export async function verifyBrowser(directory, resources, contract) {
  const assets = join(resources, 'desktop-dist', 'assets');
  const load = name => readFileSync(join(assets, name), 'utf8');
  const main = load(readdirSync(assets).find(name => /^main-[\w-]+\.js$/.test(name)));
  const manifest = nativeControls(main, load);
  const file = manifest.MenuItem.file;
  const source = load(file);
  const boot = { desktopVersion: contract.version, bundleHash: contract.hash, terminal: contract.terminal, tray: contract.tray };
  const mainStyles = readdirSync(assets).filter(name => /^main-[\w-]+\.css$/.test(name)).map(load).join('\n');
  const emptyCard = /\.empty-composer\[(data-v-[\w-]+)\]\s+\.composer-card\s*\{[^}]+\}/.exec(mainStyles);
  boot.emptyComposerScope = emptyCard?.[1];
  boot.reviewed = desktopSupport(boot) === 'matched';
  const provider = /\.provide\(([\w$]+),([\w$]+)=>([\w$]+)\(\2\)\?\.component\)/.exec(main);
  if (provider && manifest.Icon) {
    const bindings = nativeImports(main).filter(item => item.file === manifest.Icon.file);
    const key = bindings.find(item => item.local === provider[1])?.symbol;
    const lookup = bindings.find(item => item.local === provider[3])?.symbol;
    if (key && lookup) boot.icons = { key, lookup };
  }
  const reducer = source.lastIndexOf('function ', source.indexOf('case"turns.removed":'));
  const reduce = /^function ([\w$]+)\(/.exec(source.slice(reducer))?.[1];
  const drop = /function [\w$]+\([^(){}]+\)\{return ([\w$]+)\([^()]+\)\.folderPaths\}/.exec(main);
  const parser = drop && main.lastIndexOf('function ' + drop[1] + '(', drop.index);
  const method = name => new RegExp('async ' + name + '\\([^)]*\\)\\{.{1,1200}?\\}(?=async [\\w$]+\\()').exec(main)?.[0];
  const methods = ['addWorkspace', 'getSession', 'undoSession'].map(method);
  if (!reduce || !drop || parser < 0 || methods.some(m => !m)) throw new Error('Native workspace action probe changed');
  const actions = main.slice(parser, drop.index) + '\nexport { ' + drop[1] + ' as dropItems };' +
    '\nexport const actions = {' + methods.join(',') + '};';
  const store = name => nativeStoreAccessor(source, name);
  const exports = [store('workspaces')[1] + ' as testWorkspaces', store('workspaces')[2] + ' as testPinia',
    store('models')[1] + ' as testModels',
    store('files')[1] + ' as testFiles', store('auth')[1] + ' as testAuth', store('sessionViews')[1] + ' as testSessionViews',
    store('sessions')[1] + ' as testSessions', store('hosts')[1] + ' as testHosts', reduce + ' as testReduce'];
  const init = /let ([\w$]+)=null;function ([\w$]+)\(e\)\{\1=e\}function [\w$]+\(\)\{if\(\1===null\)throw new Error\("\[@moonshot-ai\/app-client\] client api not initialized/.exec(source);
  if (init) exports.push(init[2] + ' as testInit');
  // Exercise the editor and quota stores for reviewed 1.8+ clients.
  if (boot.reviewed && !/^1\.[67]\./.test(contract.version)) {
    for (const name of ['prompt', 'approvals', 'connection']) {
      exports.push(store(name)[1] + ' as test' + name[0].toUpperCase() + name.slice(1));
    }
    const schema = /const ([\w$]+)=new [\w$]+\(\{nodes:\{doc:\{content:"block\+"},paragraph:/.exec(source);
    const editorState = /class ([\w$]+)\{constructor\(\w+\)\{this.config=\w+\}get schema\(\)\{return this.config.schema\}get plugins/.exec(source);
    const editorView = /class ([\w$]+)\{constructor\(\w+,\w+\)\{this._root=null,this.focused=!1,this.trackWrites=null/.exec(source);
    if (!schema || !editorState || !editorView) throw new Error('Desktop editor fixture needs review');
    exports.push(schema[1] + ' as testSchema', editorState[1] + ' as testEditorState', editorView[1] + ' as testEditorView');
  }
  const server = createServer((req, res) => {
    const path = req.url.split('?')[0];
    if (path === '/') {
      res.setHeader('content-type', 'text/html; charset=utf-8');
      res.setHeader('content-security-policy', "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src data:; connect-src 'none'");
      return res.end(`<!doctype html><html lang="zh"><body><div id="app">
        <div class="ws-pill-row"><button class="ws-chip"><span class="ws-chip-name"></span></button>
          <div class="ws-panel"><div class="ws-list"><button class="ws-row"><span class="ws-name"></span>
          <span class="ui-menu-item__description"></span></button></div>
          <button class="ui-menu-item" role="button">Add</button></div></div></div>
        <pre id="result">loading</pre><script type="module" src="/test.js"></script></body></html>`);
    }
    if (path === '/native.css') {
      res.setHeader('content-type', 'text/css; charset=utf-8');
      return res.end([...readdirSync(assets).filter(name => /^(?:style|icons)-[\w-]+\.css$/.test(name)).map(load),
        emptyCard?.[0]].join('\n'));
    }
    if (path === '/src/styles.css') {
      res.setHeader('content-type', 'text/css; charset=utf-8');
      return res.end(readFileSync(new URL('../src/styles.css', import.meta.url)));
    }
    let js;
    try {
      if (path === '/test.js') js = '(' + exercise.toString() + ')(' + JSON.stringify(manifest) + ',' + JSON.stringify(boot) + ')';
      else if (path === '/test-actions.js') js = actions;
      else if (/^\/assets\/[\w-][\w.-]*\.js$/.test(path)) {
        js = load(path.slice(8));
        if (path === '/assets/' + file) js += '\nexport {' + exports.join(',') + '};';
      } else if (/^\/src\/[\w-]+\.mjs$/.test(path)) {
        js = readFileSync(new URL('..' + path, import.meta.url), 'utf8');
        if (path.endsWith('/feature-runtime.mjs')) js = js.replace('return { start, close, control, async preferences',
          'return { implementations, manager, renderStandalone, workspaceView, workspacePage, nativeUi, start, close, control, async preferences');
      }
    } catch {}
    if (!js) return res.writeHead(404).end();
    res.setHeader('content-type', 'application/javascript; charset=utf-8');
    res.end(js);
  });
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
  try {
    const chrome = process.env.CHROME_PATH || join(process.env.ProgramFiles, 'Google/Chrome/Application/chrome.exe');
    const { stdout } = await promisify(execFile)(chrome, ['--headless', '--disable-background-networking', '--disable-extensions',
      '--disable-component-update', '--no-first-run', '--disable-sync', '--disable-gpu', '--user-data-dir=' + join(directory, 'profile'),
      '--virtual-time-budget=6500', '--dump-dom', 'http://127.0.0.1:' + server.address().port + '/'],
    { timeout: 45_000, maxBuffer: 2e6, windowsHide: true });
    const result = stdout.match(/<pre id="result">([^<]+)<\/pre>/)?.[1];
    if (result !== 'passed') throw new Error('Browser probe failed: ' + String(result).slice(0, 150));
  } finally { server.closeAllConnections(); server.close(); }
}
