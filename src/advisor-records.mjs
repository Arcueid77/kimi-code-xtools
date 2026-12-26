import { lineIcon as glyph } from './native-ui.mjs';
import { ui, button } from './advisor-ui.mjs';

export function labelKey(row) {
  if (row.expired) return 'expiredAdvice';
  if (row.sent === 'queue' || row.sent === 'queued') return 'queuedFeedback';
  return row.uncertain ? 'unconfirmed' : row.sent ? 'sent' : row.sending ? 'sending' : row.skipped ? 'skipped' :
    row.state === 'ready' ? row.verdict : row.state;
}

export function createAdvisorRecords(window, records, { tr, errorLabel, current, notify, schedule, sidebar }) {
  const doc = records.ownerDocument;
  let renderKey;
  const label = row => errorLabel(labelKey(row));
  function retryButton(engine) {
    const t = tr();
    const kind = engine.retryKind;
    const retry = button(doc, kind === 'poll' ? t.retryPoll : t.retryReview, () => {
      if (!current(engine) || kind !== engine.retryKind) return;
      if (kind === 'review' && !window.confirm(t.confirmRetry)) return;
      notify();
      engine.retry();
    });
    retry.dataset.advisorRetry = kind;
    return retry;
  }
  function renderRecords(engine) {
    const t = tr();
    const key = JSON.stringify(engine.history.map(row => [row.started, label(row), row.duration])) + engine.busy + engine.retryKind;
    if (key === renderKey) {
      // Keep focus, selection and open disclosures intact during streaming.
      for (const body of records.querySelectorAll('[data-preview]')) {
        const preview = engine.history[Number(body.dataset.preview)]?.preview;
        const value = preview || t.awaitingReply;
        if (body.textContent !== value) body.textContent = value;
        body.classList.toggle('is-waiting', !preview);
      }
      return;
    }
    renderKey = key;
    const expanded = new Map([...records.querySelectorAll('details')].map(x => [x.dataset.row, x.open]));
    function original(id, title, text) {
      const details = ui(doc, 'details', '', 'xtools-advisor-original');
      details.dataset.row = id;
      details.open = expanded.get(id) ?? false;
      const toggle = ui(doc, 'summary', title);
      toggle.append(glyph(doc, 'down'));
      details.append(toggle, ui(doc, 'div', text));
      return details;
    }
    records.replaceChildren();
    if (engine.retryKind) records.append(retryButton(engine));
    if (!engine.history.length) {
      if (sidebar.active && !engine.retryKind) records.append(ui(doc, 'p', t.noReviews, 'xtools-advisor-empty'));
      return;
    }
    const batch = engine.latestBatch;
    if (!engine.busy && batch.length > 1 && batch.every(row => row.text && !row.expired && !row.sent && !row.uncertain && !row.truncated && !row.skipped)) {
      records.append(button(doc, t.sendBoth, () => {
        if (current(engine) && window.confirm(t.confirm)) { notify(); void engine.forwardBatch(); }
      }));
    }
    for (const [index, row] of engine.history.entries()) {
      const item = ui(doc, 'details');
      const id = row.batch + '/' + row.started + '/' + row.model;
      item.dataset.row = id;
      item.open = expanded.get(id) ?? index === 0;
      const top = ui(doc, 'summary');
      top.append(glyph(doc, 'down'), ui(doc, 'strong', row.model), ui(doc, 'span', label(row)));
      item.dataset.verdict = row.expired ? 'expired' : row.verdict ?? row.state;
      item.append(top);
      const usage = row.usage ? t.inputTokens + ' ' + row.usage.input.toLocaleString() + ' · ' +
        t.outputTokens + ' ' + row.usage.output.toLocaleString() + ' Token' : t.usage;
      item.append(ui(doc, 'p', [t[row.role], !row.question && t[row.reason],
        row.duration != null && (row.duration / 1000).toFixed(1) + ' ' + t.elapsed, row.duration != null && usage].filter(Boolean).join(' · ')));
      if (row.question || row.prompt) {
        const request = ui(doc, 'div', '', 'xtools-advisor-question');
        if (row.question) request.append(ui(doc, 'strong', row.reason === 'request' ? t.modelQuestion : t.yourQuestion),
          ui(doc, 'div', row.question));
        if (row.prompt) request.append(original(id + '/prompt', t.originalPrompt, row.prompt));
        item.append(request);
      }
      if (row.text || row.preview || row.state === 'running') {
        const incomplete = !row.text && row.state !== 'running';
        item.append(ui(doc, 'strong', incomplete ? t.reply + ' · ' + t.partial : t.reply, 'xtools-advisor-reply'));
        const body = ui(doc, 'div', row.text || row.preview || t.awaitingReply, 'xtools-advisor-text');
        if (row.state === 'running') {
          body.dataset.preview = index;
          body.classList.toggle('is-waiting', !row.preview);
        }
        item.append(body);
      }
      if (row.feedback) item.append(original(id + '/feedback', row.uncertain ? t.attemptedFeedback : t.originalFeedback, row.feedback));
      if (row.text) {
        if (row.truncated) item.append(ui(doc, 'p', t.truncated));
        const controls = ui(doc, 'div', '', 'xtools-workflow-actions');
        if (!row.expired && !row.sent && !row.uncertain && !row.truncated && !row.skipped) {
          const send = button(doc, t.send, () => {
            if (current(engine) && window.confirm(t.confirm)) { notify(); void engine.forward(row); }
          });
          send.disabled = engine.busy;
          controls.append(send);
        }
        if (!row.expired && !row.sent) controls.append(button(doc, row.skipped ? t.restore : t.skip, () => { row.skipped = !row.skipped; schedule(); }));
        controls.append(button(doc, t.copy, async () => {
          try { await window.navigator.clipboard.writeText(row.text); notify('copied'); }
          catch { notify('copyFailed'); }
          schedule();
        }));
        item.append(controls);
      }
      records.append(item);
    }
  }

  return { renderRecords, retryButton, reset() { renderKey = undefined; } };
}
