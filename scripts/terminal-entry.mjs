export function patchTerminalEntry(source) {
  const calls = [...source.matchAll(/([\w$]+)\((typeof window>"u"\?void 0:window\.kimiDesktop),([\w$]+)\)/g)]
    .filter(({ index }) => source.slice(Math.max(0, index - 500), index).includes('.visibleWorkspace?.hostId') &&
      source.slice(index, index + 260).includes('__name:"ViewToggles"'));
  if (calls.length !== 1) return null;
  const [call, factory, bridge, resolveSsh] = calls[0];
  const { index } = calls[0];
  const hook = 'globalThis[Symbol.for("kimi-code-xtools.native-terminal")]';
  const patched = `${factory}(...(${hook}?.(${bridge},${resolveSsh})??[${bridge},${resolveSsh}]))`;
  return source.slice(0, index) + patched + source.slice(index + call.length);
}
