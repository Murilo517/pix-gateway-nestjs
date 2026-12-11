import { z } from 'zod';

const schema = z.object({
  PORT: z.coerce.number().int().positive().default(3000),
  API_KEYS: z
    .string()
    .min(1)
    .transform((value) => value.split(',').map((key) => key.trim()).filter(Boolean)),
  DATABASE_URL: z.string().url(),
  DATABASE_POOL_MAX: z.coerce.number().int().positive().default(10),
  PIX_BASE_URL: z.string().url(),
  PIX_CLIENT_ID: z.string().min(1),
  PIX_CLIENT_SECRET: z.string().min(1),
  PIX_RECEIVER_KEY: z.string().min(1),
  PIX_CLIENT_CERT_PATH: z.string().min(1),
  PIX_CLIENT_KEY_PATH: z.string().min(1),
  PIX_CA_CERT_PATH: z.string().optional(),
  PIX_TIMEOUT_MS: z.coerce.number().int().positive().default(5000),
  WEBHOOK_SECRET: z.string().min(16),
  RECONCILIATION_INTERVAL_MS: z.coerce.number().int().min(0).default(60_000),
});

export type AppConfig = z.infer<typeof schema>;

/** DI token. Configuration is validated once at boot: the app refuses to start with bad config. */
export const APP_CONFIG = Symbol('APP_CONFIG');

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const result = schema.safeParse(env);
  if (!result.success) {
    const issues = result.error.issues.map((issue) => `  - ${issue.path.join('.')}: ${issue.message}`).join('\n');
    throw new Error(`Invalid configuration:\n${issues}`);
  }
  return result.data;
}
