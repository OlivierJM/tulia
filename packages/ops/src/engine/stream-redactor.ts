import type { Redactor } from '../redact';

/**
 * Redacts streamed output line by line: only complete lines leave, and everything between a
 * `BEGIN … PRIVATE KEY` and its `END` line is suppressed even if it arrives in many chunks.
 */
export class StreamRedactor {
  private partial = '';
  private inKeyBlock = false;
  constructor(private readonly redactor: Redactor) {}

  push(chunk: string): string {
    const text = this.partial + chunk;
    const lines = text.split('\n');
    this.partial = lines.pop() ?? '';
    return lines.map((l) => `${this.line(l)}\n`).join('');
  }

  flush(): string {
    const rest = this.partial;
    this.partial = '';
    return rest ? this.line(rest) : '';
  }

  private line(l: string): string {
    if (/-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(l)) {
      this.inKeyBlock = !/-----END [A-Z ]*PRIVATE KEY-----/.test(l);
      return '[REDACTED PRIVATE KEY BLOCK]';
    }
    if (this.inKeyBlock) {
      if (/-----END [A-Z ]*PRIVATE KEY-----/.test(l)) this.inKeyBlock = false;
      return '';
    }
    return this.redactor.redact(l);
  }
}
