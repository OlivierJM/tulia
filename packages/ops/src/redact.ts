/**
 * Redaction (Part B.3 #2): applied to every byte of operation output before it is stored, streamed
 * or logged. Patterns mirror tulia-discover.sh; known secret values (read during a run) are
 * replaced exactly.
 */
const patterns: [RegExp, string][] = [
  [
    /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
    '[REDACTED PRIVATE KEY BLOCK]',
  ],
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*$/g, '[REDACTED PRIVATE KEY BLOCK]'],
  [
    // `pass` but not the English words passed/passes/passing (e.g. a check's `passed=0`).
    /((?:pass(?!(?:ed|es|ing)\b)(?:word)?|passwd|pwd|secret|token|[a-z0-9_]*key)[A-Za-z0-9_]*[ \t]*[=:][ \t]*)(?!\[REDACTED\]|<hidden>|<empty>)[^\s,;]+/gi,
    '$1[REDACTED]',
  ],
  [/(IDENTIFIED BY(?: PASSWORD)? )'[^']*'/gi, "$1'[REDACTED]'"],
  [/(USING(?: PASSWORD\()? )'[^']*'/gi, "$1'[REDACTED]'"],
  [
    /((?:^|[\s{;])(?:fastcgi_param|env|set)[ \t]+[$A-Za-z0-9_]*(?:pass|secret|token|key)[A-Za-z0-9_]*[ \t]+)[^;\n]+/gim,
    '$1[REDACTED]',
  ],
  [/([a-z][a-z0-9+.-]*:\/\/[^:/@\s]+:)[^@\s]+@/gi, '$1[REDACTED]@'],
  [/\bbase64:[A-Za-z0-9+/]{20,}={0,2}/g, 'base64:[REDACTED]'],
  [/\b(AKIA|ASIA)[A-Z0-9]{16}\b/g, '[REDACTED AWS KEY]'],
  [/\bgh[pousr]_[A-Za-z0-9]{30,}\b/g, '[REDACTED GITHUB TOKEN]'],
  [/\bgithub_pat_[A-Za-z0-9_]{40,}\b/g, '[REDACTED GITHUB TOKEN]'],
];

export class Redactor {
  private readonly known = new Set<string>();

  /** Values that must never appear (e.g. a .env DB password read during this run). */
  addSecret(value: string | undefined | null): void {
    if (value && value.length >= 4) this.known.add(value);
  }

  redact(text: string): string {
    let out = text;
    for (const v of [...this.known].sort((a, b) => b.length - a.length))
      out = out.split(v).join('[REDACTED]');
    for (const [re, rep] of patterns) out = out.replace(re, rep);
    return out;
  }
}

export function redact(text: string): string {
  return new Redactor().redact(text);
}
