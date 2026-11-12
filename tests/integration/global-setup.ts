/**
 * Integration test global setup. Testcontainers needs a running Docker daemon; fail early with a
 * clear message, and point Testcontainers at the active Docker context (OrbStack, Colima, Docker
 * Desktop) when DOCKER_HOST is not set.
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
  if (!process.env.DOCKER_HOST) {
    try {
      const host = execFileSync(
        'docker',
        ['context', 'inspect', '--format', '{{.Endpoints.docker.Host}}'],
        { encoding: 'utf8' },
      ).trim();
      if (host) process.env.DOCKER_HOST = host;
    } catch {
      /* fall back to Testcontainers' own detection */
    }
  }
}
