import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { desktopInstances, kimiDirectory } from './remote-auth.mjs';
import { isCanaryProfile } from './update-state.mjs';
import { check, checkedRoot, hash, same } from './parallel-files.mjs';
import { modelCatalog } from '../src/advisor-kap.mjs';

export const localId = id => typeof id === 'string' && /^session_[\w-]{1,128}$/.test(id);
export const idle = session => session.activity === 'idle' &&
  (!session.pending_interaction || session.pending_interaction === 'none');
export const local = s => s && !s.host_id && !s.archived && (!s.environment_id || s.environment_id === 'local');

export async function connectDesktop(base, port, scope, parent) {
  const home = kimiDirectory();
  const instance = (await desktopInstances(home, isCanaryProfile(base))).find(r => r.port === port);
  check(instance && instance.server_id, 'desktop');
  const token = (await readFile(join(home, 'server.token'), 'utf8')).trim();
  check(token, 'desktop');
  const url = 'http://' + (instance.host === '::1' ? '[::1]' : '127.0.0.1') + ':' + port + '/api/v1';
  async function call(path, body, method, signal) {
    const timeout = AbortSignal.timeout(15000);
    const response = await fetch(url + path, {
      method: method ?? (body === undefined ? 'GET' : 'POST'),
      headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      redirect: 'error', signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const result = await response.json();
    check(response.ok && result?.code === 0 && result.data != null, 'desktop');
    return result.data;
  }
  return parallelKap(call, () => parallelIdentity(call, instance.server_id, scope, parent));
}

export async function parallelIdentity(call, server, scope, parent) {
  const meta = await call('/meta');
  check(meta.product === 'kimi-code-desktop' && meta.server_id === server &&
    meta.capabilities?.prompt_submit_ack === true, 'desktop');
  const user = await call('/oauth/userinfo');
  const account = user?.userInfo?.globalId || user?.userInfo?.userId;
  let partition = 'local', space;
  if (user?.kind === 'ok' && account) {
    const region = (await call('/oauth/region')).region;
    partition = hash(region + '\0' + account).slice(0, 24);
    space = (await call('/oauth/workspaces')).workspaces.find(w => w.current)?.key;
  } else {
    // Desktop with only a local provider returns an explicit no-login 401.
    // A timeout or other auth failure never authorizes a scope change.
    check(!account && user?.kind === 'error' && user.status === 401, 'account');
  }
  check(scope === JSON.stringify([partition, space, null, parent]), 'account');
  return hash(JSON.stringify([partition, space]));
}

export function parallelKap(call, identity, { equal = same, verifyRoot = checkedRoot } = {}) {
  const path = id => {
    check(localId(id), 'session');
    return '/sessions/' + id;
  };
  async function session(id) {
    const s = await call(path(id));
    check(s.id === id && local(s), 'session');
    return s;
  }
  return {
    identity, session,
    async parent(id) {
      const [s, workspaces] = await Promise.all([session(id), call('/workspaces')]);
      const workspace = workspaces.items?.find(w => w.id === s.workspace_id);
      check(local(workspace) && equal(workspace.root, s.workspace_root) && equal(s.cwd, workspace.root) &&
        !s.worktree && !workspace.additional_dirs?.length, 'session');
      return { root: await verifyRoot(s.cwd), workspace: workspace.id, idle: idle(s) };
    },
    async models() { return modelCatalog(await call('/models')); },
    async create(job, row) {
      const target = row.native ? { workspace_id: job.workspace, worktree: {
        source_branch: job.git.branch, include_local_changes: !job.host, use_remote: false,
      } } : { workspace_root: row.root, environment_id: 'local', hidden: true };
      const created = await call('/sessions', { ...target, title: 'Parallel · ' + row.label + ' · ' + job.id.slice(0, 8),
        agent_config: { model: row.model, permission_mode: 'manual', plan_mode: false } });
      check(localId(created.id) && local(created) && created.id !== job.parent, 'session');
      return created;
    },
    submit(row, text, signal) {
      return call(path(row.session) + '/prompts/' + row.prompt, {
        content: [{ type: 'text', text }], delivery: 'queue', model: row.model,
      }, 'PUT', signal);
    },
    async turns(row) {
      // Most participants have one turn. A background task can append several
      // notification turns and push the submitted prompt off the first page.
      const url = path(row.session) + '/agents/main/turns?page_size=';
      const recent = await call(url + '2');
      return recent.has_more || recent.turns?.[0]?.ordinal > 0 ? call(url + '32') : recent;
    },
    async stop(row) {
      if (!row.session) return;
      if (row.setup) {
        await call(path(row.session) + '/worktree:cancel', {});
      } else if (row.prompt && !row.ended) {
        // Target this prompt only. A session-wide cancel could kill a later user turn.
        const stopped = await call(path(row.session) + '/prompts/' + row.prompt + ':abort', {});
        check(stopped.aborted === true, 'unknown');
      }
    },
  };
}
