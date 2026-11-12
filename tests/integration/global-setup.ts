/**
 * Integration test global setup. Testcontainers needs a running Docker daemon; fail early with a
 * clear message instead of a cryptic socket error inside the first test.
 */
import { execFileSync } from 'node:child_process';

export default function setup(): void {
  try {
    execFileSync('docker', ['info', '--format', '{{.ServerVersion}}'], { stdio: 'pipe' });
  } catch {
    throw new Error(
      'Integration tests need Docker. Start Docker (or OrbStack/Colima) and run `pnpm verify` again.',
    );
  }
}
