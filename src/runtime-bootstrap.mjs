import { featurePreset, featureStorageKey, normalizeFeatures } from './feature-config.mjs';
import { createFeatureRuntime, prepareRemoteStartup } from './feature-runtime.mjs';
import { createPatchManager } from './patch-manager.mjs';
import { readSafetyMarker } from './local-control.mjs';
import { readNativeWorkspaceOrder } from './remote-workspace-order.mjs';

const active = Symbol.for('kimi-code-xtools.runtime');
const installedEntry = 'script#xtools-bootstrap, meta[name="kimi-code-xtools-version"]';

export function runtimeState(window) {
  const entry = window[active];
  return entry && { revision: entry.revision, phase: entry.phase };
}

export function disposeRuntime(window) { return window[active]?.dispose(); }

export async function installRuntime(window, boot = {}, css) {
  if (window.location.protocol !== 'app:' || window.location.hostname !== 'renderer' ||
      (boot.runtime && window.top !== window)) return false;
  const document = window.document;
  if (boot.portable && document.querySelector(installedEntry)) return false;
  if (window[active]?.revision === boot.revision && window[active]) return true;
  if (window[active]) await disposeRuntime(window);
  if (boot.safe) return false;

  let settings, metricsHidden;
  try {
    settings = normalizeFeatures(JSON.parse(window.localStorage.getItem(featureStorageKey(boot.portable, boot.canary)) ?? 'null'));
    metricsHidden = window.localStorage.getItem('kimi-code-xtools.show-tps') === 'false';
  } catch {}
  const installed = normalizeFeatures(boot.settings) ?? featurePreset('standard', { terminalInstalled: boot.terminal });
  const local = settings && settings.updatedAt >= installed.updatedAt;
  settings = local ? settings : installed;
  if (!local && metricsHidden && settings.features['metrics.generation'] === 'auto') settings.features['metrics.generation'] = 'off';

  let observer, runtime, stopEarly, styles, patchEvents;
  const controller = {
    revision: boot.revision, phase: 'waiting',
    async dispose() {
      if (controller.phase === 'closed') return;
      controller.phase = 'closed';
      if (window[active] === controller) delete window[active];
      observer?.disconnect();
      stopEarly?.();
      if (styles) document.adoptedStyleSheets = document.adoptedStyleSheets.filter((sheet) => sheet !== styles);
      await runtime?.close();
    },
  };
  window[active] = controller;
  const preparation = { nativeWorkspaceOrder: readNativeWorkspaceOrder(window) };
  if (boot.runtime) {
    // Track constructors from document start. Frames delivered before the runtime
    // subscribes are outside the observed set.
    const patches = createPatchManager(window, {
      onError: (...args) => patchEvents?.onError(...args),
      onHealthy: (...args) => patchEvents?.onHealthy(...args),
      onConflict: () => patchEvents?.onConflict(),
    });
    stopEarly = patches.registerSocket({ feature: 'metrics.requests', name: 'startup-sockets', match: () => false });
    Object.assign(preparation, { patches, setEvents: (events) => { patchEvents = events; },
      startupSession: prepareRemoteStartup(window, settings) });
    if (css && typeof window.CSSStyleSheet === 'function' && 'adoptedStyleSheets' in document) {
      styles = new window.CSSStyleSheet();
      styles.replaceSync(css);
      document.adoptedStyleSheets = [...document.adoptedStyleSheets, styles];
    }
  }

  const start = () => {
    if (boot.portable && document.querySelector(installedEntry)) {
      void controller.dispose();
      return true;
    }
    const app = document.querySelector('#app');
    if (!app || runtime || controller.phase === 'closed') return false;
    observer?.disconnect();
    // Keep the unwrapped transport for the safety check.
    const fetch = window.fetch.bind(window);
    runtime = createFeatureRuntime(window, app, boot, settings, preparation);
    void (async () => {
      const current = await runtime.control.settings().catch(() => null);
      if (controller.phase === 'closed') return;
      if (current?.safe || (!current && await readSafetyMarker(window, fetch, boot.portable, boot.canary))) {
        await controller.dispose();
        return;
      }
      if (controller.phase === 'closed') return;
      const authoritative = normalizeFeatures(current?.settings);
      if (authoritative && authoritative.updatedAt > settings.updatedAt) runtime.preferences(authoritative);
      runtime.start();
      controller.phase = 'running';
      stopEarly?.();
    })().catch(() => controller.dispose());
    return true;
  };
  if (!start()) {
    observer = new window.MutationObserver(start);
    observer.observe(document, { childList: true, subtree: true });
  }
  return true;
}
