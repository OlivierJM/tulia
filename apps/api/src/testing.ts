/**
 * Integration-test harness: a real Postgres (Testcontainers), a temp data dir, and the Fastify app
 * driven with `inject`. A small client keeps the session cookie and CSRF token like a browser.
 */
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startTestDatabase, type TestDatabase } from '@keelson/db/testing';
import type { FastifyInstance, InjectOptions } from 'fastify';
import { buildApp } from './app';
import { bootstrap } from './bootstrap';
import { loadConfig } from './config';
import type { AppContext } from './context';
import type { RouteHooks } from './routes';
import { issueSetupToken } from './services/setup-token';

export interface TestApp {
  app: FastifyInstance;
  ctx: AppContext;
  database: TestDatabase;
  dataDir: string;
  stop: () => Promise<void>;
}

export async function startTestApp(
  env: Record<string, string> = {},
  hooks: RouteHooks = {},
): Promise<TestApp> {
  const database = await startTestDatabase();
  const dataDir = mkdtempSync(join(tmpdir(), 'keelson-test-'));
  const config = loadConfig({
    NODE_ENV: 'test',
    DATABASE_URL: database.url,
    KEELSON_DATA_DIR: dataDir,
    KEELSON_LOG_LEVEL: 'warn',
    KEELSON_FAKE_INTEGRATIONS: '1',
    ...env,
  });
  const ctx = await bootstrap(config, () => {});
  const app = await buildApp(ctx, hooks);
  await app.ready();
  return {
    app,
    ctx,
    database,
    dataDir,
    stop: async () => {
      await app.close();
      await ctx.pool.end();
      await database.stop();
    },
  };
}

export class TestClient {
  cookie: string | undefined;
  csrf: string | undefined;
  constructor(private readonly app: FastifyInstance) {}

  async request(opts: InjectOptions & { url: string }) {
    const headers: Record<string, string> = { ...(opts.headers as Record<string, string>) };
    if (this.cookie) headers.cookie = this.cookie;
    if (this.csrf && opts.method && opts.method !== 'GET') headers['x-csrf-token'] = this.csrf;
    const res = await this.app.inject({ ...opts, headers });
    const setCookie = res.cookies.find((c) => c.name === 'keelson_session');
    if (setCookie) this.cookie = setCookie.value ? `keelson_session=${setCookie.value}` : undefined;
    const body = res.body ? safeJson(res.body) : undefined;
    if (body && typeof body === 'object' && 'csrfToken' in body) this.csrf = String(body.csrfToken);
    // biome-ignore lint/suspicious/noExplicitAny: test responses are asserted field by field
    return { status: res.statusCode, body: body as any, raw: res };
  }

  get(url: string) {
    return this.request({ method: 'GET', url });
  }
  post(url: string, payload?: unknown) {
    return this.request({
      method: 'POST',
      url,
      ...(payload === undefined ? {} : { payload: payload as object }),
    });
  }
  patch(url: string, payload: unknown) {
    return this.request({ method: 'PATCH', url, payload: payload as object });
  }
  delete(url: string) {
    return this.request({ method: 'DELETE', url });
  }
}

function safeJson(s: string): unknown {
  try {
    return JSON.parse(s);
  } catch {
    return s;
  }
}

export const OWNER = {
  workspaceName: 'Sekela',
  name: 'Olive Owner',
  email: 'owner@example.test',
  password: 'correct horse battery staple',
};

/** Runs the first-run wizard's account step and returns a signed-in client. */
export async function setupOwner(t: TestApp, demo = false): Promise<TestClient> {
  const token = await issueSetupToken(t.dataDir);
  const client = new TestClient(t.app);
  const res = await client.post('/api/v1/setup', { token, ...OWNER, demo });
  if (res.status !== 201)
    throw new Error(`setup failed: ${res.status} ${JSON.stringify(res.body)}`);
  return client;
}
