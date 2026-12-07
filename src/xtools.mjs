import { installRuntime } from './runtime-bootstrap.mjs';

try {
  const boot = JSON.parse(document.getElementById('xtools-bootstrap')?.textContent ?? '{}');
  void installRuntime(window, boot).catch(() => {});
} catch { /* The official renderer remains the independent entry. */ }
