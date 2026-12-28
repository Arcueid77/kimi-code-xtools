// The same table is bundled in the candidate installer and published with its assets.
// A match means that the Windows renderer passed the compatibility matrix, not a live login.
export const desktopPolicy = {
  schema: 1,
  tested: [],
  canary: [
    { version: '1.9.0-canary.20261228085019-2019fa3', hash: '05f7c11a0a7f603fd818ff6b02eb71f39806de056b9eeb1663f0a5dd50176370' },
  ],
  blocked: [],
};

export const canaryBuild = desktopPolicy.canary.length > 0;

export function isDesktopCanary(version) {
  return typeof version === 'string' && /^\d{1,4}\.\d{1,5}\.\d{1,5}-canary\.\d{14}-[a-f0-9]{7,40}$/.test(version);
}

export function validDesktopPolicy(value) {
  const version = (v) => typeof v === 'string' && /^\d+\.\d+\.\d+(?:\.\d+)?$/.test(v);
  const reviewed = (row) => typeof row?.hash === 'string' && /^[a-f0-9]{64}$/.test(row.hash) &&
    !value.blocked.includes(row.version);
  return value?.schema === 1 && Array.isArray(value.tested) && Array.isArray(value.blocked) &&
    value.blocked.every(v => version(v) || isDesktopCanary(v)) &&
    value.tested.every(row => version(row?.version) && reviewed(row)) &&
    (value.canary === undefined || (Array.isArray(value.canary) &&
      value.canary.every(row => isDesktopCanary(row?.version) && reviewed(row))));
}

export function desktopSupport({ desktopVersion, bundleHash }, policy = desktopPolicy) {
  if (!validDesktopPolicy(policy)) throw new Error('invalid-desktop-policy');
  if (policy.blocked.includes(desktopVersion)) return 'incompatible';
  const rows = isDesktopCanary(desktopVersion) ? policy.canary ?? [] : policy.tested;
  return rows.some(row => row.version === desktopVersion && row.hash === bundleHash) ? 'matched' : 'unverified';
}
