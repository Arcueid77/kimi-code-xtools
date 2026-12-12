import { nativeComponents, nativeVisuals } from '../src/native-ui.mjs';

const identifier = /^[\w$]+$/;
const componentNames = [...nativeComponents, ...nativeVisuals, 'Markdown'];

function imports(source) {
  return [...source.matchAll(/\bimport\s*\{([^}]+)\}\s*from\s*["']\.\/([\w.-]+\.js)["']/g)]
    .flatMap(([, bindings, file]) => bindings.split(',').flatMap((binding) => {
      const [symbol, local = symbol] = binding.trim().split(/\s+as\s+/);
      return identifier.test(symbol) && identifier.test(local) ? [{ file, symbol, local }] : [];
    }));
}

function component(source, name) {
  const raw = new RegExp(`([\\w$]+)=[\\w$]+\\(\\{__name:"${name}",`).exec(source)?.[1];
  if (!raw) return undefined;
  const scoped = new RegExp(`([\\w$]+)=[\\w$]+\\(${raw.replaceAll('$', '\\$')},\\[\\["__scopeId"`).exec(source)?.[1];
  const symbols = [...source.matchAll(/\bexport\s*\{([^}]+)\}/g)].flatMap((match) => match[1].split(','));
  for (const binding of symbols) {
    const [local, symbol = local] = binding.trim().split(/\s+as\s+/);
    if ((local === scoped || local === raw) && identifier.test(symbol)) return symbol;
  }
}

export function nativeControls(main, load) {
  const bindings = imports(main);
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
    for (const name of componentNames) {
      if (controls[name]) continue;
      const symbol = component(source, name);
      if (!symbol) continue;
      controls[name] = { file, symbol };
      if (name === 'Button') {
        const factory = /([\w$]+)\([\w$]+,\{name:[\w$.]+\.icon,size:"md"\},null,/.exec(source)?.[1];
        controls.vnode = imports(source).find(({ local }) => local === factory);
      }
    }
  }
  if (nativeComponents.some((name) => !controls[name]) || !controls.vnode) return null;
  return Object.fromEntries(Object.entries({ ...controls, createApp }).map(([name, { file, symbol }]) => [name, { file, symbol }]));
}
