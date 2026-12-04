export function patchSessionEntry(source) {
  const start = /const ([\w$]+)="\/sessions\/",(?:[\w$]+="kimi-code:\/\/sessions\/",)?[\w$]+="\/admin\/sessions";/.exec(source);
  if (!start) return null;
  const section = source.slice(start.index, start.index + 720);
  const read = /decodeURIComponent\(([\w$]+)\)/.exec(section);
  const pathStart = '${' + start[1] + '}${encodeURIComponent(';
  const write = section.indexOf(pathStart);
  if (!read || write < 0 || read.index > write) return null;
  const argument = /^[\w$]+\)/.exec(section.slice(write + pathStart.length))?.[0]?.slice(0, -1);
  if (!argument) return null;
  const readHook = '(globalThis[Symbol.for("kimi-code-xtools.read-session-id")]??(id=>id))';
  const writeHook = '(globalThis[Symbol.for("kimi-code-xtools.write-session-id")]??(id=>id))';
  const patched = section.replace(read[0], readHook + '(' + read[0] + ')')
    .replace(pathStart + argument + ')', pathStart + writeHook + '(' + argument + '))');
  return source.slice(0, start.index) + patched + source.slice(start.index + section.length);
}

export function patchWorkspacePicker(source) {
  return source.replace(/key:([\w$]+)\.id,class:"ws-row",role:"option"/g,
    '$&,"data-xtools-workspace":$1.id');
}
