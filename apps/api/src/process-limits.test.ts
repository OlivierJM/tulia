import { afterEach, describe, expect, it, vi } from 'vitest';
import { heapLimitArgs, memorySample, startMemoryLog } from './process-limits';

describe('heapLimitArgs', () => {
  it('caps the heap at 384 MB by default', () => {
    expect(heapLimitArgs({})).toEqual(['--max-old-space-size=384']);
  });

  it('uses TULIA_HEAP_MB when set', () => {
    expect(heapLimitArgs({ TULIA_HEAP_MB: '512' })).toEqual(['--max-old-space-size=512']);
  });

  it('turns the cap off with 0', () => {
    expect(heapLimitArgs({ TULIA_HEAP_MB: '0' })).toEqual([]);
  });

  it('rejects values that are not whole MB', () => {
    expect(() => heapLimitArgs({ TULIA_HEAP_MB: '256mb' })).toThrow(/TULIA_HEAP_MB/);
    expect(() => heapLimitArgs({ TULIA_HEAP_MB: '-1' })).toThrow(/TULIA_HEAP_MB/);
  });
});

describe('memory log', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('converts usage to MiB', () => {
    const MiB = 1024 * 1024;
    expect(
      memorySample({
        rss: 100 * MiB,
        heapUsed: 40 * MiB,
        heapTotal: 60 * MiB,
        external: 5 * MiB,
        arrayBuffers: 1.5 * MiB,
      }),
    ).toEqual({
      rssMb: 100,
      heapUsedMb: 40,
      heapTotalMb: 60,
      externalMb: 5,
      arrayBuffersMb: 1.5,
    });
  });

  it('logs a sample each interval', () => {
    vi.useFakeTimers();
    const lines: Record<string, unknown>[] = [];
    const timer = startMemoryLog('worker', (l) => lines.push(l), 1000);
    vi.advanceTimersByTime(2500);
    clearInterval(timer);
    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatchObject({ msg: 'memory', process: 'worker' });
  });
});
