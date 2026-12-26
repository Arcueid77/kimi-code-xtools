// Desktop keeps models (local) separate from activeModels (host-specific).
// listModels on the default device API maps KAP /models into the native format.
export function watchModelConfig(window, scope, { revision, models, api }) {
  let applied;
  let pending;
  let timer;
  let busy = false;
  let again = false;
  const local = () => !scope.signal.aborted && !window.document.hidden && models()?.activeHostId == null;
  function schedule() {
    window.clearTimeout(timer);
    timer = window.setTimeout(scope.guard(check), 750);
  }
  async function check() {
    if (busy) { again = true; return; }
    if (scope.signal.aborted || window.document.hidden) return;
    busy = true;
    try {
      const { revision: next } = await revision(scope.signal);
      if (!next || scope.signal.aborted) return;
      if (applied === undefined) applied = next;
      if (next === applied) { pending = undefined; return; }
      if (!local()) return;
      if (pending !== next) { pending = next; schedule(); return; }
      const store = models();
      const list = await api().listModels();
      if (!local() || store !== models() || !Array.isArray(list)) return;
      if ((await revision(scope.signal)).revision !== next) { schedule(); return; }
      if (!local() || store !== models()) return;
      store.setModels(list);
      applied = next;
      pending = undefined;
    } catch { /* Keep the last catalog on a partial edit or unavailable service. */ }
    finally {
      busy = false;
      if (again && !scope.signal.aborted) { again = false; schedule(); }
    }
  }
  let host = models()?.activeHostId;
  scope.subscribe(models(), () => {
    if (host === models()?.activeHostId) return;
    host = models()?.activeHostId;
    if (local()) schedule();
  });
  scope.listen(window, 'focus', schedule);
  scope.listen(window.document, 'visibilitychange', schedule);
  scope.interval(window, check, 60_000);
  scope.own(() => window.clearTimeout(timer));
  void check();
  return check;
}

export const promptedStartupKey = 'kimi-code-xtools.config-repair.prompted.v1';
const fallbackPrompted = Symbol.for('kimi-code-xtools.config-repair.prompted');

const copy = {
  zh: {
    heading: '检测到 Kimi Code 配置兼容问题',
    description: (path) => `在 ${path} 的 [loop_control] 中发现已弃用配置项，新版 Kimi Code 已不再读取旧键名。确认后将自动修复并保留原有数值，写入前会自动创建带时间戳的备份文件。`,
    renameItem: (issue) => `[${issue.section}] ${issue.key} → ${issue.replacement}${issue.valuePreview ? `（当前值：${issue.valuePreview}）` : ''}`,
    removeItem: (issue) => `[${issue.section}] 移除重复旧项 ${issue.key}（已存在 ${issue.replacement}）`,
    cancel: '暂不修复',
    confirm: '确认修复',
    fixing: '正在备份并修复配置…',
    changed: '配置已变化，请重新核对后确认。', missing: '配置文件已移走，未写入任何内容。', clean: '已无需修复，文件未改动。',
    done: '完成',
    repaired: (backup) => `配置已修复${backup ? `，原配置已备份至 ${backup}` : ''}。请在空闲会话运行 /reload 或重启 Kimi Code 使其立即生效。`,
    failed: (reason) => `自动修复失败${reason ? `（${reason}）` : ''}，原配置文件未修改。`,
    unknownError: '未知错误',
  },
  en: {
    heading: 'Deprecated Kimi Code Configuration Detected',
    description: (path) => `Deprecated keys were found under [loop_control] in ${path}. Newer versions of Kimi Code ignore these legacy keys. Confirm to automatically update them while keeping your existing values; a timestamped backup will be created first.`,
    renameItem: (issue) => `[${issue.section}] ${issue.key} → ${issue.replacement}${issue.valuePreview ? ` (value: ${issue.valuePreview})` : ''}`,
    removeItem: (issue) => `[${issue.section}] Remove redundant ${issue.key} (${issue.replacement} is already set)`,
    cancel: 'Not now',
    confirm: 'Fix now',
    fixing: 'Backing up and repairing config…',
    changed: 'Configuration changed. Review the new preview before confirming.',
    missing: 'The file is no longer present. Nothing was written.', clean: 'No repair needed. The file was left unchanged.',
    done: 'Done',
    repaired: (backup) => `Configuration repaired${backup ? ` and backed up to ${backup}` : ''}. Run /reload in an idle chat or restart Kimi Code to apply immediately.`,
    failed: (reason) => `Automatic repair failed${reason ? ` (${reason})` : ''}. Your config file was not modified.`,
    unknownError: 'unknown error',
  },
};

function fileNameOf(path) {
  if (typeof path !== 'string' || !path) return '';
  return path.split(/[\\/]/).at(-1) || path;
}

