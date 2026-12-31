import { nativeComponents, nativeVisuals } from '../src/native-ui.mjs';

const identifier = /^[\w$]+$/;
const componentNames = [...nativeComponents, ...nativeVisuals, 'Markdown'];

export function nativeImports(source) {
  return [...source.matchAll(/\bimport\s*\{([^}]+)\}\s*from\s*["']\.\/([\w.-]+\.js)["']/g)]
    .flatMap(([, bindings, file]) => bindings.split(',').flatMap((binding) => {
      const [symbol, local = symbol] = binding.trim().split(/\s+as\s+/);
      return identifier.test(symbol) && identifier.test(local) ? [{ file, symbol, local }] : [];
    }));
}

function component(source, name) {
  const raw = new RegExp(`([\\w$]+)=[\\w$]+\\(\\{(?:inheritAttrs:!1,)?__name:"${name}",`).exec(source)?.[1];
  if (!raw) return undefined;
  const scoped = new RegExp(`([\\w$]+)=[\\w$]+\\(${raw.replaceAll('$', '\\$')},\\[\\["__scopeId"`).exec(source)?.[1];
  return exported(source, raw, scoped);
}

function exported(source, raw, scoped) {
  if (!raw) return undefined;
  const symbols = [...source.matchAll(/\bexport\s*\{([^}]+)\}/g)].flatMap((match) => match[1].split(','));
  for (const binding of symbols) {
    const [local, symbol = local] = binding.trim().split(/\s+as\s+/);
    if ((local === scoped || local === raw) && identifier.test(symbol)) return symbol;
  }
}

// 1.7.1 moved the computed list out of Pinia. Reuse the shared accessor
// imported by the app, never the factory that creates new watchers.
function workspaceAccessor(source) {
  const match = /return\{mergedWorkspaces:[^{}]{0,120}\bworkspacesView:[^{}]{0,150}\bactiveWorkspaceId:[^{}]{0,120}\bvisibleWorkspace:[^{}]{0,240}\}\}let ([\w$]+);function ([\w$]+)\(\)\{return \1\?\?=[\w$]+\(\),\1\}/.exec(source);
  return exported(source, match?.[2]);
}

// The tray reads the shared, visibility-filtered session projection, not the
// Pinia catalog. Never call the factory: that would create a second set of watchers.
function sessionAccessor(source) {
  const match = /return\{(?:sessions:[\w$]+,)?sessionsForView:[\w$]+,[^{}]{0,750}\bpendingBySession:[^{}]{0,320}\bisMainTurnActive:[^{}]{0,320}\}\}let ([\w$]+);function ([\w$]+)\(\)\{return \1\?\?=[\w$]+\(\),\1\}/.exec(source);
  return exported(source, match?.[2]);
}

export function nativeControls(main, load) {
  const bindings = nativeImports(main);
  const mount = /([\w$]+)\.mount\("#app"\)/.exec(main);
  if (!mount) return null;
  const boot = main.slice(Math.max(0, mount.index - 1100), mount.index);
  const creator = [...boot.matchAll(/([\w$]+)=([\w$]+)\([\w$]+\)\.use\(/g)].find((match) => match[1] === mount[1]);
  const createApp = bindings.find(({ local }) => local === creator?.[2]);
  if (!createApp) return null;

  const controls = {};
  for (const file of new Set(bindings.map((binding) => binding.file))) {
    const source = load(file);
    if (!source) continue;
    const accessor = workspaceAccessor(source);
    if (accessor && bindings.some((item) => item.file === file && item.symbol === accessor)) {
      controls.workspaceViews = { file, symbol: accessor };
    }
    const sessions = sessionAccessor(source);
    if (sessions && bindings.some((item) => item.file === file && item.symbol === sessions)) {
      controls.sessionViews = { file, symbol: sessions };
    }
    // The workspace loader is private in 1.7. The native device API it calls
    // is shared with the main bundle and already maps the wire representation.
    // 1.6.1 calls the same client getter inside the store, before the list is merged.
    const getter = /mergeListedWorkspaces\(await ([\w$]+)\(\)\.listWorkspaces\(\),/.exec(source)?.[1] ??
      /function ([\w$]+)\(\)\{if\(([\w$]+)===null\)throw new Error\("\[@moonshot-ai\/app-client\] client api not initialized[^"]*"\);return \2\}/.exec(source)?.[1];
    const api = getter && source.includes('await ' + getter + '().listWorkspaces()') && exported(source, getter);
    if (api && bindings.some((item) => item.file === file && item.symbol === api)) {
      controls.deviceApi = { file, symbol: api };
    }
    for (const name of componentNames) {
      if (controls[name]) continue;
      const symbol = component(source, name);
      if (!symbol) continue;
      controls[name] = { file, symbol };
      if (name === 'Button') {
        const factory = /([\w$]+)\([\w$]+,\{name:[\w$.]+\.icon,size:"md"\},null,/.exec(source)?.[1];
        controls.vnode = nativeImports(source).find(({ local }) => local === factory);
      }
    }
  }
  if (nativeComponents.some((name) => !controls[name]) || !controls.vnode) return null;
  return Object.fromEntries(Object.entries({ ...controls, createApp }).map(([name, { file, symbol }]) => [name, { file, symbol }]));
}
