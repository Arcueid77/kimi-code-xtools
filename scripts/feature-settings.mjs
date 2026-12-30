import { mkdir, stat, unlink } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { featureDefinitions, featurePreset, modes, normalizeFeatures } from '../src/feature-config.mjs';
import { readJson, writeJson } from './update-state.mjs';
import { isDesktopCanary } from '../src/compatibility.mjs';

export const settingsPath = (base) => join(base, 'features.json');
export const safetyPath = (base) => join(basename(base) === 'remote' ? dirname(base) : base, 'disabled');
export const diagnosticsPath = (base) => join(base, 'features-runtime.json');

export async function isSafeMode(base) {
  try {
    await stat(safetyPath(base));
    return true;
  } catch (error) {
    if (error.code === 'ENOENT') return false;
    throw error;
  }
}

export async function setSafeMode(base, enabled) {
  const flag = safetyPath(base);
  if (enabled) {
    await mkdir(dirname(flag), { recursive: true });
    await writeJson(flag, { version: 1 });
  } else await unlink(flag).catch((error) => { if (error.code !== 'ENOENT') throw error; });
}

export async function readFeatures(base, { terminalInstalled = false } = {}) {
  try {
    const saved = await readJson(settingsPath(base));
    if (!saved) return { settings: featurePreset('standard', { terminalInstalled }), origin: 'default' };
    const settings = normalizeFeatures(saved);
    if (settings) return { settings, origin: 'saved' };
  } catch {}
  return { settings: featurePreset('compatible'), origin: 'invalid' };
}

export async function saveFeatures(base, value) {
  const legacy = new Set(['remote.attention', 'metrics.requests', 'chat.cli-import',
    ...featureDefinitions.filter(({ added }) => added).map(({ id }) => id)]
    .filter((id) => value?.features && !Object.hasOwn(value.features, id)));
  const previous = legacy.size || value?.options === undefined ? (await readFeatures(base)).settings : undefined;
  const saved = normalizeFeatures(value, previous);
  if (!saved || featureDefinitions.some(({ id }) => !legacy.has(id) && !modes.includes(value.features[id]))) {
    throw new Error('invalid-feature-settings');
  }
  // A window opened before the helper updated may still submit the old feature list.
  if (legacy.size && saved.profile === 'custom') {
    for (const id of legacy) saved.features[id] = previous.features[id];
  }
  const settings = { ...saved, updatedAt: Date.now() };
  await mkdir(base, { recursive: true });
  await writeJson(settingsPath(base), settings);
  return settings;
}

const effective = new Set(['running', 'disabled', 'unsupported', 'degraded', 'dependency-disabled', 'superseded', 'failed', 'restart-required']);
const reason = /^[a-z][a-z0-9-]{0,63}$/;
const revision = /^[a-f0-9]{16,64}$/;
const version = /^[0-9]{1,4}(?:\.[0-9]{1,5}){1,3}$/;
const bundle = /^main-[a-zA-Z0-9_-]+\.js$/;

export function sanitizeDiagnostics(value) {
  const features = Object.fromEntries(featureDefinitions.flatMap(({ id }) => {
    const item = value?.features?.[id];
    if (!effective.has(item?.state)) return [];
    return [[id, {
      state: item.state, reason: reason.test(item.reason) ? item.reason : undefined,
      mode: modes.includes(item.mode) ? item.mode : undefined,
      evidence: reason.test(item.evidence) ? item.evidence : undefined,
      lastError: reason.test(item.lastError) ? item.lastError : undefined,
      disposeError: item.disposeError === 'dispose-failed' ? 'dispose-failed' : undefined,
    }]];
  }));
  return { features, ...(['zh', 'en'].includes(value?.language) ? { language: value.language } : {}),
    revision: revision.test(value?.revision) ? value.revision : undefined,
    desktopVersion: version.test(value?.desktopVersion) || isDesktopCanary(value?.desktopVersion) ? value.desktopVersion : undefined,
    bundle: bundle.test(value?.bundle) ? value.bundle : undefined,
    bundleHash: revision.test(value?.bundleHash) ? value.bundleHash : undefined,
    hookConflicts: ['fetch', 'WebSocket', 'XMLHttpRequest'].filter((key) => Array.isArray(value?.hookConflicts) && value.hookConflicts.includes(key)),
  };
}

export async function recordDiagnostics(base, value) {
  const entry = sanitizeDiagnostics(value);
  const previous = await readJson(diagnosticsPath(base)).catch(() => null);
  const lastStarted = { ...(previous?.lastStarted ?? previous?.lastVerified) };
  for (const [id, feature] of Object.entries(entry.features)) {
    if (feature.state === 'running' && entry.bundleHash) {
      lastStarted[id] = { desktopVersion: entry.desktopVersion, hash: entry.bundleHash };
    }
  }
  await writeJson(diagnosticsPath(base), { ...entry, lastStarted, recordedAt: Date.now() });
}
