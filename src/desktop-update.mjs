import { remoteIdOrigin } from './remote-identity.mjs';
import { normalizeRemoteSessionUrl, sessionIdAtPath } from './remote-session-url.mjs';

const reloadKey = 'kimi-code-xtools.reloaded-release';

export function watchReleaseReload(window, checkStatus) {
  let lastReload;
  let checking = false;
  let closed = false;

  async function check() {
    if (checking || closed) return;
    checking = true;
    try {
      const repair = window.document.querySelector('meta[name="kimi-code-xtools-repair"]')?.content;
      const { readyRepair, readyRelease } = await checkStatus(repair);
      const loaded = window.document.querySelector('meta[name="kimi-code-xtools-release"]')?.content;
      let target;
      if (typeof readyRepair === 'string' && /^[a-f0-9-]{36}$/.test(readyRepair) && readyRepair !== repair) {
        target = 'repair:' + readyRepair;
      } else if (typeof readyRelease === 'string' && /^[0-9]+$/.test(readyRelease) && readyRelease !== loaded) {
        target = 'release:' + readyRelease;
      }
      if (closed || !target || target === lastReload) return;
      try {
        if (window.sessionStorage.getItem(reloadKey) === target) return;
      } catch {}
      normalizeRemoteSessionUrl(window);
      const path = new URL(window.location.href).pathname;
      if (remoteIdOrigin(sessionIdAtPath(path)) && decodeURIComponent(path.split('/').at(-1)).includes('.')) return;
      lastReload = target;
      try { window.sessionStorage.setItem(reloadKey, target); } catch {}
      window.location.reload();
    } catch {
      // The next poll can reconnect during a background process handoff.
    } finally { checking = false; }
  }

  const timer = window.setInterval(check, 10_000);
  const dispose = () => {
    closed = true;
    window.clearInterval(timer);
    window.removeEventListener('pagehide', dispose);
  };
  window.addEventListener('pagehide', dispose, { once: true });
  void check();
  return dispose;
}
