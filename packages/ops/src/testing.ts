/**
 * Integration-test helpers: SSH-reachable containers built from tests/fixtures (Part E.9).
 */
import { resolve } from 'node:path';
import { GenericContainer, type StartedTestContainer, Wait } from 'testcontainers';
import { generateEd25519 } from './ssh/keys';

export const fixturesDir = resolve(import.meta.dirname, '../../../tests/fixtures');

const built = new Map<string, Promise<GenericContainer>>();

/**
 * Builds (once per process) an image from a fixture directory. With TULIA_TEST_PREBUILT_IMAGES=1
 * the `tulia-test-<fixture>:latest` image must already exist (CI builds it with BuildKit and a
 * layer cache first) and is used as is: the Docker build API Testcontainers calls cannot reuse
 * that cache.
 */
function image(fixture: string): Promise<GenericContainer> {
  let p = built.get(fixture);
  if (!p) {
    const tag = `tulia-test-${fixture}:latest`;
    p =
      process.env.TULIA_TEST_PREBUILT_IMAGES === '1'
        ? Promise.resolve(new GenericContainer(tag))
        : GenericContainer.fromDockerfile(fixturesDir, `${fixture}/Dockerfile`)
            .withCache(true)
            .build(tag, { deleteOnExit: false });
    built.set(fixture, p);
  }
  return p;
}

export interface SshContainer {
  container: StartedTestContainer;
  host: string;
  port: number;
  user: string;
  privateKey: string;
  publicKey: string;
  /** Runs a command inside the container as root (for assertions). */
  sh(cmd: string): Promise<{ exitCode: number; output: string }>;
  stop(): Promise<void>;
}

export async function startSshContainer(
  fixture: 'ubuntu-target' | 'bitnami-source',
  opts: {
    user?: string;
    env?: Record<string, string>;
    network?: string;
    alias?: string;
    privileged?: boolean;
  } = {},
): Promise<SshContainer> {
  const user = opts.user ?? (fixture === 'bitnami-source' ? 'bitnami' : 'ubuntu');
  const keys = generateEd25519('tulia-test');
  let c = (await image(fixture))
    .withExposedPorts(22)
    .withEnvironment({ TULIA_LOGIN_USER: user, ...opts.env })
    .withCopyContentToContainer([
      { content: `${keys.publicKey}\n`, target: '/tulia/authorized_keys', mode: 0o644 },
    ])
    .withWaitStrategy(Wait.forListeningPorts())
    .withStartupTimeout(180_000);
  if (opts.network) c = c.withNetworkMode(opts.network);
  if (opts.privileged) c = c.withPrivilegedMode();
  if (opts.alias) c = c.withNetworkAliases(opts.alias);
  const container = await c.start();
  return {
    container,
    host: container.getHost(),
    port: container.getMappedPort(22),
    user,
    privateKey: keys.privateKey,
    publicKey: keys.publicKey,
    sh: async (cmd) => {
      const r = await container.exec(['bash', '-c', cmd]);
      return { exitCode: r.exitCode, output: r.output };
    },
    stop: async () => {
      await container.stop();
    },
  };
}
