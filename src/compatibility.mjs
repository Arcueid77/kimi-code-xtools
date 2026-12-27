// The same table is bundled in the candidate installer and published with its assets.
// A match means that the Windows renderer passed the compatibility matrix, not a live login.
export const desktopPolicy = {
  schema: 1,
  tested: [
    { version: '1.6.1', hash: '35f71e1bb4b7fb5d58137e5027cd8114b2cea0cc7059524f4e0adb404d86a439' },
    { version: '1.7.0', hash: '72a21b7482881522775a51da6686f85b138def25f83cf2bf355a39caa415623b' },
    { version: '1.7.1', hash: 'e06fd1895516188aa0fdf9c50ff32f3eccb6a98a162e88c7d449e49e18be07fe' },
    { version: '1.7.2', hash: 'd050413e9f6ff0d2a265c2dff662a13ddfd45ffd998a2cf81ae3beea149a1040' },
    { version: '1.8.0', hash: 'ca70dda63a214ad4b32a86f64fb22d60908c26429307547d8169d31930b47591' },
    { version: '1.8.1', hash: 'efd3f011a8c7f952741e1c5b81b527a5dd7b1032e2d69ec70f817e321429e2c2' },
  ],
  blocked: [],
};

export function validDesktopPolicy(value) {
  const version = (v) => typeof v === 'string' && /^\d+\.\d+\.\d+(?:\.\d+)?$/.test(v);
  return value?.schema === 1 && Array.isArray(value.tested) && Array.isArray(value.blocked) &&
    value.blocked.every(version) && value.tested.every(row => version(row?.version) &&
      typeof row.hash === 'string' && /^[a-f0-9]{64}$/.test(row.hash) && !value.blocked.includes(row.version));
}

export function desktopSupport({ desktopVersion, bundleHash }, policy = desktopPolicy) {
  if (!validDesktopPolicy(policy)) throw new Error('invalid-desktop-policy');
  if (policy.blocked.includes(desktopVersion)) return 'incompatible';
  return policy.tested.some(row => row.version === desktopVersion && row.hash === bundleHash) ? 'matched' : 'unverified';
}
