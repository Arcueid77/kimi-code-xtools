import assert from 'node:assert/strict';
import { extname } from 'node:path';
import test from 'node:test';
import { watchReleaseReload } from '../src/desktop-update.mjs';
import { remoteHost, remoteId } from '../src/remote-identity.mjs';
import { sessionIdAtPath, writeSessionSegment } from '../src/remote-session-url.mjs';

const session = remoteId(remoteHost('account', 'device'), 'session.fixture.one');
const legacySession = session.replace('xrc_', 'xrc.');

function windowFixture(loaded, supportedRoute = true) {
  const window = new EventTarget();
  const storage = new Map();
  const reloads = [];
  let url = new URL(`app://renderer/sessions/${legacySession}?kimi_origin=http%3A%2F%2F127.0.0.1%3A4000#state`);
  window.location = { get href() { return url.href; }, reload: () => reloads.push(url.href) };
  window.history = { state: { keep: true }, replaceState: (state, _title, target) => {
    assert.deepEqual(state, { keep: true });
    url = target;
  } };
  window.document = { querySelector: (selector) => {
    if (selector.includes('session-route')) return supportedRoute ? {} : null;
    if (selector.includes('repair')) return null;
    return { content: loaded };
  } };
  window.sessionStorage = { getItem: (key) => storage.get(key), setItem: (key, value) => storage.set(key, value) };
  window.setInterval = (check) => { window.check = check; return 1; };
  window.clearInterval = () => {};
  return { window, reloads };
}

test('remote session addresses keep their identity and work with the decoded extension check', () => {
  const legacy = '/sessions/' + legacySession;
  const safe = '/sessions/' + writeSessionSegment(session);
  assert.equal(sessionIdAtPath(legacy), session);
  assert.equal(sessionIdAtPath(legacy.replace('.', '%2E')), session);
  assert.equal(sessionIdAtPath(safe), session);
  assert.equal(extname(decodeURIComponent(safe)), '');
  assert.equal(sessionIdAtPath('/sessions/local-session'), 'local-session');
});

test('an offline repair rewrites legacy dotted routes before refreshing', async () => {
  const status = async () => ({ readyRepair: '4e9bb411-d0d3-4c11-9fc1-82dc741504bf' });
  const supported = windowFixture('42');
  const unsupported = windowFixture('42', false);
  watchReleaseReload(supported.window, status);
  watchReleaseReload(unsupported.window, status);
  await Promise.resolve();
  await supported.window.check();
  await unsupported.window.check();
  assert.equal(supported.reloads.length, 1);
  assert.equal(unsupported.reloads.length, 1);
  assert.equal(extname(new URL(unsupported.reloads[0]).pathname), '');
  assert.equal(extname(new URL(supported.reloads[0]).pathname), '');
});

test('each open renderer reloads once after verified installation and new windows load the Release directly', async () => {
  let status = { phase: 'failed' };
  const one = windowFixture(undefined);
  const two = windowFixture(undefined);
  for (const fixture of [one, two]) watchReleaseReload(fixture.window, async () => status);
  await Promise.resolve();
  assert.equal(one.reloads.length, 0);
  assert.equal(two.reloads.length, 0);
  status = { phase: 'installed', readyRelease: '42' };
  for (const fixture of [one, two]) {
    await fixture.window.check();
    await fixture.window.check();
    assert.equal(fixture.reloads.length, 1);
    const path = new URL(fixture.reloads[0]);
    assert.equal(extname(decodeURIComponent(path.pathname)), '');
    assert.equal(sessionIdAtPath(path.pathname), session);
    assert.equal(path.searchParams.get('kimi_origin'), 'http://127.0.0.1:4000');
    assert.equal(path.hash, '#state');
  }
  const direct = windowFixture('42');
  watchReleaseReload(direct.window, async () => status);
  await Promise.resolve();
  await direct.window.check();
  assert.equal(direct.reloads.length, 0);
});

test('leaves a busy or drafted renderer open and allows one explicit refresh', async () => {
  const fixture = windowFixture('41');
  let allowed = false;
  const waiting = [];
  const reload = watchReleaseReload(fixture.window, async () => ({ readyRelease: '42' }), {
    canReload: () => allowed, onWaiting: (value) => waiting.push(value),
  });
  await Promise.resolve();
  await fixture.window.check();
  assert.deepEqual(waiting, [true]);
  assert.deepEqual(fixture.reloads, []);
  assert.equal(reload.reloadNow(), true);
  assert.equal(reload.reloadNow(), false);
  allowed = true;
  await fixture.window.check();
  assert.equal(fixture.reloads.length, 1);
  assert.deepEqual(waiting, [true, false]);
  assert.equal(sessionIdAtPath(new URL(fixture.reloads[0]).pathname), session);
});
