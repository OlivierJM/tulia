import { z } from 'zod';

/** Every setting is optional with a safe default (Part C.1). Documented in .env.example. */
const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('production'),
  PORT: z.coerce.number().int().positive().default(8080),
  HOST: z.string().default('0.0.0.0'),
  DATABASE_URL: z.string().default('postgres://tulia:tulia@postgres:5432/tulia'),
  TULIA_DATA_DIR: z.string().default('/data'),
  TULIA_PUBLIC_URL: z.string().optional(),
  TULIA_WEB_DIR: z.string().optional(),
  TULIA_LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),
  TULIA_DEMO: z.enum(['0', '1']).default('0'),
  TULIA_FAKE_INTEGRATIONS: z.enum(['0', '1']).default('0'),
  TULIA_ALLOW_REMOTE: z.enum(['0', '1']).default('0'),
  TULIA_SMTP_URL: z.string().optional(),
  TULIA_SMTP_FROM: z.string().default('tulia@localhost'),
  TULIA_AI_ADVISOR: z.enum(['0', '1']).default('0'),
  OPENROUTER_API_KEY: z.string().optional(),
  /** Default advisor model on OpenRouter; workspaces can choose another. */
  TULIA_AI_MODEL: z.string().default('openrouter/auto'),
});

export type Config = z.infer<typeof schema>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  return schema.parse(env);
}
