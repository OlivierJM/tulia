/**
 * Low-level helpers for keelson-discover output: split into numbered sections, then into
 * `$ command` blocks and `-- title` SQL tables.
 */
export interface Section {
  id: string;
  title: string;
  body: string;
}

const HEADER = /^={10,} (.+?) ={10,}$/;

export function splitSections(report: string): Map<string, Section> {
  const out = new Map<string, Section>();
  let cur: Section | null = null;
  for (const line of report.replace(/\r\n/g, '\n').split('\n')) {
    const m = HEADER.exec(line);
    if (m) {
      const title = m[1]!.trim();
      const id = /^(\d+[a-z]?)\./.exec(title)?.[1] ?? title;
      cur = { id, title, body: '' };
      // Several DISCOVER_* outputs repeat section 0; keep the first and append later ones.
      const prev = out.get(id);
      if (prev) cur = prev;
      else out.set(id, cur);
      continue;
    }
    if (cur) cur.body += `${line}\n`;
  }
  return out;
}

/** Splits a section body into `$ command` → output. Text before the first command is under ''. */
export function commandBlocks(body: string): Map<string, string> {
  const out = new Map<string, string>();
  let key = '';
  let buf: string[] = [];
  const flush = () => {
    const prev = out.get(key);
    out.set(key, (prev ? `${prev}\n` : '') + buf.join('\n').trim());
    buf = [];
  };
  for (const line of body.split('\n')) {
    if (line.startsWith('$ ')) {
      flush();
      key = line.slice(2).trim();
      continue;
    }
    buf.push(line);
  }
  flush();
  return out;
}

/** Finds the first block whose command matches. */
export function block(blocks: Map<string, string>, test: RegExp): string | undefined {
  for (const [k, v] of blocks) if (test.test(k)) return v;
  return undefined;
}

/** Parses MySQL `-t` tables that follow `-- title` lines. */
export function sqlTables(body: string): Map<string, Record<string, string>[]> {
  const out = new Map<string, Record<string, string>[]>();
  const lines = body.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const t = /^-- (.+)$/.exec(lines[i]!);
    if (!t) continue;
    const rows: Record<string, string>[] = [];
    let header: string[] | null = null;
    for (let j = i + 1; j < lines.length; j++) {
      const l = lines[j]!;
      if (l.startsWith('-- ')) break;
      if (!l.startsWith('|')) {
        if (header && l.trim() === '') break;
        continue;
      }
      const cells = l
        .split('|')
        .slice(1, -1)
        .map((c) => c.trim());
      if (!header) header = cells;
      else rows.push(Object.fromEntries(header.map((h, k) => [h, cells[k] ?? ''])));
    }
    out.set(t[1]!.trim(), rows);
  }
  return out;
}

export const num = (s: string | undefined | null): number | null => {
  if (s === undefined || s === null || s.trim() === '') return null;
  const n = Number(s.trim());
  return Number.isFinite(n) ? n : null;
};
