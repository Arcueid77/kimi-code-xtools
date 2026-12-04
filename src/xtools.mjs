import { createTpsMeter, observeKapSocket } from './tps.mjs';
import { findStandaloneWorkspace, openStandaloneDraft, standaloneRoot } from './workspace.mjs';

const app = document.querySelector('#app');
const sidebarSearch = '.sidebar-actions > button.search';
const composerToolbar = '.toolbar-right';
const contextUsage = '.ctx-group';
const modelPicker = 'button.model-pill[aria-haspopup="menu"]';
const projectRow = '.ws-pill-row';
const hostElements = [sidebarSearch, composerToolbar, contextUsage, modelPicker, projectRow].join(', ');
const copy = {
  zh: {
    noProject: '无项目', newChat: '无项目新会话', close: '关闭',
    speed: '生成速度', firstToken: '首字延迟', cacheHit: '缓存命中率', waiting: '当前会话还没有速度样本。',
    failure: '无法打开无项目会话。请确认 Kimi 的本地服务已连接后重试。',
    opening: '正在打开…',
    measurement: (tokens, ms) => `最近一次模型请求输出 ${tokens} Token，流式生成 ${(ms / 1_000).toFixed(2)} 秒。`,
    estimated: '耗时由会话事件时间估算。',
  },
  en: {
    noProject: 'No project', newChat: 'New chat without a project', close: 'Close',
    speed: 'Generation speed', firstToken: 'Time to first token', cacheHit: 'Cache hit rate', waiting: 'No speed sample for this chat yet.',
    failure: 'Could not open the standalone chat. Check that the local Kimi service is connected and try again.',
    opening: 'Opening…',
    measurement: (tokens, ms) => `The last model request generated ${tokens} tokens in ${(ms / 1_000).toFixed(2)} seconds.`,
    estimated: 'Duration estimated from conversation events.',
  },
};

function text() {
  return /^zh\b/i.test(document.documentElement.lang) ? copy.zh : copy.en;
}

function store(id) {
  return app?.__vue_app__?.config?.globalProperties?.$pinia?._s?.get(id);
}

function button(className, label, action) {
  const el = document.createElement('button');
  el.type = 'button';
  el.className = className;
  el.textContent = label;
  el.addEventListener('click', action);
  return el;
}

let scheduled = false;
let opening = false;
let panel;
let lastError = false;
let followingNativeState = false;
let tooltipId = 0;
const meter = createTpsMeter(schedule);
observeKapSocket(window, meter);

function activeSession() {
  return store('kimi.sessions')?.activeSessionId;
}

function readout() {
  const sample = meter.sample(activeSession());
  const labels = text();
  if (!sample) return { number: '—', detail: labels.waiting, firstToken: '—', cacheHit: '—' };
  const ms = sample.firstTokenMs;
  const latency = ms === undefined ? '—' : ms < 1_000 ? `${Math.round(ms)} ms` : `${(ms / 1_000).toFixed(2)} s`;
  return {
    number: `${sample.estimated ? '≈ ' : ''}${sample.tps.toFixed(1)}`,
    detail: [labels.measurement(sample.tokens, sample.streamMs), sample.estimated ? labels.estimated : ''].filter(Boolean).join(' '),
    firstToken: ms !== undefined && sample.firstTokenEstimated ? `≈ ${latency}` : latency,
    cacheHit: sample.cacheHitRate === undefined ? '—' : `${sample.cacheHitRate.toFixed(1)}%`,
  };
}

function refreshSpeedBadges() {
  const anchors = new Set();
  for (const toolbar of app.querySelectorAll(composerToolbar)) {
    const control = toolbar.querySelector(contextUsage) ?? toolbar.querySelector(modelPicker);
    const anchor = [...toolbar.children].find((child) => child.contains(control));
    if (anchor) anchors.add(anchor);
  }
  for (const indicator of app.querySelectorAll('.xtools-tps')) {
    if (!anchors.has(indicator.nextElementSibling)) indicator.remove();
  }

  const labels = text();
  const { number, detail, firstToken, cacheHit } = readout();
  for (const anchor of anchors) {
    let indicator = anchor.previousElementSibling;
    if (!indicator?.classList.contains('xtools-tps')) {
      indicator = document.createElement('span');
      indicator.className = 'xtools-tps';
      indicator.tabIndex = 0;
      const id = `xtools-tps-details-${++tooltipId}`;
      indicator.setAttribute('aria-describedby', id);
      indicator.innerHTML = `
        <span class="xtools-tps-value" aria-live="polite"></span>
        <span class="xtools-tps-tooltip" role="tooltip" id="${id}">
          <span class="xtools-tps-metrics">
            <span class="xtools-first-token-label"></span><strong class="xtools-first-token"></strong>
            <span class="xtools-cache-hit-label"></span><strong class="xtools-cache-hit"></strong>
          </span>
          <span class="xtools-tps-detail"></span>
        </span>`;
      anchor.before(indicator);
    }
    const value = indicator.querySelector('.xtools-tps-value');
    const label = `${number} TPS`;
    if (value.textContent !== label) value.textContent = label;
    indicator.querySelector('.xtools-first-token-label').textContent = labels.firstToken;
    indicator.querySelector('.xtools-first-token').textContent = firstToken;
    indicator.querySelector('.xtools-cache-hit-label').textContent = labels.cacheHit;
    indicator.querySelector('.xtools-cache-hit').textContent = cacheHit;
    indicator.querySelector('.xtools-tps-detail').textContent = detail;
  }
}

