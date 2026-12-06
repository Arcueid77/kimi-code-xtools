import { remoteIdOrigin } from './remote-identity.mjs';
import { normalizeRemoteSessionUrl, sessionIdAtPath } from './remote-session-url.mjs';

const reloadKey = 'kimi-code-xtools.reloaded-release';

export function watchReleaseReload(window, checkStatus, { canReload = () => true, onWaiting = () => {} } = {}) {
  let lastReload;
  let waiting;
  let checking = false;
  let closed = false;

  function markWaiting(target) {
    if (target === waiting) return;
    waiting = target;
    onWaiting(Boolean(target));
  }

  function apply(target, manual = false) {
    if (closed || !target || target === lastReload) return false;
    try {
      if (window.sessionStorage.getItem(reloadKey) === target) { markWaiting(undefined); return false; }
    } catch {}
    if (!manual && !canReload()) { markWaiting(target); return false; }
    normalizeRemoteSessionUrl(window);
    const path = new URL(window.location.href).pathname;
    if (remoteIdOrigin(sessionIdAtPath(path)) && decodeURIComponent(path.split('/').at(-1)).includes('.')) return false;
    lastReload = target;
    try { window.sessionStorage.setItem(reloadKey, target); } catch {}
    markWaiting(undefined);
    window.location.reload();
    return true;
  }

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
      if (target) apply(target);
      else markWaiting(undefined);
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
  dispose.reloadNow = () => apply(waiting, true);
  window.addEventListener('pagehide', dispose, { once: true });
  void check();
  return dispose;
}
