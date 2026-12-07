import { backupOperations } from './backup';
import { ciOperations } from './ci';
import { compareOperations } from './compare';
import { cutoverOperations } from './cutover';
import { discoveryOperations } from './discovery';
import { SCAN_HOST_KEY } from './host-key';
import { ipsecOperations } from './ipsec';
import { phpOperations } from './php';
import { policyOperations } from './policy';
import { provisionOperations } from './provision';
import { restoreOperations } from './restore';
import type { AnyOperation } from './types';

export const operations: AnyOperation[] = [
  SCAN_HOST_KEY,
  ...discoveryOperations,
  ...policyOperations,
  ...backupOperations,
  ...provisionOperations,
  ...phpOperations,
  ...restoreOperations,
  ...ciOperations,
  ...cutoverOperations,
  ...compareOperations,
  ...ipsecOperations,
];

/** The steps of a full read-only scan run (Scan server). */
export const discoverySteps = [
  'DISCOVER_SERVER',
  'DISCOVER_RUNTIME',
  'DISCOVER_APP',
  'DISCOVER_PIPELINE',
  'SCAN_DRIFT',
  'CHECK_PHP_POLICY',
] as const;

export function buildRegistry(extra: AnyOperation[] = []): Map<string, AnyOperation> {
  const map = new Map<string, AnyOperation>();
  for (const op of [...operations, ...extra]) {
    if (map.has(op.id)) throw new Error(`Duplicate operation ${op.id}`);
    map.set(op.id, op);
  }
  return map;
}

export { discoverInput } from './discovery';
export { knownHostsLine } from './host-key';
export { phpPolicy } from './policy';
