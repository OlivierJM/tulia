import { z } from 'zod';

/** Every setting is optional with a safe default (Part C.1). Documented in .env.example. */
const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('production'),
  PORT: z.coerce.number().int().positive().default(8080),
  HOST: z.string().default('0.0.0.0'),
  DATABASE_URL: z.string().default('postgres://keelson:keelson@postgres:5432/keelson'),
  KEELSON_DATA_DIR: z.string().default('/data'),
  KEELSON_PUBLIC_URL: z.string().optional(),
  KEELSON_WEB_DIR: z.string().optional(),
  KEELSON_LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),
  KEELSON_DEMO: z.enum(['0', '1']).default('0'),
  KEELSON_FAKE_INTEGRATIONS: z.enum(['0', '1']).default('0'),
  KEELSON_ALLOW_REMOTE: z.enum(['0', '1']).default('0'),
  KEELSON_SMTP_URL: z.string().optional(),
  KEELSON_SMTP_FROM: z.string().default('keelson@localhost'),
  KEELSON_AI_ADVISOR: z.enum(['0', '1']).default('0'),
});

export type Config = z.infer<typeof schema>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  return schema.parse(env);
}