function refreshPanel() {
  if (!panel) return;
  const { number, detail } = readout();
  panel.querySelector('.xtools-meter-label').textContent = text().speed;
  panel.querySelector('.xtools-panel-speed').textContent = `${number} TPS`;
  panel.querySelector('.xtools-detail').textContent = detail;
  panel.querySelector('.xtools-notice').textContent = lastError ? text().failure : '';
  panel.querySelector('.xtools-close').textContent = text().close;
  const action = panel.querySelector('.xtools-primary');
  action.textContent = opening ? text().opening : text().newChat;
  action.disabled = opening;
}

function showPanel() {
  if (!panel) {
    panel = document.createElement('dialog');
    panel.className = 'xtools-panel';
    panel.setAttribute('aria-labelledby', 'xtools-panel-title');
    panel.innerHTML = `
      <div class="xtools-panel-header"><h2 id="xtools-panel-title">XTools</h2></div>
      <div class="xtools-meter">
        <div class="xtools-meter-label"></div><strong class="xtools-panel-speed"></strong>
        <p class="xtools-detail"></p>
      </div>
      <p class="xtools-notice" role="alert"></p>`;
    panel.querySelector('.xtools-panel-header').append(button('xtools-close', text().close, () => panel.close()));
    panel.append(button('xtools-primary', text().newChat, openNewChat));
    panel.addEventListener('click', (event) => {
      if (event.target !== panel) return;
      const rect = panel.getBoundingClientRect();
      if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) {
        panel.close();
      }
    });
    document.body.append(panel);
  }
  refreshPanel();
  if (!panel.open) panel.showModal();
}

async function openNewChat() {
  if (opening) return;
  opening = true;
  lastError = false;
  refresh();
  try {
    const workspaces = store('kimi.workspaces');
    if (!workspaces) throw new Error('native workspace store unavailable');
    await openStandaloneDraft(workspaces, text().noProject);
    if (panel?.open) panel.close();
    requestAnimationFrame(() => {
      app.querySelector('.empty-composer .ProseMirror[contenteditable="true"]')?.focus();
    });
  } catch {
    lastError = true;
    showPanel();
  } finally {
    opening = false;
    refresh();
  }
}

function refresh() {
  if (!app) return;
  const sessions = store('kimi.sessions');
  const workspaces = store('kimi.workspaces');
  if (!followingNativeState && sessions && workspaces) {
    sessions.$subscribe(schedule);
    workspaces.$subscribe(schedule);
    followingNativeState = true;
  }
  const search = app.querySelector(sidebarSearch);
  if (search && !search.nextElementSibling?.classList.contains('xtools-entry')) {
    let entry = search.parentElement.querySelector('.xtools-entry');
    if (!entry) {
      entry = button('xtools-entry', '', showPanel);
      entry.setAttribute('aria-haspopup', 'dialog');
      entry.innerHTML = `
        <svg class="xtools-entry-icon" width="16" height="16" viewBox="0 0 24 24" fill="none"
          stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true" focusable="false">
          <path d="M4 7h9m4 0h3M4 17h3m4 0h9"/>
          <circle cx="15" cy="7" r="2"/><circle cx="9" cy="17" r="2"/>
        </svg>
        <span class="xtools-entry-label">XTools</span>`;
    }
    search.after(entry);
  }

  refreshSpeedBadges();

  const standalone = workspaces && findStandaloneWorkspace(workspaces, standaloneRoot(workspaces.fsHome));
  for (const row of app.querySelectorAll(projectRow)) {
    let option = row.querySelector('.xtools-no-project');
    const show = workspaces && !sessions?.activeSessionId && (!standalone || workspaces.activeWorkspaceId !== standalone.id);
    if (!show) {
      option?.remove();
      continue;
    }
    if (!option) {
      option = button('ws-chip xtools-no-project', text().noProject, openNewChat);
      const nativePicker = row.querySelector('.ws-anchor, .ws-ghost');
      if (nativePicker) nativePicker.after(option);
      else row.prepend(option);
    }
    option.disabled = opening;
    option.textContent = opening ? text().opening : text().noProject;
    option.title = lastError ? text().failure : text().newChat;
  }
  if (panel?.open) refreshPanel();
}

function schedule() {
  if (scheduled) return;
  scheduled = true;
  requestAnimationFrame(() => {
    scheduled = false;
    refresh();
  });
}

if (app) {
  const uiObserver = new MutationObserver((records) => {
    if (records.some((record) => record.type === 'attributes' || [...record.addedNodes, ...record.removedNodes].some((node) =>
      node.nodeType === Node.ELEMENT_NODE && !node.classList.contains('xtools-no-project') &&
      (node.matches(hostElements) || node.querySelector(hostElements))))) schedule();
  });
  uiObserver.observe(app, { childList: true, subtree: true });
  uiObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['lang'] });
  window.addEventListener('popstate', schedule);
  document.addEventListener('visibilitychange', schedule);
  schedule();
}
