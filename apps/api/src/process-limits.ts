/**
 * Memory guards for the API and worker child processes. A capped heap makes a leaking child crash
 * and restart under the supervisor instead of growing the whole container; the periodic sample
 * shows whether growth is JS heap (a leak) or native/page cache.
 */

export const DEFAULT_HEAP_MB = 384;

/** V8 flags for a child process, from TULIA_HEAP_MB (default 384; 0 disables the cap). */
export function heapLimitArgs(env: NodeJS.ProcessEnv = process.env): string[] {
  const raw = env.TULIA_HEAP_MB?.trim();
  const mb = raw ? Number(raw) : DEFAULT_HEAP_MB;
  if (!Number.isInteger(mb) || mb < 0) {
    throw new Error(`TULIA_HEAP_MB must be a whole number of MB, got "${raw}"`);
  }
  return mb === 0 ? [] : [`--max-old-space-size=${mb}`];
}

const MiB = 1024 * 1024;

export function memorySample(usage: NodeJS.MemoryUsage = process.memoryUsage()) {
  const mb = (n: number) => Math.round((n / MiB) * 10) / 10;

  return {
    rssMb: mb(usage.rss),
    heapUsedMb: mb(usage.heapUsed),
    heapTotalMb: mb(usage.heapTotal),
    externalMb: mb(usage.external),
    arrayBuffersMb: mb(usage.arrayBuffers),
  };
}

/** Logs a memory sample every `intervalMs` (default hourly) without keeping the process alive. */
export function startMemoryLog(
  name: string,
  log: (fields: Record<string, unknown>) => void = (fields) => console.log(JSON.stringify(fields)),
  intervalMs = 60 * 60 * 1000,
): NodeJS.Timeout {
  const timer = setInterval(() => {
    log({ msg: 'memory', process: name, ...memorySample() });
  }, intervalMs);
  timer.unref();

  return timer;
}
