import { SCAN_HOST_KEY } from './host-key';
import type { AnyOperation } from './types';

export const operations: AnyOperation[] = [SCAN_HOST_KEY];

export function buildRegistry(extra: AnyOperation[] = []): Map<string, AnyOperation> {
  const map = new Map<string, AnyOperation>();
  for (const op of [...operations, ...extra]) {
    if (map.has(op.id)) throw new Error(`Duplicate operation ${op.id}`);
    map.set(op.id, op);
  }
  return map;
}

export { knownHostsLine } from './host-key';
