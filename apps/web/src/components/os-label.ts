export function osLabel(os: string | null | undefined): string {
  if (!os) return 'Unknown';
  const map: Record<string, string> = { ubuntu: 'Ubuntu', debian: 'Debian' };
  return map[os] ?? os;
}
