/** The shared status vocabulary (Part D.1 #2). */
export const statuses = ['healthy', 'attention', 'blocked', 'unknown', 'running'] as const;
export type Status = (typeof statuses)[number];

export const severities = ['critical', 'high', 'medium', 'low', 'info'] as const;
export type Severity = (typeof severities)[number];

export const tiers = ['read', 'additive', 'destructive', 'cutover'] as const;
export type Tier = (typeof tiers)[number];

export const tierLabels: Record<Tier, string> = {
  read: 'Read-only',
  additive: 'Additive',
  destructive: 'Destructive',
  cutover: 'Cutover',
};

export const tierExplanations: Record<Tier, string> = {
  read: 'Only reads. No approval needed.',
  additive: 'Adds or changes things that can be undone. One approval per plan version.',
  destructive: 'Overwrites data. Needs its own approval every time.',
  cutover: 'Changes live traffic or the live schedule. Needs its own approval every time.',
};
