const viewKey = 'kimi-code-xtools.workspace-view';
import { createFeaturePage } from './feature-page.mjs';

const views = ['overview', 'remote', 'features', 'diagnostics', 'settings'];
const viewIcons = { overview: 'list', remote: 'server', features: 'sliders', diagnostics: 'info', settings: 'settings' };
const build = new URL(import.meta.url).pathname.match(/\/kimi-code-xtools\/([a-f0-9]{16})\//)?.[1]?.slice(0, 8);
const repository = 'https://github.com/Arcueid77/kimi-code-xtools';

const labels = {
  zh: {
    overview: '概览', remote: '远程主机', features: '功能', diagnostics: '诊断', settings: '设置', back: '返回对话',
    metrics: '当前会话', speed: '生成速度', firstToken: '首字延迟', cacheHit: '缓存命中率',
    chat: '会话', standalone: '新建无项目会话', opening: '正在打开…',
    standaloneError: '无法打开无项目会话。请检查 Kimi 的本地服务和专用目录。',
    display: '界面', interfaceLanguage: '界面语言', followLanguage: '跟随 Kimi Code',
    tps: '显示 TPS', tpsDescription: '在对话输入框的上下文环旁显示生成速度。',
    updates: '更新与修复', check: '检查更新', automatic: '自动检查更新',
    automaticDescription: '每 6 小时检查并安装正式 Release。', sourceMissing: '运行安装脚本关联当前仓库后，即可检查更新。',
    release: 'Release 状态', repair: '客户端升级修复', version: '已安装版本',
    about: '关于', source: '项目仓库', ready: '等待检查', loading: '正在读取…',
    unavailable: '无法连接 XTools 后台。', actionFailed: '操作未完成，请稍后重试。',
    checking: '正在检查…', installing: '正在安装…', current: '已是最新版本', noRelease: '尚无正式 Release',
    installed: '已安装', available: '有可用更新', failed: '失败', configChanged: '更新设置已变更', repairIdle: '等待客户端升级', pendingReload: '已修复，待刷新',
    repaired: '窗口已加载', pendingHint: '如果窗口没有自动重载，请先进入新建会话，再按 Ctrl+R。',
  },
  en: {
    overview: 'Overview', remote: 'Remote hosts', features: 'Features', diagnostics: 'Diagnostics', settings: 'Settings', back: 'Back to chat',
    metrics: 'Current conversation', speed: 'Generation speed', firstToken: 'Time to first token', cacheHit: 'Cache hit rate',
    chat: 'Conversation', standalone: 'New chat without a project', opening: 'Opening…',
    standaloneError: 'Could not open the standalone chat. Check the local Kimi service and working directory.',
    display: 'Display', interfaceLanguage: 'Interface language', followLanguage: 'Follow Kimi Code',
    tps: 'Show TPS', tpsDescription: 'Show generation speed beside the context indicator in the composer.',
    updates: 'Updates and repair', check: 'Check for updates', automatic: 'Check for updates automatically',
    automaticDescription: 'Check for and install stable Releases every six hours.', sourceMissing: 'Run the installer to connect the current repository before checking for updates.',
    release: 'Release status', repair: 'Desktop upgrade repair', version: 'Installed version',
    about: 'About', source: 'Project repository', ready: 'Waiting for a check', loading: 'Loading…',
    unavailable: 'Could not connect to the XTools helper.', actionFailed: 'The action could not complete. Try again shortly.',
    checking: 'Checking…', installing: 'Installing…', current: 'Up to date', noRelease: 'No stable Release yet',
    installed: 'Installed', available: 'Update available', failed: 'Failed', configChanged: 'Update settings changed', repairIdle: 'Waiting for a Desktop upgrade',
    pendingReload: 'Repaired, awaiting reload', repaired: 'Window loaded',
    pendingHint: 'If the window stays open, go to New Session and press Ctrl+R.',
  },
};

const phases = {
  checking: 'checking', installing: 'installing', current: 'current', 'no-release': 'noRelease',
  installed: 'installed', available: 'available', failed: 'failed', 'config-changed': 'configChanged',
};

export function createWorkspacePage({ app, language, languageMode, setLanguageMode, nativeUi, remote, manager, overview, openStandalone, toggleTps, onChange, features }) {
  let current;
  try {
    const saved = window.sessionStorage.getItem(viewKey);
    if (views.includes(saved)) current = saved;
  } catch {}
  let page;
  let host;
  let refreshTimer;
  let status;
  let statusUnavailable = false;
  let actionError = false;
  let requesting = false;
  let requestedAt = 0;
  let loadingStatus = false;
  let previousLanguage;
  let renderedView;
  let featurePage;
  const controls = [];

  function storeView() {
    try {
      if (current) window.sessionStorage.setItem(viewKey, current);
      else window.sessionStorage.removeItem(viewKey);
    } catch {}
  }

  function setText(node, value) {
    if (node.textContent !== value) node.textContent = value;
  }

  function select(key) {
    if (current === key) return;
    current = key;
    storeView();
    render();
    onChange();
  }

  function close(restoreFocus = false) {
    if (!current) return;
    current = undefined;
    storeView();
    render();
    onChange();
    if (restoreFocus) app.querySelector('.xtools-entry')?.focus();
  }

  function node(selector) {
    return page?.querySelector(selector);
  }

  function buildPage() {
    const main = document.createElement('main');
    main.className = 'xtools-workspace';
    main.setAttribute('aria-labelledby', 'xtools-workspace-title');
    main.innerHTML = `
      <div class="xtools-workspace-inner">
        <header class="xtools-workspace-header">
          <h1 id="xtools-workspace-title">XTools</h1>
          <button type="button" class="xtools-workspace-back"></button>
        </header>
        <div class="xtools-workspace-layout">
          <nav class="xtools-workspace-nav" aria-label="XTools">
            <button type="button" data-xtools-view="overview"></button>
            <button type="button" data-xtools-view="remote"></button>
            <button type="button" data-xtools-view="features"></button>
            <button type="button" data-xtools-view="diagnostics"></button>
            <button type="button" data-xtools-view="settings"></button>
          </nav>
          <div class="xtools-workspace-content">
            <section data-xtools-section="overview" aria-labelledby="xtools-overview-title">
              <h2 id="xtools-overview-title" data-copy="overview"></h2>
              <h3 data-copy="metrics" data-requires="metrics.generation"></h3>
              <dl class="xtools-workspace-metrics" data-requires="metrics.generation">
                <div><dt data-copy="speed"></dt><dd data-value="speed"></dd></div>
                <div><dt data-copy="firstToken"></dt><dd data-value="firstToken"></dd></div>
                <div><dt data-copy="cacheHit"></dt><dd data-value="cacheHit"></dd></div>
              </dl>
              <p class="xtools-workspace-note" data-value="detail" data-requires="metrics.generation"></p>
              <h3 data-copy="chat" data-requires="chat.standalone"></h3>
              <div class="xtools-workspace-group" data-requires="chat.standalone">
                <div class="xtools-workspace-row">
                  <button type="button" class="xtools-workspace-button xtools-workspace-primary" data-action="standalone"></button>
                </div>
                <p class="xtools-workspace-notice" data-value="standaloneError" role="alert" hidden></p>
              </div>
            </section>
            <section data-xtools-section="remote" aria-labelledby="xtools-remote-title" hidden>
              <h2 id="xtools-remote-title" data-copy="remote"></h2>
              <div class="xtools-workspace-group xtools-workspace-hosts"></div>
            </section>
            <section data-xtools-section="features" aria-labelledby="xtools-features-title" hidden>
              <h2 id="xtools-features-title" data-copy="features"></h2>
            </section>
            <section data-xtools-section="diagnostics" aria-labelledby="xtools-diagnostics-title" hidden>
              <h2 id="xtools-diagnostics-title" data-copy="diagnostics"></h2>
            </section>
            <section data-xtools-section="settings" aria-labelledby="xtools-settings-title" hidden>
              <h2 id="xtools-settings-title" data-copy="settings"></h2>
              <h3 data-copy="display"></h3>
              <div class="xtools-workspace-group">
                <div class="xtools-workspace-row xtools-language-row">
                  <span id="xtools-interface-language" data-copy="interfaceLanguage"></span>
                  <select data-action="language" aria-labelledby="xtools-interface-language">
                    <option value="follow"></option>
                    <option value="zh">简体中文</option>
                    <option value="en">English</option>
                  </select>
                </div>
                <div class="xtools-workspace-row">
                  <div><span id="xtools-tps-setting" data-copy="tps"></span><p data-copy="tpsDescription"></p></div>
                  <button type="button" class="xtools-switch" data-action="tps" role="switch" aria-labelledby="xtools-tps-setting"></button>
                </div>
              </div>
              <h3 data-copy="updates"></h3>
              <div class="xtools-workspace-group">
                <div class="xtools-workspace-row">
                  <div><span data-copy="release"></span><p data-value="release" role="status"></p></div>
                  <button type="button" class="xtools-workspace-button" data-action="check"></button>
                </div>
                <div class="xtools-workspace-row">
                  <div><span id="xtools-automatic-setting" data-copy="automatic"></span><p data-copy="automaticDescription"></p></div>
                  <button type="button" class="xtools-switch" data-action="automatic" role="switch" aria-labelledby="xtools-automatic-setting"></button>
                </div>
                <div class="xtools-workspace-row">
                  <div><span data-copy="repair"></span><p data-value="repair" role="status"></p></div>
                </div>
                <p class="xtools-workspace-notice" data-value="actionError" role="alert" hidden></p>
              </div>
              <h3 data-copy="about"></h3>
              <div class="xtools-workspace-group">
                <div class="xtools-workspace-row">
                  <div><span>XTools</span><p><span data-copy="version"></span> <code data-value="version"></code></p></div>
                  <a class="xtools-workspace-link" href="${repository}" target="_blank" rel="noopener noreferrer" data-copy="source"></a>
                </div>
              </div>
            </section>
          </div>
        </div>
      </div>`;
    if (features) {
      featurePage = createFeaturePage(document, features, language, nativeUi);
      main.querySelector('[data-xtools-section="features"]').append(featurePage.root);
      main.querySelector('[data-xtools-section="diagnostics"]').append(featurePage.diagnostics);
    }
    function register(fallback, activate, details) {
      if (fallback.tagName === 'SELECT') fallback.addEventListener('change', () => activate(fallback.value));
      else fallback.addEventListener('click', activate);
      const attributes = Object.fromEntries([...fallback.attributes].filter(({ name }) =>
        name === 'class' || name.startsWith('data-') || name === 'aria-labelledby').map(({ name, value }) => [name, value]));
      controls.push({ fallback, activate, details, attributes });
    }
    register(main.querySelector('.xtools-workspace-back'), () => close(true), (copy) => ({ label: copy.back, icon: 'chevron-left' }));
    for (const item of main.querySelectorAll('[data-xtools-view]')) {
      const key = item.dataset.xtoolsView;
      register(item, () => select(key), (copy) => ({ label: copy[key], icon: viewIcons[key], selected: key === current,
        hidden: key === 'remote' && features && !features.active('remote.sidebar') }));
    }
    register(main.querySelector('[data-action="standalone"]'), openStandalone, (copy) => ({
      label: overview().opening ? copy.opening : copy.standalone, disabled: overview().opening, variant: 'primary',
    }));
    register(main.querySelector('[data-action="language"]'), setLanguageMode, (copy) => ({
      modelValue: languageMode(), options: [
        { value: 'follow', label: copy.followLanguage },
        { value: 'zh', label: '简体中文' },
        { value: 'en', label: 'English' },
      ],
    }));
    register(main.querySelector('[data-action="tps"]'), (value) => {
      toggleTps(typeof value === 'boolean' ? value : !overview().tpsVisible);
      render();
    }, (copy) => ({ label: copy.tps, modelValue: overview().tpsVisible }));
    register(main.querySelector('[data-action="check"]'), () => void runUpdateAction('check'), (copy) => ({
      label: copy.check, disabled: updateUnavailable() || updatePending() || ['checking', 'installing'].includes(status?.phase),
      variant: 'secondary',
    }));
    register(main.querySelector('[data-action="automatic"]'), () => void runUpdateAction('automatic'), (copy) => ({
      label: copy.automatic, modelValue: Boolean(status?.enabled), disabled: updateUnavailable(),
    }));
    main.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape' || event.isComposing) return;
      event.preventDefault();
      event.stopPropagation();
      close(true);
    });
    return main;
  }

  function paintControls(copy) {
    for (const control of controls) {
      const { attributes, details, fallback, activate } = control;
      const data = details(copy);
      const toggle = typeof data.modelValue === 'boolean';
      const component = data.options ? 'SegmentedControl' : toggle ? 'Switch' : 'Button';
      control.data = data;
      if (!control.view) control.view = nativeUi.replace(fallback, component, (api) => {
        const { label, hidden, disabled, modelValue, options, variant = 'ghost', selected, icon } = control.data;
        const props = { ...attributes, hidden, disabled };
        if (options) return api.vnode(api.SegmentedControl, { ...props, size: 'sm', modelValue, options, 'onUpdate:modelValue': activate });
        if (toggle) return api.vnode(api.Switch, { ...props, label, modelValue, 'onUpdate:modelValue': activate });
        return api.vnode(api.Button, { ...props, size: 'sm', variant, icon, 'aria-current': selected ? 'page' : undefined,
          onClick: activate }, { default: () => label });
      });
      if (control.view) control.view.update();
      else {
        fallback.hidden = data.hidden;
        fallback.disabled = data.disabled;
        if (data.options) {
          for (const [index, option] of data.options.entries()) setText(fallback.options[index], option.label);
          fallback.value = data.modelValue;
        } else if (toggle) fallback.setAttribute('aria-checked', String(data.modelValue));
        else setText(fallback, data.label);
        if (data.selected) fallback.setAttribute('aria-current', 'page');
        else fallback.removeAttribute('aria-current');
      }
    }
  }

  function updateUnavailable() { return !status?.configured || statusUnavailable || requesting; }
  function updatePending() { return Boolean(requestedAt && Date.now() - requestedAt < 15_000); }

  function paintSettings(copy) {
    const releaseText = statusUnavailable ? copy.unavailable : !status ? copy.loading : !status.configured ? copy.sourceMissing
      : updatePending() ? copy.checking : [copy[phases[status.phase]] ?? copy.ready, status.tag, status.reason].filter(Boolean).join(' · ');
    setText(node('[data-value="release"]'), releaseText);
    const repair = status?.repair;
    const repairText = repair?.phase === 'pending-refresh' ? `${copy.pendingReload} · ${copy.pendingHint}`
      : repair?.phase === 'refreshed' ? copy.repaired
      : repair?.phase === 'failed' ? `${copy.failed} · ${repair.reason ?? ''}` : copy.repairIdle;
    setText(node('[data-value="repair"]'), repairText);
    const release = document.querySelector('meta[name="kimi-code-xtools-release"]')?.content;
    setText(node('[data-value="version"]'), (release && release === status?.installed?.id ? status.installed.tag : build) || '—');
    const notice = node('[data-value="actionError"]');
    notice.hidden = !actionError;
    setText(notice, actionError ? copy.actionFailed : '');
  }

  async function loadStatus() {
    if (loadingStatus || current !== 'settings') return;
    loadingStatus = true;
    try {
      status = await remote.releaseStatus();
      statusUnavailable = false;
      if (status.checkedAt >= requestedAt) requestedAt = 0;
    } catch { statusUnavailable = true; }
    finally {
      loadingStatus = false;
      render();
    }
  }

  async function runUpdateAction(action) {
    if (requesting || !status?.configured) return;
    requesting = true;
    actionError = false;
    render();
    try {
      if (action === 'check') {
        requestedAt = Date.now();
        await remote.checkForUpdate();
      } else status = await remote.setAutomaticUpdates(!status.enabled);
    } catch {
      actionError = true;
      requestedAt = 0;
    } finally {
      requesting = false;
      render();
      await loadStatus();
    }
  }

  function render() {
    const next = current && app.querySelector('.app-shell > .app');
    if (!next) {
      host?.classList.remove('xtools-workspace-active');
      host = undefined;
      if (page) page.hidden = true;
    } else {
      if (!page) page = buildPage();
      if (host !== next) {
        host?.classList.remove('xtools-workspace-active');
        host = next;
        host.append(page);
      }
      host.classList.add('xtools-workspace-active');
      page.hidden = false;
      const locale = language();
      const copy = labels[locale] ?? labels.en;
      const remoteVisible = !features || features.active('remote.sidebar');
      if (!remoteVisible && current === 'remote') { current = 'overview'; storeView(); }
      for (const element of page.querySelectorAll('[data-requires]')) {
        element.hidden = Boolean(features && !features.active(element.dataset.requires));
      }
      if (locale !== previousLanguage) {
        previousLanguage = locale;
        page.lang = locale === 'zh' ? 'zh-CN' : 'en';
        for (const element of page.querySelectorAll('[data-copy]')) setText(element, copy[element.dataset.copy]);
      }
      paintControls(copy);
      for (const section of page.querySelectorAll('[data-xtools-section]')) section.hidden = section.dataset.xtoolsSection !== current;
      if (current === 'overview') {
        const { number, detail, firstToken, cacheHit, failed } = overview();
        setText(node('[data-value="speed"]'), `${number} TPS`);
        setText(node('[data-value="firstToken"]'), firstToken);
        setText(node('[data-value="cacheHit"]'), cacheHit);
        setText(node('[data-value="detail"]'), detail);
        const notice = node('[data-value="standaloneError"]');
        notice.hidden = !failed;
        setText(notice, failed ? copy.standaloneError : '');
      } else if (current === 'remote') {
        const hostList = node('.xtools-workspace-hosts');
        if (manager.root.parentElement !== hostList) hostList.append(manager.root);
        if (renderedView !== 'remote') void remote.refresh(true);
        manager.render();
      } else if (current === 'features' || current === 'diagnostics') {
        featurePage?.render();
      } else {
        paintSettings(copy);
      }
    }
    renderedView = next ? current : undefined;
    if (next && current === 'settings') {
      if (!refreshTimer) {
        refreshTimer = window.setInterval(loadStatus, 2_500);
        void loadStatus();
      }
    } else if (refreshTimer) {
      window.clearInterval(refreshTimer);
      refreshTimer = undefined;
    }
  }

  return {
    render,
    close,
    show: select,
    dispose() {
      window.clearInterval(refreshTimer);
      refreshTimer = undefined;
      for (const { view } of controls) view?.dispose();
      featurePage?.dispose();
      host?.classList.remove('xtools-workspace-active');
      page?.remove();
    },
    get isOpen() { return Boolean(current); },
    toggle() {
      if (current) close();
      else {
        select('overview');
        node('[data-xtools-view="overview"]')?.focus();
      }
    },
  };
}
