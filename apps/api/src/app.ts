import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import fastifyCookie from '@fastify/cookie';
import fastifyRateLimit from '@fastify/rate-limit';
import fastifyStatic from '@fastify/static';
import fastifySwagger from '@fastify/swagger';
import fastifySwaggerUi from '@fastify/swagger-ui';
import { brand } from '@tulia/brand';
import { migrationStatus } from '@tulia/db';
import Fastify, { type FastifyInstance } from 'fastify';
import {
  hasZodFastifySchemaValidationErrors,
  jsonSchemaTransform,
  serializerCompiler,
  validatorCompiler,
  type ZodTypeProvider,
} from 'fastify-type-provider-zod';
import { checkCsrf, resolveSession } from './auth/plugin';
import type { AppContext } from './context';
import { ApiError } from './errors';
import { type RouteHooks, registerApiRoutes } from './routes';
import { needsSetup } from './routes/setup';
import { upstreamError } from './upstream-errors';

export async function buildApp(ctx: AppContext, hooks: RouteHooks = {}): Promise<FastifyInstance> {
  const app = Fastify({
    logger: {
      level: ctx.config.TULIA_LOG_LEVEL,
      redact: {
        paths: ['req.headers.cookie', 'req.headers.authorization', 'req.headers["x-csrf-token"]'],
        remove: true,
      },
    },
    trustProxy: true,
    disableRequestLogging: true,
    bodyLimit: 25 * 1024 * 1024,
  }).withTypeProvider<ZodTypeProvider>();

  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);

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

  app.setErrorHandler((err, req, reply) => {
    if (err instanceof ApiError) {
      return reply
        .code(err.statusCode)
        .send({ error: { code: err.code, message: err.message, details: err.details } });
    }
    if (hasZodFastifySchemaValidationErrors(err)) {
      return reply.code(400).send({
        error: {
          code: 'validation_failed',
          message: 'Some fields are not valid.',
          details: err.validation.map((v) => ({ path: v.instancePath, message: v.message })),
        },
      });
    }
    const upstream = upstreamError(err);
    if (upstream) {
      req.log.warn({ err }, upstream.code);
      return reply
        .code(upstream.status)
        .send({ error: { code: upstream.code, message: upstream.message } });
    }
    const status = (err as { statusCode?: number }).statusCode ?? 500;
    if (status === 429) {
      return reply.code(429).send({
        error: { code: 'rate_limited', message: 'Too many attempts. Wait a minute and try again.' },
      });
    }
    if (status < 500) {
      return reply.code(status).send({
        error: {
          code: (err as { code?: string }).code ?? 'bad_request',
          message: (err as Error).message,
        },
      });
    }
    req.log.error({ err }, 'unhandled error');
    return reply.code(500).send({
      error: {
        code: 'internal',
        message:
          'Something went wrong on the Tulia server. Nothing was changed. Check the server logs.',
      },
    });
  });

  await app.register(fastifyCookie, { secret: ctx.sessionSecret });
  await app.register(fastifyRateLimit, { global: false });

  await app.register(fastifySwagger, {
    openapi: {
      info: { title: `${brand.name} API`, description: brand.tagline, version: ctx.version },
      components: {
        securitySchemes: {
          session: { type: 'apiKey', in: 'cookie', name: `${brand.cookiePrefix}session` },
        },
      },
    },
    transform: jsonSchemaTransform,
  });
  await app.register(fastifySwaggerUi, { routePrefix: '/api/docs' });

  // Liveness: the process is up and serving.
  app.get('/healthz', { schema: { hide: true } }, async () => ({ status: 'ok' }));

  // Readiness: the database answers and every migration is applied.
  app.get('/readyz', { schema: { hide: true } }, async (_req, reply) => {
    try {
      const m = await migrationStatus(ctx.pool);
      if (m.applied < m.available) {
        return reply.code(503).send({ status: 'unavailable', reason: 'migrations', ...m });
      }
      return { status: 'ready' };
    } catch (err) {
      app.log.warn({ err }, 'readiness check failed');
      return reply.code(503).send({ status: 'unavailable', reason: 'database' });
    }
  });

  await app.register(
    async (api) => {
      api.decorateRequest('auth', null);
      api.addHook('onRequest', async (req) => {
        req.auth = await resolveSession(ctx, req);
        if (req.auth && !checkCsrf(req)) {
          throw new ApiError(
            403,
            'csrf_failed',
            'This request is missing its security token. Reload the page and try again.',
          );
        }
      });
      await registerApiRoutes(api, ctx, hooks);
    },
    { prefix: '/api/v1' },
  );

  const webDir = resolve(
    ctx.config.TULIA_WEB_DIR ?? resolve(import.meta.dirname, '../../web/dist'),
  );
  if (existsSync(webDir)) {
    // index: false so / is ours: signed-out visitors get the landing page, everyone else the app.
    await app.register(fastifyStatic, { root: webDir, wildcard: false, index: false });
    const hasLanding = existsSync(resolve(webDir, 'landing.html'));
    app.get('/', { schema: { hide: true } }, async (req, reply) => {
      reply.header('vary', 'cookie');
      // Before setup the app sends people to the setup wizard, so it keeps /.
      const landing = hasLanding && !(await needsSetup(ctx)) && !(await resolveSession(ctx, req));
      return reply.sendFile(landing ? 'landing.html' : 'index.html');
    });
    app.setNotFoundHandler((req, reply) => {
      if (req.method === 'GET' && !req.url.startsWith('/api/')) return reply.sendFile('index.html');
      return reply
        .code(404)
        .send({ error: { code: 'not_found', message: `No route for ${req.method} ${req.url}` } });
    });
  } else {
    app.setNotFoundHandler((req, reply) =>
      reply
        .code(404)
        .send({ error: { code: 'not_found', message: `No route for ${req.method} ${req.url}` } }),
    );
  }

  return app;
}
