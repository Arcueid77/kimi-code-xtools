import { featurePreset, normalizeFeatures } from './feature-config.mjs';
import { createFeatureRuntime } from './feature-runtime.mjs';
import { readSafetyMarker } from './local-control.mjs';

function bootstrap() {
  const app = document.querySelector('#app');
  if (!app) return;
  let boot, local, metricsHidden;
  try { boot = JSON.parse(document.getElementById('xtools-bootstrap')?.textContent ?? '{}'); } catch { return; }
  if (boot?.safe) return;
  try {
    local = normalizeFeatures(JSON.parse(window.localStorage.getItem('kimi-code-xtools.features.v1') ?? 'null'));
    metricsHidden = window.localStorage.getItem('kimi-code-xtools.show-tps') === 'false';
  } catch {}
  const installed = normalizeFeatures(boot.settings) ?? featurePreset('standard', { terminalInstalled: boot.terminal });
  const settings = local && local.updatedAt >= installed.updatedAt ? local : installed;
  if (!local && metricsHidden && settings.features['metrics.generation'] === 'auto') settings.features['metrics.generation'] = 'off';
  const runtime = createFeatureRuntime(window, app, boot, settings);
  const fetch = window.fetch.bind(window);
  void (async () => {
    const current = await runtime.control.settings().catch(() => null);
    if (current?.safe || (!current && await readSafetyMarker(window, fetch))) {
      await runtime.close();
      return;
    }
    const authoritative = normalizeFeatures(current?.settings);
    if (authoritative && authoritative.updatedAt > settings.updatedAt) runtime.preferences(authoritative);
    runtime.start();
  })().catch(() => runtime.close());
}

try { bootstrap(); } catch { /* The official renderer remains the independent entry. */ }