export function formatIssueSummary(issue, locale = 'en') {
  const labels = copy[locale] ?? copy.en;
  return issue.action === 'remove' ? labels.removeItem(issue) : labels.renameItem(issue);
}

export function dismissMatchingConfigWarnings(warnings, keys) {
  if (!warnings || !Array.isArray(warnings.warnings) || typeof warnings.dismissWarning !== 'function') return 0;
  const targets = (keys ?? []).filter((value) => typeof value === 'string' && value.length > 0);
  if (!targets.length) return 0;
  let dismissed = 0;
  for (const item of [...warnings.warnings]) {
    if (typeof item?.message === 'string' && targets.some((key) => item.message.includes(key))) {
      warnings.dismissWarning(item);
      dismissed += 1;
    }
  }
  return dismissed;
}

function sleep(window, ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) { reject(signal.reason ?? new Error('aborted')); return; }
    const id = window.setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      window.clearTimeout(id);
      reject(signal.reason ?? new Error('aborted'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export function createConfigRepair(window, app, {
  language,
  inspect,
  apply,
  warningsStore = () => null,
  onStatusChange = () => {},
  retryDelays = [600, 1500, 3000],
  modalRetryMs = 500,
  modalRetryLimit = 10,
} = {}) {
  const document = window.document;
  let activeScope;
  let dialog;
  let currentMode = 'idle';
  let currentReport;
  let busy = false;
  let checking = false;
  let checkToken = 0;

  function labels() {
    return copy[language()] ?? copy.en;
  }

  function hasPrompted() {
    if (window[fallbackPrompted]) return true;
    try {
      return window.sessionStorage?.getItem(promptedStartupKey) === '1';
    } catch {
      return false;
    }
  }

  function markPrompted() {
    window[fallbackPrompted] = true;
    try {
      window.sessionStorage?.setItem(promptedStartupKey, '1');
    } catch {}
  }

  function setStatus(mode, report) {
    currentMode = mode;
    currentReport = report;
    onStatusChange(describe());
  }

  function describe() {
    return {
      active: Boolean(activeScope && !activeScope.signal.aborted),
      busy,
      checking,
      mode: currentMode,
      report: currentReport,
      dialogOpen: Boolean(dialog?.open),
    };
  }

  function closeDialog() {
    if (!dialog) return;
    if (dialog.open) dialog.close?.();
    dialog.remove();
    dialog = undefined;
  }

  function buildDialog(report) {
    closeDialog();
    const strings = labels();
    const modal = document.createElement('dialog');
    modal.className = 'xtools-prompt-dialog xtools-config-repair-dialog';
    modal.setAttribute('aria-labelledby', 'xtools-config-repair-heading');

    const heading = document.createElement('h2');
    heading.id = 'xtools-config-repair-heading';
    heading.textContent = strings.heading;

    const description = document.createElement('p');
    description.className = 'xtools-config-repair-description';
    description.textContent = strings.description(report.configPath || '~/.kimi-code/config.toml');

    const list = document.createElement('ul');
    list.className = 'xtools-config-repair-list';
    const locale = language();
    for (const issue of report.issues) {
      const item = document.createElement('li');
      const code = document.createElement('code');
      code.textContent = formatIssueSummary(issue, locale);
      item.append(code);
      list.append(item);
    }

    const notice = document.createElement('p');
    notice.className = 'xtools-config-repair-notice';
    notice.setAttribute('data-notice', '');
    notice.setAttribute('role', 'status');

    const actions = document.createElement('div');
    actions.className = 'xtools-workflow-actions';

    const cancel = document.createElement('button');
    cancel.type = 'button';
    cancel.className = 'xtools-workspace-button';
    cancel.dataset.action = 'cancel';
    cancel.textContent = strings.cancel;

    const confirm = document.createElement('button');
    confirm.type = 'button';
    confirm.className = 'xtools-workspace-button xtools-workspace-primary';
    confirm.dataset.action = 'confirm';
    confirm.textContent = strings.confirm;
    confirm.autofocus = true;

    const done = document.createElement('button');
    done.type = 'button';
    done.className = 'xtools-workspace-button xtools-workspace-primary';
    done.dataset.action = 'done';
    done.textContent = strings.done;
    done.hidden = true;

    actions.append(cancel, confirm, done);
    modal.append(heading, description, list, notice, actions);

    const dismiss = () => {
      if (busy) return;
      closeDialog();
    };
    cancel.addEventListener('click', dismiss);
    done.addEventListener('click', dismiss);
    modal.addEventListener('cancel', (event) => {
      event.preventDefault();
      dismiss();
    });
    confirm.addEventListener('click', async () => {
      if (busy || !activeScope || activeScope.signal.aborted) return;
      const scope = activeScope;
      busy = true;
      cancel.disabled = true;
      confirm.disabled = true;
      notice.dataset.tone = '';
      notice.textContent = labels().fixing;
      onStatusChange(describe());
      try {
        const result = await apply(scope.signal, report.revision);
        if (scope.signal.aborted || dialog !== modal) return;
        if (result?.reviewRequired) {
          closeDialog();
          await runInspection();
          const warning = dialog?.querySelector?.('[data-notice]');
          if (warning) warning.textContent = labels().changed;
          return;
        }
        if (result?.repaired !== true) {
          if (result?.repaired !== false) throw new Error('config-repair-unavailable');
          notice.textContent = result.exists === false ? labels().missing : labels().clean;
          cancel.hidden = confirm.hidden = true;
          done.hidden = false;
          done.focus?.();
          setStatus('clean', result);
          return;
        }
        const repairedKeys = (result?.changes?.length ? result.changes : report.issues).map((item) => item.key);
        dismissMatchingConfigWarnings(warningsStore(), repairedKeys);
        notice.dataset.tone = 'success';
        notice.textContent = labels().repaired(fileNameOf(result?.backupPath));
        cancel.hidden = true;
        confirm.hidden = true;
        done.hidden = false;
        done.focus?.();
        setStatus('repaired', result);
      } catch (error) {
        if (scope.signal.aborted || dialog !== modal) return;
        notice.dataset.tone = 'error';
        notice.textContent = labels().failed(error?.message || labels().unknownError);
        cancel.disabled = false;
        confirm.disabled = false;
        setStatus('error', { error: error?.message || 'config-repair-failed' });
      } finally {
        busy = false;
        onStatusChange(describe());
      }
    });

    return modal;
  }

  async function openDialog(report, scope, { startup = false } = {}) {
    if (!report?.found || !Array.isArray(report.issues) || !report.issues.length) return false;
    if (scope.signal.aborted || dialog?.open) return false;

    if (startup) {
      for (let wait = 0; wait < modalRetryLimit; wait += 1) {
        if (scope.signal.aborted) return false;
        if (hasPrompted()) return false;
        if (!document.querySelector?.('dialog[open]')) break;
        await sleep(window, modalRetryMs, scope.signal).catch(() => {});
      }
      if (scope.signal.aborted || hasPrompted() || document.querySelector?.('dialog[open]')) return false;
    }

    const host = document.body ?? app ?? document.documentElement;
    if (!host) return false;
    const modal = buildDialog(report);
    if (typeof modal.showModal !== 'function') return false;
    dialog = modal;
    host.append(modal);
    try {
      modal.showModal();
      if (startup) markPrompted();
      modal.querySelector?.('[data-action="confirm"]')?.focus?.();
      return true;
    } catch {
      closeDialog();
      return false;
    }
  }

  async function inspectWithRetry(scope, delays) {
    const attempts = [0, ...delays];
    let lastError;
    for (let i = 0; i < attempts.length; i += 1) {
      if (scope.signal.aborted) return null;
      if (attempts[i] > 0) {
        await sleep(window, attempts[i], scope.signal).catch(() => {});
        if (scope.signal.aborted) return null;
      }
      try {
        return await inspect(scope.signal);
      } catch (error) {
        lastError = error;
        if (error?.message === 'feature-disabled') break;
      }
    }
    throw lastError ?? new Error('config-repair-unavailable');
  }

  async function runInspection({ startup = false } = {}) {
    const scope = activeScope;
    if (!scope || scope.signal.aborted) return null;
    if (startup && hasPrompted()) return { skipped: 'already-prompted' };
    const token = ++checkToken;
    checking = true;
    onStatusChange(describe());
    try {
      const report = await inspectWithRetry(scope, startup ? retryDelays : []);
      if (!report || scope.signal.aborted || token !== checkToken) return null;
      if (report.error) {
        setStatus('error', report);
        return report;
      }
      if (report.found && report.issues?.length) {
        setStatus('issues', report);
        await openDialog(report, scope, { startup });
      } else {
        setStatus('clean', report);
      }
      return report;
    } catch (error) {
      if (!scope.signal.aborted && token === checkToken) {
        setStatus('error', { error: error?.message || 'config-repair-unavailable' });
      }
      return null;
    } finally {
      if (token === checkToken) {
        checking = false;
        onStatusChange(describe());
      }
    }
  }

  return {
    start(scope) {
      activeScope = scope;
      scope.own(() => {
        checkToken += 1;
        checking = false;
        busy = false;
        closeDialog();
        if (activeScope === scope) activeScope = undefined;
        onStatusChange(describe());
      });
      void runInspection({ startup: true });
    },
    checkManually() {
      return runInspection({ startup: false });
    },
    describe,
    hasPrompted,
  };
}
