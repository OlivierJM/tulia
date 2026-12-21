import { describe, expect, it } from 'vitest';
import { fpmWorkerMb } from './provision';

describe('fpmWorkerMb', () => {
  it('reads memory_limit in M, G, K and bytes', () => {
    expect(fpmWorkerMb('128M')).toBe(128);
    expect(fpmWorkerMb('256m')).toBe(256);
    expect(fpmWorkerMb('1G')).toBe(1024);
    expect(fpmWorkerMb('262144K')).toBe(256);
    expect(fpmWorkerMb(134217728)).toBe(128);
  });

  it('plans 128 MB when the limit is unset, unlimited or unreadable', () => {
    expect(fpmWorkerMb(undefined)).toBe(128);
    expect(fpmWorkerMb('')).toBe(128);
    expect(fpmWorkerMb('-1')).toBe(128);
    expect(fpmWorkerMb(-1)).toBe(128);
    expect(fpmWorkerMb('lots')).toBe(128);
  });

  it('never plans less than 32 MB', () => {
    expect(fpmWorkerMb('8M')).toBe(32);
  });
});
