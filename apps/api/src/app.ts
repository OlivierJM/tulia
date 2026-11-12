import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import fastifyStatic from '@fastify/static';
import Fastify, { type FastifyInstance } from 'fastify';
import pg from 'pg';
import type { Config } from './config';

export interface AppDeps {
  config: Config;
  pool: pg.Pool;
}

export async function buildApp({ config, pool }: AppDeps): Promise<FastifyInstance> {
  const app = Fastify({
    logger: {
      level: config.KEELSON_LOG_LEVEL,
      redact: { paths: ['req.headers.cookie', 'req.headers.authorization'], remove: true },
    },
    trustProxy: true,
    disableRequestLogging: true,
  });

  // Log every request except health probes, which would drown the logs.
  app.addHook('onResponse', async (req, reply) => {
    if (req.url === '/healthz' || req.url === '/readyz') return;
    req.log.info(
      {
        method: req.method,
        url: req.routeOptions.url ?? req.url,
        status: reply.statusCode,
        ms: Math.round(reply.elapsedTime),
      },
      'request',
    );
  });

  // Liveness: the process is up and serving.
  app.get('/healthz', async () => ({ status: 'ok' }));

  // Readiness: the database answers.
  app.get('/readyz', async (_req, reply) => {
    try {
      await pool.query('select 1');
      return { status: 'ready' };
    } catch (err) {
      app.log.warn({ err }, 'readiness check failed');
      return reply.code(503).send({ status: 'unavailable', reason: 'database' });
    }
  });

  const webDir = resolve(config.KEELSON_WEB_DIR ?? resolve(import.meta.dirname, '../../web/dist'));
  if (existsSync(webDir)) {
    await app.register(fastifyStatic, { root: webDir, wildcard: false });
    app.setNotFoundHandler((req, reply) => {
      if (req.method === 'GET' && !req.url.startsWith('/api/')) return reply.sendFile('index.html');
      return reply
        .code(404)
        .send({ error: { code: 'not_found', message: `No route for ${req.method} ${req.url}` } });
    });
  }

  return app;
}

export function createPool(config: Config): pg.Pool {
  return new pg.Pool({ connectionString: config.DATABASE_URL, max: 10 });
}
