const account = '[\\w.-]+';
const address = '(?:[\\w][\\w.-]*|\\[[\\w:%.~-]+\\])';
const destination = new RegExp(`^(?:${account}@)?${address}$`);
const uri = new RegExp(`^ssh://(?:${account}@)?${address}(?::([0-9]{1,5}))?$`, 'i');
const storagePrefix = 'kimi-code-xtools.terminal-ssh.';

const copy = {
  zh: {
    switching: '正在切换会话，请稍后再打开终端。',
    offline: '远程主机已断开，无法打开终端。',
    unbound: '请在「远程主机 → 管理 → 终端」里绑定这台设备的 SSH 地址。',
    rebound: '这台设备的 SSH 地址已更改。请关闭此标签页并新建终端。',
  },
  en: {
    switching: 'Wait for the chat to finish switching before opening the terminal.',
    offline: 'The remote host is unavailable.',
    unbound: 'Bind this device to an SSH address under Remote hosts → Manage → Terminal.',
    rebound: 'The SSH address changed. Close this tab and open a new terminal.',
  },
};

export function sshDestination(value) {
  const target = value.trim();
  if (!target || target.length > 256 || target.startsWith('-')) return null;
  if (destination.test(target)) return target;
  const parsed = uri.exec(target);
  return parsed && (!parsed[1] || (Number(parsed[1]) >= 1 && Number(parsed[1]) <= 65535)) ? target : null;
}

function projectDirectory(path, platform) {
  // Kimi's SSH terminal supplies a POSIX startup command when cwd is present.
  if (typeof path === 'string' && /^\/(?!\/)/.test(path) && !/^win/i.test(platform ?? '')) return path;
  return undefined;
}

export function createRemoteTerminal({ storage, getHost, getContext, language, onReady }) {
  let available = false;

  function targetFor(host) {
    try { return sshDestination(storage.getItem(storagePrefix + host) ?? ''); } catch { return null; }
  }

  function bind(host, target) {
    const value = target.trim();
    if (!getHost(host) || (value && !sshDestination(value))) return false;
    if (value) storage.setItem(storagePrefix + host, value);
    else storage.removeItem(storagePrefix + host);
    return true;
  }

  function fail(reason) {
    throw new Error((copy[language()] ?? copy.en)[reason]);
  }

  function requireTarget(hostId) {
    const host = getHost(hostId);
    if (host?.status !== 'ready') fail('offline');
    const target = targetFor(hostId);
    if (!target) fail('unbound');
    return { host, target };
  }

  function integrate(bridge, resolveNativeSsh) {
    if (typeof bridge?.createNativeTerminal !== 'function') return [bridge, resolveNativeSsh];
    available = true;
    onReady();
    return [{
      ...bridge,
      async createNativeTerminal(options) {
        const owner = options?.ssh?.xtoolsHost;
        if (!owner) return bridge.createNativeTerminal(options);
        const { host, target } = requireTarget(owner);
        if (target !== options.ssh.host) fail('rebound');
        const info = await bridge.createNativeTerminal({
          cwd: projectDirectory(options.cwd, host.remote_platform),
          cols: options.cols,
          rows: options.rows,
          ssh: { host: target },
        });
        return { ...info, shell: `${info.shell} · ${host.name}` };
      },
    }, () => {
      const context = getContext();
      if (!context?.host) return resolveNativeSsh();
      if (context.switching) fail('switching');
      const { target } = requireTarget(context.host);
      return { host: target, xtoolsHost: context.host };
    }];
  }

  return { integrate, targetFor, bind, get available() { return available; } };
}
