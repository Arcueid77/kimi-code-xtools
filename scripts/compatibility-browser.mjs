import { execFile } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { nativeControls } from './native-ui.mjs';

// This test runs only for pinned archives. It imports native stores and controls,
// with a local fixture replacing the API bootstrap. It never starts the client.
async function exercise(manifest) {
  const result = document.querySelector('#result');
  try {
    const { createFeatureRuntime } = await import('/src/feature-runtime.mjs');
    const { featurePreset } = await import('/src/feature-config.mjs');
    const { workspaceLoader } = await import('/src/workspace.mjs');
    const { remoteHost, remoteId } = await import('/src/remote-identity.mjs');
    const { createRemoteSidebar } = await import('/src/remote-sidebar.mjs');
    const native = await import('/assets/' + manifest.MenuItem.file);
    const app = document.querySelector('#app');
    const ws = native.testWorkspaces();
    native.testSessions();
    const hosts = native.testHosts();
    app.__vue_app__ = { config: { globalProperties: { $pinia: native.testPinia } } };
    const hostId = remoteHost('account', 'device');
    const name = '.kimi-code-xtools-standalone';
    const local = { id: 'fixture', name, kind: 'implicit', root: 'C:/Users/fixture/' + name, additionalDirs: [], sessionCount: 2 };
    const remote = { ...local, id: remoteId(hostId, 'fixture'), hostId, root: '/home/user/' + name };
    ws.fsHome = 'C:/Users/fixture';
    ws.storedActiveWorkspaceId = local.id;
    hosts.hosts = [{ id: hostId, name: 'Demo', status: 'ready' }];
    const runtime = createFeatureRuntime(window, app, { nativeUi: manifest }, featurePreset());
    await runtime.nativeUi.load();
    native.testInit?.({ listWorkspaces: async () => [remote, local] });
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
    const panel = document.createElement('div');
    panel.className = 'session-list-panel';
    const list = document.createElement('div');
    list.className = 'sessions';
    panel.append(list);
    app.append(panel);
    const devices = [{ id: 'device', name: 'Demo', hostId, selected: true, status: 'online' }];
    let added;
    let located;
    const adapter = {
      describe: () => ({ devices, snapshots: new Map(), inventory: { account: 'account' } }),
      projectBrowser: (host) => ({
        browse: async (path = '/home') => ({ path, entries: path === '/home' ? [{ name: 'Demo', path: '/home/Demo' }] : [] }),
        async add(path) { added = [host, path]; return remote.id; },
      }),
    };
    app._vnode = { component: { type: { __name: 'SessionListPanel' }, exposed: { locateWorkspace(id) { located = id; } } } };
    const sidebar = createRemoteSidebar(adapter, {
      nativeUi: runtime.nativeUi, language: () => document.documentElement.lang, activeSession: () => undefined,
      schedule: () => sidebar.render(app), store: (id) => id === 'kimi.workspaces' ? ws : undefined,
    });
    const tick = () => new Promise((resolve) => setTimeout(resolve, 16));
    sidebar.render(app);
    await tick();
    const heading = list.querySelector('[data-xtools-host]');
    heading.click();
    await tick();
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
      dialog.querySelector(lang === 'zh' ? 'footer button:first-child' : 'footer button:last-child').click();
      await tick();
      if (dialog.isConnected || (lang === 'zh' && added)) throw new Error('Remote picker did not close cleanly');
    }
    if (added?.[0] !== hostId || added[1] !== '/home/Demo' || located !== remote.id || heading.getAttribute('aria-expanded') !== 'true') {
      throw new Error('Remote project was not revealed on its host');
    }
    sidebar.dispose(app);
    result.textContent = 'passed';
  } catch (error) { result.textContent = error.message; }
}

export async function verifyBrowser(directory, resources) {
  const assets = join(resources, 'desktop-dist', 'assets');
  const load = name => readFileSync(join(assets, name), 'utf8');
  const main = load(readdirSync(assets).find(name => /^main-[\w-]+\.js$/.test(name)));
  const manifest = nativeControls(main, load);
  const file = manifest.MenuItem.file;
  const source = load(file);
  function store(name) {
    const symbol = source.match(new RegExp('([\\w$]+)=[\\w$]+\\("kimi\\.' + name + '"'))?.[1];
    return source.match(new RegExp('function ([\\w$]+)\\(\\)\\{return ' + symbol + '\\(([\\w$]+)\\)\\}'));
  }
  const exports = [store('workspaces')[1] + ' as testWorkspaces', store('workspaces')[2] + ' as testPinia',
    store('sessions')[1] + ' as testSessions', store('hosts')[1] + ' as testHosts'];
  const init = /let ([\w$]+)=null;function ([\w$]+)\(e\)\{\1=e\}function [\w$]+\(\)\{if\(\1===null\)throw new Error\("\[@moonshot-ai\/app-client\] client api not initialized/.exec(source);
  if (init) exports.push(init[2] + ' as testInit');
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
    let js;
    try {
      if (path === '/test.js') js = '(' + exercise.toString() + ')(' + JSON.stringify(manifest) + ')';
      else if (/^\/assets\/[\w-][\w.-]*\.js$/.test(path)) {
        js = load(path.slice(8));
        if (path === '/assets/' + file) js += '\nexport {' + exports.join(',') + '};';
      } else if (/^\/src\/[\w-]+\.mjs$/.test(path)) {
        js = readFileSync(new URL('..' + path, import.meta.url), 'utf8');
        if (path.endsWith('/feature-runtime.mjs')) js = js.replace('return { start, close, control, async preferences',
          'return { renderStandalone, workspaceView, nativeUi, start, close, control, async preferences');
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
