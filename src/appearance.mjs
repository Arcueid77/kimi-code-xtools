const styleProperty = /^(?:color|background-color|border(?:-(?:[a-z-]+))?|outline(?:-color|-style|-width|-offset)?|font(?:-family|-size|-weight|-style|-variant)?|line-height|letter-spacing|text-align|text-decoration(?:-color|-line|-style|-thickness)?|opacity|padding(?:-[a-z-]+)?|margin(?:-[a-z-]+)?|gap|row-gap|column-gap|width|max-width|min-width|height|max-height|min-height|display|white-space|word-break|overflow-wrap|border-radius)$/;

export function centerDisplayMath(app) {
  app.setAttribute('data-xtools-math-center', '');
  return () => app.removeAttribute('data-xtools-math-center');
}

export function offlineCss(window, source) {
  if (typeof source !== 'string' || source.length > 65_536) throw new Error('invalid-appearance-source');
  const sheet = new window.CSSStyleSheet();
  sheet.replaceSync(source);
  function include(rules) {
    return [...rules].map(rule => {
      if (rule.type === 1) {
        const declarations = [...rule.style].filter(key => styleProperty.test(key) && !['border-image', 'border-image-source'].includes(key))
          .map(key => {
            const value = rule.style.getPropertyValue(key);
            return /(?:url\s*\(|image-set\s*\(|\\)/i.test(value) ? '' :
              key + ':' + value + (rule.style.getPropertyPriority(key) ? '!important' : '');
          }).filter(Boolean);
        return declarations.length ? rule.selectorText + '{' + declarations.join(';') + '}' : '';
      }
      if (rule.type === 4 || rule.type === 12) {
        const content = include(rule.cssRules);
        return content ? (rule.type === 4 ? '@media ' : '@supports ') + rule.conditionText + '{' + content + '}' : '';
      }
      return '';
    }).join('\n');
  }
  return include(sheet.cssRules);
}

const frameLoader = function () {
  let worker;
  window.addEventListener('message', event => {
    if (event.source !== parent || event.data?.type !== 'xtools-script-control') return;
    const { token, source, stop } = event.data;
    if (stop) { worker?.postMessage('cleanup'); return; }
    if (worker || typeof source !== 'string') return;
    const workerPrefix = function () {
      const cleanup = [];
      globalThis.onmessage = event => {
        if (event.data !== 'cleanup') return;
        for (const handler of cleanup.splice(0).reverse()) {
          try { handler(); } catch {}
        }
        globalThis.postMessage({ type: 'finished' });
      };
      return Object.freeze({
        setCss(source) {
          if (typeof source === 'string' && source.length <= 65_536) globalThis.postMessage({ type: 'css', source });
        },
        onCleanup(handler) { if (typeof handler === 'function' && cleanup.length < 32) cleanup.push(handler); },
      });
    };
    const code = 'const api = (' + workerPrefix.toString() + ')();\ntry {\n(() => {\n' + source +
      '\n})(); postMessage({type:"ready"});\n} catch { postMessage({type:"failed"}); }';
    let resource;
    try {
      resource = URL.createObjectURL(new Blob([code], { type: 'text/javascript' }));
      worker = new Worker(resource);
      worker.onmessage = ({ data }) => {
        if (data?.type === 'finished') worker.terminate();
        parent.postMessage({ channel: 'xtools-appearance', token, type: data?.type,
          ...(typeof data?.source === 'string' && data.source.length <= 65_536 ? { source: data.source } : {}) }, '*');
      };
      worker.onerror = () => parent.postMessage({ channel: 'xtools-appearance', token, type: 'failed' }, '*');
    } catch {
      parent.postMessage({ channel: 'xtools-appearance', token, type: 'failed' }, '*');
    } finally { if (resource) URL.revokeObjectURL(resource); }
  });
};

function runScript(window, document, source, onCss, changed) {
  const token = window.crypto.randomUUID();
  const frame = document.createElement('iframe');
  frame.hidden = true;
  frame.dataset.xtoolsUserScript = '';
  frame.setAttribute('sandbox', 'allow-scripts');
  frame.setAttribute('aria-hidden', 'true');
  frame.srcdoc = '<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; ' +
    'script-src \'unsafe-inline\'; worker-src blob:; connect-src \'none\'; child-src blob:; img-src \'none\'; style-src \'none\'">' +
    '<script>(' + frameLoader.toString() + ')()</script>';
  let retired = false, finished = false, startup, hardStop;
  function dispose() {
    if (retired) return;
    retired = true;
    window.clearTimeout(startup);
    frame.contentWindow?.postMessage({ type: 'xtools-script-control', token, stop: true }, '*');
    hardStop = window.setTimeout(removeFrame, 200);
  }
  function removeFrame() {
    if (finished) return;
    finished = true;
    window.clearTimeout(startup);
    window.clearTimeout(hardStop);
    window.removeEventListener('message', receive);
    frame.remove();
  }
  function receive(event) {
    if (event.source !== frame.contentWindow || event.origin !== 'null' ||
        event.data?.channel !== 'xtools-appearance' || event.data.token !== token) return;
    if (event.data.type === 'finished') { if (retired) removeFrame(); return; }
    if (retired) return;
    if (event.data.type === 'css') {
      try { onCss(window, event.data.source); }
      catch { changed('failed'); dispose(); }
    } else if (event.data.type === 'ready') {
      window.clearTimeout(startup);
      changed('ready');
    } else if (event.data.type === 'failed') {
      changed('failed');
      dispose();
    }
  }
  frame.onload = () => {
    if (!retired) frame.contentWindow?.postMessage({ type: 'xtools-script-control', token, source }, '*');
  };
  window.addEventListener('message', receive);
  startup = window.setTimeout(() => { changed('unsupported'); dispose(); }, 3000);
  document.body.append(frame);
  return dispose;
}

export function applyTuning(app, value) {
  app.toggleAttribute('data-xtools-compact', value.compact);
  app.toggleAttribute('data-xtools-bubble', Boolean(value.bubble));
  app.toggleAttribute('data-xtools-font', value.font !== 'system');
  app.toggleAttribute('data-xtools-weight', value.weight !== 'system');
  for (const [property, text] of [['--xtools-user-color', value.bubble], ['--xtools-conversation-font', value.font === 'system' ? '' : value.font],
    ['--xtools-conversation-weight', value.weight === 'system' ? '' : String(value.weight)]]) {
    if (text) app.style.setProperty(property, text);
    else app.style.removeProperty(property);
  }
}

export function createAppearance(window, { read, changed }) {
  const jobs = new Map();
  const document = window.document;

  function output(job, status) {
    if (job.state === status) return;
    job.state = status;
    changed();
  }

  async function load(kind) {
    const job = jobs.get(kind);
    if (!job) return;
    job.pending?.abort();
    const pending = new AbortController();
    job.pending = pending;
    const signal = AbortSignal.any([job.scope.signal, pending.signal]);
    try {
      output(job, 'loading');
      const result = await read(kind, signal);
      if (signal.aborted) return;
      if (!result?.present) {
        job.stop?.();
        job.style.textContent = '';
        output(job, 'missing');
      } else if (kind === 'css') {
        job.style.textContent = offlineCss(window, result.source);
        output(job, 'ready');
      } else {
        job.stop?.();
        job.style.textContent = '';
        job.stop = runScript(window, document, result.source, (target, value) => {
          if (!signal.aborted) job.style.textContent = offlineCss(target, value);
        }, (value) => { if (!signal.aborted) output(job, value); });
      }
    } catch { if (!signal.aborted) output(job, 'failed'); }
  }
  return {
    start(kind, scope) {
      const style = document.createElement('style');
      scope.mount(document.head, style);
      const job = { style, scope };
      jobs.set(kind, job);
      scope.own(() => { job.pending?.abort(); job.stop?.(); jobs.delete(kind); });
      void load(kind);
    },
    reload: load,
    status: () => Object.fromEntries([...jobs].map(([kind, job]) => [kind, job.state])),
  };
}
