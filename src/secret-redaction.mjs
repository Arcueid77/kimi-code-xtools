const placeholderPattern = String.raw`(?:\$\{[A-Z_][A-Z0-9_]*\}|<[A-Z_][A-Z0-9_-]*>|\{\{[A-Z_][A-Z0-9_]*\}\}|\[REDACTED:[a-z-]+\])`;
const placeholder = new RegExp('^' + placeholderPattern + '$');
const assignmentValue = String.raw`(?:${placeholderPattern}|"(?:\\.|[^"\\\r\n])*"?|'(?:\\.|[^'\\\r\n])*'?|[^\s,;}\])]+)`;
const authorization = new RegExp(String.raw`(\bAuthorization\b["']?[ \t]*[:=][ \t]*)(?:(?:Bearer|Basic)[ \t]+${assignmentValue}|Digest[ \t]+[^\r\n]+|${assignmentValue})`, 'gi');
const credential = new RegExp(String.raw`(\b[\w.-]*(?:api[_-]?key|secret|password|token)\b["']?[ \t]*[:=][ \t]*)${assignmentValue}`, 'gi');

export function redactSecrets(value, tally, allowPlaceholders = false) {
  const mask = (kind) => {
    if (tally) tally.set(kind, (tally.get(kind) ?? 0) + 1);
    return '[REDACTED:' + kind + ']';
  };
  const replacement = (kind) => (match, prefix) => {
    const data = match.slice(prefix.length).replace(/^(?:Bearer|Basic)[ \t]+/i, '').replace(/^["']|["']$/g, '');
    return allowPlaceholders && placeholder.test(data) ? match : prefix + mask(kind);
  };
  return value
    .replace(/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY-----|$)/gi, () => mask('private-key'))
    .replace(authorization, replacement('authorization'))
    .replace(credential, replacement('assignment'))
    .replace(/\bBearer[ \t]+[a-z0-9._~+/=-]{8,}/gi, () => 'Bearer ' + mask('bearer'))
    .replace(/\b(?:sk-[a-z0-9_-]{12,}|gh[pousr]_[a-z0-9]{16,}|github_pat_[a-z0-9_]{16,}|xox[baprs]-[a-z0-9-]{12,}|AIza[a-z0-9_-]{30,}|(?:AKIA|ASIA)[a-z0-9]{16})\b/gi,
      () => mask('api-key'));
}

export function containsSecrets(value) {
  return redactSecrets(value, undefined, true) !== value;
}
