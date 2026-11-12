/** Parses `::result:: key=value` lines that scripts print (lib.sh `result`). */
export function results(stdout: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of stdout.split('\n')) {
    const m = /^::result:: ([A-Za-z0-9_]+)=(.*)$/.exec(line);
    if (m) out[m[1]!] = m[2]!;
  }
  return out;
}

export function need(r: Record<string, string>, key: string): string {
  const v = r[key];
  if (v === undefined) throw new Error(`The script did not report ${key}.`);
  return v;
}
