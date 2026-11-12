import { describe, expect, it } from 'vitest';
import { formatRelative } from './time';

describe('formatRelative', () => {
  const now = new Date('2026-11-12T12:00:00Z');
  it('says just now for recent times', () => {
    expect(formatRelative(new Date('2026-11-12T11:59:50Z'), now)).toBe('just now');
  });
  it('formats hours', () => {
    expect(formatRelative(new Date('2026-11-12T09:00:00Z'), now)).toMatch(/3 hours ago/);
  });
});
