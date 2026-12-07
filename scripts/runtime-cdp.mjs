import WebSocket from 'ws';
import { createHash } from 'node:crypto';
import { nativeControls } from './native-ui.mjs';

const assetName = /^[\w.-]+\.js$/;
const mainScript = /^\/assets\/main-[\w.-]+\.js$/;
const rendererEntry = new Set(['/index.html', '/']);

export function localDebuggerAddress(value) {
  let url;
  try { url = new URL(value); } catch { return null; }
  if (url.protocol !== 'ws:' || !['127.0.0.1', '[::1]'].includes(url.hostname) || !url.port ||
      url.username || url.password || url.search || url.hash || !/^\/devtools\/browser\/[a-f\d-]{16,}$/i.test(url.pathname)) return null;
  return url;
}

export function isRendererTarget(target, known = false) {
  if (target?.type !== 'page' || !target.targetId) return false;
  try {
    const url = new URL(target.url);
    return url.protocol === 'app:' && url.hostname === 'renderer' && !url.port && !url.username && !url.password &&
      (rendererEntry.has(url.pathname) || (known && url.pathname.startsWith('/sessions/')));
  } catch { return false; }
}

export async function connectCdp(endpoint) {
  if (!localDebuggerAddress(endpoint)) throw new Error('not-a-local-kimi-debugger');
  const socket = new WebSocket(endpoint, { handshakeTimeout: 3_000, maxPayload: 16 * 1024 * 1024, perMessageDeflate: false });
  const pending = new Map();
  let serial = 0;
  const close = () => {
    for (const call of pending.values()) { clearTimeout(call.timeout); call.reject(new Error('debugger-closed')); }
    pending.clear();
  };
  socket.on('close', close);
  socket.on('error', close);
  socket.on('message', (data) => {
    let frame;
    try { frame = JSON.parse(data.toString()); } catch { return; }
    const call = pending.get(frame.id);
    if (!call) return;
    pending.delete(frame.id);
    clearTimeout(call.timeout);
    if (frame.error) call.reject(new Error('CDP ' + call.method + ': ' + frame.error.message));
    else call.resolve(frame.result);
  });
  await new Promise((resolve, reject) => {
    socket.once('open', resolve);
    socket.once('error', reject);
  });
  return {
    get open() { return socket.readyState === WebSocket.OPEN; },
    call(method, params, sessionId) {
      if (socket.readyState !== WebSocket.OPEN) return Promise.reject(new Error('debugger-closed'));
      return new Promise((resolve, reject) => {
        const id = ++serial;
        const timeout = setTimeout(() => { pending.delete(id); reject(new Error('CDP timeout: ' + method)); }, 8_000);
        pending.set(id, { method, resolve, reject, timeout });
        socket.send(JSON.stringify({ id, method, params, sessionId }), (error) => { if (error) close(); });
      });
    },
    close() { socket.close(); },
  };
}

async function evaluate(cdp, session, expression) {
  const response = await cdp.call('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, session);
  if (response.exceptionDetails) throw new Error(response.exceptionDetails.text);
  return response.result?.value;
}

async function nativeManifest(cdp, session) {
  // The official same-origin renderer serves its own packaged assets, including
  // when running out of an AppImage mount or a signed application bundle.
  const index = await evaluate(cdp, session,
    'Array.from(document.querySelectorAll("script[type=module][src]"), n => n.getAttribute("src")).find(p => /^\\/assets\\/main-[\\w.-]+\\.js$/.test(p))');
  if (typeof index !== 'string' || !mainScript.test(index)) return {};
  const load = (path) => evaluate(cdp, session, '(async () => { if (location.protocol !== "app:" || location.hostname !== "renderer") return "";' +
    ' const res = await fetch(' + JSON.stringify(path) + '); return res.ok ? await res.text() : ""; })()');
  const source = await load(index);
  if (typeof source !== 'string' || !source) return {};
  const files = [...new Set([...source.matchAll(/\bfrom\s*["'](\.\/[\w.-]+\.js)["']/g)].map((match) => match[1].slice(2)))];
  const read = await Promise.all(files.filter((file) => assetName.test(file)).slice(0, 40).map(async (name) => {
    try { return [name, await load('/assets/' + name)]; } catch { return [name, undefined]; }
  }));
  const assets = new Map(read);
  return { nativeUi: nativeControls(source, (name) => assets.get(name)),
    bundle: index.slice('/assets/'.length), bundleHash: createHash('sha256').update(source).digest('hex').slice(0, 16) };
}

export function createRuntimeAttachment(cdp, { onError = () => {} } = {}) {
  const targets = new Map();

  async function update(bundle, boot) {
    const { targetInfos } = await cdp.call('Target.getTargets');
    const desired = targetInfos.filter((target) => isRendererTarget(target, true));
    const remaining = new Set(desired.map((target) => target.targetId));
    for (const [id, target] of targets) {
      if (remaining.has(id)) continue;
      targets.delete(id);
      await cdp.call('Target.detachFromTarget', { sessionId: target.session }).catch(() => {});
    }
    for (const target of desired) {
      const id = target.targetId;
      let current = targets.get(id);
      try {
        if (!current) {
          const { sessionId } = await cdp.call('Target.attachToTarget', { targetId: id, flatten: true });
          current = { session: sessionId };
          targets.set(id, current);
        }
        const { session } = current;
        if (current.revision === boot.revision) {
          const state = await evaluate(cdp, session, 'globalThis.KimiXToolsRuntime?.state()');
          if (state?.revision === boot.revision) { current.state = state; continue; }
          if (current.expression) {
            await evaluate(cdp, session, current.expression);
            current.state = await evaluate(cdp, session, 'globalThis.KimiXToolsRuntime?.state()');
            continue;
          }
        }
        const native = await nativeManifest(cdp, session).catch(() => ({}));
        if (!native.bundle && !isRendererTarget(target)) continue;
        const code = bundle + '\n;globalThis.KimiXToolsRuntime.install(' + JSON.stringify({ ...boot, ...native }) + ')';
        if (current.script) await cdp.call('Page.removeScriptToEvaluateOnNewDocument', { identifier: current.script }, session).catch(() => {});
        const { identifier } = await cdp.call('Page.addScriptToEvaluateOnNewDocument', { source: code }, session);
        current.script = identifier;
        current.revision = boot.revision;
        current.expression = code;
        await evaluate(cdp, session, code);
        current.state = await evaluate(cdp, session, 'globalThis.KimiXToolsRuntime?.state()');
      } catch (error) { onError(error); }
    }
    return [...targets.values()].map(({ state }) => state).filter(Boolean);
  }

  async function dispose() {
    await Promise.allSettled([...targets.values()].map(async ({ session, script }) => {
      if (script) await cdp.call('Page.removeScriptToEvaluateOnNewDocument', { identifier: script }, session).catch(() => {});
      await evaluate(cdp, session, 'globalThis.KimiXToolsRuntime?.dispose()').catch(() => {});
      await cdp.call('Target.detachFromTarget', { sessionId: session }).catch(() => {});
    }));
    targets.clear();
  }
  return { update, dispose };
}
